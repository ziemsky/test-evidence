import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

// .scratch/auto-save/15 — what only a rendered page can say about the Auto-save control (spec Seam 4).
//
// The portable suite owns everything that is attributes, state, bytes and schedule: the control's
// place in the toolbar's markup, its name and tooltips, the choice that outlives a chrome refresh,
// the idle delay, the ceiling, the three blockers, the failure policy and every log name. What is
// fiction under jsdom is the page itself — `offsetTop` and `getBoundingClientRect()` report nothing
// there — so this check exists for the six claims that are only true of a rendered toolbar:
//
//   A the control is really in the rendered toolbar at a real width: one drawn box, on the Save
//     button's line, after it along that line and before the refusal strip — and still on that same
//     line, and still after the Save button, at a phone width and at a width narrower than the
//     toolbar's own column, where the action group is allowed to wrap. It never takes a line of its
//     own.
//   B a real pointer click on it is a real author gesture that reaches the folder request: the
//     stand-in installed before boot records the ask, and the browser was holding the click when the
//     app asked. A timer cannot do this, and no portable check can observe it.
//   C after that request is refused the way an author refuses it, the control in the real toolbar is
//     unticked, unavailable and says the reason in its tooltip — greyed where it stood, in the same
//     box, with the Save button beside it still enabled.
//   D a real add and a real delete, taken under the author's hand, leave the control present once,
//     ticked, enabled and clickable — clickable in the strongest sense that the next real click
//     unticks it and the one after that ticks it and writes.
//   E the failure sentence (ticket 11) appears in the real toolbar at a desktop width and at a narrow
//     one without moving, resizing or overlapping the Save button or the control, without pushing the
//     print button off the toolbar, and it clears itself with nobody touching it while the same run of
//     failed writes goes on behind it.
//   F the control is absent from a real print rendering, and everything it shares the toolbar with —
//     the Save button included, since 0056 put the whole toolbar on print's hiding list — comes back
//     intact on screen.
//
// No native folder dialog is opened anywhere in this file, and none can be: the page is handed a
// folder stand-in before its first script runs (see `folderStandIn`), which records every ask and,
// in phase one, refuses it exactly as an author pressing Escape makes the browser refuse it. The
// stand-in keeps a guard around the browser's *own* picker and never calls it, and the check asserts
// that guard counted zero real picker calls at the end of the run. The alert and confirm the save
// path can show are answered by the page, for the same reason: no harness can answer a native dialog.
//
// It asserts no timing at all. The app's schedule numbers — the idle delay, the ceiling and the retry
// delay — are read down to a fraction of a second through the app's own override object, so nothing here
// ever waits on the feature's real delays; every wait is a budget for whether to keep looking, never a
// bound the assertions rest on, and no wait is ended by the claim that follows it. The toolbar sentence
// going quiet is reported as the fact that the app cleared it itself with nobody touching anything, and
// never as a duration.
//
// Run with `npm run test:chromium:auto-save-rendered`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// The sentences the app writes verbatim, repeated here so a rebuild, a refusal and a failure can each
// be read in the words the spec gives them.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';
const REFUSED_FOLDER_SENTENCE = 'Auto-save needs a folder. This page is saving by download; reload '
  + 'the file in Chrome or Edge to choose a folder.';
const FAILED_WRITE_SENTENCE = 'Auto-save could not write the file — your changes are not saved.';

// Geometry is compared with a sub-pixel tolerance; every value it is compared against is a live box
// from the same page at the same width, never a pixel count this file guessed at.
const PIXEL_TOLERANCE = 0.5;

// Widths the toolbar is measured at. 320 is narrower than the toolbar's own content column at every
// desktop width, and it is inside the app's phone block, where the toolbar and the action group are
// both allowed to wrap — the only place a control could pick up a line of its own.
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 380, height: 780 };
const NARROWER = { width: 320, height: 780 };

/**
 * The folder stand-in, installed on the page before its first script runs.
 *
 * The shared browser cannot approve a native folder dialog, and a real dialog left open wedges the
 * renderer and cannot be dismissed by the harness. So the page is handed a folder-capable browser of
 * its own: `showDirectoryPicker` is present (the app therefore boots in its normal in-place mode),
 * every ask is logged together with whether the browser was holding a user gesture, the chosen folder
 * is kept for the page session in a shadowed handle store (the real IndexedDB would structured-clone
 * a stand-in's methods away and make the app decide its handle store had broken), and the writes it
 * accepts are recorded — or refused, on the check's word, which is what puts ticket 11's sentence in
 * the toolbar.
 *
 * `refuseDialog` is the author pressing Escape: the picker rejects with the browser's own AbortError,
 * which is the refusal the app's save path already knows how to answer.
 */
