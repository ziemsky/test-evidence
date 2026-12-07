// .scratch/auto-save/11 — a write the folder refuses keeps trying, and says so once.
//
// Two failures read alike and are nothing alike (spec D7), and the portable suite pins both of them
// on the same fake folder-capable browser so the pair cannot drift apart. A **folder grant** gone is
// fatal: only an author's gesture can win it back, so Auto-save switches itself off (pinned in
// test/auto-save-permission-lost.test.js). A **write** that failed over a folder that is still in
// hand is not: the control stays ticked and available, the document stays flagged as unsaved so the
// Save button keeps standing red, and the next quiet moment tries again. If attempts keep failing,
// the app says so — once per run of failures, in the one place it says anything visible, the amber
// refusal strip the toolbar already carries for a refused paste.
//
// Everything observable here is on the two existing seams: Seam 1's fake folder-capable browser, told
// to make its next write throw and counting the attempts it was asked for, and Seam 2's two schedule
// numbers, so nothing here waits on the real 15 or 60 seconds. The one exception is the refusal's own
// lifetime, which the app holds as a real 12 seconds like every other refusal, and the check that
// pins it waits it out on purpose — the same discipline as test/paste-rejection-feedback.test.js,
// which this file follows for everything about the strip. That wait buys the only claim this ticket
// makes that no shortened delay can reach: an amber warning nobody ever clears is one the author
// learns to ignore, so a failure sentence that outstayed the app's other refusals would be a new
// piece of scenery rather than a warning.
//
// **How the “when” below is read.** `npm test` fans every check file into its own process, one per
// core, next to whatever else the box is running; a wall-clock sleep or a poll's own
// `setTimeout(…, 20)` step then lands a second or more late. So no bound here is a stopwatch. Every
// moment a check holds the app to is stamped by the app itself: `recordWrites` for the instant a file
// was closed over, `recordRefusals` below (its sibling at the same seam, since a refused write leaves
// no file behind) for the instant the folder threw, and `recordTimers` for the delay the app asked
// the browser to wait for and the instant that timer ran — including the strip's own
// `clearPasteStatus`, armed the turn a refusal is written, which is the only thing that ends one.
// The polls are budgets that decide *that* something happened and never *when*. Where a bound has to
// cover the app's own work rather than its promises — the room between a timer running and the file
// being closed over, say — it is taken as work, from the CPU marks the seams stamp alongside their
// instants: a saturated box turns the same work into more elapsed time and never into more work.
// Where the control and the sentence actually sit in a real
// toolbar is the real-browser suite's business (ticket 15 extends
// test/auto-save-control.chromium.js with that), not this file's.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appSource,
  assertArmedForDelay,
  assertWroteWithinSaveWork,
  assertWroteWithoutWaiting,
  createFileSystemEnv,
  cpuMicros,
  documentHandleKey,
  loadSectionWithBody,
  operationLines,
  recordTimers,
  recordWrites,
  tick,
} from './helpers.js';

// D7's sentence, verbatim: the words the app owes the author once a run of failures is a run.
const FAILURE_SENTENCE = 'Auto-save could not write the file — your changes are not saved.';

// D1's sentence: the words the control keeps saying for itself, failure or no failure.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

// D6's third grey reason, which belongs to a lost grant (ticket 10) and never to a failed write.
const PERMISSION_LOST = 'Auto-save is off because the folder permission was lost. Press Save to '
  + 'choose the folder again.';

// The window a refusal stays up, mirrored from the app and pinned by the paste-refusal suite. This
// file waits one out on purpose — see the check below on why that promise is only worth pinning in
// real time. It is written as a number the check reads, so a longer window lengthens the wait too,
// and the patience around it is wider than the window: this suite runs the whole app under a loaded
// machine, and a timer that fires late is the machine, not a broken promise.
const REFUSAL_WINDOW_MS = 12000;

// The room the app is allowed between the folder refusing a write and the strip arming its own clear
// for the sentence that refusal earned: the same task, with only the failure’s log entry and the
// sentence written in between. It is measured in work rather than in waiting, against the widest turn
// this app has — one save — because work, unlike the clock, is the same at any load.
const REFUSAL_TURN_CPU_MS = 400;

// The two numbers of the schedule (Seam 2) every check here runs on: a quiet moment short enough for
// a portable check to wait out, and a ceiling far enough behind it that nothing here leans on it.
const IDLE_MS = 120;
const CEILING_MS = 60000;

// The one watching budget every check waits on, with the step it watches at. It decides only *that*
// a fact has arrived — never when it arrived, which is what the seams below are for — so a loaded box
// can stretch a wait almost arbitrarily and still be telling the truth about the app.
const POLLS = 150;
const POLL_STEP_MS = 20;

// The refusal-window check's own watch, in the same spirit: it has to outlast the app's clear by more
// than the machine can run that clear late, and it decides only that the strip went quiet. The bound
// on the window itself is the app's armed timer, not this number.
const WINDOW_WATCH_STEP_MS = 50;
const WINDOW_WATCH_TRIES = (REFUSAL_WINDOW_MS + 8000) / WINDOW_WATCH_STEP_MS;

