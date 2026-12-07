// .scratch/auto-save/04c — the schedule in a real page.
//
// The portable suite (test/auto-save-schedule.test.js) pins the whole shape of the schedule — that
// the due time is the earlier of the idle delay since the last authored change and the ceiling since
// the document went dirty, which changes arm it and which live marks do not, that an author's own
// Save satisfies it, and that a due write never opens a second writer — with the two delays set to
// each check's own short pair. What only a real page can say is everything about that write that
// belongs to a real page:
//
//   A the real page runs on the feature's real numbers, an idle delay of 15 seconds and a ceiling of
//     60, and offers them to be shortened — which is what makes the rest of this check runnable;
//   B a change made with a real pointer click and real keys writes the document's own file in the
//     chosen folder by itself, with nothing pressed at all: not before the page's idle delay, once
//     for the whole run of keystrokes, and with what was typed in the bytes;
//   C what the author would have seen while it ran — the Save button reading Saving… and refusing a
//     second press at the instant the writer was open, the Auto-save control ticked, enabled and
//     drawn at that instant and afterwards, and the Save button reading Saved with its
//     unsaved-changes light off once the write had closed;
//   D the toolbar the write happened in is the toolbar that was standing before it — the marker
//     stamped on the live header survives the write, so the write re-rendered nothing — and the
//     control is drawn in the same pixels, in the same action group, with the same words on it;
//   E the folder still holds one file and the session has opened one folder dialog in total: a timer
//     asks for nothing, and after four idle delays of quiet the file has not been touched again;
//   F unticking with a real click stops the schedule in a real page as well: the next real change is
//     left unsaved, exactly as it was before Auto-save existed, until the author presses Save — which
//     still writes in place, and still asks for no folder.
//
// Timing here is real, and its bounds are several times wider than real timer and write jitter in
// both directions, so a loaded machine never turns it red. What is *not* slept on is the feature:
// fifteen seconds is asserted by value in block A, never by waiting for it.
//
// No native dialog is opened anywhere in this file: the page is handed a folder stand-in before it
// boots (see FOLDER_STAND_IN), so the app asks a folder-capable browser and the check reads the ask
// and the bytes, exactly as the Auto-save control's own browser check does. The same stand-in answers
// the one alert an author sees before their first folder — no harness can answer a native alert, and
// an unanswered one wedges the renderer inside the click — and keeps its text, so the check can say
// the tick owed the author exactly the explanation a first press of Save owes, and a scheduled write
// owes nothing. The stand-in also records
// the instant each writer opened and closed and what the page looked like at those instants, which is
// how C is observable at all: a real file system would say the same thing about the bytes and give no
// way to look at the page while a write is half-done.
//
// Run with `npm run test:chromium:auto-save-schedule`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

// The idle delay this page is told to use, and the bounds around when its write may land. The delay
// is short so the check runs in seconds; the bounds are many times wider than real jitter in either
// direction. A timer never fires early, so the lower bound only has to absorb the page's own
// bookkeeping between the last keystroke and the arming of the timer.
const IDLE_DELAY = 1200;
const EARLIEST_WRITE = 600;
const LATEST_WRITE = 12000;

// Geometry is compared with a sub-pixel tolerance; every value it is compared against is a live page
// box, never a pixel count this file guessed at.
const PIXEL_TOLERANCE = 0.5;