function folderStandIn({ refuseDialog = false } = {}) {
  return `(() => {
    const asks = [];
    const alerts = [];
    const confirms = [];
    const written = new Map();
    const attempts = [];
    const settings = { refuseDialog: ${refuseDialog ? 'true' : 'false'}, refuseWrites: false };

    // The guard around the browser's own picker. The stand-in below never calls it, so this counter
    // is the check's evidence that the browser was never asked for a real folder: it can only rise if
    // anything in this page reached through to the native dialog.
    const nativePicker = window.showDirectoryPicker;
    let nativePickerCalls = 0;

    const fileHandle = (fileName) => ({
      name: fileName,
      kind: 'file',
      async createWritable() {
        if (settings.refuseWrites) {
          attempts.push({ name: fileName, refused: true, message: 'the disk said no' });
          throw new Error('the disk said no');
        }
        attempts.push({ name: fileName, refused: false, message: null });
        let text = '';
        return {
          async write(chunk) { text += String(chunk); written.set(fileName, text); },
          async close() { written.set(fileName, text); },
        };
      },
    });
    const folderHandle = {
      name: 'chosen-by-the-author',
      kind: 'directory',
      async queryPermission() { return 'granted'; },
      async requestPermission() { return 'granted'; },
      async getFileHandle(fileName) { return fileHandle(fileName); },
      async getDirectoryHandle(dirName) {
        return { name: dirName, kind: 'directory', async getFileHandle(n) { return fileHandle(n); } };
      },
    };

    // No harness can answer a native alert or confirm, and an unanswered one wedges the renderer
    // inside the click. The page answers its own and keeps what it was shown, so the check can say
    // the author was never asked anything this ticket did not intend.
    window.alert = (message) => { alerts.push(String(message)); };
    window.confirm = (message) => { confirms.push(String(message)); return true; };

    window.__folder = {
      asks: asks,
      alerts: alerts,
      confirms: confirms,
      written: written,
      attempts: attempts,
      settings: settings,
      file: location.pathname.split('/').pop(),
      nativePickerWasReal: /\\[native code\\]/.test(String(nativePicker)),
      nativePickerCalls: () => nativePickerCalls,
    };

    window.showDirectoryPicker = (options) => {
      asks.push({
        options: options,
        fromAGesture: Boolean(navigator.userActivation && navigator.userActivation.isActive),
      });
      if (settings.refuseDialog) {
        // The refusal an author makes by pressing Escape, in the browser's own shape.
        return Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));
      }
      return Promise.resolve(folderHandle);
    };
    window.__folder.pickerIsStandIn = () => window.showDirectoryPicker.toString().indexOf('native code') < 0;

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
}

/**
 * A budget for whether to keep looking, never a bound the assertions rest on: each read below stops
 * as soon as the page has reached the state the author's gesture was meant to cause, and says which
 * promise went unkept if the budget runs out. None of them is ended by the claim that follows it.
 */
async function until(page, what, read, tries = 100) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (await page.evaluate(read)) return true;
    await wait(50);
  }
  throw new Error(`the page never ${what} (after ${tries * 50}ms of looking)`);
}

/**
 * Empty the page's task queue without waiting on the clock: three zero-delay turns, which is enough
 * for the folder layer's promise chain to have run to its end. This is how a negative claim — an ask
 * that did not happen — gets its chance to happen before it is asserted absent.
 */
async function flushTurns(page) {
  await page.evaluate(() => new Promise((resolve) => {
    window.setTimeout(() => window.setTimeout(() => window.setTimeout(resolve, 0), 0), 0);
  }));
}

/**
 * Resize the shared tab for real, the way every other geometry check does, and wait for the page to
 * have finished reacting to it. Two things happen after the new metrics land, and a box read between
 * them measures a page that is half one viewport and half another: the media queries the width implies
 * apply a moment after `innerWidth` moves, and the body's left padding — which is how this document is
 * shifted for its panels — is under a CSS transition, so it slides to its new value over ~120ms. So
 * the wait ends when the page has stopped moving the toolbar, which is neither a fixed sleep nor one of
 * the claims that follows it.
 */
async function setViewport(client, page, { width, height }) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  let previous = null;
  let settled = 0;
  for (let attempt = 0; attempt < 80 && settled < 3; attempt += 1) {
    const now = await page.evaluate(() => ({
      width: innerWidth,
      phone: matchMedia('(max-width: 720px)').matches,
      gutter: parseFloat(getComputedStyle(document.body).paddingLeft),
      toolbarLeft: document.getElementById('toolbar').getBoundingClientRect().left,
    }));
    if (previous && now.width === previous.width && now.gutter === previous.gutter
      && now.toolbarLeft === previous.toolbarLeft) {
      settled += 1;
    } else {
      settled = 0;
    }
    previous = now;
    await wait(50);
  }
  assert.ok(previous.width === width, `the page never took a ${width}px viewport`);
  assert.ok(previous.phone === (width <= 720),
    `the page never applied the ${width}px viewport's media queries`);
}

/**
 * A real pointer click at the centre of a box the page measured, the way an author clicks a checkbox.
 * Every click this check makes goes through here, so the count of gestures the harness took is a fact
 * the strip's self-clearing can be checked against.
 */
let gestures = 0;
async function clickBox(page, box) {
  const client = page.client;
  const x = Math.round((box.left + box.right) / 2);
  const y = Math.round((box.top + box.bottom) / 2);
  gestures += 1;
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
}

/**
 * Page-side readers, installed once the app is up. Each is serialised into the page on its own (see
 * browser.js), so it closes over nothing from this module.
 */
