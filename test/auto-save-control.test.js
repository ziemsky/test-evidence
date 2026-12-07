// .scratch/auto-save/02 — the Auto-save control in the toolbar.
//
// What this pins is what the control *is* and what its state survives: one checkbox in the
// toolbar's action group after the Save button and before the refusal strip, with no visible
// text, an accessible name, a tooltip, and a ticked state that is the app's own and outlives
// every rebuild the toolbar goes through under the author's hand. When the tick writes is the
// Auto-save tickets' business: .scratch/auto-save/03 hands it the folder dialog and one save, and
// ticket 04 hands it a schedule. What a check here asks is what a toggle leaves untouched — the
// document's bytes, the Save button's truth, the log — not when the app decides to write.
//
// Everything runs on the portable suite's fake folder-capable browser (the same seam the save,
// in-place-save and unattended-save suites use), which reports the folder grant, counts the
// folder dialogs opened, records the bytes written to the document's own file, and lets a check
// reload the document the app itself wrote. Where a fact needs real layout — where the control
// actually sits on the toolbar's line, what a real Tab reaches, what the space bar really does —
// it is pinned in test/auto-save-control.chromium.js instead, never here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  addFirstSection,
  createFileSystemEnv,
  dispatchContextMenu,
  endAddAction,
  loadApp,
  loadPopulatedApp,
  operationLines,
  sectionAction,
  tick,
} from './helpers.js';

/** The one Auto-save control in the live page. Every check reaches it here. */
function autoSaveControl(document) {
  const controls = document.querySelectorAll('#auto-save-toggle');
  assert.equal(controls.length, 1, 'the toolbar holds exactly one Auto-save control');
  return controls[0];
}

/** The toolbar's action group, in the order the author reads it left to right. */
function actionGroup(document) {
  const actions = document.querySelector('#toolbar .toolbar-actions');
  assert.ok(actions, 'the toolbar groups its save controls');
  return actions;
}

test('the toolbar carries one Auto-save control between the Save button and the refusal strip', () => {
  const { document } = loadApp();
  const control = autoSaveControl(document);

  assert.equal(control.tagName, 'INPUT', 'the control is a checkbox, not a button wearing a checkbox');
  assert.equal(control.type, 'checkbox');
  assert.equal(control.parentElement, actionGroup(document),
    'it sits in the toolbar action group, sharing the gap and the line of the controls beside it');
  assert.deepEqual(
    [...actionGroup(document).children].map((node) => node.id),
    ['save-btn', 'auto-save-toggle', 'paste-status'],
    'it comes after Save and before the refusal strip',
  );
  assert.equal(control.checked, false, 'the page loads with Auto-save off');
});

/**
 * One page session in a folder-capable browser, driven the way its author drives it: a section
 * with a property row typed into, and nothing else. The document is dirty, no folder has been
 * chosen yet, and the app has written nothing — which is exactly the state a toggle must not
 * disturb.
 */
async function authorSession(loadOptions = {}) {
  const fs = createFileSystemEnv();
  const app = loadApp(undefined, { fs, ...loadOptions });
  await tick();
  const section = addFirstSection(app.document);
  sectionAction(section, 'add-property').click();
  section.querySelector('.ev-prop-value').textContent = 'Firefox 139';
  return { fs, section, ...app };
}

/** The document's own bytes, as the app's serializer sees them right now. */
function documentBytes(window) {
  return window.__evidence.serialize();
}

/**
 * The saved bytes read as a document rather than as a string: `serialize()` clones the whole
 * document element, so every saved evidence file carries this app's one inline <style> and
 * <script>, and their source names every control by id. Those two nodes are the program that
 * makes the file boot; everything else in the file is what the author saved.
 */
function savedMarkup(saved) {
  const savedDom = new JSDOM(saved).window.document;
  savedDom.querySelectorAll('script, style').forEach((node) => node.remove());
  return savedDom.documentElement.outerHTML;
}

/**
 * The load options that hand the page a storage area a check can count, installed the way the
 * placement and theme suites install one. The file:// window this suite otherwise loads has no
 * storage at all — reading `window.localStorage` there throws — so a check that only reads it back
 * proves nothing: an empty list is the answer to any question. Both key-value areas are installed
 * as Maps the check can enumerate, on an origin that really does have storage, so "the toggle
 * added no key" is a claim about a place the app could have written.
 */