// The folder-picker stand-in, installed before the app boots — the arrangement the Auto-save
// control's browser check uses, with the write timeline recorded on top.
const FOLDER_STAND_IN = `(() => {
  const written = new Map();
  const asks = [];
  const writes = [];
  const reading = () => {
    const save = document.getElementById('save-btn');
    const control = document.getElementById('auto-save-toggle');
    return {
      save: save ? [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled] : null,
      control: control
        ? {
          checked: control.checked,
          disabled: control.disabled,
          drawn: getComputedStyle(control).display !== 'none'
            && getComputedStyle(control).visibility !== 'hidden',
        }
        : null,
    };
  };
  const fileHandle = (name) => ({
    name: name,
    kind: 'file',
    async createWritable() {
      const entry = { name: name, openedAt: Date.now(), page: reading(), text: '', closedAt: null };
      writes.push(entry);
      let text = '';
      return {
        async write(chunk) { text += String(chunk); written.set(name, text); entry.text = text; },
        async close() {
          written.set(name, text);
          entry.text = text;
          entry.closedAt = Date.now();
          // The reading is taken a task after the writer closed, which is the first moment the app
          // has finished with the save it opened: the save path marks the revision saved and updates
          // the button in the continuation of this very call.
          setTimeout(() => { entry.pageAfter = reading(); }, 0);
        },
      };
    },
  });
  const folderHandle = {
    name: 'chosen-by-the-author',
    kind: 'directory',
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(name) { return fileHandle(name); },
    async getDirectoryHandle(name) {
      return { name: name, kind: 'directory', async getFileHandle(n) { return fileHandle(n); } };
    },
  };
  const alerts = [];
  // The harness cannot answer a native alert, and a synchronous alert() inside a click handler would
  // wedge the renderer and the check with it. So the page answers its own alert — the way the
  // Auto-save control's check answers the app's delete confirm — and keeps what it was shown: the
  // tick over a changed document owes the author the same explanatory alert the first Save shows
  // (spec D3), and a scheduled write owes the author nothing at all (D8).
  window.alert = (message) => { alerts.push(String(message)); };
  window.__folder = { asks: asks, written: written, writes: writes, alerts: alerts };
  window.showDirectoryPicker = (options) => {
    asks.push({
      options: options,
      fromAGesture: Boolean(navigator.userActivation && navigator.userActivation.isActive),
    });
    return Promise.resolve(folderHandle);
  };
  const store = new Map();
  let created = false;
  // window.indexedDB is a getter on Window, so assigning to it does nothing at all: the app would
  // quietly use the browser's real store, which cannot clone a stand-in handle. Shadow the property.
  Object.defineProperty(window, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        const request = {};
        Promise.resolve().then(() => {
          request.result = {
            createObjectStore() { return {}; },
            close() {},
            transaction() {
              return {
                objectStore() {
                  return {
                    get(key) {
                      const r = {};
                      Promise.resolve().then(() => { r.result = store.get(key); r.onsuccess(); });
                      return r;
                    },
                    put(value, key) {
                      const r = {};
                      Promise.resolve().then(() => { store.set(key, value); r.onsuccess(); });
                      return r;
                    },
                  };
                },
              };
            },
          };
          if (!created) { created = true; request.onupgradeneeded(); }
          request.onsuccess();
        });
        return request;
      },
    },
  });
  window.__folder.store = store;
})()`;

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/**
 * A character, as an author types it: real key events through CDP, never a synthetic KeyboardEvent
 * made in the page. The app's editing and its own unsaved-changes rule see exactly what they see for
 * a real author, so a change that only looks authored in jsdom shows up here as a file that never
 * changes on its own.
 */
async function typeText(text) {
  for (const char of text) {
    const code = `Key${char.toUpperCase()}`;
    const keyCode = char.toUpperCase().charCodeAt(0);
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: char, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode,
      text: char,
    });
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: char, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode,
    });
    await wait(60);
  }
}

/**
 * Put the caret at the end of the line the author is in, with a real End key: an author adding to a
 * field they have already typed in goes to the end of it, and a check that says what the field holds
 * afterwards has to start from the same place.
 */
async function pressEnd() {
  const base = { key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35 };
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown' });
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  await wait(60);
}

/** A real pointer click at the centre of a viewport box, the way the author clicks a control. */
async function clickAt(box) {
  const x = Math.round((box.left + box.right) / 2);
  const y = Math.round((box.top + box.bottom) / 2);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await wait(120);
}

