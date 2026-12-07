import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/04 (spec A1, A2): the slowest add in the app obeys the
// same rule as the fastest one, through a round trip only a real browser has. A real
// pointer click on `+ file` hands off to a folder handle, a file picker, and an asset
// write, and the destination is resolved when the row is finally inserted, not when the
// button was pressed. So this check holds the picker open, deletes the anchored row
// while the dialog is up, then reads back where the file row came to rest.
//
// What is faked is the file-system boundary only: a picker whose promise the test
// releases, and the handle store (a file:// origin is opaque, so the app's real IndexedDB
// is unavailable to it and a failed store would disable the action outright). Everything
// the app does with the fake — permission check, assets directory, write, close — runs
// for real. What is never faked is the click, the focus it moves or keeps, the delete,
// and the document the insert lands in.
// Run with `npm run test:chromium:file-add`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Where these adds land in the fixture, pinned from it below before anything is clicked.
const ANCHOR_SECTION = 'Test data / Checkout request';
const END_SECTION = 'Evidence';
const ATTACHMENT = 'checkout request.json';
// The second round trip attaches under a different name on purpose: `addFile` asks
// "An asset named … already exists. Overwrite it?" through a native confirm dialog, and
// headless Chromium leaves a dialog nobody answers up, which blocks the renderer and
// hangs the CDP round trip. A new name keeps that dialog out of the check.
const SECOND_ATTACHMENT = 'basket contents.json';

// Installed at the start of the page's parse, before the app's script reads
// `showDirectoryPicker` and `indexedDB`. `__fs` is the test's handle on the round trip:
// it counts the picker calls and holds the source picker until `release()` is called.
function installFakeFileSystem() {
  const assets = new Map();
  const state = {
    dirPickerCalls: 0,
    sourcePickerCalls: 0,
    permissionChecks: 0,
    written: [],
    assets,
    fileName: 'checkout request.json',
    release: null,
  };
  const assetsDir = {
    name: 'assets',
    kind: 'directory',
    async getFileHandle(name, options) {
      if (options && options.create && !assets.has(name)) assets.set(name, null);
      if (!assets.has(name)) {
        const error = new Error('Failed to execute getFileHandle: No entry found for key');
        error.name = 'NotFoundError';
        throw error;
      }
      return {
        name,
        kind: 'file',
        async createWritable() {
          let bytes = null;
          return {
            async write(chunk) { bytes = chunk; },
            async close() { assets.set(name, bytes); state.written.push(name); },
          };
        },
      };
    },
  };
  const dirHandle = {
    name: 'evidence-folder',
    kind: 'directory',
    async queryPermission() { state.permissionChecks += 1; return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getDirectoryHandle(name) { return name === 'assets' ? assetsDir : { name, kind: 'directory' }; },
  };
  window.showDirectoryPicker = () => {
    state.dirPickerCalls += 1;
    return Promise.resolve(dirHandle);
  };
  window.showOpenFilePicker = () => {
    state.sourcePickerCalls += 1;
    return new Promise((resolve) => {
      state.release = () => resolve([{
        kind: 'file',
        name: state.fileName,
        getFile: () => Promise.resolve(
          new File(['{"basketId":"BASKET-204"}'], state.fileName, { type: 'application/json' }),
        ),
      }]);
    });
  };
  const store = new Map();
  const later = (fn) => Promise.resolve().then(fn);
  // `window.indexedDB` is a readonly accessor in Chromium, so assigning to it does
  // nothing; it has to be redefined. The app keeps the picked folder handle in this
  // store, and a handle that cannot be stored fails the whole add.
  Object.defineProperty(window, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        const request = {};
        later(() => {
          request.result = {
            createObjectStore() {},
            transaction() {
              return {
                objectStore() {
                  return {
                    get(key) {
                      const inner = {};
                      later(() => { inner.result = store.get(key); if (inner.onsuccess) inner.onsuccess(); });
                      return inner;
                    },
                    put(value, key) {
                      const inner = {};
                      later(() => { store.set(key, value); if (inner.onsuccess) inner.onsuccess(); });
                      return inner;
                    },
                  };
                },
              };
            },
            close() {},
          };
          if (request.onupgradeneeded) request.onupgradeneeded();
          request.onsuccess();
        });
        return request;
      },
    },
  });
  // The app reports every operation through the console; the checks read the report back.
  const logs = [];
  const log = window.console.log.bind(window.console);
  window.console.log = (...parts) => {
    logs.push(parts.map((part) => String(part)).join(' '));
    log(...parts);
  };
  window.__logs = logs;
  window.__fs = state;
}

