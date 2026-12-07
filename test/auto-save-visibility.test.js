// .scratch/auto-save/09 — a hidden tab catches up the moment the author comes back.
//
// A browser throttles a hidden tab's timers — about once a minute, harsher after several minutes,
// and not at all once the tab is frozen — and spec D10 says the schedule must not pretend
// otherwise. So the app makes no promise about what runs out of sight, and it does not try to
// defeat the throttling with a poll, a worker, or a flush on the way out. What it does promise is
// one rule heard at one signal: when the tab becomes visible again, a write that is **due or
// pending** runs then, with no new delay, unless one of the three blockers (D5) is still holding
// it — and the schedule is recomputed from the document's current state rather than from a due
// time armed before the tab went away.
//
// **What a portable check can and cannot pin here.** Real throttling is a browser behaviour no
// portable check reproduces: jsdom runs every timer on time, in a hidden tab as in a visible one.
// So these checks pin the *app's response to the visibility signal* — that a write which has come
// due out of sight is held as a **pending write** (spec D5: held by a blocker *or by the tab being
// hidden*) and runs on the return, at once — and never claim that the app saves reliably while the
// tab is hidden, which is exactly what D10 refuses to promise. The tab is hidden by defining the
// visibility properties on the document and dispatching the visibility event, and both are reversed
// afterwards, so no later check inherits a stuck hidden state.
//
// The session is the portable suite's fake folder-capable browser (Seam 1) with the folder already
// remembered, and the schedule on the check's own pair of numbers (Seam 2). Nothing here waits on
// the feature's real 15 or 60 seconds.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFileSystemEnv,
  documentHandleKey,
  loadSectionWithBody,
  recordWrites,
  tick,
} from './helpers.js';

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, the way the rename suite does. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/**
 * The two numbers of the schedule, set after load and before the change being tested (Seam 2). A
 * hidden-tab check always runs a long idle delay against a short wait, so "the returning tab wrote
 * at once" is a claim about the return, never a stopwatch on the delay.
 */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

/**
 * One page session in a folder-capable browser, on the check's own delays. The folder is already
 * remembered, so a tick is silent and writes nothing: the document booted clean, and a clean
 * document is never written. With `on` false the control is left as every page loads it —
 * unticked — which is what the unticked checks need.
 */
async function autoSaveSession({ rows = propertyRow(), idle = 1500, ceiling = 600000, on = true } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(rows, { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  if (on) {
    control.click();
    await tick();
    assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
    assert.equal(fs.env.writableOpens, 0, 'and a tick over an unchanged document wrote nothing');
  }
  assert.equal(control.checked, on, 'the control is where the author left it');

  // Every “when did it land” below is read off the folder seam, not off the moment a poll noticed
  // it: `writes[i].at` is the instant the app closed the file over, which no amount of load on the
  // machine running this suite can move.
  return { fs, control, writes: recordWrites(fs), ...app };
}

/** The one Auto-save control in the live page. */
function autoSaveControl(document) {
  const controls = document.querySelectorAll('#auto-save-toggle');
  assert.equal(controls.length, 1, 'the toolbar holds exactly one Auto-save control');
  return controls[0];
}

/** How the author reads the Save button: its label, its unsaved-changes light, its reachability. */
function saveReading(document) {
  const save = document.getElementById('save-btn');
  return [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled];
}

/** The bytes recorded on the document's own file, or null while nothing has been written. */
function written(fs) {
  return fs.env.files.has('index.html') ? fs.env.files.get('index.html') : null;
}

/** The one authored change every check starts from: the author's typing, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The window a returning tab's write has to land inside. Every session that names it is given an
// idle delay three times as long, so a delay the app re-armed can never land here by accident —
// which is what makes naming a window a claim rather than a formality. The claim is always made
// about the instant the write landed at the folder seam, never about the instant a poll saw it, so
// the polls below are only ever a budget for *whether* to keep waiting: `npm test` runs ninety-odd
// jsdom files at once and a poll's own sleeps are as late as that load makes them.
const NO_NEW_DELAY_MS = 1000;
// The one watching budget every check waits on — generous in wall-clock terms precisely because it
// decides nothing. What each check holds the app to is the `at` of the write, bounded by name.
const POLLS = 150;

/**
 * How long the app took to write from `start`, or null while nothing was written inside the
 * watching budget. The answer is the write's own moment (`writes[0].at`) minus `start`, so the
 * number a bound below compares is the app's, whatever the machine was doing meanwhile.
 */
async function timeToWrite(scene, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (scene.writes.length >= 1) return scene.writes[0].at - start;
    await wait(20);
  }
  return null;
}

/**
 * The same watch for a session that has already written once: the moment the bytes on the
 * document’s own file are no longer the bytes they were. Counting writers instead would say
 * nothing about *when*, and reading the file would find the first write standing there.
 */
async function timeToWriteAgain(scene, before, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const last = scene.writes.at(-1);
    if (last && last.bytes !== before) return last.at - start;
    await wait(20);
  }
  return null;
}