function storableAreas() {
  const store = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  });
  const area = new Map();
  const session = new Map();
  return {
    url: 'https://evidence.test/auto-save.html',
    beforeParse(window) {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: store(area) });
      Object.defineProperty(window, 'sessionStorage', { configurable: true, value: store(session) });
    },
  };
}

/** Every key the page can keep between loads, in whichever storage it keeps them. */
function storageKeys(window) {
  const keys = [];
  for (const area of ['localStorage', 'sessionStorage']) {
    const storage = window[area];
    for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
  }
  return keys;
}

test('the control shows no visible text and is named Auto-save', () => {
  const { document } = loadApp();
  const control = autoSaveControl(document);

  assert.equal(control.getAttribute('aria-label'), 'Auto-save',
    'a screen reader reads the control as exactly the feature it turns on');
  assert.equal(document.querySelector('label[for="auto-save-toggle"]'), null,
    'no visible label accompanies it');
  assert.equal(control.textContent, '', 'and the control itself carries no text');
  assert.ok(!document.getElementById('toolbar').textContent.includes('Auto-save'),
    'the word appears nowhere in the rendered toolbar text');
  assert.deepEqual(
    [...document.getElementById('toolbar').querySelectorAll('button')].map((button) => button.textContent),
    ['Save', 'Print', '☾'],
    'the toolbar shows only the labels it showed before the control arrived',
  );
});

// D1, verbatim: the sentence is the whole promise, and it is said the same way before and after
// the author ticks — the tooltip is not a status line, and it never changes as the feature lands.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

test('an available control explains itself in its tooltip', () => {
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = autoSaveControl(document);

  assert.equal(control.disabled, false, 'a folder-capable browser may turn Auto-save on');
  assert.equal(control.title, AUTO_SAVE_SENTENCE, 'and reads exactly the D1 sentence');
});

test('the tooltip is the same sentence ticked or unticked', () => {
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = autoSaveControl(document);
  const unticked = control.title;

  control.click();
  assert.equal(control.checked, true, 'the tick registers');
  assert.equal(control.title, unticked, 'and the sentence does not move');

  control.click();
  assert.equal(control.checked, false, 'unticking registers');
  assert.equal(control.title, unticked, 'and the sentence is still the same one');
});

test('every page load starts unticked: a bare page, a populated document, and one the app just wrote', async () => {
  assert.equal(autoSaveControl(loadApp().document).checked, false,
    'the bare page an author opens first');
  assert.equal(autoSaveControl(loadPopulatedApp().document).checked, false,
    'the populated document this repo generates');

  const scene = await authorSession();
  const control = autoSaveControl(scene.document);
  control.click();
  assert.equal(control.checked, true, 'the author turned it on in the page they were in');

  scene.document.getElementById('save-btn').click();
  await tick();
  const written = scene.fs.env.files.get('index.html');
  assert.ok(written.includes('Firefox 139'), 'that Save wrote the document into the chosen folder');

  const reopened = loadApp(written, { fs: scene.fs });
  assert.equal(autoSaveControl(reopened.document).checked, false,
    'the same document, reloaded from the bytes the app itself wrote, opens unticked');
});

test('the choice is kept nowhere the next page could read: not in storage and not in the saved bytes', async () => {
  const scene = await authorSession(storableAreas());

  // The area has to be live before "no new key" means anything. The app's own write — the
  // appearance the author chose — is the proof: it lands in storage, so a key for Auto-save would
  // have shown up in the same list.
  scene.document.getElementById('theme-toggle').click();
  await tick();
  const keysBefore = storageKeys(scene.window);
  assert.ok(keysBefore.length > 0, 'the app itself can write to browser storage; the areas are live');

  const control = autoSaveControl(scene.document);
  control.click();
  assert.equal(control.checked, true, 'the tick registers');
  assert.deepEqual(storageKeys(scene.window), keysBefore, 'and reaches no browser storage');
  assert.deepEqual(storageKeys(scene.window).filter((key) => /auto/i.test(key)), [],
    'no storage key names it');

  scene.document.getElementById('save-btn').click();
  await tick();
  const saved = savedMarkup(scene.fs.env.files.get('index.html'));
  assert.equal(/auto[- ]?save/i.test(saved), false, 'the saved document says nothing about Auto-save');
  assert.equal(/<input[^>]*checkbox/i.test(saved), false, 'no checkbox reached the file');
  assert.equal(saved.includes('data-chrome'), false,
    'and nothing chrome-marked — the control included — was persisted');
});