async function installReaders(page) {
  await page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        width: r.width, height: r.height,
      };
    };

    // The control as a drawn thing, with the boxes it is seated between: the Save button it shares a
    // line with, the refusal strip it comes before, the action group that holds them, and the toolbar
    // that holds the line.
    window.__row = () => {
      const controls = [...document.querySelectorAll('#auto-save-toggle')];
      const control = controls[0] || null;
      const style = control ? getComputedStyle(control) : null;
      const region = document.getElementById('paste-status');
      return {
        count: controls.length,
        checked: control ? control.checked : null,
        disabled: control ? control.disabled : null,
        title: control ? control.title : null,
        name: control ? control.getAttribute('aria-label') : null,
        box: control ? box(control) : null,
        rects: control ? control.getClientRects().length : 0,
        display: style ? style.display : null,
        inActionsGroup: Boolean(control && control.parentElement
          && control.parentElement.classList.contains('toolbar-actions')),
        saveBox: box(document.getElementById('save-btn')),
        save: (() => {
          const button = document.getElementById('save-btn');
          return {
            text: button.textContent,
            dirty: button.classList.contains('has-unsaved-changes'),
            disabled: button.disabled,
          };
        })(),
        stripBox: box(region),
        stripText: region.textContent,
        actionsBox: box(document.querySelector('.toolbar-actions')),
        toolbarBox: box(document.getElementById('toolbar')),
      };
    };

    // Was the toolbar destroyed and rebuilt? A marker stamped on the live header and control is the
    // only honest way to ask, and it is what separates "the element kept its state" from "the app kept
    // the author's choice" (spec D2).
    window.__markToolbar = () => {
      document.getElementById('toolbar').dataset.probe = 'author-ticked';
      document.getElementById('auto-save-toggle').dataset.probe = 'author-ticked';
      return true;
    };
    window.__toolbarProbe = () => {
      const header = document.getElementById('toolbar');
      const control = document.getElementById('auto-save-toggle');
      return {
        header: header && header.dataset.probe ? header.dataset.probe : null,
        control: control && control.dataset.probe ? control.dataset.probe : null,
      };
    };

    // Every change to the refusal strip, caught as the page changes it and stamped with the boxes of
    // the line it was written into. It hangs off the body rather than the strip because the toolbar is
    // replaced wholesale by a chrome refresh, and the strip whose sentence matters is the one in the
    // toolbar standing then.
    window.__stripLog = [];
    window.__sample = () => {
      const region = document.getElementById('paste-status');
      return {
        text: region.textContent,
        stripBox: box(region),
        saveBox: box(document.getElementById('save-btn')),
        controlBox: box(document.getElementById('auto-save-toggle')),
        printBox: box(document.getElementById('print-btn')),
        utilsBox: box(document.querySelector('.toolbar-utilities')),
        toolbarBox: box(document.getElementById('toolbar')),
        fits: document.documentElement.scrollWidth <= innerWidth,
        save: (() => {
          const button = document.getElementById('save-btn');
          return {
            text: button.textContent,
            dirty: button.classList.contains('has-unsaved-changes'),
            disabled: button.disabled,
          };
        })(),
        control: (() => {
          const control = document.getElementById('auto-save-toggle');
          return { checked: control.checked, disabled: control.disabled, title: control.title };
        })(),
        failedAttempts: window.__folder.attempts.filter((a) => a.refused).length,
        asks: window.__folder.asks.length,
      };
    };
    new MutationObserver(() => {
      const log = window.__stripLog;
      const sample = window.__sample();
      const last = log[log.length - 1];
      if (!last || last.text !== sample.text) log.push(sample);
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
    window.__stripLog.push(window.__sample());
  });
}

/**
 * The add and the delete the author performs, through the controls the author uses. Page functions are
 * serialised into the page (see browser.js), so each counts the sections in the page itself rather
 * than comparing a number carried in from this module.
 */
async function addSection(page) {
  await until(page, 'raise its end-of-document toolbox',
    () => Boolean(document.querySelector('#evidence > [data-add-toolbox] button[data-action="add-section-sib"]')));
  await page.evaluate(() => {
    window.__sectionCount = document.querySelectorAll('#evidence > .ev-section').length;
    document.querySelector('#evidence > [data-add-toolbox] button[data-action="add-section-sib"]').click();
  });
  await until(page, 'add a top-level section',
    () => document.querySelectorAll('#evidence > .ev-section').length > window.__sectionCount);
}

async function deleteLastSection(page) {
  await page.evaluate(() => {
    window.__sectionCount = document.querySelectorAll('#evidence > .ev-section').length;
    const sections = [...document.querySelectorAll('#evidence > .ev-section')];
    const title = sections[sections.length - 1].querySelector(':scope > .ev-title > .ev-title-text');
    title.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 160, clientY: 200,
    }));
  });
  // The palette answers clicks only once its reveal has run — it carries data-palette-inert while that
  // runs, and its own handler drops anything earlier.
  await until(page, 'summon the section’s own palette', () => {
    const node = document.querySelector('#evidence > .ev-section-palette[data-section-palette]:not([data-palette-inert])');
    return Boolean(node && node.querySelector('[data-action="delete"]'));
  });
  await page.evaluate(() => {
    document.querySelector('#evidence > .ev-section-palette[data-section-palette]:not([data-palette-inert])')
      .querySelector('[data-action="delete"]').click();
  });
  await until(page, 'remove the section',
    () => document.querySelectorAll('#evidence > .ev-section').length < window.__sectionCount);
}

/**
 * What the control looks like standing in the rendered toolbar, in the place it belongs, drawn and
 * available: the reading every phase of this check asks for, and the one the rebuild has to survive.
 */