/**
 * Every write the folder refused, in order, each as the instant the folder layer threw. The sibling of
 * `recordWrites` at the same seam: a failed write leaves no file behind, so without this the only
 * “when” it offers is the moment a poll happened to notice its fuse had blown — a fact about the
 * machine running this suite rather than about the app.
 */
function recordRefusals(fs, name = 'index.html') {
  const refusals = [];
  const folder = fs.env.pickedDir;
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (entryName, options) => {
    const file = await fileOf(entryName, options);
    if (entryName !== name) return file;
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      try {
        return await writableOf();
      } catch (err) {
        refusals.push({ at: Date.now(), cpu: cpuMicros(), message: err && err.message });
        throw err;
      }
    };
    return file;
  };
  return refusals;
}

/**
 * The refusals the strip has spoken, in order. A refusal arms its own clear in the same turn it is
 * written, so that timer is the sentence's own clock: `armedAt` is the instant the strip said it,
 * `delay` the window it asked for, `firedAt` the instant it ran, and `cancelledAt` is set when the
 * app took it down early. It is the only “when” a refusal leaves behind that no poll can move.
 */
function refusalClears(timers) {
  return timers.filter((timer) => timer.name === 'clearPasteStatus');
}

/** Every timer the unattended schedule armed, in the order it armed them. */
function scheduleTimers(timers) {
  return timers.filter((timer) => timer.name === 'runScheduledAutoSave');
}

/**
 * The retry a failed write left behind, and the attempt it answers: the last schedule timer armed,
 * and the last one to have run before that. An idle delay and a spin differ in the delay the app
 * asked the browser for, which is exactly what these two entries record.
 */
function retryBehindFailure(timers) {
  const armed = scheduleTimers(timers);
  const retry = armed.at(-1) || null;
  const failed = (retry
    ? armed.filter((timer) => timer !== retry && timer.firedAt !== null && timer.firedAt <= retry.armedAt)
    : []
  ).at(-1) || null;
  return { retry, failed };
}

/**
 * “The first failure of a fresh run is silent”, stated on the app's own moments: the run's failures in
 * the order the folder refused them, and the instant the sentence went up. A run speaks on its second
 * failure, so the sentence came no earlier than a whole quiet moment after the failure before it — a
 * first failure that spoke would put the strip up inside that moment, and would arm a second clear.
 */
function assertFirstFailureWasSilent(scene, since, label) {
  const run = scene.refusals.filter((refusal) => refusal.at >= since);
  assert.ok(run.length >= 2, 'the fresh run reached the second failure its sentence waits on');
  const spoken = refusalClears(scene.timers).filter((timer) => timer.armedAt >= since);
  assert.equal(spoken.length, 1, 'and the fresh run spoke exactly once');
  assert.ok(spoken[0].armedAt >= run[1].at,
    'the sentence went up with the run’s second failure');
  const turn = (spoken[0].armedCpu - run[1].cpu) / 1000;
  assert.ok(turn <= REFUSAL_TURN_CPU_MS,
    `within ${Math.round(turn)}ms of CPU of it — the strip speaks when the failure happens, and all `
    + `that stands between the folder throwing and the sentence arming its own clear is the failure’s `
    + `own log entry and the sentence, against the ${REFUSAL_TURN_CPU_MS}ms of work one save costs`);
  assert.ok(spoken[0].armedAt >= run[0].at + IDLE_MS - 1,
    `${label}: the sentence arrived ${spoken[0].armedAt - run[0].at}ms after the failure before it, a `
    + `whole ${IDLE_MS}ms quiet moment away and never on a hiccup`);
}

// The one paste refusal this file needs, to ask how the two senders share the one strip. A
// recognized element payload with nothing armed is the shortest route to it, and it is the same
// refusal the paste suite reports at that seam.
function runNativePaste(window, values) {
  const entries = new Map(Object.entries(values));
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      types: [...entries.keys()],
      setData(type, value) { entries.set(type, value); },
      getData(type) { return entries.get(type) || ''; },
    },
  });
  window.document.dispatchEvent(event);
}

const ELEMENT_ON_THE_CLIPBOARD = {
  'text/plain': 'test-evidence-element/v1:{"app":"test-evidence","version":1,'
    + '"payload":{"type":"comment","text":"a sentence from elsewhere"}}',
};

// Escape reaches the app the way a real keypress does: one bubbling keydown from wherever the author
// was, with no element of the app called directly — the same shape the paste-refusal suite drives.
function pressEscape(window, target = window.document) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
}

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, as the schedule suite does. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/** The two numbers of the schedule, set after load and before the change being tested (Seam 2). */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

/** The one Auto-save control in the live page. */
function autoSaveControl(document) {
  const controls = document.querySelectorAll('#auto-save-toggle');
  assert.equal(controls.length, 1, 'the toolbar holds exactly one Auto-save control');
  return controls[0];
}