// Page-side readers, installed with the section names they care about. Each runs as its
// own expression (browser.js serialises the function text), so nothing else here leaks
// into the page.
function installReadersInPage(anchorSection, endSection) {
  const titleOf = (section) =>
    section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  const pathOf = (section) => {
    const parts = [];
    for (let el = section; el && el.matches('.ev-section'); el = el.parentElement.closest('.ev-section')) {
      parts.unshift(titleOf(el));
    }
    return parts.join(' / ');
  };

  window.__bp = {
    /** Viewport point at the centre of the nth match, brought into view first. */
    point(selector, index) {
      const match = [...document.querySelectorAll(selector)][index || 0];
      if (!match) return null;
      match.scrollIntoView({ block: 'center' });
      const box = match.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    },

    /** Every section body's children as leading class names, keyed by section path. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        const body = section.querySelector(':scope > .ev-body');
        out[path] = [...body.children].map((child) => child.className.split(' ')[0]);
        [...body.querySelectorAll(':scope > .ev-section')].forEach((nested) =>
          walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')].forEach((section) =>
        walk(section, titleOf(section)));
      return out;
    },

    anchorRows() {
      return window.__bp.snapshot()[anchorSection];
    },

    endRows() {
      return window.__bp.snapshot()[endSection];
    },

    /** Where the keyboard focus really is. */
    active() {
      const el = document.activeElement;
      return { tag: el.tagName, classes: el.className || '' };
    },

    /** The actions the open row toolbox is offering right now. */
    paletteActions() {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      return palette ? [...palette.querySelectorAll('button')].map((b) => b.dataset.action) : [];
    },

    /** The app's own report of the file add, as it reached the console. */
    reports() {
      return window.__logs.filter((line) => line.startsWith('Operation finished: Attach file'));
    },

    fs() {
      return {
        dirPickerCalls: window.__fs.dirPickerCalls,
        sourcePickerCalls: window.__fs.sourcePickerCalls,
        permissionChecks: window.__fs.permissionChecks,
        written: [...window.__fs.written],
      };
    },
  };
}

/** Press and release at a viewport point, reading focus in between the two halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => window.__bp.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(150);
  return during;
}

/** One real right-click, which is how a row's toolbox opens. */
async function rightClickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
}

const snapshot = () => evaluate(client, () => window.__bp.snapshot());
const focus = () => evaluate(client, () => window.__bp.active());
const fsState = () => evaluate(client, () => window.__bp.fs());
const reports = () => evaluate(client, () => window.__bp.reports());
const pointIn = (selector, index = 0) =>
  evaluateExpression(client, `window.__bp.point(${JSON.stringify(selector)}, ${index})`);

/** Poll a page-side condition rather than trusting a fixed sleep. */
async function until(fn, tries = 60) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (await fn()) return true;
    await wait(50);
  }
  return false;
}