test('ticking and unticking change the document only through the save the tick makes', async () => {
  const scene = await authorSession();
  const control = autoSaveControl(scene.document);
  const save = scene.document.getElementById('save-btn');
  const reading = () => [
    documentBytes(scene.window),
    save.textContent,
    save.classList.contains('has-unsaved-changes'),
    save.disabled,
    control.checked,
  ];
  const before = reading();
  const logged = scene.window.__operationLogs.length;

  control.click();
  await tick();
  const ticked = reading();
  control.click();
  await tick();
  const unticked = reading();

  assert.deepEqual(before.slice(1), ['Save!', true, false, false],
    'the session starts with an unwritten change and an empty control');
  // .scratch/auto-save/03 (spec D3) changed what a tick does: it is the author's gesture that earns
  // the folder grant, so it asks for the folder and writes what is outstanding. Three things it
  // still never does are what the rest of this check pins: it does not touch the document, it does
  // not download, and it does not report the toggle as an operation.
  assert.equal(ticked[0], before[0], 'the tick leaves the document in the page byte for byte as it was');
  assert.deepEqual(ticked.slice(1), ['Saved', false, false, true],
    'a tick turns the outstanding change into a saved one, and ticks the control');
  assert.equal(unticked[0], before[0], 'and unticking leaves that document exactly where it was');
  assert.deepEqual(unticked.slice(1), ['Saved', false, false, false],
    'with the control back off and the write it already made left standing');
  assert.ok(before[0].includes('Firefox 139'), 'the document in the page is still the author’s');
  assert.equal(scene.fs.env.pickerCalls.length, 1,
    'the tick opened the one folder dialog this session had never had');
  assert.equal(scene.fs.env.writableOpens, 1, 'and the folder saw exactly one write for it');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'nothing was downloaded');
  const reported = operationLines(scene.window, logged);
  assert.equal(reported.length, 2, 'the toggle is not an operation: the only report is the save it drove');
  assert.equal(reported[0], 'Operation started: Save');
  assert.match(reported[1], /^Operation finished: Save — success — Saved \d{2}:\d{2}:\d{2}$/,
    'recorded as an ordinary Save, in a Save’s own words');
});

