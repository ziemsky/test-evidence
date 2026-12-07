import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

// .scratch/auto-save/02 and .scratch/auto-save/03 — the Auto-save control in a real page.
//
// The portable suite (test/auto-save-control.test.js, test/auto-save-tick.test.js) pins everything
// about the control that is attributes, state and bytes: where it sits in the toolbar's action group,
// its accessible name and tooltip, that its tick is the app's own and outlives every rebuild the
// toolbar goes through, that it reaches no storage and no saved byte. What jsdom cannot show is the
// control as a drawn thing, as a thing the keyboard reaches, and as a thing that carries a live user
// activation into the browser's folder dialog. Only here, in the shared browser:
//
//   A the control is really drawn in the toolbar — one box with a real size, on the Save button's
//     line, after it and before the refusal strip — and it answers a real pointer click; and that
//     click is what the browser was holding when the app asked for a folder (spec D3: the gesture is
//     the point, and jsdom has no user activation to observe);
//   B the keyboard reaches it: real Tab presses walk the toolbar and meet the control exactly once,
//     between the Save button and the next control, and a real space bar toggles it. The toggle
//     itself reports nothing to the operation log.
//   B2 the tick writes at once in a real page: with the folder already chosen, a real add makes a
//     change, and ticking puts the document's own file into the folder — the exact bytes the page was
//     holding, no dialog in between, the Save button reading Saved afterwards, and the log holding
//     one ordinary Save and never the toggle.
//   C the author's tick survives a real page: a real `+ section: sib` add destroys and rebuilds the
//     whole toolbar under the author's hand, and a real delete re-numbers the document under it; after
//     each the control is present once, ticked, enabled, drawn, and answers the space bar again. This
//     is the failure the feature exists to prevent (spec D2), seen where the chrome really is rebuilt
//     rather than simulated.
//
// No native dialog is opened anywhere in this file: the page is handed a folder of its own before it
// boots (see FOLDER_STAND_IN), so the app asks a folder-capable browser and the check reads the ask.
//
// It asserts no timing at all: the idle delay and the ceiling belong to the portable suite, and a
// browser check that slept on them would be slow and flaky.
//
// Ticket 15 (.scratch/auto-save/issues/15-a-real-browser-check-for-the-control.md) extends this
// file with the blocks that need later tickets: the refused-tick state, the failure sentence in the
// toolbar's layout, and the print rendering.
//
// Run with `npm run test:chromium:auto-save-control`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// The D1 sentence, repeated here so a rebuild check can say the control the app just built still
// carries it.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

// Geometry is compared with a sub-pixel tolerance; every value it is compared against is a live page
// box, never a pixel count this file guessed at.
const PIXEL_TOLERANCE = 0.5;

// The folder-picker stand-in, installed before the app boots.
//
// The shared browser cannot approve a native folder dialog, and a check must never leave one open or
// go looking for a real folder. So the page is handed a folder of its own, the same arrangement the
// portable suite's fake folder-capable browser makes: it records every ask — and whether the browser
// was holding a user gesture when the app asked — and it keeps the chosen folder for the page session
// instead of IndexedDB, whose structured clone would drop a stand-in's methods and make the app think
// its handle store had broken.
//
// That is what lets this check ask the questions ticket 03 opened: does a real pointer click on the
// control reach the app's one folder dialog, with the app's one ask, exactly once however many times
// the author toggles the control afterwards?
const FOLDER_STAND_IN = `(() => {
  const written = new Map();
  const asks = [];
  const fileHandle = (name) => ({
    name: name,
    kind: 'file',
    async createWritable() {
      let text = '';
      return {
        async write(chunk) { text += chunk; written.set(name, text); },
        async close() { written.set(name, text); },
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
  window.__folder = { asks: asks, written: written };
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
  // What the app kept for this document, so the check can say the click stored a folder rather than
  // assume it did.
  window.__folder.store = store;
})()`;

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/**
 * A press, as the author presses it: real key events through CDP, in the shape Chromium sends,
 * never a synthetic KeyboardEvent made in the page. The app's own key handling sees exactly what it
 * sees for a real author, so a control it swallows shows up here as a stop never reached or a box
 * that never ticks.
 */