/** How the author reads the control: on or off, reachable or not, and what it says about itself. */
function controlReading(document) {
  const control = autoSaveControl(document);
  return [control.checked, control.disabled, control.title];
}

/** How the author reads the Save button: its label, its unsaved-changes light, its reachability. */
function saveReading(document) {
  const save = document.getElementById('save-btn');
  return [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled];
}

/** The toolbar's one refusal line, and what it has to say. */
function stripReading(document) {
  const regions = document.querySelectorAll('#paste-status');
  assert.equal(regions.length, 1, 'the toolbar still carries exactly one refusal line');
  const region = regions[0];
  return [region.textContent, region.classList.contains('ev-paste-status-flash')];
}

/** The bytes recorded on the document's own file, or null while nothing has been written. */
function written(fs) {
  return fs.env.files.has('index.html') ? fs.env.files.get('index.html') : null;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll for a condition the app reaches asynchronously. The polls run far longer than the delay the
 * check asked the app for, so a loaded machine never turns a green app red by running one of its
 * timers late; what the check holds the app to is that it did the thing at all.
 */
async function until(label, fn, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return true;
    await wait(POLL_STEP_MS);
  }
  assert.fail(label);
}

/** Type into a field the way the other suites do: the text the author types, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

/**
 * Make the folder refuse every write, for as long as the returned stopper is not called. The fake
 * browser has one fuse (`failNextWrite`); a run of failures needs it re-lit between attempts, and
 * the poll is what re-lights it. The stopper always runs before the check ends, so no interval
 * outlives the check that armed it.
 */
function refuseEveryWrite(fs, message = 'disk full') {
  const timer = setInterval(() => {
    if (fs.env.failNextWrite === null) fs.env.failNextWrite = message;
  }, 5);
  return () => {
    clearInterval(timer);
    fs.env.failNextWrite = null;
  };
}

/**
 * jsdom never changes its own visibility state (it reports `prerender`, which is not hidden), so a
 * check that wants a hidden tab defines both visibility properties on the document and dispatches
 * the event, exactly as a browser does — the same shape test/auto-save-visibility.test.js uses, and
 * reversed on the way back so no later check inherits a stuck hidden state. Like that file, this one
 * never claims the app saves reliably *while* hidden: jsdom runs every timer on time, hidden or not,
 * so what a check can pin is the app's response to the visibility signal.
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
}

const hideTab = (scene) => setVisibility(scene, true);
const showTab = (scene) => setVisibility(scene, false);

/**
 * One page session in a folder-capable browser with Auto-save on and one change already written to
 * disk: so that "the bytes on disk are unchanged" means something real later — the file the app
 * wrote, not an empty folder. The folder was remembered before the page booted, so the tick is
 * silent, and the schedule runs on the check's own short delays.
 */
async function sessionWithOneWrite({ idle = IDLE_MS, ceiling = CEILING_MS } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(propertyRow(), { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  // Installed before anything the checks go on to bound: what the app asks the browser to wait for,
  // when each of those timers ran, when a file was closed over, and when the folder refused one.
  // Every “when” below is read off these, never off the moment a poll happened to notice it.
  const timers = recordTimers(app.window);
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
  assert.deepEqual(controlReading(app.document), [true, false, AUTO_SAVE_SENTENCE],
    'Auto-save is on, available, and explaining itself');

  typeInto(app.section.querySelector('.ev-prop-value'), 'Firefox 139.0');
  await tick();
  await until('the first scheduled write landed', () => written(fs) !== null
    && written(fs).includes('Firefox 139.0'));
  assert.deepEqual(saveReading(app.document), ['Saved', false, false], 'and the document caught up');

  return { fs, control, timers, writes: recordWrites(fs), refusals: recordRefusals(fs), ...app };
}

/**
 * The same session at the moment the author has made one change and the folder has refused the
 * write it reached for. Returns once the attempt has happened — the fuse the fake browser holds is
 * the signal that it did, since `createWritable` is what throws.
 */
async function writeRefused(scene, { version = 'Firefox 140', message = 'disk full' } = {}) {
  const attempts = scene.fs.env.queryPermissionCalls;
  scene.fs.env.failNextWrite = message;
  typeInto(scene.section.querySelector('.ev-prop-value'), version);
  await tick(); // the app counts the change here and arms the schedule for it
  await until('the scheduled write reached the file and the disk refused it',
    () => scene.fs.env.failNextWrite === null);
  await tick();
  return attempts;
}

// ---------------------------------------------------------------------
// One failed write: nothing about the control, and everything about the document
// ---------------------------------------------------------------------

test('a failed unattended write leaves the control ticked and available, and leaves the bytes on disk exactly as the last write left them', async () => {
  const scene = await sessionWithOneWrite();
  const bytes = written(scene.fs);

  await writeRefused(scene);

  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'the control is untouched: on, available, and saying the same thing about itself (U24)');
  assert.equal(written(scene.fs), bytes,
    'the file still holds exactly the bytes of the write that came before: the failed one wrote nothing');
  assert.ok(!written(scene.fs).includes('Firefox 140'), 'and the author’s newest change is not in it');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the Save button still stands red for the unwritten change — the only persistent signal (U39)');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [],
    'a write that failed downloads nothing and leaves the session in its folder');
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'and it asked for no folder on the way');

  scene.control.click(); // take the control off, so no timer outlives the check
  await tick();
});