// D2 — the failure this ticket exists to prevent. The toolbar is destroyed and rebuilt wholesale on
// a chrome refresh, so a control that carries the author's choice in the element loses it silently
// the first time the author adds a section, and every hand-click test still passes. Each check below
// performs a gesture that really does rebuild the toolbar (or really does re-number the document),
// shows that it happened, and then asks whether Auto-save is still on.
/** A session with a second section to move rows between and delete. */
async function rebuildSession() {
  const scene = await authorSession();
  endAddAction(scene.document, 'add-section-top');
  await tick();
  const sections = [...scene.document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(sections.length, 2, 'the session has two top-level sections to work with');
  return { ...scene, sections };
}

/** The numbers the author sees, in document order — what a re-numbering changes. */
function numbers(document) {
  return [...document.querySelectorAll('#evidence .ev-num')].map((num) => num.textContent);
}

/** The author's gesture: one press of the control, and the control it left ticked. */
function tickControl(document) {
  const control = autoSaveControl(document);
  control.click();
  assert.equal(control.checked, true, 'the author pressed the control and it ticked');
  return control;
}

/**
 * What every rebuild check ends with: still one control, still ticked, still available, still named —
 * and when the gesture really did rebuild the toolbar, not the node the author ticked. That last
 * assertion is the difference between state the app holds and state that only looked like it did.
 */
function assertSurvives(document, ticked, gesture, { rebuilt = false } = {}) {
  const control = autoSaveControl(document);
  assert.equal(control.checked, true, `Auto-save is still ticked ${gesture}`);
  assert.equal(control.disabled, false, `and still available ${gesture}`);
  assert.equal(control.getAttribute('aria-label'), 'Auto-save', `and still named ${gesture}`);
  assert.equal(control.parentElement, actionGroup(document), `and still in the action group ${gesture}`);
  if (rebuilt) {
    assert.notEqual(control, ticked,
      `${gesture}: the control is one the app just built, not the element the author ticked`);
  }
  return control;
}

test('the control keeps its tick through the toolbar rebuild an add makes', async () => {
  const scene = await rebuildSession();
  const ticked = tickControl(scene.document);
  const toolbar = scene.document.getElementById('toolbar');
  const added = scene.document.querySelectorAll('#evidence > .ev-section').length;

  sectionAction(scene.sections[0], 'add-section-sib').click();
  await tick();

  assert.notEqual(scene.document.getElementById('toolbar'), toolbar,
    'an add rebuilds the whole toolbar under the author’s hand');
  assert.equal(scene.document.querySelectorAll('#evidence > .ev-section').length, added + 1,
    'and the add added a section');
  assertSurvives(scene.document, ticked, 'after an add', { rebuilt: true });
});

test('the control keeps its tick through the toolbar rebuild a move makes', async () => {
  const scene = await rebuildSession();
  const ticked = tickControl(scene.document);
  const toolbar = scene.document.getElementById('toolbar');
  const row = scene.sections[0].querySelector('.ev-property');
  const body = scene.sections[1].querySelector(':scope > .ev-body');

  assert.equal(scene.window.__evidence.moveElement(row, body, null), true, 'the move happened');
  await tick();

  assert.notEqual(scene.document.getElementById('toolbar'), toolbar,
    'a move rebuilds the whole toolbar under the author’s hand');
  assert.equal(row.parentElement, body, 'and the row is in the other section now');
  assertSurvives(scene.document, ticked, 'after a move', { rebuilt: true });
});

test('the control keeps its tick through a delete and the re-numbering that follows it', async () => {
  const scene = await rebuildSession();
  scene.window.confirm = () => true; // section delete asks the author first; here the answer is yes
  const ticked = tickControl(scene.document);
  const before = numbers(scene.document);

  sectionAction(scene.sections[1], 'delete').click();
  await tick();

  assert.notDeepEqual(numbers(scene.document), before, 'the delete re-numbered the document');
  assertSurvives(scene.document, ticked, 'after a delete');
});

test('the control keeps its tick through the change that re-numbers the document', async () => {
  const scene = await rebuildSession();
  const ticked = tickControl(scene.document);
  const before = numbers(scene.document);

  sectionAction(scene.sections[0], 'add-section-sub').click();
  await tick();

  assert.deepEqual(numbers(scene.document), ['1', '1.1', '2'], 'the new section re-numbered the document');
  assertSurvives(scene.document, ticked, 'after a re-numbering');
});

// D15: the control is an ordinary focusable checkbox. What the app must contribute is only that it
// leaves the control alone — no shortcut of its own, and no part of the document's key handling
// swallowing the key the author uses to toggle it. That the space bar really does flip a checkbox,
// and that the control is exactly one Tab stop, are browser behaviour, and are pinned for real in
// test/auto-save-control.chromium.js.
const ADD_KEYS = ['e', 'u', 'g', 'm', 'd', 'y', 'o', 'l', 'r'];

function pressKey(window, target, { key, ctrlKey = false }) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key, ctrlKey, bubbles: true, cancelable: true,
  }));
}

test('the control takes focus, sits in the tab order, and is not given a shortcut of its own', async () => {
  const scene = await authorSession();
  const control = autoSaveControl(scene.document);

  assert.equal(control.hasAttribute('tabindex'), false, 'a plain checkbox is a tab stop on its own');
  assert.ok(control.tabIndex >= 0, 'and the app did not take it out of the order');
  control.focus();
  assert.equal(scene.document.activeElement, control, 'it holds focus when the author reaches it');

  const logged = scene.window.__operationLogs.length;
  const before = documentBytes(scene.window);
  const sections = scene.document.querySelectorAll('#evidence > .ev-section').length;

  for (const key of [' ', 'Enter', 'Escape', 'a', 's', 't', 'x']) {
    pressKey(scene.window, control, { key });
  }
  await tick();

  assert.equal(control.checked, false, 'no key turns Auto-save on');
  assert.equal(documentBytes(scene.window), before, 'and none of them touched the document');
  assert.equal(scene.document.querySelectorAll('#evidence > .ev-section').length, sections,
    'nor added anything to it');
  assert.deepEqual(operationLines(scene.window, logged), [], 'nor reported anything to the log');
});

