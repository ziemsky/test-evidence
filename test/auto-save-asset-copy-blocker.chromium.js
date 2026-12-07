// .scratch/auto-save/07 — in a real page, a write whose moment has come waits for a picture the app
// is still copying into the folder, and runs the moment that copy lands.
//
// The portable suite (test/auto-save-asset-copy-blocker.test.js) pins the whole shape of this
// blocker — held while a copy runs, written once the copy lets go with no new delay, one write for
// several blockers, the failed and declined copy ending the block like the successful one, and the
// folder holding the asset before the document that names it is written — on the suite's fake
// folder-capable browser, where the image pipeline is stubbed and every write lands at once.
//
// What only a real page can say is everything about that copy that belongs to a real page:
//
//   A the picture is a real PNG. This browser's own canvas encodes it, the real createImageBitmap
//     decodes it, the real canvas re-encodes it, and the folder ends up holding every byte of the
//     PNG the app handed its writer — with the real object URL decoding those bytes and displaying
//     the picture at its real size. jsdom stubs all three steps, so nothing in the portable suite
//     can say the block spans a pipeline that genuinely takes time;
//   B what the author sees across the held span — the placeholder still standing empty, no picture
//     element for a file not written yet, the Save button reading Save! with its light on, and the
//     Auto-save control untouched;
//   C the held write really landing, naming a file the folder already holds, and one writer on the
//     document's own file at a time throughout;
//   D a paste whose real decode fails: the block ends, the change standing under it is still written,
//     and the file written names no picture that never arrived.
//
// What is faked is the folder seam only: the picked directory handle, the assets directory, and
// every writer on them, in the shape the File System Access API has — the same seam
// test/auto-save-schedule.chromium.js and test/auto-save-drag-blocker.chromium.js fake, because a
// headless browser is never handed a real folder. That seam is where "a copy is still running" exists at all — the fake asset
// writer is handed over and then held open until this check releases it, which is the only way to
// have a copy in flight at a chosen moment. The paste event itself is dispatched by the check (a
// headless Chromium has no clipboard to paste from), but everything it triggers is the app's real
// pipeline. What is never faked is the click on the toolbar, the click in the field, the keystrokes,
// the image pipeline, or the schedule. Run with
// `npm run test:chromium:auto-save-asset-copy-blocker`.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// The pair the portable suite runs its hold checks on: an idle delay far longer than anything this
// check does, and a ceiling short enough to be the write that comes due. A release that armed a
// fresh idle delay instead of writing would never land inside the bound below.
const IDLE_MS = 1500;
const CEILING_MS = 300;
const NO_NEW_DELAY_MS = 400;

/**
 * The evidence folder, in the shape the File System Access API has, with the document's own writes
 * recorded and every copy into the assets folder held open from the moment its writer is handed over
 * until this check releases it. Self-contained: installed before the page's script runs.
 */