test('each failed write is recorded in the operation log as a failed unattended save', async () => {
  const scene = await sessionWithOneWrite();
  const logged = scene.window.__operationLogs.length;

  await writeRefused(scene, { message: 'disk full' });

  assert.deepEqual(operationLines(scene.window, logged), [
    'Operation started: Auto-save',
    'Operation finished: Auto-save — error — Auto-save failed — disk full',
  ], 'the started/finished pair every operation leaves, in the unattended-save names of D11, with the '
    + 'disk’s own words as the reason');

  scene.control.click();
  await tick();
});

test('one failure says nothing in the toolbar: the sentence belongs to a run, not to a hiccup', async () => {
  const scene = await sessionWithOneWrite();

  await writeRefused(scene);

  assert.deepEqual(stripReading(scene.document), ['', false],
    'a single failure on a slow or busy disk leaves the toolbar silent (U25)');

  scene.control.click();
  await tick();
});

// ---------------------------------------------------------------------
// A run of failures, said exactly once
// ---------------------------------------------------------------------

test('two consecutive failures put the sentence in the toolbar’s refusal strip, word for word', async () => {
  const scene = await sessionWithOneWrite();
  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await tick();
    await until('the second consecutive failure reported itself in the toolbar',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE);

    assert.deepEqual(stripReading(scene.document), [FAILURE_SENTENCE, true],
      'the amber strip the app already owns, in D7’s exact words, wearing its own bloom (U25)');
    assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
      'and the control itself says nothing about it (U24)');
  } finally {
    stop();
  }

  pressEscape(scene.window); // and no 12-second clear outlives the check
  scene.control.click();
  await tick();
});

test('a third and fourth failure change nothing the author can see, while the run keeps failing '
  + 'on its own', async () => {
  const scene = await sessionWithOneWrite();
  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the run reached its second failure',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE);
    const attemptsAtTwo = scene.fs.env.queryPermissionCalls;

    // The run keeps going on the retry’s own schedule, with no new change and nothing written.
    await until('the run reached its fourth failure',
      () => scene.fs.env.queryPermissionCalls >= attemptsAtTwo + 2);

    assert.deepEqual(stripReading(scene.document), [FAILURE_SENTENCE, true],
      'the same sentence, unaltered by the failures that followed it — no second line, no new words');
    assert.equal(written(scene.fs).includes('Firefox 140'), false, 'while nothing got written');
    assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
      'and the control never changed as the run went on');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

test('a write that lands ends the run, so a later fresh run of failures says the sentence again', async () => {
  const scene = await sessionWithOneWrite();
  let stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the first run said itself', () => stripReading(scene.document)[0] === FAILURE_SENTENCE);
  } finally {
    stop();
  }
  pressEscape(scene.window);
  assert.deepEqual(stripReading(scene.document), ['', false], 'the author dismissed it');

  // A write lands: the run is over, and the document is caught up.
  await until('the retry wrote after all', () => written(scene.fs).includes('Firefox 140'));
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'the document is saved again');

  stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
    await tick();
    // The wait is a budget now, and decides only *that* the fresh run spoke. What it used to hold the
    // app to — silence 200ms in — was a stopwatch reading: 200ms is more than a quiet moment at these
    // delays, and a loaded box spends it before the run has reached its second failure at all. The
    // bound below sits on the instant the sentence went up, against the run's own two failures.
    const typedAt = Date.now();
    await until('and the fresh run said itself on its own second failure',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE, POLLS);
    assertFirstFailureWasSilent(scene, typedAt, 'the first failure of the fresh run is still silent');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

test('a document becoming clean ends the run: the author’s press of Save, then a fresh run says it again', async () => {
  const scene = await sessionWithOneWrite();
  let stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the run said itself', () => stripReading(scene.document)[0] === FAILURE_SENTENCE);
  } finally {
    stop();
  }
  pressEscape(scene.window);

  scene.document.getElementById('save-btn').click(); // the author writes it themselves
  await tick();
  assert.ok(written(scene.fs).includes('Firefox 140'), 'the press wrote in place');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document is clean');
  assert.equal(autoSaveControl(scene.document).checked, true,
    'Auto-save is still on, as the author left it');

  stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
    await tick();
    // The same promise as above, and the same reason for stating it on the app's own moments rather
    // than 200ms into a sleep: the earlier run's count is not carried in, and this run's first failure
    // finds the strip silent.
    const typedAt = Date.now();
    await until('and the fresh run reaches its own second failure',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE, POLLS);
    assertFirstFailureWasSilent(scene, typedAt,
      'the earlier run is not still being counted: this failure is a first again, and it is silent');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

// ---------------------------------------------------------------------
// The schedule carries on
// ---------------------------------------------------------------------

test('a change-free document is attempted again on its own schedule rather than abandoned', async () => {
  const scene = await sessionWithOneWrite();
  const bytes = written(scene.fs);
  const attempts = await writeRefused(scene);

  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the failed write leaves the change flagged as unwritten');
  assert.equal(written(scene.fs), bytes, 'and the file on disk as it was');

  // The retry is not a spin: the failed write was already the schedule’s due moment, so the next
  // attempt is a whole quiet moment away. That is a promise about the delay the app armed and the
  // moments its own timers ran. A 30ms sleep is not: at these delays the machine running this suite
  // can spend a whole idle delay inside it, and the sleep would then be reporting on the machine.
  const { retry, failed } = retryBehindFailure(scene.timers);
  assert.ok(retry, 'the failure was answered by a schedule the app armed for itself');
  assert.ok(failed, 'and it answers an attempt the folder refused, which ran from a timer too');
  assert.ok(retry.armedAt >= failed.firedAt, 'armed from inside that failed attempt’s own turn');
  assert.equal(retry.delay, IDLE_MS,
    `armed for exactly the ${IDLE_MS}ms quiet moment the schedule was given — no third number, and no `
    + 'spin: the app did not answer its own failure with an immediate second attempt');
  assert.ok(retry.armedAt + retry.delay >= failed.firedAt + IDLE_MS - 1,
    'so the next attempt was owed no earlier than a full idle delay after the one that failed');

  await until('the retry came on its own, with nobody having changed anything',
    () => scene.fs.env.queryPermissionCalls > attempts + 1, POLLS);
  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'and the control stayed on through all of it');
  await until('and it wrote the change the failure had left unwritten',
    () => written(scene.fs).includes('Firefox 140'), POLLS);
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'so the retry, not the author, is what caught the document up');
  // The file the retry produced, timed where it was closed over and bounded by the work between it
  // and the app's own timer for that moment: from that timer the unattended save is promises through
  // the folder layer and holds no timer of its own, so it is held to what a save costs rather than to
  // an allowance for how long a busy machine took to cost it.
  const write = scene.writes.at(-1);
  assertWroteWithinSaveWork(write, retry.firedCpu,
    `the retry's file, ${write.at - retry.firedAt}ms after the app's own timer for it ran`);

  scene.control.click();
  await tick();
});