test('the app does not swallow the space bar the author toggles the control with', () => {
  const scene = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = autoSaveControl(scene.document);
  control.focus();

  const event = new scene.window.KeyboardEvent('keydown', {
    key: ' ', bubbles: true, cancelable: true,
  });
  control.dispatchEvent(event);

  assert.equal(event.defaultPrevented, false,
    'the key is left to the browser, which is what flips a checkbox');
  assert.equal(control.checked, false, 'and the app did not toggle it by hand either');
});

test("the app's shortcuts and Escape keep behaving exactly as they did, with the control focused", async () => {
  const scene = await authorSession();
  // The live control, focused, every time: some of these gestures rebuild the toolbar, and the
  // author's hand stays on the control they are looking at, not on the node that has gone away.
  const pressAtControl = (init) => {
    const control = autoSaveControl(scene.document);
    control.focus();
    pressKey(scene.window, control, init);
  };

  // Escape: nothing armed, nothing open, so nothing happens — and Auto-save stays off.
  pressAtControl({ key: 'Escape' });
  await tick();
  assert.equal(autoSaveControl(scene.document).checked, false, 'Escape does not touch the control');

  // The add shortcuts still land: Ctrl+E makes the section the key has always made.
  const sections = scene.document.querySelectorAll('#evidence > .ev-section').length;
  pressAtControl({ key: 'e', ctrlKey: true });
  await tick();
  assert.equal(scene.document.querySelectorAll('#evidence > .ev-section').length, sections + 1,
    'Ctrl+E added its section with the control focused');

  // And the Save shortcut still saves, exactly as it does with the focus anywhere else.
  scene.document.getElementById('save-btn').click();
  await tick();
  const dialogs = scene.fs.env.pickerCalls.length;
  const written = scene.fs.env.writableOpens;
  pressAtControl({ key: 's', ctrlKey: true });
  await tick();
  assert.equal(scene.fs.env.writableOpens, written + 1, 'Ctrl+S drove the save path again');
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'without asking for a folder a second time');
  assert.equal(autoSaveControl(scene.document).checked, false,
    'and the Save shortcut is not a way to turn Auto-save on');

  // The branch of Escape that does something, with the author's hand on the control rather than in
  // the document: the palette a right-click opened closes, exactly as it closes with focus anywhere
  // else, and the tick the author had just put on the control is left where they put it.
  const control = autoSaveControl(scene.document);
  control.click();
  assert.equal(control.checked, true, 'the author ticked Auto-save first');
  dispatchContextMenu(scene.window, scene.section.querySelector(':scope > h2.ev-title'));
  assert.equal(scene.section.hasAttribute('data-palette-active'), true,
    'a right-click on the section title opened its palette');
  pressAtControl({ key: 'Escape' });
  await tick();
  assert.equal(scene.section.hasAttribute('data-palette-active'), false,
    'Escape answered the key from the control and closed the palette');
  assert.equal(
    scene.document.querySelector('#evidence > .ev-section-palette').hasAttribute('data-palette-visible'),
    false, 'and took the palette off the page');
  assert.equal(autoSaveControl(scene.document).checked, true,
    'and left the author\'s choice exactly where they left it');
});

test('every keyboard shortcut the app has leaves the control as the author left it', async () => {
  const scene = await authorSession();
  autoSaveControl(scene.document).focus();

  for (const key of ADD_KEYS) pressKey(scene.window, autoSaveControl(scene.document), { key, ctrlKey: true });
  await tick();

  assert.equal(autoSaveControl(scene.document).checked, false, 'no add shortcut reaches the control');

  autoSaveControl(scene.document).click();
  assert.equal(autoSaveControl(scene.document).checked, true, 'the author did turn it on');
  for (const key of ADD_KEYS) pressKey(scene.window, autoSaveControl(scene.document), { key, ctrlKey: true });
  await tick();
  assert.equal(autoSaveControl(scene.document).checked, true, 'and none of them turns it back off');
});