/**
 * End a session the way the brief demands: the control comes off, which disarms whatever is still
 * scheduled, and the window closes, so no check leaves a timer holding the event loop open.
 */
async function endSession(scene) {
  if (scene.control.checked) scene.control.click();
  await tick();
  scene.window.close();
}

// ---------------------------------------------------------------------
// The tab going out of sight and coming back, as the browser signals it
// ---------------------------------------------------------------------

/**
 * jsdom never changes its own visibility state (it reports `prerender`, which is not hidden), so a
 * check that wants a hidden tab defines both visibility properties on the document and dispatches
 * the event, exactly as a browser does. `restore` is true when coming back: it reverses both, so a
 * later check in this file cannot inherit a stuck hidden state.
 */
function setVisibility(scene, hidden) {
  const { document, window } = scene;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  document.dispatchEvent(new window.Event('visibilitychange'));
  if (!hidden) {
    delete document.visibilityState;
    delete document.hidden;
  }
  return document.visibilityState;
}

const hideTab = (scene) => setVisibility(scene, true);
const showTab = (scene) => setVisibility(scene, false);

/** The author's own reading of the state of the tab, as the app sees it. */
function tabIsHiddenForTheApp(document) {
  return document.visibilityState === 'hidden';
}

// ---------------------------------------------------------------------
// A write that came due out of sight
// ---------------------------------------------------------------------

test('a write whose due time arrives while the tab is out of sight is held, and the returning tab runs it at once', async () => {
  const scene = await autoSaveSession({ idle: 3000, ceiling: 600000 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick(); // the app's own unsaved-changes rule sees the change here
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the document is unsaved and the schedule is armed');

  hideTab(scene);
  assert.equal(tabIsHiddenForTheApp(scene.document), true, 'the tab is out of sight');
  assert.equal(written(scene.fs), null,
    'going out of sight starts no write of its own: the app never saves on the way out (D10)');

  // The idle delay runs out with the tab hidden. Whatever the browser would have done with the
  // timer, the app owes this write to the moment the author comes back, and to no earlier moment.
  await wait(3200);
  assert.equal(written(scene.fs), null,
    'the write came due out of sight and the app kept its hands off the file');
  assert.equal(scene.fs.env.writableOpens, 0, 'not even a writer was opened');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the Save button still says the change is unwritten');

  const start = Date.now();
  showTab(scene);
  assert.equal(tabIsHiddenForTheApp(scene.document), false, 'the tab is back in view');
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null,
    'the returning tab wrote the write it owed, with no new delay added');
  assert.ok(elapsed <= NO_NEW_DELAY_MS,
    'and it landed ' + `${elapsed === null ? 'never' : `${elapsed}ms`} after the tab came back,`
    + ' under an idle delay three times that long');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'and the bytes hold the change');
  assert.equal(scene.fs.env.writableOpens, 1,
    'exactly one writer on the document file: one change, one write, whatever the tab did');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads exactly what it reads after a press of Save');
  // The catch-up is an unattended write like any other (D8): it asks the author for nothing.
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'the returning tab opened no folder dialog');
  assert.equal(scene.fs.env.requestPermissionCalls, 0, 'and it requested no permission');

  await endSession(scene);
});