test('the next authored change is attempted within the ordinary quiet moment, and the write that gets through carries it', async () => {
  const scene = await sessionWithOneWrite();
  const attempts = await writeRefused(scene, { version: 'Firefox 140' });

  // The disk keeps refusing, so “another attempt” is something the check can see rather than infer
  // from a file that changed.
  const stop = refuseEveryWrite(scene.fs);
  try {
    await until('the failure was followed by another attempt on its own',
      () => scene.fs.env.queryPermissionCalls > attempts + 1);
    const attemptsBeforeChange = scene.fs.env.queryPermissionCalls;

    const typedAt = Date.now();
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
    await tick();
    assert.deepEqual(saveReading(scene.document), ['Save!', true, false], 'the change is counted');
    const countedAt = Date.now();

    // “Within one quiet moment of itself” is the app's own promise, read off the schedule it armed for
    // the change. The app keeps one outstanding timer and re-arms it for the change, so a turn that
    // re-arms it more than once leaves only the last arming live, and that arming's `armedAt + delay`
    // is the moment the app itself set — no further off than the idle delay it was given, shaved by no
    // more than the work it did between the change and the arming. A loaded box may run that timer
    // late; it cannot move what the app asked the browser for, and the 400ms this check used to allow
    // itself for the wait was a stopwatch rather than a bound.
    const armedForChange = scheduleTimers(scene.timers)
      .filter((timer) => timer.armedAt >= typedAt && timer.armedAt <= countedAt);
    assert.ok(armedForChange.length >= 1, 'the change armed a schedule of its own: the control was not abandoned');
    const [live] = armedForChange.slice(-1);
    assertArmedForDelay(live, IDLE_MS,
      'the ordinary schedule, live and re-armed for the change');
    assert.ok(live.armedAt + live.delay <= countedAt + IDLE_MS + 1,
      `so the next attempt was owed no later than ${live.armedAt + live.delay - typedAt}ms `
      + `after the change — the ${IDLE_MS}ms quiet moment it was given, and no longer a wait`);

    await until('and the change was attempted within one quiet moment of itself — the ordinary '
      + 'schedule, live and re-armed for it, not an abandoned control',
      () => scene.fs.env.queryPermissionCalls > attemptsBeforeChange, POLLS);
    assert.ok(live.firedAt !== null, 'and the attempt ran from the timer the app armed for the change');
    assert.ok(!written(scene.fs).includes('Firefox 141'), 'which the refusing disk refused');
    assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
      'while the control stayed on, available, and self-explaining');
  } finally {
    stop();
  }

  await until('the first write that gets through carries the change',
    () => written(scene.fs).includes('Firefox 141'), POLLS);
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document caught up');
  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'the control never changed through the failure and the recovery');

  scene.control.click();
  await tick();
});