function installFakeFileSystem() {
  const state = {
    docBytes: null,
    assets: new Map(), // name -> bytes once a copy has landed, null while it runs or was only created
    writers: [], // writes to the document's own file, in order, each with the folder seen at its open
    copies: [], // asset writers, held open; each carries the release() the check calls
    overlaps: [], // pairs of document writers that overlapped, which must stay empty
    dirPickerCalls: 0,
    permissionChecks: 0, // quiet grant reads (D8: an unattended save reads, never asks)
    permissionRequests: 0, // asks the schedule must never make
    permission: 'granted',
  };
  window.__fs = state;

  const assetFileHandle = (name) => ({
    name,
    kind: 'file',
    async getFile() {
      const bytes = state.assets.get(name);
      if (bytes === undefined || bytes === null) {
        const error = new Error('getFile: no bytes for ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      return new Blob([bytes], { type: 'image/png' });
    },
    async createWritable() {
      let release = null;
      const gate = new Promise((resolve) => { release = resolve; });
      const copy = { name, bytes: null, closed: false };
      copy.release = () => release();
      state.copies.push(copy);
      state.assets.set(name, null); // created; nothing has landed
      return {
        async write(chunk) {
          copy.bytes = chunk instanceof Blob
            ? new Uint8Array(await chunk.arrayBuffer())
            : new TextEncoder().encode(String(chunk));
          copy.handed = copy.bytes.length; // what the app handed the writer, to be counted against close
        },
        async close() {
          await gate; // the copy is in flight until the check says otherwise
          state.assets.set(name, copy.bytes);
          copy.closed = true;
        },
      };
    },
  });

  const assetsDir = {
    name: 'assets',
    kind: 'directory',
    async getFileHandle(name, options) {
      if (options && options.create && !state.assets.has(name)) state.assets.set(name, null);
      if (!state.assets.has(name)) {
        const error = new Error('getFileHandle: no entry for ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      return assetFileHandle(name);
    },
    async getDirectoryHandle() {
      const error = new Error('assets holds no directory');
      error.name = 'NotFoundError';
      throw error;
    },
    async removeEntry(name) {
      if (!state.assets.has(name)) {
        const error = new Error('removeEntry: no entry for ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      state.assets.delete(name);
    },
    async *values() {
      for (const name of [...state.assets.keys()]) yield assetFileHandle(name);
    },
  };

  // The document's own file in that folder: recorded, never gated, so when a write opens is the
  // schedule's business alone. Its open and close times say whether two of them ever overlapped.
  const docFileHandle = () => ({
    name: location.href.split('/').pop(),
    kind: 'file',
    async getFile() {
      if (state.docBytes === null) {
        const error = new Error('getFile: the document has never been written');
        error.name = 'NotFoundError';
        throw error;
      }
      return new Blob([state.docBytes], { type: 'text/html' });
    },
    async createWritable() {
      const open = { atOpen: Date.now(), name: location.href.split('/').pop(), bytes: null };
      state.writers.push(open);
      // Only assets whose bytes have actually landed count as in the folder: one that merely has a
      // writer open on it, or a handle created for it, does not — which is what makes the ordering
      // claim below (the picture landed before the document naming it was written) worth making.
      open.assetsAtOpen = [...state.assets.entries()]
        .filter(([, bytes]) => bytes !== null)
        .map(([asset]) => asset);
      for (const earlier of state.writers) {
        if (earlier !== open && earlier.atClose === undefined) state.overlaps.push([earlier.name, open.name]);
      }
      return {
        async write(chunk) { open.bytes = typeof chunk === 'string' ? chunk : String(chunk); },
        async close() {
          open.atClose = Date.now();
          state.docBytes = open.bytes;
        },
      };
    },
  });

  const dirHandle = {
    name: 'evidence-folder',
    kind: 'directory',
    async queryPermission() { state.permissionChecks += 1; return state.permission; },
    async requestPermission() { state.permissionRequests += 1; return state.permission; },
    async getDirectoryHandle(name) {
      if (name !== 'assets') {
        const error = new Error('no such directory: ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      return assetsDir;
    },
    async getFileHandle() { return docFileHandle(); },
  };

  // A file:// origin is opaque, so the real IndexedDB is unavailable and a handle that cannot be
  // stored would leave the page in legacy mode. This store answers every read with the one handle,
  // which is how the page boots already in its chosen folder — no folder dialog asked for at all.
  const later = (fn) => Promise.resolve().then(fn);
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
                      later(() => { inner.result = dirHandle; if (inner.onsuccess) inner.onsuccess(); });
                      return inner;
                    },
                    put(value, key) {
                      const inner = {};
                      later(() => { if (inner.onsuccess) inner.onsuccess(); });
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

  window.showDirectoryPicker = () => { state.dirPickerCalls += 1; return Promise.resolve(dirHandle); };
  window.showOpenFilePicker = () => Promise.reject(new DOMException('no source picker in this check', 'AbortError'));
  navigator.storage.getDirectory = () => Promise.reject(new DOMException('no OPFS in this check', 'NotAllowedError'));

  // The app reports every operation through the console; the failure check reads the report back.
  const logs = [];
  const log = window.console.log.bind(window.console);
  window.console.log = (...parts) => {
    logs.push(parts.map((part) => String(part)).join(' '));
    log(...parts);
  };
  window.__logs = logs;
}

/** Page-side readers. Each runs as its own expression, so nothing else leaks into the page. */
function installReadersInPage() {
  window.__bp = {
    point(selector, index) {
      const match = [...document.querySelectorAll(selector)][index || 0];
      if (!match) return null;
      match.scrollIntoView({ block: 'center' });
      const box = match.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    },

    state() {
      const fs = window.__fs;
      const save = document.getElementById('save-btn');
      const pending = document.querySelector('#evidence .ev-screenshot-pending');
      const live = document.querySelector('#evidence .ev-screenshot:not(.ev-screenshot-pending) img.ev-img');
      return {
        writers: fs.writers.map((w) => ({
          atOpen: w.atOpen, assetsAtOpen: w.assetsAtOpen, bytes: w.bytes,
        })),
        copies: fs.copies.map((c) => ({
          name: c.name, closed: c.closed, handed: c.handed,
          landed: fs.assets.get(c.name) ? [...fs.assets.get(c.name)].slice(0, 4) : null,
          landedBytes: fs.assets.get(c.name) ? fs.assets.get(c.name).length : null,
        })),
        overlaps: [...fs.overlaps],
        dirPickerCalls: fs.dirPickerCalls,
        permissionChecks: fs.permissionChecks,
        permissionRequests: fs.permissionRequests,
        screenshotLogs: window.__logs.filter((line) => line.includes('Screenshot')),
        save: {
          label: save.textContent,
          dirty: save.classList.contains('has-unsaved-changes'),
          disabled: save.disabled,
        },
        autoSave: {
          checked: document.querySelector('#auto-save-toggle').checked,
          disabled: document.querySelector('#auto-save-toggle').disabled,
        },
        pending: pending ? pending.textContent : null,
        shots: document.querySelectorAll('#evidence .ev-screenshot:not(.ev-screenshot-pending)').length,
        liveSrc: live ? live.getAttribute('src') : null,
      };
    },

    /** The delays this check runs on, so the write that comes due is the ceiling's. */
    setDelays(idle, ceiling) {
      window.__evidence.autoSaveIdleDelay = idle;
      window.__evidence.autoSaveCeilingDelay = ceiling;
    },

    /** Decode the bytes the folder holds with this browser's own image decoder. */
    async decodeLanded(name) {
      const bytes = window.__fs.assets.get(name);
      if (!bytes) return null;
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('the bytes in the folder do not decode'));
          el.src = url;
        });
        return { width: img.naturalWidth, height: img.naturalHeight };
      } finally {
        URL.revokeObjectURL(url);
      }
    },

    /** A real PNG, encoded by this browser's own canvas — the encoder the screenshot pipeline uses. */
    async png(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#2f6f3e';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#f2c14e';
      ctx.fillRect(width / 4, height / 4, width / 2, height / 2);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      return [...new Uint8Array(await blob.arrayBuffer())];
    },

    /**
     * The clipboard item, handed to the app. A headless Chromium has no clipboard to paste from, so
     * this is the one gesture the check has to stand in for; everything the app then does with the
     * picture — decode it, re-encode it, name it, copy it into the folder, fill the placeholder — is
     * its own. The "+ screenshot" press that opens the placeholder is a real click, done here in the
     * page so the placeholder and the picture arrive together.
     */
    pastePng(bytes, filename) {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], filename, { type: 'image/png' }));
      document.body.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true, cancelable: true, clipboardData: transfer,
      }));
      return { pending: document.querySelectorAll('#evidence .ev-screenshot-pending').length };
    },
  };
}

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/** Press and release at a viewport point. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(80);
}

const state = () => evaluate(client, () => window.__bp.state());
const pointIn = (selector, index = 0) =>
  evaluateExpression(client, `window.__bp.point(${JSON.stringify(selector)}, ${index})`);

/** Poll a page-side condition rather than trusting a fixed sleep. */
async function until(fn, tries = 80) {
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
  await evaluateExpression(client, `(${installReadersInPage.toString()})()`);
  await evaluateExpression(client,
    `window.__bp.setDelays(${IDLE_MS}, ${CEILING_MS})`);

  // A real click on the real control, and the page boots already in its chosen folder.
  await pressAt(await pointIn('#auto-save-toggle'));
  const loaded = await state();
  assert.equal(loaded.autoSave.checked, true, 'a real click ticked Auto-save');
  assert.deepEqual(loaded.save, { label: 'Saved', dirty: false, disabled: false },
    'and the page loaded as a document already saved to that folder, with nothing to write');
  assert.equal(loaded.dirPickerCalls, 0, 'the folder was remembered, so nothing asked for one');
  // The fixture this page opens arrived needing a write — its markup is not byte for byte what the
  // app would serialize — so enabling the schedule wrote it once, whether on the tick's own write of
  // what was outstanding (D3) or on the ceiling that was already past. Either way it is not this
  // ticket's rule; the check only needs it as the baseline every count below is taken from.
  assert.ok(await until(async () => (await state()).writers.length >= 1),
    'the document that arrived unsaved was written once');
  assert.equal((await state()).save.label, 'Saved', 'and the page reads saved afterwards');
  const base = (await state()).writers.length;

  // 1 — a real change, written on its own: the schedule works before any copy is in sight.
  await pressAt(await pointIn('.ev-prop-value'));
  await client.send('Input.insertText', { text: ' 2' });
  assert.ok(await until(async () => (await state()).writers.length >= base + 1),
    'the change typed with real keys was written by itself');
  const first = await state();
  assert.equal(first.writers.length, base + 1, 'one writer, once, for a run of keystrokes');
  assert.equal(first.copies.length, 0, 'with no copy into the folder anywhere in the page');

  // 2 — a real picture, being copied into the folder, holds the write that is due.
  const png = await evaluate(client, () => window.__bp.png(120, 80));
  assert.deepEqual(png.slice(0, 4), [0x89, 0x50, 0x4e, 0x47],
    'this browser encoded a real PNG (the file starts with its signature)');
  await pressAt(await pointIn('#evidence > .ev-end-add-toolbox > button[data-action="add-screenshot"]'));
  assert.equal(await evaluate(client, () =>
    document.querySelectorAll('#evidence .ev-screenshot-pending').length), 1,
    'a real press of the + screenshot tool opened the placeholder a paste fills');
  await evaluateExpression(client,
    `window.__bp.pastePng(${JSON.stringify(png)}, 'capture.png')`);
  assert.ok(await until(async () => (await state()).copies.length >= 1),
    'the app opened its writer on the assets folder: a copy is in flight');

  await pressAt(await pointIn('.ev-prop-value'));
  await client.send('Input.insertText', { text: ' 3' }); // its moment comes due inside the copy
  await wait(CEILING_MS + 400); // several times the due time, far short of the idle delay
  const during = await state();
  assert.equal(during.copies[0].closed, false, 'the picture is still being copied into the folder');
  assert.equal(during.writers.length, base + 1,
    'the write that came due did not start: the app is still copying a picture in');
  assert.equal(during.copies[0].landed, null, 'no bytes of the picture have landed yet');
  assert.ok(String(during.pending).includes('paste from clipboard'),
    'the placeholder the author pressed is still standing, waiting for a picture not written yet');
  assert.equal(during.shots, first.shots, 'and no picture row has appeared for a file not on disk yet');
  assert.deepEqual(during.save, { label: 'Save!', dirty: true, disabled: false },
    'the author still sees the change standing unsaved');
  assert.deepEqual(during.autoSave, { checked: true, disabled: false },
    'and the Auto-save control is drawn ticked and enabled while it waits');

  // 3 — the copy lands: the held write runs, once, naming bytes that are really in the folder.
  const askedBefore = (await state()).permissionRequests;
  const releasedAt = Date.now();
  await evaluate(client, () => window.__fs.copies[0].release());
  assert.ok(await until(async () => (await state()).writers.length >= base + 2,
    Math.ceil(NO_NEW_DELAY_MS / 50)),
    'the held write ran the moment the copy landed');
  const after = await state();
  const since = after.writers[base + 1].atOpen - releasedAt;
  assert.ok(since <= NO_NEW_DELAY_MS,
    `and it landed ${since}ms after the copy let go — no new delay, against an idle delay of ${IDLE_MS}ms`);
  const shot = after.copies[0].name;
  assert.ok(after.writers[base + 1].assetsAtOpen.includes(shot),
    'the picture was in the folder at the instant that document was written');
  assert.ok(after.writers[base + 1].bytes.includes(`assets/${shot}`),
    'and the bytes it wrote name the pasted picture');
  assert.deepEqual(after.copies[0].landed, [0x89, 0x50, 0x4e, 0x47],
    'the file the folder holds opens as a PNG');
  assert.equal(after.copies[0].landedBytes, after.copies[0].handed,
    'and it holds every byte the app handed that writer — a whole picture, not a fragment of one');
  assert.equal(after.permissionRequests, askedBefore,
    'and the write the release ran asked the folder for nothing: it found the grant already there (D8)');
  const decoded = await evaluateExpression(client,
    `window.__bp.decodeLanded(${JSON.stringify(shot)})`);
  assert.deepEqual(decoded, { width: 120, height: 80 },
    'and this browser decodes the bytes the folder holds as the picture it encoded, at its real size');
  const shown = await state();
  assert.equal(shown.pending, null, 'the placeholder has given way to the picture it was waiting for');
  assert.equal(shown.shots, first.shots + 1, 'and the document holds one more picture row');
  assert.equal(shown.liveSrc, `assets/${shot}`, 'naming the file that just landed');

  await pressAt(await pointIn('.ev-prop-value'));
  await client.send('Input.insertText', { text: ' 4' });
  assert.ok(await until(async () => (await state()).writers.length >= base + 3),
    'the count is back to zero: the next change is written on its own delay, as always');
  assert.ok((await state()).writers[base + 2].bytes.includes(' 4'), 'and carries it');

  // 4 — a paste whose real decode fails: the block ends, and the schedule keeps working.
  const corrupt = await evaluate(client, () => [...new TextEncoder().encode('not a PNG at all')]);
  await pressAt(await pointIn('.ev-prop-value'));
  await client.send('Input.insertText', { text: ' 5' });
  await pressAt(await pointIn('#evidence > .ev-end-add-toolbox > button[data-action="add-screenshot"]'));
  await evaluateExpression(client, `window.__bp.pastePng(${JSON.stringify(corrupt)}, 'broken.png')`);
  assert.ok(await until(async () => (await state()).screenshotLogs
    .some((line) => line.includes('Screenshot failed'))),
    'the picture this browser could not decode reported itself');
  const failed = await state();
  assert.equal(failed.copies.length, after.copies.length,
    'no second copy was ever opened: the picture this browser could not decode never reached the folder');
  assert.ok(await until(async () => (await state()).writers.length >= base + 4),
    'the change standing under it was still written: a failed copy ends the block as a success does');
  const settled = await state();
  const names = [...settled.writers[base + 3].bytes.matchAll(/assets\/([^"'()\s]+)/g)].map((m) => m[1]);
  assert.ok(!names.includes('broken.png'),
    'and the file written names no picture that never landed');
  assert.ok(settled.writers[base + 3].bytes.includes(' 5'), 'while it does carry that change');
  assert.deepEqual(settled.save, { label: 'Saved', dirty: false, disabled: false },
    'and the document reads saved: no phantom copy was left holding every later write');

  // 5 — the schedule's own discipline held across all of it, and the folder was never asked for.
  const end = await state();
  assert.deepEqual(end.overlaps, [], 'and no two writers on the document’s own file ever overlapped');
  assert.equal(end.dirPickerCalls, 0,
    `and not one folder dialog was asked for across ${end.writers.length} writes and the one copy that reached the folder`);
  assert.ok(end.permissionChecks > 0, 'the grant was read quietly, every time a write was due');
  assert.equal(end.permissionRequests, 0, 'and the folder was never once asked for permission (D8)');

  // Close the session the way the brief demands: a real click off, then the page's own close.
  await pressAt(await pointIn('#auto-save-toggle'));
  assert.equal((await state()).autoSave.checked, false, 'a real click unticked it');

  console.log('ok — a write whose moment has come waits for a picture being copied into the folder, '
    + 'runs the moment that copy lands, and names only bytes the folder already holds');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