test('a document that went dirty while the tab was hidden is written as soon as the tab is visible, not after another idle delay', async () => {
  const scene = await autoSaveSession({ idle: 3000, ceiling: 600000 });

  hideTab(scene);
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the change made out of sight is an authored change like any other, and the red pulse stands');
  await wait(200);
  assert.equal(written(scene.fs), null, 'and out of sight it is not written');

  // Back in view 200ms into a 3000ms idle delay. The change never had its quiet moment, so the
  // returning tab writes it now rather than starting another idle wait for it.
  const start = Date.now();
  showTab(scene);
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null,
    'the returning tab wrote the change made out of sight instead of waiting out another idle delay');
  assert.ok(elapsed <= NO_NEW_DELAY_MS,
    `and it landed ${elapsed}ms after the tab came back, under an idle delay three times that long`);
  assert.ok(written(scene.fs).includes('Firefox 141'), 'and the bytes hold it');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer for it');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the author comes back to a Save button that says the work is written');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// What a return never writes on its own
// ---------------------------------------------------------------------

test('returning to a tab with the control unticked writes nothing, however dirty the document is', async () => {
  const scene = await autoSaveSession({ on: false, idle: 600, ceiling: 600000 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the document is dirty — dirtiness alone is never a reason to write');

  hideTab(scene);
  await wait(900); // past the idle delay this session was given, out of sight
  assert.equal(written(scene.fs), null, 'and out of sight the change stays unwritten');

  showTab(scene);
  await wait(400);
  assert.equal(written(scene.fs), null,
    'the returning tab found a change whose moment had long passed and wrote none of it: the author never asked');
  hideTab(scene);
  await wait(400);
  showTab(scene);
  await wait(400);

  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened at all');
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'and no folder was asked for');
  assert.equal(autoSaveControl(scene.document).checked, false, 'and the control stayed as the author left it');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the change stands unsaved, exactly as an unticked control has always left it');

  await endSession(scene);
});

test('a tab that comes back before the write is due writes nothing out of turn, and keeps the change’s own interval', async () => {
  const scene = await autoSaveSession({ idle: 500, ceiling: 600000 });
  const changed = Date.now();
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 143');
  await tick();

  hideTab(scene);
  await wait(100); // well inside the idle delay: nothing is due, and nothing is pending
  showTab(scene);
  await wait(100);
  assert.equal(written(scene.fs), null,
    'coming back is not a reason to write a document whose moment has not come — Auto-save is not a heartbeat');

  const elapsed = await timeToWrite(scene, changed);
  assert.notEqual(elapsed, null, 'the schedule the recomputed moment left behind still wrote the change');
  assert.ok(elapsed >= 500,
    `and it kept the idle delay the change was given, rather than firing early on the return (${elapsed}ms)`);
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer for the one change');

  await endSession(scene);
});

test('a write the hidden tab did manage to make is not made again on the return', async () => {
  const scene = await autoSaveSession({ idle: 1500, ceiling: 600000 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 144');
  await tick();

  hideTab(scene);
  // A write that lands out of sight — here the author’s own press of Save, in flight when they
  // switched away and finished there. (The app never holds the author’s save up for being unseen;
  // only its own timer is untrusted out of sight.)
  const pressedAt = Date.now();
  scene.document.getElementById('save-btn').click();
  const byHand = await timeToWrite(scene, pressedAt);
  assert.notEqual(byHand, null, 'the file was written while the tab was out of sight');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads what it reads after a press of Save');

  const start = Date.now();
  showTab(scene);
  await wait(500);
  assert.equal(scene.fs.env.writableOpens, 1,
    'the returning tab found the document caught up and wrote nothing again — one change, one write');
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'and it asked for no folder while doing so');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    `and the button still says written (${Date.now() - start - 500}ms of watching aside)`);

  await endSession(scene);
});

test('a hidden tab with nothing outstanding writes nothing when it becomes visible', async () => {
  const scene = await autoSaveSession();
  hideTab(scene);
  await wait(300);
  showTab(scene);
  await wait(300);
  hideTab(scene);
  await wait(300);
  showTab(scene);
  await wait(300);
  assert.equal(written(scene.fs), null,
    'a clean document is never written for coming back, however many times the author leaves and returns');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened at all');
  assert.equal(scene.fs.env.pickerCalls.length, 0,
    'and the returning tab asked for no folder — no dialog ever appears out of nowhere (D8)');
  assert.deepEqual(saveReading(scene.document), ['Save', false, false],
    'and the Save button never started saying anything about a write');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// How the return composes with the rest of the schedule
// ---------------------------------------------------------------------

/**
 * Open and close a composition, the way the composition-blocker suite drives it: ordinary bubbling
 * events are all the app’s document-level listener needs, and no check depends on an engine
 * actually composing text.
 */
const compositionEvent = (field, type) => new field.ownerDocument.defaultView.Event(type, {
  bubbles: true,
  cancelable: true,
});

test('a write a blocker holds is not run by visibility alone: the returning tab waits for the blocker', async () => {
  const scene = await autoSaveSession({ idle: 600, ceiling: 600000 });
  const field = scene.section.querySelector('.ev-prop-value');
  typeInto(field, 'Firefox 14');
  await tick();

  // A half-typed word is up — a **blocker** (D5) — and then the author switches tabs.
  field.dispatchEvent(compositionEvent(field, 'compositionstart'));
  hideTab(scene);
  await wait(800); // the idle delay runs out under both the composition and the hidden tab
  assert.equal(written(scene.fs), null, 'the write came due and was held — by the word and by the tab');

  showTab(scene);
  await wait(400);
  assert.equal(written(scene.fs), null,
    'coming back released the tab’s hold and nothing else: the word is still being composed, so still nothing is written');
  assert.equal(scene.fs.env.writableOpens, 0, 'not even a writer was opened while the blocker held it');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the Save button still says the change is unwritten');

  // The moment the last blocker lets go, the write that has been pending the whole time runs.
  const start = Date.now();
  field.dispatchEvent(compositionEvent(field, 'compositionend'));
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null,
    `the held write ran the instant the composition ended, with no new delay (${elapsed}ms, under a 600ms idle delay)`);
  assert.ok(elapsed <= NO_NEW_DELAY_MS,
    `and it landed ${elapsed}ms after the composition let go: the write a blocker was holding runs at `
    + 'that moment, with no delay re-armed in front of it');
  assert.equal(scene.fs.env.writableOpens, 1,
    'one write for the change and the two holds it passed through, not one per hold');
  assert.ok(written(scene.fs).includes('Firefox 14'), 'and the bytes hold the field as the author left it');

  await endSession(scene);
});

test('unticking and re-ticking while the tab is hidden does not queue two writes', async () => {
  const scene = await autoSaveSession({ idle: 1500, ceiling: 600000 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 145');
  await tick();

  hideTab(scene);
  scene.control.click(); // the author takes Auto-save off out of sight…
  await tick();
  assert.equal(autoSaveControl(scene.document).checked, false, 'and the control follows the author');
  const retick = Date.now();
  scene.control.click(); // …and puts it back on before coming back, which is a press of Save (D3)
  const onRetick = await timeToWrite(scene, retick);
  assert.notEqual(onRetick, null, 'that re-tick wrote the document once, out of sight');
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer for it');

  showTab(scene);
  await wait(600);
  assert.equal(scene.fs.env.writableOpens, 1,
    'and the returning tab queued no second write for the change that write already caught up');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document is written');

  await wait(1200); // far past both numbers the session was given
  assert.equal(scene.fs.env.writableOpens, 1, 'and nothing arrived late for the same change');

  await endSession(scene);
});

test('the catch-up does not stop the schedule: the next change is written on a fresh interval', async () => {
  const scene = await autoSaveSession({ idle: 500, ceiling: 600000 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 146');
  await tick();
  hideTab(scene);
  await wait(700); // the idle delay runs out out of sight
  assert.equal(written(scene.fs), null, 'held by the hidden tab');
  showTab(scene);
  const first = await timeToWrite(scene, Date.now());
  assert.notEqual(first, null, 'the returning tab wrote it');
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer for it');

  // And the schedule carries on from there, on the document’s current state: a change made after
  // the catch-up waits its own idle delay and then earns its own write.
  const afterFirstWrite = written(scene.fs);
  const second = Date.now();
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 147');
  await wait(100);
  assert.equal(scene.fs.env.writableOpens, 1,
    'the new change is not written out of turn by a schedule left over from before the tab went away');
  const arrived = await timeToWriteAgain(scene, afterFirstWrite, second);
  assert.notEqual(arrived, null, 'the second change was written on its own idle delay');
  assert.ok(arrived >= 500, `and it kept that delay (${arrived}ms)`);
  assert.equal(scene.fs.env.writableOpens, 2, 'one writer per change');
  assert.ok(written(scene.fs).includes('Firefox 147'), 'and the newest bytes hold the newest change');

  await endSession(scene);
});