function assertInLine(row, where) {
  assert.equal(row.count, 1, `${where}: exactly one Auto-save control in the rendered toolbar`);
  assert.ok(row.inActionsGroup, `${where}: it is in the toolbar’s action group`);
  assert.ok(row.rects > 0 && row.display !== 'none', `${where}: it is drawn`);
  assert.ok(row.box.width > 0 && row.box.height > 0,
    `${where}: it has a box of its own to click (${JSON.stringify(row.box)})`);
  assert.ok(row.box.left > row.saveBox.right,
    `${where}: it comes after the Save button along the line `
    + `(${JSON.stringify([row.box, row.saveBox, row.stripBox])})`);
  assert.ok(row.box.right <= row.stripBox.left + PIXEL_TOLERANCE,
    `${where}: and before the toolbar’s refusal strip`);
  const saveCentre = (row.saveBox.top + row.saveBox.bottom) / 2;
  const controlCentre = (row.box.top + row.box.bottom) / 2;
  assert.ok(Math.abs(controlCentre - saveCentre) <= PIXEL_TOLERANCE,
    `${where}: it shares the Save button’s vertical centre — the same line, not one of its own `
    + `(${controlCentre - saveCentre})`);
  // The other half of the same claim, taken the way a wrapping line would show it: the two boxes
  // overlap vertically, so no line break has come between them.
  assert.ok(row.box.top < row.saveBox.bottom && row.box.bottom > row.saveBox.top,
    `${where}: its box and the Save button’s box overlap vertically, so the line never wrapped `
    + `between them (${JSON.stringify([row.box, row.saveBox])})`);
  assert.ok(row.box.left >= row.toolbarBox.left && row.box.right <= row.toolbarBox.right
    && row.box.top >= row.toolbarBox.top && row.box.bottom <= row.toolbarBox.bottom,
    `${where}: and it is inside the toolbar, not pushed out of it`);
}

const sameBox = (one, other) => ['top', 'bottom', 'left', 'right', 'width', 'height'].every(
  (edge) => Math.abs(one[edge] - other[edge]) <= PIXEL_TOLERANCE,
);
const overlaps = (a, b) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const sameState = (one, other) => JSON.stringify(one) === JSON.stringify(other);

/**
 * The failure sentence fits the line it is written into: it is drawn, it stays inside the toolbar, and
 * it reaches over neither the Save button nor the control it follows. Whether it *moved* anything is a
 * separate claim, made by pairing such a reading with one taken at the same width with the strip quiet.
 */
function assertSentenceFits(sample, where) {
  assert.equal(sample.text, FAILED_WRITE_SENTENCE, `${where}: the thing being measured is D7’s sentence`);
  assert.ok(sample.stripBox.width > 0 && sample.stripBox.height > 0,
    `${where}: it is drawn — the author is meant to see it`);
  assert.ok(!overlaps(sample.stripBox, sample.saveBox),
    `${where}: it does not overlap the Save button `
    + `(${JSON.stringify([sample.saveBox, sample.stripBox])})`);
  assert.ok(!overlaps(sample.stripBox, sample.controlBox),
    `${where}: it does not overlap the Auto-save control either `
    + `(${JSON.stringify([sample.controlBox, sample.stripBox])})`);
  assert.ok(sample.stripBox.left >= sample.toolbarBox.left - PIXEL_TOLERANCE
    && sample.stripBox.right <= sample.toolbarBox.right + PIXEL_TOLERANCE
    && sample.stripBox.top >= sample.toolbarBox.top - PIXEL_TOLERANCE
    && sample.stripBox.bottom <= sample.toolbarBox.bottom + PIXEL_TOLERANCE,
    `${where}: and it stays inside the toolbar that holds it `
    + `(${JSON.stringify([sample.toolbarBox, sample.stripBox])})`);
  assert.equal(sample.fits, true, `${where}: the page does not run off its viewport with it up`);
}

/** A toolbar button the sentence must not push off: still drawn, same size, still inside its toolbar. */
function assertStillThere(sample, where) {
  assert.ok(sample.printBox.width > 0 && sample.printBox.height > 0,
    `${where}: the print button is still drawn`);
  assert.ok(sample.printBox.left >= sample.toolbarBox.left - PIXEL_TOLERANCE
    && sample.printBox.right <= sample.toolbarBox.right + PIXEL_TOLERANCE
    && sample.printBox.top >= sample.toolbarBox.top - PIXEL_TOLERANCE
    && sample.printBox.bottom <= sample.toolbarBox.bottom + PIXEL_TOLERANCE,
    `${where}: and still inside the toolbar it belongs to `
    + `(${JSON.stringify([sample.toolbarBox, sample.printBox])})`);
}