try {
  await client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installFakeFileSystem.toString()})()`,
  });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await evaluateExpression(client,
    `(${installReadersInPage.toString()})(${JSON.stringify(ANCHOR_SECTION)}, ${JSON.stringify(END_SECTION)})`);

  const start = await snapshot();
  assert.deepEqual(start[ANCHOR_SECTION],
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property'],
    'the fixture body these adds land in holds a code row between other rows');
  assert.deepEqual(start[END_SECTION],
    ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment'],
    'the fixture ends in a section whose body ends in a plain row, which is where the fallback appends');

  // 1 — a real click puts the caret in that code row. Everything below depends on focus
  // really being there, so it is checked before it is trusted.
  await pressAt(await pointIn('.ev-code > .ev-code-text'));
  assert.equal((await focus()).classes, 'ev-text ev-code-text', 'the click landed in a code field');

  // 2 — the anchored case, taken through the whole round trip: the picker is held open,
  // nothing has landed yet, and once the asset is written the row sits immediately after
  // the focused row.
  const during = await pressAt(await pointIn('#evidence > .ev-end-add-toolbox > button[data-action="add-file"]'));
  assert.equal(during.classes, 'ev-text ev-code-text',
    'holding the + file button leaves the caret in the code row it was already in');
  assert.ok(await until(async () => (await fsState()).sourcePickerCalls === 1),
    'the folder handle came before the file picker');
  const midFlight = await fsState();
  assert.equal(midFlight.dirPickerCalls, 1, 'the evidence folder was picked once');
  assert.equal(midFlight.permissionChecks, 0,
    'a handle picked fresh in this round trip needs no permission check');
  assert.deepEqual(midFlight.written, [], 'nothing is written while the picker is open');
  assert.equal((await snapshot())[ANCHOR_SECTION].includes('ev-file'), false,
    'no file row exists while the picker is open');
  await evaluate(client, () => window.__fs.release());
  assert.ok(await until(async () => (await snapshot())[ANCHOR_SECTION].includes('ev-file')),
    'the row appeared once the picker had closed and the asset had been written');

  const anchored = (await snapshot())[ANCHOR_SECTION];
  assert.deepEqual(anchored,
    ['ev-comment', 'ev-code', 'ev-file', 'ev-property', 'ev-property', 'ev-property'],
    'the file row landed immediately after the focused code row, and nothing else moved');
  assert.deepEqual((await snapshot())[END_SECTION], start[END_SECTION],
    'the section that ends the document gained nothing');
  assert.deepEqual((await fsState()).written, [ATTACHMENT], 'the attachment was written under its name');
  assert.equal((await focus()).classes, 'ev-text ev-code-text',
    'a file row has no editable field, so the caret stays in the row the author was in');
  assert.ok(await until(async () => (await reports()).length === 1), 'the add reported itself');
  assert.match((await reports())[0], /success — File attached: checkout request\.json$/,
    'the operation finished successfully');

  // 3 — the round trip the ticket exists for: the anchored row goes away while the picker
  // is open, and the row lands at the document end instead of beside a detached element.
  const beforeDelete = await snapshot();
  await evaluateExpression(client, `window.__fs.fileName = ${JSON.stringify(SECOND_ATTACHMENT)}`);
  await pressAt(await pointIn('#evidence > .ev-end-add-toolbox > button[data-action="add-file"]'));
  assert.ok(await until(async () => (await fsState()).sourcePickerCalls === 2),
    'the file picker opened again on the remembered handle');
  const second = await fsState();
  assert.equal(second.dirPickerCalls, 1, 'the folder handle was reused, not re-picked');
  assert.ok(second.permissionChecks >= 1, 'the remembered handle was permission-checked before the picker');

  // Read the anchored row's position now, with the picker open: bringing the toolbox into
  // view above scrolled the page, and a point measured before that lands on some other row.
  const anchoredRow = await pointIn('.ev-code > .ev-code-text');
  await rightClickAt(anchoredRow);
  assert.ok(await until(() => evaluate(client, () => {
    const palette = document.querySelector('#evidence > .ev-section-palette');
    return palette !== null && palette.hasAttribute('data-palette-visible')
      && !palette.hasAttribute('data-palette-opening') && getComputedStyle(palette).opacity === '1';
  })), 'the right-click opened a row toolbox and let it finish opening');
  const actions = await evaluate(client, () => window.__bp.paletteActions());
  assert.ok(actions.includes('delete') && actions.includes('soft-wrap') && !actions.includes('open-image'),
    'the toolbox that opened belongs to the anchored code row, not to some neighbour: ' + actions.join(','));
  await pressAt(await pointIn('#evidence > .ev-section-palette button[data-action="delete"]'));
  assert.ok(await until(async () => (await snapshot())[ANCHOR_SECTION].includes('ev-code') === false),
    'the anchored row left the document while the picker was still open');
  assert.deepEqual((await snapshot())[ANCHOR_SECTION],
    ['ev-comment', 'ev-file', 'ev-property', 'ev-property', 'ev-property'],
    'its body kept everything else');
  const afterDelete = (await snapshot())[ANCHOR_SECTION];

  await evaluate(client, () => window.__fs.release());
  assert.ok(await until(async () => (await snapshot())[END_SECTION].at(-1) === 'ev-file'),
    'the file row appeared at the document end');
  const after = await snapshot();
  assert.deepEqual(after[ANCHOR_SECTION], afterDelete,
    'the row did not land beside the element that had been deleted');
  assert.deepEqual(after[END_SECTION], [...beforeDelete[END_SECTION], 'ev-file'],
    'it took the document-end fallback instead of vanishing with its anchor');
  assert.deepEqual(Object.keys(after), Object.keys(beforeDelete), 'no section appeared or vanished');
  assert.equal((await reports()).at(-1).includes('File attached: ' + SECOND_ATTACHMENT), true,
    'the fallback add reported itself as a success too');

  const row = await evaluate(client, () => {
    const last = [...document.querySelectorAll('#evidence > .ev-section')].at(-1);
    const fileRow = last.querySelector(':scope > .ev-body > .ev-file:last-child');
    const link = fileRow.querySelector(':scope > a');
    return {
      classes: fileRow.className,
      text: link.textContent,
      href: link.getAttribute('href'),
      target: link.getAttribute('target'),
      files: document.querySelectorAll('.ev-file').length,
    };
  });
  assert.ok(row.classes === 'ev-file' && row.text === SECOND_ATTACHMENT &&
    row.href === 'assets/' + encodeURIComponent(SECOND_ATTACHMENT) && row.target === '_blank',
    `the fallback row is a real authored attachment, got ${JSON.stringify(row)}`);
  assert.equal(row.files, 3, 'the document holds its two fixture attachments plus this one');

  console.log('ok — the file add resolves its destination once the write has finished, ' +
    'and an anchor deleted mid-round-trip falls back to the document end');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