test('a retry the tab went out of sight holding is run by the tab coming back, and is never run out of sight', async () => {
  // The retry has to still be waiting when the tab goes out of sight, and noticing the failure that
  // armed it is itself a poll, which a loaded box lands a second or more late. At the 120ms this file
  // usually runs on, the retry would be due and answered before the tab was ever out of sight — the
  // machine’s lateness, charged to the machine, so this session gives the retry a quiet moment long
  // enough to survive it. What the check then waits for is the app's own timer for the retry: its
  // `firedAt` is the moment the retry came due, which makes the wait a budget rather than a bound.
  const RETRY_IDLE_MS = 2500;
  const scene = await sessionWithOneWrite();
  setDelays(scene.window, { idle: RETRY_IDLE_MS, ceiling: CEILING_MS });
  const attempts = await writeRefused(scene, { version: 'Firefox 140' });
  const { retry } = retryBehindFailure(scene.timers);
  assert.ok(retry, 'the failed write left a retry armed');
  assert.ok(retry.delay >= RETRY_IDLE_MS,
    `the retry sits a whole quiet moment away (${retry.delay}ms) — the tab has time to go out of `
    + 'sight before it comes due');

  // A real browser would not run the retry's timer out of sight, and the app refuses to pretend it
  // will: the write the retry stands for becomes a pending write (D10).
  hideTab(scene);
  try {
    await until('the retry the hidden tab was holding came due on the app’s own timer',
      () => retry.firedAt !== null, 4 * RETRY_IDLE_MS / POLL_STEP_MS);
    assert.equal(scene.document.visibilityState, 'hidden', 'the app agrees the tab is out of sight');
    assert.equal(scene.fs.env.queryPermissionCalls, attempts + 1,
      'and the hidden tab asked the folder for nothing further, its timer or no timer');
    assert.ok(!written(scene.fs).includes('Firefox 140'), 'and nothing was written while nobody looked');
  } finally {
    showTab(scene);
  }

  const shownCpu = cpuMicros();
  const shownAt = Date.now();
  await until('the returning tab ran the write the hidden one was holding',
    () => written(scene.fs).includes('Firefox 140'), POLLS);
  const write = scene.writes.at(-1);
  assert.ok(write.at >= shownAt, 'and it landed after the tab came back, not before');
  // The write the returning tab owes is a pending write, and a pending write is defined by running
  // with no new delay. Both halves of that are pinned on the app's own facts: nothing between the tab
  // coming back and the file being closed over armed a wait and ran it, whatever the machine did with
  // any wait it had armed earlier; and the only thing between the two is the save's own work.
  assertWroteWithoutWaiting(write, scene.timers, shownCpu,
    'the pending write the returning tab ran');
  assertWroteWithinSaveWork(write, shownCpu,
    `and it landed ${write.at - shownAt}ms after the tab came back — which is the save's work, not a `
    + 'new wait the return had to sit through');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document caught up');
  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'with the control never changed by the failure, the wait, or the return');

  scene.control.click();
  await tick();
});

// ---------------------------------------------------------------------
// The strip behaves as the app's other refusals do, and shares the one region with them
// ---------------------------------------------------------------------