async function phaseOne() {
  // One page per phase: the first session is the one whose folder the author refuses, and a refused
  // folder is a fact about the rest of that page session. The second session is a fresh boot, exactly
  // as an author who re-opens the file gets one.
  const pageOne = await openPage(DESKTOP);
  const client = pageOne.client;
  try {
    // Before the page exists: the app must find a folder-capable browser, and every folder ask the
    // author's gestures produce has to be recorded — and refused, which is what phase 1 is about.
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: folderStandIn({ refuseDialog: true }) });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await until(pageOne, 'boot the app and seat its Auto-save control in the toolbar',
      () => Boolean(document.getElementById('auto-save-toggle')));
    await installReaders(pageOne);

    // ---- A: seated in the rendered toolbar, at every width the toolbar can be drawn at ----------
    const desktop = await pageOne.evaluate(() => window.__row());
    assertInLine(desktop, 'the toolbar at a desktop width');
    assert.equal(desktop.count, 1, 'one control, not one per toolbar');
    assert.equal(desktop.checked, false, 'the page loads with the control unticked');
    assert.equal(desktop.disabled, false, 'and available in a folder-capable browser');
    assert.equal(desktop.name, 'Auto-save', 'and named for a screen reader');
    assert.equal(desktop.title, AUTO_SAVE_SENTENCE, 'and explaining itself with the D1 sentence');
    assert.equal(desktop.stripText, '', 'the refusal strip starts empty');

    // The phone block is where the action group is allowed to wrap; 320 is narrower than the toolbar's
    // own content column at any desktop width. The control must stay on the Save button's line at both.
    for (const viewport of [PHONE, NARROWER]) {
      await setViewport(client, pageOne, viewport);
      const narrow = await pageOne.evaluate(() => window.__row());
      assertInLine(narrow, `the toolbar at ${viewport.width}px wide`);
      assert.equal(narrow.checked, false, `${viewport.width}px: still unticked, as every load starts`);
      assert.equal(narrow.disabled, false, `${viewport.width}px: still available`);
      assert.equal(narrow.title, AUTO_SAVE_SENTENCE, `${viewport.width}px: still explaining itself`);
      // The wrap the toolbar does at these widths is the utilities dropping below, not the control
      // picking up a line: the Save button and the control are still one pair of neighbours.
      assert.ok(narrow.actionsBox.top < narrow.toolbarBox.bottom,
        `${viewport.width}px: the action group is still inside the toolbar it belongs to`);
    }
    await setViewport(client, pageOne, DESKTOP);

    // ---- B: a real pointer click reaches the folder request, as an author's gesture -------------
    const beforeClick = await pageOne.evaluate(() => ({
      asks: window.__folder.asks.length,
      native: window.__folder.nativePickerCalls(),
      standIn: window.__folder.pickerIsStandIn(),
      real: window.__folder.nativePickerWasReal,
    }));
    assert.equal(beforeClick.asks, 0,
      'nothing asked for a folder on its own: the page booted quiet');
    assert.equal(beforeClick.real, true,
      'the browser really does have a folder picker, so the app booted in its normal in-place mode');
    assert.equal(beforeClick.standIn, true,
      'and what the app is calling is the stand-in installed before boot, never the browser’s own');
    assert.equal(beforeClick.native, 0, 'which has never reached the browser’s real picker');

    const seated = await pageOne.evaluate(() => window.__row());
    await clickBox(pageOne, seated.box);
    await until(pageOne, 'ask the browser for a folder once the author’s click landed on the control',
      () => window.__folder.asks.length > 0);
    const asked = await pageOne.evaluate(() => window.__folder.asks);
    assert.equal(asked.length, 1, 'one folder request for one click on the control');
    assert.equal(asked[0].fromAGesture, true,
      'and the browser was holding the author’s real pointer click when the app asked — the fact '
      + 'jsdom has no way to observe, and the reason a tick can open the folder dialog and a timer never can');
    assert.deepEqual(asked[0].options, { mode: 'readwrite', id: 'evidence-root' },
      'with the one ask the app has always made for a folder, unchanged by this control');

    // ---- C: the refusal, as it stands in the real toolbar ---------------------------------------
    // The stand-in refused with the browser’s own AbortError, the shape an author’s Escape produces.
    await until(pageOne, 'grey the control once the folder it was offered was refused',
      () => document.getElementById('auto-save-toggle').disabled);
    const refused = await pageOne.evaluate(() => window.__row());
    assert.equal(refused.checked, false, 'the refused control switched itself back off');
    assert.equal(refused.disabled, true, 'and went unavailable, in the rendered toolbar');
    assert.equal(refused.title, REFUSED_FOLDER_SENTENCE,
      'and its tooltip carries the reason D6 gives for a session saving by download');
    assert.notEqual(refused.title, AUTO_SAVE_SENTENCE, 'which replaces the sentence it had');
    assert.ok(refused.rects > 0, 'greyed, not removed: it is still laid out where it stood');
    assert.ok(sameBox(refused.box, seated.box),
      `and in the same box it had a moment ago (${JSON.stringify([seated.box, refused.box])})`);
    // The availability rule is about unattended saving, not about the Save button beside it.
    assert.equal(refused.save.disabled, false,
      'while the Save button next to it stays enabled: it downloads copies, Auto-save never will');
    assert.equal(refused.stripText, '',
      'and the refusal put nothing in the toolbar’s strip: the control is where this says so');

    // A second click on the now-disabled box, taken for real, asks for nothing further.
    await clickBox(pageOne, refused.box);
    await flushTurns(pageOne);
    const afterSecond = await pageOne.evaluate(() => ({
      asks: window.__folder.asks.length,
      checked: document.getElementById('auto-save-toggle').checked,
    }));
    assert.equal(afterSecond.asks, 1, 'the greyed box asked for a folder no second time');
    assert.equal(afterSecond.checked, false, 'and the author cannot tick it back on');

    // And the refusal happened entirely inside the stand-in: the browser's own picker — the one that
    // would have opened a dialog no harness can dismiss — was never called on this page.
    const left = await pageOne.evaluate(() => ({
      standIn: window.__folder.pickerIsStandIn(),
      native: window.__folder.nativePickerCalls(),
      alerts: window.__folder.alerts.length,
    }));
    assert.deepEqual(left, { standIn: true, native: 0, alerts: 0 },
      'no native folder dialog was opened here, and the refused author was shown no alert either');
  } finally {
    // Drops this page's tab and its throwaway browser context; the browser itself stays up.
    await pageOne.close();
  }
}