async function pressKey({ key, code, keyCode, text, modifiers = 0 }) {
  const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', text });
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  await wait(80);
}

const pressSpace = () => pressKey({ key: ' ', code: 'Space', keyCode: 32, text: ' ' });
const pressTab = () => pressKey({ key: 'Tab', code: 'Tab', keyCode: 9 });

/** A real pointer click at a viewport point, the way the author clicks a checkbox. */
async function clickAt(x, y) {
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await wait(120);
}

/**
 * Page-side readers. Each is serialised into the page on its own (browser.js hands back a function's
 * return value), so it closes over nothing from this module and takes no argument from it.
 */
async function installReaders() {
  await page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };

    // A label for whatever holds the focus, in terms an assertion can name.
    window.__focus = () => {
      const el = document.activeElement;
      return { id: el && el.id ? el.id : null, tag: el ? el.tagName : null };
    };

    // The control as a drawn thing: its own state, its box, and the boxes of the two controls the
    // spec seats it between.
    window.__autoSave = () => {
      const controls = [...document.querySelectorAll('#auto-save-toggle')];
      const control = controls[0] || null;
      const save = document.getElementById('save-btn');
      const strip = document.getElementById('paste-status');
      const style = control ? getComputedStyle(control) : null;
      return {
        count: controls.length,
        checked: control ? control.checked : null,
        disabled: control ? control.disabled : null,
        title: control ? control.title : null,
        name: control ? control.getAttribute('aria-label') : null,
        box: control ? box(control) : null,
        drawn: Boolean(style && style.display !== 'none' && style.visibility !== 'hidden'),
        inActionsGroup: Boolean(control && control.parentElement
          && control.parentElement.classList.contains('toolbar-actions')),
        saveBox: save ? box(save) : null,
        stripBox: strip ? box(strip) : null,
        focused: Boolean(control) && document.activeElement === control,
      };
    };

    // Was the toolbar destroyed and rebuilt? A marker stamped on the live header and control is the
    // only honest way to ask: the app rebuilds the whole header, so an element that still carries the
    // marker is the one the author ticked, and a control whose state lived in it would read unticked.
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

    // The Save button as the author reads it, and the bytes the page would write: the tick's save
    // has to leave both exactly where a press of Save leaves them.
    window.__saveState = () => {
      const button = document.getElementById('save-btn');
      return [button.textContent, button.classList.contains('has-unsaved-changes'), button.disabled];
    };
    window.__documentBytes = () => window.__evidence.serialize();

    // The operation log, for the claim that the toggle is not an operation.
    window.__logs = [];
    const log = window.console.log.bind(window.console);
    window.console.log = (...parts) => { window.__logs.push(parts.join(' ')); log(...parts); };
    window.__operationLines = () => window.__logs.filter((line) => /^Operation (started|finished)/.test(line));
  });
}

/** Every stop real Tab presses reach from the Save button, in the order the author meets them. */
async function walkFromSave(count) {
  await page.evaluate(() => document.getElementById('save-btn').focus());
  const stops = [];
  for (let press = 0; press < count; press++) {
    await pressTab();
    stops.push(await page.evaluate(() => window.__focus()));
  }
  return stops;
}

/**
 * Reach the control with a real Tab press from the Save button it sits beside. The keyboard is the
 * only way this check reaches the control after a rebuild: a control that dropped out of the tab
 * order, or turned up twice, ends this run red.
 */
async function tabToControl() {
  const focus = (await walkFromSave(1))[0];
  if (focus.id !== 'auto-save-toggle') {
    assert.fail(`Tab from the Save button reached ${JSON.stringify(focus)}, not the Auto-save control`);
  }
  return focus;
}

/**
 * What each gesture ends with: the control, in the place it belongs, still carrying the author's
 * choice, still drawn and still available. `rebuilt` says whether the gesture is one the app
 * destroys the whole toolbar for — the marker stamped on the live header and control is the only
 * honest way to ask, and it is what separates "the element kept its state" from "the app kept it".
 */