/** Page-side readers, installed once the app is up. Each closes over nothing from this module. */
async function installReaders() {
  await page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    // A box to click, asked for by selector from the calling check.
    window.__box = (selector) => box(document.querySelector(selector));
    window.__autoSave = () => {
      const controls = [...document.querySelectorAll('#auto-save-toggle')];
      const control = controls[0] || null;
      return {
        count: controls.length,
        checked: control ? control.checked : null,
        disabled: control ? control.disabled : null,
        title: control ? control.title : null,
        box: control ? box(control) : null,
        drawn: Boolean(control && getComputedStyle(control).display !== 'none'
          && getComputedStyle(control).visibility !== 'hidden'),
        inActionsGroup: Boolean(control && control.parentElement
          && control.parentElement.classList.contains('toolbar-actions')),
      };
    };
    window.__saveState = () => {
      const button = document.getElementById('save-btn');
      return [button.textContent, button.classList.contains('has-unsaved-changes'), button.disabled];
    };
    // Was the toolbar destroyed and rebuilt? The only honest way to ask, and the way the control's
    // own browser check asks it: a marker stamped on the live header lasts exactly as long as the
    // header the author was looking at does.
    window.__markToolbar = () => {
      document.getElementById('toolbar').dataset.probe = 'standing-before-the-write';
      return true;
    };
    window.__toolbarProbe = () => {
      const header = document.getElementById('toolbar');
      return header && header.dataset.probe ? header.dataset.probe : null;
    };
    // The page's own two numbers, its document's file name, and the write timeline.
    window.__schedule = () => ({
      idle: window.__evidence.autoSaveIdleDelay,
      ceiling: window.__evidence.autoSaveCeilingDelay,
      file: location.pathname.split('/').pop(),
    });
    window.__writes = () => ({
      count: window.__folder.writes.length,
      names: [...window.__folder.written.keys()],
      bytes: window.__folder.written.get(location.pathname.split('/').pop()) || '',
      asks: window.__folder.asks.length,
    });
    // The field this check types into: the value half of the property row the author added.
    window.__fieldText = () => document.querySelector('#evidence .ev-prop-value').textContent;
  });
}

