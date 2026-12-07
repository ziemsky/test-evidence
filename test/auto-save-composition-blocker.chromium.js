// .scratch/auto-save/08 — in a real page, a write whose moment has come waits for a word the
// author is still composing, and runs the instant that word is committed.
//
// The portable suite (test/auto-save-composition-blocker.test.js) pins the whole shape of this
// blocker on the fake folder-capable browser, where a composition is an ordinary event dispatched
// on the field under test: held while the word is open, written the moment it ends with no new
// delay, one write for the run of blockers, the abandoned word and the left-behind field ending the
// block like a committed one, plain typing untouched.
//
// What only a real page can say is that the boundary this waits for is the one a real input method
// draws. Here the composition is not simulated with a DOM event at all: it is put into the focused
// field by this browser's own input-method seam — `Input.imeSetComposition` writes the underlined
// fragment into the page and opens a composition, and `Input.insertText` commits the word and closes
// it. Every composition event the app's document-level listener hears arrives from Chromium, in the
// order a real IME sends it, in a real contenteditable in a real toolbar, with real layout behind
// it. So this check pins:
//
//   A the fragment is really sitting in the live page mid-composition — and the bytes the app would
//     write right then carry it, which is the whole reason this blocker exists (D5, and the spec's
//     note that it is the only blocker protecting content rather than attention);
//   B the write that comes due inside the composition does not start, while the Save button keeps
//     telling the truth (Save!, light on) and the Auto-save control stays ticked and enabled;
//   C the commit releasing exactly one write, arriving with no new delay against a far longer idle
//     delay, with the committed word in the bytes and no trace of the fragment the author passed
//     through on the way to it;
//   D a composition left behind by walking out of the field ending the block too — a real click in
//     another field, with the real composition boundary Chromium fires for it, and the write that
//     was held landing on the document as the page now stands;
//   E typing with no composition at all still written on its own delay afterwards, so the count is
//     back to zero and no phantom composition is holding every later write;
//   F through all of it, no folder dialog asked for, the grant read quietly and never requested, and
//     never two writers open on the document's own file at once.
//
// What is faked is the folder seam only — the picked directory handle and every writer on it, in the
// shape the File System Access API has, the same seam test/auto-save-schedule.chromium.js,
// test/auto-save-drag-blocker.chromium.js and test/auto-save-asset-copy-blocker.chromium.js fake,
// because a headless browser is never handed a real folder. What is never faked is the click on the
// toolbar, the click in the field, the composition boundary, or the schedule. Run with
// `npm run test:chromium:auto-save-composition-blocker`.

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
const NO_NEW_DELAY_MS = 600;

const UNCOMMITTED = 'nihon'; // the keystrokes an IME is still chewing on
const COMMITTED = '日本'; // the word they spell

/**
 * The evidence folder, in the shape the File System Access API has, with every write to the
 * document's own file recorded — when it opened, when it closed, what it wrote, and whether any two
 * of them overlapped. Self-contained: installed before the page's script runs.
 */