async function assertSurvives(where, { rebuilt }) {
  const state = await page.evaluate(() => window.__autoSave());
  assert.equal(state.count, 1, `${where}: exactly one Auto-save control in the toolbar`);
  assert.equal(state.checked, true, `${where}: the author's tick survived`);
  assert.equal(state.disabled, false, `${where}: and the control is still available`);
  assert.equal(state.name, 'Auto-save', `${where}: still named for a screen reader`);
  assert.equal(state.title, AUTO_SAVE_SENTENCE, `${where}: still explaining itself in the same words`);
  assert.ok(state.inActionsGroup, `${where}: still in the toolbar's action group`);
  assert.ok(state.drawn && state.box.width > 0 && state.box.height > 0,
    `${where}: still drawn, with a box of its own`);
  const probes = await page.evaluate(() => window.__toolbarProbe());
  if (rebuilt) {
    assert.equal(probes.header, null, `${where}: the toolbar really was destroyed and rebuilt`);
    assert.equal(probes.control, null,
      `${where}: the control is one the app just built, not the element the author ticked`);
  } else {
    assert.equal(probes.header, 'author-ticked',
      `${where}: this gesture re-numbers the document rather than rebuilding the toolbar`);
  }
  return state;
}

/**
 * A real add, through the end-of-document toolbox the author uses: `+ section: sib`, the one add of
 * the family that runs the app's whole chrome refresh (spec D2's rebuild), as opposed to `+ section:
 * top`, which only re-numbers.
 */
async function addSiblingSection(where) {
  const before = await page.evaluate(() => document.querySelectorAll('#evidence > .ev-section').length);
  await page.evaluate(() => {
    document.querySelector('#evidence > [data-add-toolbox] button[data-action="add-section-sib"]').click();
  });
  await wait(350);
  const after = await page.evaluate(() => document.querySelectorAll('#evidence > .ev-section').length);
  assert.equal(after, before + 1, `${where}: the add added a top-level section`);
}

/** A real delete, through the section's own toolbox summoned by a real context menu. */
async function deleteSection(where) {
  const before = await page.evaluate(() => document.querySelectorAll('#evidence > .ev-section').length);
  await page.evaluate(() => {
    // The author's answer to the app's own delete question: a real author presses OK. The harness
    // cannot answer a native dialog, so the page answers its own confirm.
    window.confirm = () => true;
    const sections = [...document.querySelectorAll('#evidence > .ev-section')];
    const title = sections[sections.length - 1].querySelector(':scope > .ev-title > .ev-title-text');
    title.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 160, clientY: 200,
    }));
  });
  await wait(400);
  await page.evaluate(() => {
    const palette = document.querySelector(
      '#evidence > .ev-section-palette[data-section-palette]:not([data-palette-inert])',
    );
    palette.querySelector('[data-action="delete"]').click();
  });
  await wait(400);
  const after = await page.evaluate(() => document.querySelectorAll('#evidence > .ev-section').length);
  assert.equal(after, before - 1, `${where}: the delete removed a section`);
}