async function phaseTwo() {
  const pageTwo = await openPage(DESKTOP);
  const client = pageTwo.client;
  try {
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: folderStandIn() });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await until(pageTwo, 'boot the app and seat its Auto-save control in the toolbar',
      () => Boolean(document.getElementById('auto-save-toggle')));
    await installReaders(pageTwo);

    // ---- D: the choice outlives a real add and a real delete, and stays clickable ---------------
    const fresh = await pageTwo.evaluate(() => window.__row());
    assertInLine(fresh, 'a second page, freshly booted');
    await clickBox(pageTwo, fresh.box);
    await until(pageTwo, 'take the author’s click as a tick',
      () => document.getElementById('auto-save-toggle').checked);
    const ticked = await pageTwo.evaluate(() => ({
      row: window.__row(),
      asks: window.__folder.asks.length,
      fromAGesture: window.__folder.asks[0].fromAGesture,
      files: [...window.__folder.written.keys()],
      alerts: window.__folder.alerts.length,
    }));
    assert.equal(ticked.asks, 1, 'the click asked for the folder once, on a document nobody had changed');
    assert.equal(ticked.fromAGesture, true, 'and it asked from the author’s gesture again here');
    assert.deepEqual(ticked.files, [], 'the tick bought the folder, not any bytes: nothing was written');
    assert.equal(ticked.alerts, 0, 'and the author was shown nothing, because nothing was owed');

    // The add the feature depends on: `+ section: sib`, the add that runs the app's whole chrome
    // refresh and destroys the toolbar the author's hand is still on.
    await pageTwo.evaluate(() => window.__markToolbar());
    await addSection(pageTwo);
    const afterAdd = await pageTwo.evaluate(() => window.__row());
    assertInLine(afterAdd, 'after a real add that rebuilds the toolbar');
    assert.equal(afterAdd.checked, true, 'the author’s tick survived the toolbar it was made in');
    assert.equal(afterAdd.disabled, false, 'and the control is still available');
    assert.equal(afterAdd.title, AUTO_SAVE_SENTENCE, 'and still explains itself in the same words');
    const probes = await pageTwo.evaluate(() => window.__toolbarProbe());
    assert.equal(probes.header, null, 'the toolbar really was destroyed and rebuilt under the author’s hand');
    assert.equal(probes.control, null,
      'and the control standing there is one the app just built, not the element the author clicked');

    // A real delete, through the section's own palette, summoned by the app's own context-menu seam.
    await addSection(pageTwo);
    await deleteLastSection(pageTwo);
    const afterDelete = await pageTwo.evaluate(() => window.__row());
    assertInLine(afterDelete, 'after a real add and a real delete');
    assert.equal(afterDelete.checked, true, 'the choice is still the author’s');
    assert.equal(afterDelete.disabled, false, 'and it is still available');

    // Clickable, in the sense that matters: the next real click unticks it, and the one after that
    // ticks it and drives the save it promises — with no second folder dialog anywhere.
    await clickBox(pageTwo, afterDelete.box);
    await until(pageTwo, 'untick the control the app rebuilt',
      () => !document.getElementById('auto-save-toggle').checked);
    const unticked = await pageTwo.evaluate(() => window.__row());
    assert.ok(sameBox(unticked.box, afterDelete.box),
      'unticking moved it not one pixel, and its box is still where the pointer found it');
    await clickBox(pageTwo, unticked.box);
    await until(pageTwo, 'tick it again from a real click',
      () => document.getElementById('auto-save-toggle').checked);
    await until(pageTwo, 'write the document’s own file through the tick it just took',
      () => window.__folder.written.size > 0);
    const rewrote = await pageTwo.evaluate(() => ({
      files: [...window.__folder.written.keys()],
      file: window.__folder.file,
      save: window.__row().save,
      asks: window.__folder.asks.length,
    }));
    assert.deepEqual(rewrote.files, [rewrote.file],
      `and the file it wrote is the document’s own — ${rewrote.file}`);
    assert.deepEqual(rewrote.save, { text: 'Saved', dirty: false, disabled: false },
      'with the Save button reading saved afterwards, exactly as after one of the author’s presses');
    assert.equal(rewrote.asks, 1,
      'and through every one of those clicks the session asked for a folder exactly once');

    // ---- E: the failure sentence in the real line, and clearing itself --------------------------
    // Two failed unattended writes are what put D7's sentence in the toolbar (ticket 11). The write is
    // made to fail by the stand-in refusing the file — the disk objecting, not the folder being gone,
    // which is ticket 10's road and greys the control instead. The schedule's numbers are read off the
    // app's own override object, so the attempts land inside a second and nothing here waits on the
    // feature's real delays.
    await pageTwo.evaluate(() => {
      window.__evidence.autoSaveIdleDelay = 400;
      window.__evidence.autoSaveCeilingDelay = 400;
      window.__evidence.autoSaveRetryDelay = 400;
      window.__folder.settings.refuseWrites = true;
    });

    // The change that makes a write due: a real add, through the toolbox, of the kind that arms the
    // schedule.
    await addSection(pageTwo);

    // The line exactly as it stands now: the add has landed, the document is unwritten, and nothing has
    // failed yet. This is the reference the sentence is measured against, and it differs from the
    // reading that follows in the sentence alone — same width, same content, same Save label.
    const before = await pageTwo.evaluate(() => {
      window.__stripLog.length = 0;
      window.__stripLog.push(window.__sample());
      return window.__stripLog[0];
    });
    assert.equal(before.text, '', 'the strip was empty when this line was last read');
    assert.equal(before.failedAttempts, 0, 'and no unattended write had failed yet');
    assert.deepEqual(before.save, { text: 'Save!', dirty: true, disabled: false },
      'with the red on the Save button: the add is unwritten');

    // Read the strip until it has spoken. The wait is a budget for whether to keep looking; what is
    // asserted is what the sentence said and what it did to the line, never when it arrived.
    await until(pageTwo, 'say so in the toolbar after a second failed write',
      () => document.getElementById('paste-status').textContent !== '', 200);
    const log = await pageTwo.evaluate(() => window.__stripLog);
    const spoken = log.filter((sample) => sample.text !== '');
    assert.equal(spoken.length, 1,
      `the strip said one thing on the way here: ${JSON.stringify(log.map((s) => s.text))}`);
    const sentence = spoken[0];
    assert.equal(sentence.text, FAILED_WRITE_SENTENCE,
      'and what it said is D7’s sentence, verbatim, in the rendered toolbar');
    assert.equal(sentence.failedAttempts, 2,
      'arrived on the second failed write of the run, not the first and not a later one');
    assert.equal(sentence.asks, 1,
      'while the writes that failed asked for no folder at all: the folder was already chosen, and a '
      + 'timer never asks');
    assert.ok(sentence.stripBox.width > before.stripBox.width,
      'and the strip that was taking no room at all now takes some: the sentence is drawn, not clipped '
      + `(${JSON.stringify([before.stripBox, sentence.stripBox])})`);

    // The sentence costs the line nothing. The reading above and the one before it differ in the
    // sentence alone, so any movement between them would be the sentence's doing.
    assert.ok(sameBox(sentence.saveBox, before.saveBox),
      'the Save button is in the same pixels it was in a moment before the sentence: not moved, not '
      + `resized, not pushed off (${JSON.stringify([before.saveBox, sentence.saveBox])})`);
    assert.ok(sameBox(sentence.controlBox, before.controlBox),
      `and the Auto-save control beside it did not move either `
      + `(${JSON.stringify([before.controlBox, sentence.controlBox])})`);
    assert.ok(sameBox(sentence.printBox, before.printBox),
      'nor did the print button at the other end of the toolbar '
      + `(${JSON.stringify([before.printBox, sentence.printBox])})`);
    assertSentenceFits(sentence, 'the toolbar at a desktop width');
    assertStillThere(sentence, 'the toolbar at a desktop width');
    assert.deepEqual(sentence.save, { text: 'Save!', dirty: true, disabled: false },
      'with the red still standing beside it: the app says the change is unwritten and keeps saying it');
    assert.deepEqual(sentence.control, { checked: true, disabled: false, title: AUTO_SAVE_SENTENCE },
      'while the control itself says nothing about the failure and stays available for the retry');

    // The run goes on failing behind that sentence, and the toolbar says nothing more about it.
    await until(pageTwo, 'try again and fail again behind the same sentence',
      () => window.__folder.attempts.filter((attempt) => attempt.refused).length >= 4, 200);
    const repeated = await pageTwo.evaluate(() => ({
      spoken: window.__stripLog.filter((sample) => sample.text !== '').length,
      strip: document.getElementById('paste-status').textContent,
    }));
    assert.equal(repeated.spoken, 1,
      'however many writes have failed, the strip has spoken once: the toolbar is not a retry ticker');
    assert.equal(repeated.strip, FAILED_WRITE_SENTENCE, 'and that one sentence is still standing');

    // Now the disk stops objecting, and the retry the app armed writes the file. What follows is the
    // toolbar going quiet with nobody touching it: the sentence is the app's own and goes when the page
    // lets it go.
    await pageTwo.evaluate(() => { window.__folder.settings.refuseWrites = false; });
    await until(pageTwo, 'write the file through the retry it armed after the failures',
      () => window.__folder.attempts.some((attempt) => !attempt.refused), 200);
    const holding = await pageTwo.evaluate(() => window.__row());
    assert.equal(holding.stripText, FAILED_WRITE_SENTENCE,
      'the successful write did not dismiss the sentence: it stands until the page lets it go');

    const gesturesWhenClearing = gestures;
    await until(pageTwo, 'clear the failure sentence from the toolbar on its own',
      () => document.getElementById('paste-status').textContent === '', 600);
    const cleared = await pageTwo.evaluate(() => ({
      log: window.__stripLog,
      failedAttempts: window.__folder.attempts.filter((attempt) => attempt.refused).length,
    }));
    assert.equal(gestures, gesturesWhenClearing,
      'and it went with the check touching nothing: no key, no click, no Escape');
    assert.equal(cleared.log.filter((sample) => sample.text !== '').length, 1,
      'one sentence for the whole run, however many writes failed in it');
    assert.equal(cleared.log[cleared.log.length - 1].text, '',
      'and what is in the toolbar now is nothing');
    assert.ok(cleared.failedAttempts >= 4,
      `and it went quiet after ${cleared.failedAttempts} failed writes said nothing more than that `
      + 'one sentence');

    // The same sentence at the width where the toolbar's layout changes, where the action group is
    // allowed to wrap and the strip may take a line of its own. The strip is quiet now and the switch is
    // still on, so an unwritten add at this width is enough to put the sentence up again: the line is
    // read quiet first, and the two readings are compared with nothing else about the page changed.
    await setViewport(client, pageTwo, NARROWER);
    await pageTwo.evaluate(() => { window.__folder.settings.refuseWrites = true; });
    await addSection(pageTwo);
    const quiet = await pageTwo.evaluate(() => window.__sample());
    assert.equal(quiet.text, '', 'the strip was quiet when this narrow line was read');
    await until(pageTwo, 'say so in the toolbar at the narrow width',
      () => document.getElementById('paste-status').textContent !== '', 400);
    const shown = await pageTwo.evaluate(() => window.__sample());
    assertSentenceFits(shown, `the toolbar at ${NARROWER.width}px wide, sentence and all`);
    assertStillThere(shown, `the toolbar at ${NARROWER.width}px wide, sentence and all`);
    assert.ok(sameState(shown.save, quiet.save),
      'the two readings are of the same Save button state, so the sentence is the only difference '
      + `(${JSON.stringify([quiet.save, shown.save])})`);
    assert.ok(sameBox(shown.saveBox, quiet.saveBox)
      && sameBox(shown.controlBox, quiet.controlBox),
      'and at this width the sentence pushed neither the Save button nor the Auto-save control off its '
      + `place (${JSON.stringify([quiet, shown].map((s) => [s.saveBox, s.controlBox]))})`);
    // What the toolbar does with a sentence at this width is what it is built to do: the strip takes a
    // line of its own, the toolbar grows by that line, and the utilities slide down with them — still
    // the same buttons, the same size, still inside the toolbar, still on the page.
    assert.ok(!sameBox(shown.printBox, quiet.printBox),
      'the utilities do slide to another line at this width, which is the toolbar wrapping rather than '
      + 'the sentence pushing anything off, and this is the reading that says so');
    assert.ok(Math.abs(shown.printBox.width - quiet.printBox.width) <= PIXEL_TOLERANCE
      && Math.abs(shown.printBox.height - quiet.printBox.height) <= PIXEL_TOLERANCE
      && Math.abs(shown.printBox.left - quiet.printBox.left) <= PIXEL_TOLERANCE,
      'the print button keeps its size and its place along its line, sliding only to a line of its own '
      + `(${JSON.stringify([quiet.printBox, shown.printBox])})`);
    assert.ok(shown.toolbarBox.height > quiet.toolbarBox.height
      && shown.toolbarBox.width <= quiet.toolbarBox.width + PIXEL_TOLERANCE,
      'and the toolbar grows a line to hold the sentence rather than widening past the page or clipping '
      + `it (${JSON.stringify([quiet.toolbarBox, shown.toolbarBox])})`);

    // The author can still take the switch off, after all of it, and does: which is also how this run
    // of failing writes ends.
    await pageTwo.evaluate(() => { window.__folder.settings.refuseWrites = false; });
    const last = await pageTwo.evaluate(() => window.__row());
    assert.equal(last.checked, true, 'the control is still ticked, as D7b leaves it');
    await clickBox(pageTwo, last.box);
    await until(pageTwo, 'let the author untick it with a real click',
      () => !document.getElementById('auto-save-toggle').checked);
    await setViewport(client, pageTwo, DESKTOP);

    // ---- F: paper -------------------------------------------------------------------------------
    // What the print rendering holds, with the page asked to lay itself out for paper.
    await client.send('Emulation.setEmulatedMedia', { media: 'print' });
    await until(pageTwo, 'apply the print media, as shown by the toolbar leaving the page',
      () => document.getElementById('toolbar').getClientRects().length === 0);
    const printed = await pageTwo.evaluate(() => ({
      row: window.__row(),
      content: document.getElementById('evidence').getClientRects().length,
      sections: [...document.querySelectorAll('#evidence > .ev-section')]
        .filter((section) => section.getClientRects().length > 0).length,
    }));
    assert.equal(printed.row.display, 'none', 'the print rendering draws no Auto-save checkbox');
    assert.equal(printed.row.rects, 0, 'it takes no room on the page, and no paper');
    // What leaves the page with it is the whole toolbar, the Save button included: 0056 made printing a
    // view of the authored document and named `#toolbar` on print's hiding list, and 13 named this
    // control inside that same block for the same reason the add toolbox's placements are named there.
    // So the promise a checkbox living in the toolbar can make about paper — that it costs none — is what
    // is pinned here: not one box of the toolbar is laid out for print, while the document this check
    // wrote to is laid out in full.
    assert.equal(printed.row.saveBox.width, 0,
      'the Save button it shares the line with leaves the page too: print shows the document, not the '
      + 'toolbar — which is the promise “costs no paper” is made of');
    assert.ok(printed.content > 0, 'while the authored content is still laid out to print');
    assert.ok(printed.sections > 0, 'and the sections this check added are among it');
    await client.send('Emulation.setEmulatedMedia', { media: '' });
    await until(pageTwo, 'apply the screen media again, as shown by the toolbar coming back',
      () => document.getElementById('toolbar').getClientRects().length > 0);
    const back = await pageTwo.evaluate(() => window.__row());
    assertInLine(back, 'back on screen after the print rendering');
    assert.equal(back.checked, false, 'and holding the state the author left it in');
    await clickBox(pageTwo, back.box);
    await until(pageTwo, 'take a real click on the control that came back from the print rendering',
      () => document.getElementById('auto-save-toggle').checked);

    // No real folder dialog was ever opened by this check, in either page.
    const picker = await pageTwo.evaluate(() => ({
      standIn: window.__folder.pickerIsStandIn(),
      native: window.__folder.nativePickerCalls(),
      real: window.__folder.nativePickerWasReal,
      alerts: window.__folder.alerts.length,
      confirms: window.__folder.confirms.length,
    }));
    assert.deepEqual(picker, {
      standIn: true, native: 0, real: true, alerts: 0, confirms: 1,
    }, 'the page’s picker was the stand-in throughout, the browser’s own picker was never reached, '
      + 'and the only dialog-shaped question asked in this run was the delete confirm the page answered');

    console.log('Chromium Auto-save rendered check passed');
  } finally {
    // Drops this page's tab and its throwaway browser context; the browser itself stays up.
    await pageTwo.close();
  }
}

async function main() {
  await phaseOne();
  await phaseTwo();
}

await main();