test('the failure sentence clears itself after the refusal window every refusal gets, and stays away '
  + 'while the same run keeps failing', async () => {
  const scene = await sessionWithOneWrite();
  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the sentence appeared', () => stripReading(scene.document)[0] === FAILURE_SENTENCE);

    // One reading of the sentence's whole life, from the moment this check first saw it until it went.
    // Both ends are taken on the check's own clock, so a loaded machine that runs the app's timer late
    // is charged with lateness rather than with clearing early. The watch is a budget and nothing
    // more — how long it takes to notice the silence is a fact about the machine, so it is counted in
    // steps rather than in wall-clock room, which load only lengthens.
    const appearedAt = Date.now();
    let clearedAt = 0;
    for (let attempt = 0; attempt < WINDOW_WATCH_TRIES && !clearedAt; attempt++) {
      if (stripReading(scene.document)[0] === '') { clearedAt = Date.now(); break; }
      await wait(WINDOW_WATCH_STEP_MS);
    }
    assert.ok(clearedAt, 'the sentence clears itself, and the toolbar goes back to being silent');
    assert.ok(clearedAt - appearedAt >= REFUSAL_WINDOW_MS - 1500,
      `and not before the window: it was up ${clearedAt - appearedAt}ms, no shorter than the `
      + `${REFUSAL_WINDOW_MS}ms every refusal gets, less one poll of slack`);
    // And not later than the window either, pinned on the app's own timer rather than on a generous
    // allowance. Writing the sentence arms its own clear in the same turn, so `armedAt` is the moment
    // the strip spoke, `delay` is the window the app asked for, and `firedAt` is the moment that
    // window ended. Everything between that moment and this check noticing is the machine's lateness,
    // and the machine answers for it.
    const [clear] = refusalClears(scene.timers);
    assert.ok(clear, 'the sentence armed its own clear, the way every refusal does');
    assert.equal(refusalClears(scene.timers).length, 1,
      'one sentence, one clear: the failures still running behind the silence armed no other');
    assert.equal(clear.delay, REFUSAL_WINDOW_MS,
      `armed for exactly the ${REFUSAL_WINDOW_MS}ms window this file names — no longer, or the `
      + 'sentence would be scenery rather than a warning');
    assert.ok(clear.armedAt <= appearedAt,
      'the app had armed it by the moment this check first saw the sentence');
    assert.ok(clear.armedAt + clear.delay <= appearedAt + REFUSAL_WINDOW_MS,
      'and the silence was owed no later than one window from the moment the sentence went up');
    assert.ok(clear.cancelledAt === null,
      'nothing ended it early — the sentence ran its own clock out');
    assert.ok(clear.firedAt !== null && clear.firedAt <= clearedAt,
      'and the app ran that clear itself, before this check found the strip empty');
    assert.deepEqual(stripReading(scene.document), ['', false], 'with no cue left on the region');

    // The run is still running behind that silence. Attempts keep failing and the strip says nothing
    // about them: a sentence re-armed per attempt would never have gone quiet in the first place.
    const attemptsAtSilence = scene.fs.env.queryPermissionCalls;
    await until('the same run kept failing behind the silence',
      () => scene.fs.env.queryPermissionCalls >= attemptsAtSilence + 2);
    await wait(2 * IDLE_MS);
    assert.deepEqual(stripReading(scene.document), ['', false],
      'and the silence held — one sentence for the whole run, not one per attempt');
  } finally {
    stop();
    scene.control.click();
    await tick();
  }
});

test('Escape clears the failure sentence, and clearing it changes nothing about Auto-save', async () => {
  const scene = await sessionWithOneWrite();
  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the sentence appeared', () => stripReading(scene.document)[0] === FAILURE_SENTENCE);

    pressEscape(scene.window);
    assert.deepEqual(stripReading(scene.document), ['', false],
      'the author’s way out of everything else in this app works here too');
    assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
      'and the control is exactly what it was: on, available, explaining itself');
    assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
      'with the red still standing as the only signal left');

    const attempts = scene.fs.env.queryPermissionCalls;
    await until('and Auto-save keeps trying after being dismissed',
      () => scene.fs.env.queryPermissionCalls > attempts);
  } finally {
    stop();
    scene.control.click();
    await tick();
  }
});