async function main() {
  try {
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: FOLDER_STAND_IN });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await wait(400);
    await installReaders();

    // ---- A: the real page runs on the feature's numbers --------------------------------------
    const schedule = await page.evaluate(() => window.__schedule());
    assert.equal(schedule.idle, 15000,
      'the page a real author gets writes 15 seconds after the author stops, which is the promise '
      + 'the whole feature is named for');
    assert.equal(schedule.ceiling, 60000, 'and its ceiling is 60 seconds after the document went dirty');

    // Everything past this point waits on a delay this check set on the page itself, so the check
    // runs in seconds rather than minutes.
    await page.evaluate(() => {
      window.__evidence.autoSaveIdleDelay = 1200;
      window.__evidence.autoSaveCeilingDelay = 60000;
    });
    assert.equal((await page.evaluate(() => window.__schedule())).idle, IDLE_DELAY,
      `the page is now told to wait ${IDLE_DELAY}ms of quiet, which is what the bounds below are set against`);

    // ---- B: one real change, and the app writes it with no hand on the keyboard ---------------
    const unloaded = await page.evaluate(() => window.__autoSave());
    assert.equal(unloaded.checked, false, 'the page loads with Auto-save off');
    assert.ok(unloaded.drawn && unloaded.box.width > 0 && unloaded.box.height > 0,
      'and the control is drawn, with a box of its own to click');

    // The author adds a row through the end-of-document toolbox, then ticks Auto-save: the tick is
    // the moment the folder is chosen, and it writes that row once (ticket 03). Everything asserted
    // from here on is a write that nobody asked for.
    await clickAt(await page.evaluate(() => window.__box('#evidence > [data-add-toolbox] button[data-action="add-property"]')));
    await wait(300);
    assert.ok(await page.evaluate(() => Boolean(document.querySelector('#evidence .ev-prop-value'))),
      'the page has a property row to type into');
    assert.equal((await page.evaluate(() => window.__writes())).count, 0,
      'with Auto-save off, that change wrote nothing');

    await clickAt(unloaded.box); // the author's one real click on the control
    await wait(400);
    const ticked = await page.evaluate(() => window.__autoSave());
    assert.equal(ticked.checked, true, 'a real click ticks it');
    const afterTick = await page.evaluate(() => window.__writes());
    assert.deepEqual([afterTick.count, afterTick.names, afterTick.asks],
      [1, [schedule.file], 1],
      'and the tick wrote the document’s own file once, through the one folder dialog the author’s '
      + 'click was');
    assert.deepEqual(await page.evaluate(() => window.__folder.alerts),
      ['In the next step, select the folder containing this HTML file.'],
      'and the tick over a document the author had changed showed, before asking for the folder, the '
      + 'one explanatory alert a first press of Save shows (D3) — answered by the page, because no '
      + 'harness can answer a native alert');
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Saved', false, false],
      'the document counts as saved before the change this check is about');

    // Now the change: a real click into the new field, then real keys. Nothing else is touched for
    // the rest of the block — no button, no shortcut, no reload.
    await page.evaluate(() => window.__markToolbar());
    const before = await page.evaluate(() => window.__autoSave());
    await clickAt(await page.evaluate(() => window.__box('#evidence .ev-prop-value')));
    await typeText('qvex');
    assert.match(await page.evaluate(() => window.__fieldText()), /qvex$/,
      'the page holds what the real keys typed');
    const lastKeyAt = Date.now();
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Save!', true, false],
      'and the Save button says the change is unsaved');

    await wait(EARLIEST_WRITE);
    assert.equal((await page.evaluate(() => window.__writes())).count, 1,
      `nothing new has been written ${EARLIEST_WRITE}ms after the last keystroke: the author stopped `
      + 'a moment ago and the app keeps its hands off the file until the idle delay has run out');

    let written = null;
    for (let attempt = 0; attempt < 60 && written === null; attempt++) {
      await wait(100);
      const seen = await page.evaluate(() => window.__writes());
      if (seen.count > 1) written = seen;
    }
    assert.ok(written, 'the document in the chosen folder changed with no gesture taken at all');

    // Give the app the moment it needs to finish the save it just closed its writer on, so the
    // reading taken after that close is the one the author saw once the write was over.
    await wait(200);
    const write = await page.evaluate(() => window.__folder.writes[1]);
    assert.equal(write.name, schedule.file,
      `and it is the document’s own file — ${schedule.file} — not a copy under another name`);
    const landed = write.closedAt - lastKeyAt;
    assert.ok(landed >= EARLIEST_WRITE,
      `the write closed ${landed}ms after the last keystroke: it waited out the page’s ${IDLE_DELAY}ms `
      + 'idle delay rather than writing per keystroke');
    assert.ok(landed <= LATEST_WRITE,
      `and it closed ${landed}ms after — well inside a bound many times the ${IDLE_DELAY}ms delay, so `
      + 'an author who stops typing is not left waiting on a schedule that never fires');
    assert.match(write.text, /qvex/, 'the bytes carry what was typed');
    // The document part of the file, read as markup. A saved evidence file carries this app's one
    // inline <script> and <style>, whose source names every live mark by attribute, so searching the
    // raw bytes for a mark would find the program rather than what the write put in the document —
    // the same reading the portable suite makes of the bytes it records.
    const saved = await page.evaluate(() => {
      const doc = new DOMParser().parseFromString(
        window.__folder.written.get(location.pathname.split('/').pop()), 'text/html');
      doc.querySelectorAll('script, style').forEach((node) => node.remove());
      return doc.documentElement.outerHTML;
    });
    assert.match(saved, /qvex/, 'and the document part of the file carries what was typed');
    assert.ok(!saved.includes('data-chrome'), 'no toolbox markup in it');
    assert.ok(!saved.includes('data-palette-active'), 'no palette ownership mark');
    assert.ok(!saved.includes('data-key-w'), 'no property-key measurement');
    assert.ok(!saved.includes('--ev-gutter-width'), 'no evidence-column measurement');
    assert.equal(await page.evaluate(() => window.__toolbarProbe()), 'standing-before-the-write',
      'the toolbar this write happened in is the one that was standing before it: a write rebuilds nothing');

    // ---- C: what the author would have seen while it ran --------------------------------------
    assert.deepEqual(write.page.save, ['Saving...', true, true],
      'at the instant the writer was open the Save button read Saving… and refused a second press, '
      + 'exactly as it does for a save the author asked for');
    assert.deepEqual(write.page.control, { checked: true, disabled: false, drawn: true },
      'while the Auto-save control said nothing at all: ticked, available and drawn throughout');
    assert.deepEqual(write.pageAfter.save, ['Saved', false, false],
      'and once the write had closed the Save button read saved, with the unsaved-changes light off');

    const after = await page.evaluate(() => window.__autoSave());
    assert.equal(after.count, 1, 'still exactly one Auto-save control');
    assert.equal(after.checked, true, 'still ticked');
    assert.equal(after.disabled, false, 'still available');
    assert.equal(after.title, AUTO_SAVE_SENTENCE, 'still explaining itself in the same words');
    assert.ok(after.inActionsGroup, 'still in the toolbar’s action group');
    assert.ok(Math.abs(after.box.left - before.box.left) <= PIXEL_TOLERANCE
      && Math.abs(after.box.top - before.box.top) <= PIXEL_TOLERANCE
      && Math.abs(after.box.width - before.box.width) <= PIXEL_TOLERANCE
      && Math.abs(after.box.height - before.box.height) <= PIXEL_TOLERANCE,
      'and drawn in the same pixels it was drawn in before the change: the write moved nothing '
      + `(${JSON.stringify([before.box, after.box])})`);

    // ---- E: one write for one change, and no folder dialog for a timer ------------------------
    await wait(IDLE_DELAY * 2); // two idle delays of quiet, in the real page
    const settled = await page.evaluate(() => window.__writes());
    assert.equal(settled.count, 2,
      'two idle delays of nothing happening and the file was not touched again: Auto-save is not a heartbeat');
    assert.deepEqual(settled.names, [schedule.file], 'the folder still holds only the document');
    assert.equal(settled.asks, 1,
      'and the session has opened one folder dialog in total — the author’s click: a timer never asks');
    assert.equal((await page.evaluate(() => window.__folder.alerts)).length, 1,
      'and the write the schedule ran on its own asked the author nothing at all: the only thing the '
      + 'page was shown stands where the author’s own click left it (D8)');

    // ---- F: unticking stops it, in a real page -------------------------------------------------
    await clickAt(after.box); // untick, with the same real pointer the author used to tick it
    assert.equal((await page.evaluate(() => window.__autoSave())).checked, false, 'a real click unticks it');
    await clickAt(await page.evaluate(() => window.__box('#evidence .ev-prop-value')));
    await pressEnd();
    await typeText('qz');
    assert.match(await page.evaluate(() => window.__fieldText()), /qvexqz$/, 'the page took the change');
    await wait(IDLE_DELAY * 2);
    assert.equal((await page.evaluate(() => window.__writes())).count, 2,
      'and two idle delays past it nothing was written: unticking stopped the schedule');
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Save!', true, false],
      'the change stands unsaved, exactly as it did before Auto-save existed');

    await page.evaluate(() => document.getElementById('save-btn').click());
    await wait(600);
    const byHand = await page.evaluate(() => window.__writes());
    assert.equal(byHand.count, 3, 'and the author’s own press of Save writes it');
    assert.match(byHand.bytes, /qvexqz/, 'with the change in it');
    assert.equal(byHand.asks, 1, 'and that press asked for no folder either: the session kept the one it was given');

    console.log('auto-save schedule: a real change writes itself into the chosen folder, once, and stops when unticked');
  } finally {
    // Drops this check's tab and its throwaway browser context; the browser itself stays up.
    await page.close();
  }
}

await main();