function installFakeFileSystem() {
  const state = {
    docBytes: null,
    writers: [],
    overlaps: [],
    dirPickerCalls: 0,
    permissionChecks: 0, // quiet grant reads (D8: an unattended save reads, never asks)
    permissionRequests: 0, // asks the schedule must never make
    permission: 'granted',
  };
  window.__fs = state;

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

  // The assets folder exists in this seam only so the app's write half can open it — no copy is
  // driven in this check. It starts empty and holds what the page writes to it.
  const assets = new Map();
  const assetFileHandle = (name) => ({
    name,
    kind: 'file',
    async getFile() {
      const error = new Error('getFile: no bytes for ' + name);
      error.name = 'NotFoundError';
      throw error;
    },
    async createWritable() {
      return {
        async write(chunk) { assets.set(name, String(chunk)); },
        async close() {},
      };
    },
  });
  const assetsDir = {
    name: 'assets',
    kind: 'directory',
    async getFileHandle(name, options) {
      if (!(options && options.create) && !assets.has(name)) {
        const error = new Error('getFileHandle: no entry for ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      if (!assets.has(name)) assets.set(name, null);
      return assetFileHandle(name);
    },
    async getDirectoryHandle() {
      const error = new Error('assets holds no directory');
      error.name = 'NotFoundError';
      throw error;
    },
    async removeEntry(name) {
      if (!assets.has(name)) {
        const error = new Error('removeEntry: no entry for ' + name);
        error.name = 'NotFoundError';
        throw error;
      }
      assets.delete(name);
    },
    async *values() {
      for (const name of [...assets.keys()]) yield assetFileHandle(name);
    },
  };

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

    /**
     * Record the real composition boundaries this page is asked to cross, so the check can say the
     * block was opened and closed by genuine events rather than by anything the check dispatched.
     * A listener of the check's own: the app's flag is internal and stays internal.
     */
    recordCompositions() {
      window.__compositions = [];
      ['compositionstart', 'compositionupdate', 'compositionend'].forEach((type) => {
        document.addEventListener(type, (event) => {
          window.__compositions.push({
            type,
            data: event.data,
            field: event.target.className,
            at: Date.now(),
          });
        });
      });
    },

    state() {
      const fs = window.__fs;
      const save = document.getElementById('save-btn');
      const control = document.querySelector('#auto-save-toggle');
      const field = document.querySelector('.ev-prop-value');
      return {
        writers: fs.writers.map((w) => ({ atOpen: w.atOpen, atClose: w.atClose, bytes: w.bytes })),
        overlaps: [...fs.overlaps],
        dirPickerCalls: fs.dirPickerCalls,
        permissionChecks: fs.permissionChecks,
        permissionRequests: fs.permissionRequests,
        compositions: [...window.__compositions],
        save: {
          label: save.textContent,
          dirty: save.classList.contains('has-unsaved-changes'),
          disabled: save.disabled,
        },
        autoSave: { checked: control.checked, disabled: control.disabled },
        field: field ? field.textContent : null,
        focused: document.activeElement ? document.activeElement.className : null,
      };
    },

    /** What the app would write if it wrote right now, chrome stripped as every write strips it. */
    bytesNow() {
      return window.__evidence.serialize();
    },

    /** The delays this check runs on, so the write that comes due is the ceiling's. */
    setDelays(idle, ceiling) {
      window.__evidence.autoSaveIdleDelay = idle;
      window.__evidence.autoSaveCeilingDelay = ceiling;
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

/** Open a composition in the focused field, as an input method does. */
const compose = (text) => client.send('Input.imeSetComposition', {
  text, selectionStart: text.length, selectionEnd: text.length,
});
/** Commit the word, as an input method does. */
const commit = (text) => client.send('Input.insertText', { text });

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
  await evaluateExpression(client, 'window.__bp.recordCompositions()');
  await evaluateExpression(client, `window.__bp.setDelays(${IDLE_MS}, ${CEILING_MS})`);

  // A real click on the real control, in the real toolbar.
  await pressAt(await pointIn('#auto-save-toggle'));
  const loaded = await state();
  assert.equal(loaded.autoSave.checked, true, 'a real click ticked Auto-save');
  assert.deepEqual(loaded.autoSave, { checked: true, disabled: false },
    'and the control sits in the rendered toolbar ticked and enabled');
  // The fixture arrived needing a write, so enabling the schedule wrote it once. Either route is
  // ticket 04's business; here it is only the baseline every count below is taken from.
  assert.ok(await until(async () => (await state()).writers.length >= 1),
    'the document that arrived unsaved was written once');
  const base = (await state()).writers.length;

  // 1 — a real input method opens a real composition in a real field.
  await pressAt(await pointIn('.ev-prop-value'));
  assert.ok(String((await state()).focused).includes('ev-prop-value'),
    'the author clicked into the field, so it has the caret');
  await compose(UNCOMMITTED);
  assert.ok(await until(async () => (await state()).compositions.some((c) => c.type === 'compositionstart')),
    'this browser opened a composition: the app heard a real compositionstart');
  const mid = await state();
  assert.ok(String(mid.field).includes(UNCOMMITTED),
    'the underlined fragment is sitting in the live page — it is not the author\'s word yet');
  assert.deepEqual(mid.save, { label: 'Save!', dirty: true, disabled: false },
    'the half-typed word counts as a change, and the Save button says it is unwritten');

  // 2 — the ceiling comes due with the word still uncommitted: nothing is written.
  const bytesMidComposition = await evaluate(client, () => window.__bp.bytesNow());
  assert.ok(bytesMidComposition.includes(UNCOMMITTED),
    'and the bytes the app would write right this moment really do carry that fragment — this is '
    + 'the content the blocker exists to keep out of a file with no undo behind it');
  await wait(CEILING_MS + 500); // several times the due time, far short of the idle delay
  const held = await state();
  assert.equal(held.writers.length, base,
    'the write that came due did not start: the word is still being composed');
  assert.equal(held.compositions.some((c) => c.type === 'compositionend'), false,
    'and no composition has ended in this page — nothing has been committed at all');
  assert.deepEqual(held.save, { label: 'Save!', dirty: true, disabled: false },
    'the author still sees the change standing unsaved');
  assert.deepEqual(held.autoSave, { checked: true, disabled: false },
    'and the Auto-save control is drawn ticked and enabled while it waits');

  // 3 — the word is committed: the held write runs, once, and only the word is in the bytes.
  const askedBefore = (await state()).permissionRequests;
  const committedAt = Date.now();
  await commit(COMMITTED);
  assert.ok(await until(async () => (await state()).compositions.some((c) => c.type === 'compositionend'),
    20),
    'this browser closed the composition: the app heard a real compositionend');
  assert.ok(await until(async () => (await state()).writers.length >= base + 1,
    Math.ceil(NO_NEW_DELAY_MS / 50)),
    'the held write ran the moment the word was committed');
  const after = await state();
  const since = after.writers[base].atOpen - committedAt;
  assert.ok(since <= NO_NEW_DELAY_MS,
    `and it landed ${since}ms after the commit — no new delay, against an idle delay of ${IDLE_MS}ms`);
  assert.equal(after.writers.length, base + 1, 'one write for the whole composition, not one per keystroke');
  assert.ok(after.writers[base].bytes.includes(COMMITTED),
    'the bytes carry the committed word');
  assert.ok(!after.writers[base].bytes.includes(UNCOMMITTED),
    'and no trace of the fragment the author passed through on the way to it');
  assert.deepEqual(after.save, { label: 'Saved', dirty: false, disabled: false },
    'and the Save button reads exactly what it reads after a press of Save');
  assert.equal(after.permissionRequests, askedBefore,
    'and the write the commit ran asked the folder for nothing: it found the grant already there (D8)');

  // 4 — a composition left behind by walking out of the field ends the block too.
  await compose('kankou');
  assert.ok(await until(async () => (await state()).compositions
    .filter((c) => c.type === 'compositionstart').length >= 2),
    'a second composition is open');
  await wait(CEILING_MS + 500);
  const heldAgain = await state();
  assert.equal(heldAgain.writers.length, base + 1, 'and once more the due write is held');
  assert.equal((await state()).compositions.filter((c) => c.type === 'compositionend').length, 1,
    'and it has not ended: of the two compositions this page opened, only the first has closed');
  await pressAt(await pointIn('.ev-prop-key')); // the author simply clicks away
  assert.ok(await until(async () => (await state()).writers.length >= base + 2,
    Math.ceil(NO_NEW_DELAY_MS / 50)),
    'leaving the field mid-word ended the block and the held write ran');
  const left = await state();
  assert.equal(left.compositions.filter((c) => c.type === 'compositionend').length, 2,
    'and leaving closed the second composition too - the word was abandoned at the field, as a real '
    + 'input method does');
  assert.equal(left.writers.length, base + 2, 'exactly one write for it, and no more');
  assert.equal(left.writers[base + 1].bytes, await evaluate(client, () => window.__bp.bytesNow()),
    'and the bytes are the document as the page stands: the block was released, not relitigated');

  // 5 — plain typing with no composition is untouched by any of this.
  await pressAt(await pointIn('.ev-prop-value'));
  await commit(' 2');
  const typedAt = Date.now();
  const typedOnTime = await until(async () => (await state()).writers.length >= base + 3,
    Math.ceil((CEILING_MS + NO_NEW_DELAY_MS) / 50));
  assert.ok(typedOnTime,
    `a change typed with no composition is written within ${CEILING_MS + NO_NEW_DELAY_MS}ms of the keys — `
    + 'the ceiling as it stood when they were typed, plus room to land');
  const typed = await state();
  const typedSince = typed.writers[base + 2].atOpen - typedAt;
  assert.ok(typedSince >= CEILING_MS,
    `and it waited ${typedSince}ms — past the ${CEILING_MS}ms ceiling as it stood when the keys were `
    + 'typed, so nothing was smuggled in early');
  assert.ok(typed.writers[base + 2].bytes.includes(' 2'), 'and carries it');
  assert.equal(typed.compositions.filter((c) => c.type === 'compositionstart').length, 2,
    'the only compositions this page ever saw are the two this check opened');

  // 6 — the schedule's own discipline held across all of it, and the folder was never asked for.
  const end = await state();
  assert.deepEqual(end.overlaps, [], 'and no two writers on the document’s own file ever overlapped');
  assert.equal(end.dirPickerCalls, 0,
    `and not one folder dialog was asked for across ${end.writers.length} writes`);
  assert.ok(end.permissionChecks > 0, 'the grant was read quietly, every time a write was due');
  assert.equal(end.permissionRequests, 0, 'and the folder was never once asked for permission (D8)');

  // Close the session the way the brief demands: a real click off, then the page's own close.
  await pressAt(await pointIn('#auto-save-toggle'));
  assert.equal((await state()).autoSave.checked, false, 'a real click unticked it');

  console.log('ok — a write whose moment has come waits for a word the author is still composing, '
    + 'runs the moment that word is committed or left behind, and files only the committed word');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