test('an Auto-save refusal and a paste refusal share the one strip, and the newer of the two wins', async () => {
  // One region, two senders (D7): the app has one place to say anything visible, and the paste suite
  // already pins that a refusal gives way to a newer refusal rather than stacking. So the rule that
  // governs these two is that rule — whichever sentence the app spoke last is the one standing, and
  // neither is silently duplicated. The check reads both hand-offs.
  const scene = await sessionWithOneWrite();

  runNativePaste(scene.window, ELEMENT_ON_THE_CLIPBOARD); // nothing armed: a refusal the app reports
  assert.equal(stripReading(scene.document)[0], 'Paste failed — select a paste target first',
    'a paste refusal is in the strip');

  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the Auto-save refusal takes the strip',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE);
    assert.equal(scene.document.querySelectorAll('#paste-status').length, 1,
      'and nothing stacked a second line under it');

    runNativePaste(scene.window, ELEMENT_ON_THE_CLIPBOARD);
    assert.equal(stripReading(scene.document)[0], 'Paste failed — select a paste target first',
      'and a newer paste refusal takes it back — the newer of the two wins, in one node');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

// ---------------------------------------------------------------------
// And the two things this sentence never does: speak for a lost grant, or for a clean document
// ---------------------------------------------------------------------

test('a lost folder grant never puts the failure sentence in the strip, and its run is forgotten: a '
  + 'fresh run after the folder is won back counts from its first failure again', async () => {
  const scene = await sessionWithOneWrite();
  await writeRefused(scene, { version: 'Firefox 140' }); // one failed write: the run stands at one

  const attempts = scene.fs.env.queryPermissionCalls;
  scene.fs.env.permission = 'denied'; // mid-session: the grant itself goes
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  await until('the next attempt found the grant gone',
    () => scene.fs.env.queryPermissionCalls > attempts);
  await tick();

  assert.deepEqual(stripReading(scene.document), ['', false],
    'the disk’s sentence is never spoken for a folder that is simply not there any more');
  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'the grant path answers its own way: off, greyed, and saying its own reason');
  assert.deepEqual(operationLines(scene.window, scene.window.__operationLogs.length - 2), [
    'Operation started: Auto-save',
    'Operation finished: Auto-save — error — Auto-save failed — the folder permission was lost',
  ], 'the abandonment’s log line, distinct from the failed write’s');

  // The way back is the author’s own gesture, which the schedule is forbidden to make: with the folder
  // won back and the control ticked on, the disk refuses again — and this run carries its own count.
  // That the sentence waits for this run’s second failure is the promise that the run which died at the
  // lost grant was forgotten, rather than left half-counted.
  const pick = scene.window.showDirectoryPicker;
  scene.window.showDirectoryPicker = (options) => {
    scene.fs.env.permission = 'granted'; // a folder picked afresh is granted
    return pick(options);
  };
  scene.document.getElementById('save-btn').click();
  await tick();
  assert.ok(written(scene.fs).includes('Firefox 141'), 'the author’s press wrote into a folder again');
  assert.deepEqual(controlReading(scene.document), [false, false, AUTO_SAVE_SENTENCE],
    'the control is available again, still off, and the author decides from here');

  scene.control.click();
  await tick();
  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
    await tick();
    // Silent until this run's second failure, again read off the moment the sentence went up rather
    // than off 200ms of sleep: the failures that died at the lost grant carry no count into here.
    const typedAt = Date.now();
    await until('and the fresh run speaks on its own second failure',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE, POLLS);
    assertFirstFailureWasSilent(scene, typedAt,
      'the failures counted before the grant went are not carried into this run, and its first '
      + 'failure is silent');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

test('the sentence never appears while the document is clean, and a clean document is never attempted again', async () => {
  const scene = await sessionWithOneWrite();
  await writeRefused(scene, { version: 'Firefox 140' }); // one failure, so a counter is live

  scene.document.getElementById('save-btn').click(); // the author catches the document up
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'the document is clean');

  const attempts = scene.fs.env.queryPermissionCalls;
  const writes = scene.fs.env.writableOpens;
  const caughtUpAt = Date.now();
  await wait(1200); // ten idle delays of feature time: a budget for the absence below, never a bound

  assert.deepEqual(stripReading(scene.document), ['', false],
    'and the toolbar never spoke (D7: it never shows while the document is clean)');
  assert.equal(scene.fs.env.queryPermissionCalls, attempts,
    'a clean document is not attempted again at all: the armed retry found it clean and asked the '
    + 'folder for nothing');
  assert.equal(scene.fs.env.writableOpens, writes, 'no writer was opened on the document’s file');
  // And the load-free form of the same claim: not that nothing happened within 1200ms of a sleep the
  // machine could run late, but that the app armed nothing at all. Every unattended write begins as a
  // timer the app arms, so a retry left standing for a clean document would show up here whatever the
  // box did with it.
  assert.deepEqual(scheduleTimers(scene.timers).filter((timer) => timer.armedAt >= caughtUpAt), [],
    'and no schedule was armed for a clean document at all: nothing was left waiting to fire');
  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'the control stays on and available, waiting for a change worth writing');

  scene.control.click();
  await tick();
});

test('the control’s own appearance never changes to signal a failure, and the toolbar grows nothing for one', async () => {
  const scene = await sessionWithOneWrite();
  const control = autoSaveControl(scene.document);
  const before = {
    reading: controlReading(scene.document),
    classes: [...control.classList],
    attributes: [...control.attributes].map((a) => `${a.name}=${a.value}`).sort(),
  };

  const stop = refuseEveryWrite(scene.fs);
  try {
    typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
    await until('the run reached its second failure',
      () => stripReading(scene.document)[0] === FAILURE_SENTENCE);

    assert.equal(autoSaveControl(scene.document), control, 'the same control the author ticked');
    assert.deepEqual(controlReading(scene.document), before.reading,
      'reading exactly as it did before the run: the failure never moves the control');
    assert.deepEqual([...control.classList], before.classes, 'wears nothing new');
    assert.deepEqual([...control.attributes].map((a) => `${a.name}=${a.value}`).sort(),
      before.attributes, 'and carries no new attribute of its own');
    assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
      'the Save button’s unsaved-changes state is the whole persistent signal');
    assert.equal(scene.document.querySelectorAll('#paste-status').length, 1,
      'the toolbar grew no second message region for Auto-save (D7: the one channel, not a new one)');
  } finally {
    stop();
    pressEscape(scene.window);
    scene.control.click();
    await tick();
  }
});

// The refusal sentence is one string in the app, quoted verbatim rather than rebuilt at the call
// site — the same rule the paste suite holds for the paste sentences.
test('the failure sentence is one named constant in the app', () => {
  const source = appSource();

  assert.match(
    source,
    /var AUTO_SAVE_FAILURE_SENTENCE =\s*'Auto-save could not write the file — your changes are not saved\.'/,
    'D7’s sentence is named once, exactly as the spec words it');
  assert.equal((source.match(/could not write the file/g) || []).length, 1,
    'and it is spelled in exactly one place');
});