async function main() {
  try {
    // Before the page exists: the app must find a folder-capable browser, and the check must see
    // every folder ask the author's gestures produce.
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: FOLDER_STAND_IN });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await wait(400);
    await installReaders();

    // ---- A: drawn, in its place, and answering the pointer ---------------------------------
    const rendered = await page.evaluate(() => window.__autoSave());
    assert.equal(rendered.count, 1, 'the rendered toolbar holds exactly one Auto-save control');
    assert.ok(rendered.inActionsGroup, 'it sits in the toolbar action group, sharing the Save line');
    assert.ok(rendered.drawn, 'it is drawn, not left invisible or unrendered');
    assert.ok(rendered.box.width > 0 && rendered.box.height > 0,
      `it has a box of its own to click (${JSON.stringify(rendered.box)})`);
    assert.ok(rendered.box.left > rendered.saveBox.right, 'it comes after the Save button along the line');
    assert.ok(rendered.box.right <= rendered.stripBox.left + PIXEL_TOLERANCE,
      'and before the toolbar refusal strip');
    const saveCentre = (rendered.saveBox.top + rendered.saveBox.bottom) / 2;
    const controlCentre = (rendered.box.top + rendered.box.bottom) / 2;
    assert.ok(Math.abs(controlCentre - saveCentre) <= PIXEL_TOLERANCE,
      `it shares the Save button’s vertical centre, not a line of its own (${controlCentre - saveCentre})`);
    assert.equal(rendered.checked, false, 'the page loads with the control unticked');
    assert.equal(rendered.disabled, false, 'in a folder-capable browser it is available');
    assert.equal(rendered.name, 'Auto-save', 'and it carries its accessible name');
    assert.equal(rendered.title, AUTO_SAVE_SENTENCE, 'and the D1 sentence as its tooltip');

    const centre = (box) => [Math.round((box.left + box.right) / 2), Math.round((box.top + box.bottom) / 2)];
    await clickAt(...centre(rendered.box));
    const clicked = await page.evaluate(() => window.__autoSave());
    assert.equal(clicked.checked, true, 'a real pointer click ticks it');
    // .scratch/auto-save/03 (spec D3): the tick is the author's gesture, and the gesture is what
    // earns the folder. Only a real page can say the app asked the browser for a folder *from the
    // click* — jsdom has no user activation to observe.
    const asks = await page.evaluate(() => window.__folder.asks);
    assert.equal(asks.length, 1, 'the click asked for a folder exactly once');
    assert.equal(asks[0].fromAGesture, true,
      'and the browser was holding the author’s click when the app asked, which is the whole reason '
      + 'the tick asks and a timer never can');
    assert.deepEqual(asks[0].options, { mode: 'readwrite', id: 'evidence-root' },
      'with the one ask the app has always made for a folder');
    assert.equal((await page.evaluate(() => [...window.__folder.written.keys()])).length, 0,
      'an untouched document was given the folder, and nothing else');
    const kept = await page.evaluate(() => ({
      entries: window.__folder.store.size,
      folder: [...window.__folder.store.values()][0] && [...window.__folder.store.values()][0].name,
    }));
    assert.deepEqual(kept, { entries: 1, folder: 'chosen-by-the-author' },
      'and the folder the click chose is the one this page session keeps for the document');
    await clickAt(...centre(clicked.box));
    assert.equal((await page.evaluate(() => window.__autoSave())).checked, false,
      'and a second real click unticks it');

    // ---- B: the keyboard reaches it, and the space bar toggles it ---------------------------
    // The walk starts on the Save button rather than at the top of the document: the pointer clicks
    // above leave the browser's sequential-navigation starting point inside the toolbar, and the
    // author reading this row of controls Tabs from the same place.
    const stops = await walkFromSave(4);
    const at = stops.findIndex((stop) => stop.id === 'auto-save-toggle');
    assert.equal(at, 0, `the stop after the Save button is the control: ${JSON.stringify(stops)}`);
    assert.equal(stops.filter((stop) => stop.id === 'auto-save-toggle').length, 1,
      `it is one stop in the tab order, not two: ${JSON.stringify(stops)}`);
    assert.equal(stops[at + 1] && stops[at + 1].id, 'print-btn',
      'the stop after it is the next control in the toolbar');

    await tabToControl();
    await pressSpace();
    const spaced = await page.evaluate(() => window.__autoSave());
    assert.ok(spaced.focused, 'the Tab walk left the focus on the control');
    assert.equal(spaced.checked, true,
      'the space bar toggles it: the app’s key handling does not swallow the key');
    assert.deepEqual(await page.evaluate(() => window.__operationLines()), [],
      'and the toggle is not an operation — no click or key on it reported anything to the log');

    // ---- B2: in a real page, the tick writes at once ----------------------------------------
    // The folder was chosen by the first pointer click above, on a document nobody had changed, so
    // nothing has been written yet. Now the author adds a section — a real edit, through the
    // end-of-document toolbox — and ticks the control: no dialog stands between the click and the
    // document's own file appearing in that folder.
    await clickAt(...centre((await page.evaluate(() => window.__autoSave())).box)); // untick
    assert.deepEqual(await page.evaluate(() => ({
      files: [...window.__folder.written.keys()],
      lines: window.__operationLines(),
    })), { files: [], lines: [] }, 'a control unticked over an unchanged document wrote nothing');

    await addSiblingSection('the add that makes the change this block is about');
    const dirty = await page.evaluate(() => {
      const title = document.querySelector('#evidence > .ev-section .ev-title-text');
      title.textContent = 'A section named by the author';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      return document.getElementById('save-btn').textContent;
    });
    assert.equal(dirty, 'Save!', 'the page noticed the change, as it does for any other edit');
    const held = await page.evaluate(() => window.__documentBytes());

    await clickAt(...centre((await page.evaluate(() => window.__autoSave())).box)); // tick
    const wrote = await page.evaluate(() => {
      const name = location.pathname.split('/').pop();
      return {
        name,
        files: [...window.__folder.written.keys()],
        bytes: window.__folder.written.get(name) || '',
        save: window.__saveState(),
        lines: window.__operationLines(),
      };
    });
    assert.deepEqual(wrote.files, [wrote.name],
      `the tick wrote the document’s own file — ${wrote.name} — at once, in place`);
    assert.ok(wrote.bytes.includes('A section named by the author'), 'with the change in it');
    assert.equal(wrote.bytes, held, 'and exactly the bytes the page was holding');
    assert.deepEqual(wrote.save, ['Saved', false, false], 'and the page considers the document saved');
    // The add above reported itself as its own operation; the tick adds exactly one more pair to
    // the log, and it is a Save's pair. Nothing in the log names the Auto-save control at all.
    const reported = wrote.lines.filter((line) => /^Operation (started|finished):/.test(line));
    const saves = reported.filter((line) => /^Operation (started|finished): Save\b/.test(line));
    assert.equal(saves.length, 2, `one Save operation for the tick: ${JSON.stringify(reported)}`);
    assert.equal(saves[0], 'Operation started: Save', 'recorded as an ordinary Save');
    assert.match(saves[1], /^Operation finished: Save — success — Saved \d{2}:\d{2}:\d{2}$/);
    assert.equal(reported.filter((line) => /auto.?save/i.test(line)).length, 0,
      'and the toggle is never an operation, in a real page as in the portable suite');

    // ---- C: the tick outlives every toolbar the app rebuilds --------------------------------
    // The marker stamped on the live header and control is what proves the rebuild happened: an
    // element that still carries it is the one the author ticked, and a control whose state lived in
    // it would read unticked here (spec D2). `add section: sib` is the add that goes through the
    // app's whole chrome refresh; a delete re-numbers the document instead, and the control has to
    // hold its tick through that too.
    await page.evaluate(() => window.__markToolbar());
    await addSiblingSection('add');
    await assertSurvives('after an add that rebuilds the toolbar', { rebuilt: true });

    // A delete re-numbers the document and leaves the toolbar standing, so the marker is stamped on
    // the control the app just built before asking whether the author's tick is still there after it.
    await page.evaluate(() => window.__markToolbar());
    await deleteSection('delete');
    await assertSurvives('after a delete that re-numbers the document', { rebuilt: false });

    // The keyboard still works on the control the app just built.
    await tabToControl();
    await pressSpace();
    assert.equal((await page.evaluate(() => window.__autoSave())).checked, false,
      'the space bar unticks the rebuilt control too');
    await addSiblingSection('second add');
    const stillOff = await page.evaluate(() => window.__autoSave());
    assert.equal(stillOff.checked, false, 'and an unticked choice survives a rebuild as plainly as a ticked one');

    // One folder for the whole page session, however many times the author has toggled the control
    // since: the tick that chose it was the only gesture that needed to.
    const total = await page.evaluate(() => ({
      asks: window.__folder.asks.length,
      title: document.getElementById('auto-save-toggle').title,
    }));
    assert.equal(total.asks, 1, 'toggled half a dozen times, one folder dialog');
    assert.equal(total.title, AUTO_SAVE_SENTENCE,
      'and the control never stopped explaining itself on its way there');

    console.log('Chromium Auto-save control check passed');
  } finally {
    // Drops this check's tab and its throwaway browser context; the browser itself stays up.
    await page.close();
  }
}

await main();
