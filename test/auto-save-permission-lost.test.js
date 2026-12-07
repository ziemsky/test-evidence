// .scratch/auto-save/10 — a folder permission taken back mid-session ends Auto-save.
//
// Two failures look alike and are nothing alike (spec D7). A **write** that failed leaves the
// folder in hand, so Auto-save keeps the control on and tries again. A **folder grant** that is
// gone is a different thing: only an author's gesture can earn it back, so a timer that retried
// it would be a loop that can never succeed. So the unattended write abandons itself, the control
// switches itself off and greys out with D6's third reason, and the document stays flagged as
// unsaved so the Save button goes on telling the truth. The author's own press of Save is the way
// back: it offers the folder flow again, and once it has the grant the control is available — but
// unticked, because turning it back on is the author's decision, never the app's (D6).
//
// Everything runs on the portable suite's fake folder-capable browser (Seam 1) — the one seam at
// which a folder grant can be taken back at all, since no real browser check can approve or refuse
// a native folder dialog. It reports the grant, counts the dialogs opened and the permissions
// asked for, counts the writers opened on the document's own file, and records the bytes written
// there. The counters matter as much as the absences: "no dialog" and "no permission request" are
// only facts about a timer if something counted them. Timing runs on the two numbers of Seam 2, so
// nothing here waits on the real 15 or 60 seconds. Where the control actually sits, and what a real
// toolbar does with it, is the real-browser suite's business (15), not this file's.
//
// **How the “on schedule” half of that is pinned, and why the absences are not stopwatches.** `npm
// test` fans every check file into its own process, one per core, next to whatever else the box is
// running; measured on this tree that alone puts a second or more between a timer being due and the
// browser running it, and a poll's own `setTimeout(…, 20)` steps are just as late. So a write said to
// land on schedule is pinned on the app's own moments: `recordTimers` for the delay the app handed
// `window.setTimeout` and the instant that timer ran, `recordWrites` for the instant the file was
// closed over, and the write held to the delay it was given — shaved by no more than the work the app
// itself did getting there — and to a save's worth of work after the timer that owed it. And “a lost
// grant schedules nothing further” is pinned with no clock in it at all, because every unattended
// write the app makes begins as a timer it arms itself: what is asserted is that it armed none, which
// no amount of load can hide behind a short wait or excuse with a long one.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertWrittenOnDueTime,
  createFileSystemEnv,
  cpuMicros,
  documentHandleKey,
  loadSectionWithBody,
  operationLines,
  recordTimers,
  recordWrites,
  sectionAction,
  tick,
} from './helpers.js';

// The idle delay every session here runs on, named once so the checks that hold a write to its own
// schedule can name the number it was armed for.
const IDLE_MS = 120;

// D6's third grey reason, verbatim: the fourth sentence the control can carry, alongside D1's and
// the two of tickets 02 and 03.
const PERMISSION_LOST = 'Auto-save is off because the folder permission was lost. Press Save to '
  + 'choose the folder again.';

// D1's sentence, which is what the control says again the moment the grant is back.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, the way the schedule suite does. */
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
async function until(label, fn, tries = 150) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return true;
    await wait(20);
  }
  assert.fail(label);
}

/** Type into a field the way the other suites do: the text the author types, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

/**
 * One page session in a folder-capable browser with Auto-save on: the folder remembered before
 * load, so the tick is silent and writes nothing (the document booted clean, and a clean document
 * is never written), and the schedule on the check's own short delays. Each check then takes the
 * grant back and says what the app does about it.
 */
async function autoSaveSession({ rows = propertyRow(), idle = IDLE_MS, ceiling = 60000 } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(rows, { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  // Installed before anything the checks go on to bound: every delay the app asks the browser to wait
  // for, with the instant each one ran, and every write at the instant its file was closed over.
  const timers = recordTimers(app.window);
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
  assert.deepEqual(controlReading(app.document), [true, false, AUTO_SAVE_SENTENCE],
    'Auto-save is on, available, and explaining itself');
  assert.deepEqual(saveReading(app.document), ['Save', false, false],
    'with nothing outstanding and nothing written');

  return { fs, control, timers, writes: recordWrites(fs), ...app };
}

/**
 * The same session at the moment the author has made one change and the folder permission has been
 * taken back underneath them. `permission` is what the folder now reports for the handle the
 * session holds: `prompt` is the state a real browser puts a remembered folder back into, and
 * `denied` is a permission withdrawn outright. The check's `after` runs once the schedule has
 * reached the folder and found it gone.
 */
async function lostGrantSession({ permission = 'prompt', ...sessionOptions } = {}) {
  const scene = await autoSaveSession(sessionOptions);
  const reads = scene.fs.env.queryPermissionCalls;
  const dialogs = scene.fs.env.pickerCalls.length;
  const requests = scene.fs.env.requestPermissionCalls;

  scene.fs.env.permission = permission; // mid-session: the grant is gone
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick(); // the app counts the change here, and arms the schedule for it

  await until('the scheduled write reached the folder and found the grant gone',
    () => scene.fs.env.queryPermissionCalls > reads);
  // Let the rest of what the app does about it arrive: the control's state and the log line are
  // written in the same turn the abandoned write reports itself.
  await tick();

  return { reads, dialogs, requests, ...scene };
}

// ---------------------------------------------------------------------
// The abandoned write
// ---------------------------------------------------------------------

test('an unattended write that finds the folder permission gone writes nothing, opens no folder dialog, and requests no permission', async () => {
  const scene = await lostGrantSession();

  assert.equal(written(scene.fs), null, 'nothing was written into the folder');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened on the document’s own file');
  assert.equal(scene.fs.env.pickerCalls.length, scene.dialogs,
    'a timer opened no folder dialog to win the grant back');
  assert.equal(scene.fs.env.requestPermissionCalls, scene.requests,
    'and asked for no permission — the ask only an author’s gesture can earn');
  assert.ok(scene.fs.env.queryPermissionCalls > scene.reads,
    'the quiet read of the folder grant is what noticed it was gone');

  scene.control.click(); // take the control off, so no timer outlives the check
  await tick();
});

test('a lost folder permission switches the Auto-save control off, greys it, and says why in D6’s words', async () => {
  const scene = await lostGrantSession();

  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'off, out of reach, and saying exactly why (U23)');
  assert.equal(autoSaveControl(scene.document).checked, false,
    'the box the author ticked is the box that switched itself back off');
  assert.equal(scene.fs.env.pickerCalls.length, scene.dialogs,
    'and it asked for nothing on the way');

  scene.control.click(); // a disabled control answers to nothing: the app never re-arms either
  await tick();
  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'a greyed control cannot be turned back on from behind');
});

test('a lost folder permission leaves the document flagged as unsaved, and the file on disk exactly as the last write left it', async () => {
  // One write lands while the folder is in hand, so “unchanged bytes” means something: the file the
  // app wrote, not an empty folder. Then the permission goes, the author keeps working, and the app
  // neither writes nor quietly tells them the work is safe (U23, U39).
  const scene = await autoSaveSession({ idle: 120 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  await until('the first scheduled write landed while the grant was still there',
    () => written(scene.fs) !== null);
  const bytes = written(scene.fs);
  const reads = scene.fs.env.queryPermissionCalls;

  scene.fs.env.permission = 'denied'; // the permission is taken back mid-session
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  await until('the next scheduled write found the grant gone',
    () => scene.fs.env.queryPermissionCalls > reads);
  await tick();

  assert.equal(written(scene.fs), bytes,
    'the file still holds exactly the bytes of the write that came before: the abandoned one wrote nothing');
  assert.ok(!written(scene.fs).includes('Firefox 141'), 'and the author’s newest change is not in it');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'the Save button still stands red for the unwritten change — the only signal the author has, and it is not allowed to lie');
  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'while the control has taken itself off and said why');
});

test('the abandoned write is recorded in the operation log as a failed unattended save', async () => {
  const scene = await autoSaveSession({ idle: 120 });
  const logged = scene.window.__operationLogs.length;
  const reads = scene.fs.env.queryPermissionCalls;
  scene.fs.env.permission = 'prompt';
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  await until('the scheduled write found the grant gone',
    () => scene.fs.env.queryPermissionCalls > reads);
  await until('and reported itself in the log', () => scene.window.__operationLogs.length > logged);

  assert.deepEqual(operationLines(scene.window, logged), [
    'Operation started: Auto-save',
    'Operation finished: Auto-save — error — Auto-save failed — the folder permission was lost',
  ], 'the same start-and-finish pair every operation leaves, in the Auto-save names of D11, with the '
    + 'folder’s own reason rather than a disk error’s words');
});

test('a lost grant schedules nothing further: a change made afterwards is never attempted again', async () => {
  // Retrying a grant only an author’s gesture can win back is a loop that can never succeed. So once
  // Auto-save has taken itself off, later changes buy no attempt at all: no timer fires, the folder
  // is never read again, and no writer is opened.
  const scene = await lostGrantSession();
  const reads = scene.fs.env.queryPermissionCalls;

  const changeCpu = cpuMicros();
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false], 'the new change is counted');
  await wait(1200); // ten idle delays of feature time: a budget for the readings below, never a bound

  assert.equal(scene.fs.env.queryPermissionCalls, reads,
    'the schedule never armed again: the folder was not even read');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened');
  assert.equal(written(scene.fs), null, 'nothing was written');
  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'and the control stays off, greyed, and explaining itself');
  // And the same promise with no clock in it at all. Every unattended write the app makes begins as a
  // timer it arms itself, so “schedules nothing further” is a fact about what it armed rather than
  // about how long the machine took to do nothing: a loaded box cannot hide an arming inside a
  // too-short wait, and a fast one cannot excuse an arming that a longer wait would have caught.
  assert.deepEqual(scene.timers.filter((timer) => timer.name === 'runScheduledAutoSave'
    && timer.armedCpu >= changeCpu), [],
    'and the change armed no schedule of any kind, at any delay, for as long as the session ran');
});

// ---------------------------------------------------------------------
// The way back is the author’s press of Save, and it only re-opens the control
// ---------------------------------------------------------------------

test('a Save the author asks for, and that re-wins the permission, makes the control available again — and leaves it off', async () => {
  // A remembered folder whose grant needs re-approving: the gesture asks for the permission a timer
  // cannot ask for, writes in place, and the reason the control was greyed goes away with it. What
  // does not happen is the app deciding to switch Auto-save back on for the author (D6).
  const scene = await lostGrantSession({ permission: 'prompt' });
  const requests = scene.fs.env.requestPermissionCalls;

  scene.document.getElementById('save-btn').click();
  await tick();

  assert.equal(scene.fs.env.requestPermissionCalls, requests + 1,
    'the author’s gesture asked for the permission the schedule could not');
  assert.equal(scene.fs.env.pickerCalls.length, scene.dialogs,
    'and the folder the session already had needed no dialog at all');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'that press wrote the change into the folder');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document is saved');
  assert.deepEqual(controlReading(scene.document), [false, false, AUTO_SAVE_SENTENCE],
    'the control is available again, saying its own sentence, and still off');
});

test('a lost grant leaves the page session in its folder: the author’s Save opens the folder flow again, and downloads nothing', async () => {
  // The other shape of a grant gone: permission refused outright. The session must not have slipped
  // into download-fallback mode behind the abandoned write — that would leave the author’s own Save
  // button quietly filing copies instead of writing the file (spec D8, and the second most likely
  // way to get this feature wrong). A folder picked afresh is granted: the fake would otherwise keep
  // answering for the old handle.
  const scene = await lostGrantSession({ permission: 'denied' });
  const pick = scene.window.showDirectoryPicker;
  scene.window.showDirectoryPicker = (options) => {
    scene.fs.env.permission = 'granted';
    return pick(options);
  };

  scene.document.getElementById('save-btn').click();
  await tick();

  assert.equal(scene.fs.env.pickerCalls.length, scene.dialogs + 1,
    'the press of Save took the folder flow — that is, it offered to choose a folder again');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [],
    'and the session never downloaded a copy, on the abandoned write or on the press');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'the press wrote in place, into a folder');
  assert.deepEqual(controlReading(scene.document), [false, false, AUTO_SAVE_SENTENCE],
    'the control is offered again, still off, and the author decides from here');
});

test('a control taken off by a lost grant stays off, greyed and explained across a toolbar rebuild', async () => {
  // The toolbar is destroyed and rebuilt wholesale by a section add (D2), and the rebuilt control is
  // stamped from the session’s state — so the reason the author was given is not a one-off painted
  // onto one element.
  const scene = await lostGrantSession();
  const control = autoSaveControl(scene.document);

  sectionAction(scene.section, 'add-section-sib').click();
  await tick();

  assert.notEqual(autoSaveControl(scene.document), control, 'the add really did rebuild the toolbar');
  assert.deepEqual(controlReading(scene.document), [false, true, PERMISSION_LOST],
    'and the fresh control carries the same state and the same sentence');
  assert.equal(scene.fs.env.writableOpens, 0, 'while the add’s own change bought no write attempt');
});

// ---------------------------------------------------------------------
// The same promise at the seam the unattended-save suite drives
// ---------------------------------------------------------------------

test('the unattended save itself — however it was reached — unticks and greys the control when the grant is gone', async () => {
  // The spec names this as the check for the unattended-write seam: with the fake environment
  // reporting the grant as not held, the control unticks and greys and the mode is unchanged. The
  // schedule is one caller of that save and the seam is another; if only one of them answered, the
  // checks would pass while the feature forked. Auto-save is off in this session, so the untick
  // buys nothing — what is being pinned is that the answer is not the caller's to give.
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(propertyRow(), { fs });
  await tick();
  const control = autoSaveControl(app.document);
  control.click(); // on, and the folder is already remembered
  await tick();
  assert.deepEqual(controlReading(app.document), [true, false, AUTO_SAVE_SENTENCE], 'before');

  fs.env.permission = 'prompt'; // mid-session: the grant is gone
  typeInto(app.document.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick(); // the change is counted, so there is something the save could have written
  assert.deepEqual(saveReading(app.document), ['Save!', true, false], 'the document is dirty');
  assert.equal(await app.window.__evidence.unattendedSave(), false, 'the seam reports that it did not write');
  await tick();

  assert.deepEqual(controlReading(app.document), [false, true, PERMISSION_LOST],
    'the save answered for itself: off, greyed, and saying why');
  assert.equal(fs.env.pickerCalls.length, 0, 'no dialog');
  assert.equal(fs.env.requestPermissionCalls, 0, 'no permission request');
  assert.deepEqual(app.downloads.filter((entry) => entry.name), [],
    'and the page session is still in its folder mode, not downloading');
  assert.deepEqual(saveReading(app.document), ['Save!', true, false],
    'and the document is left flagged as unsaved');
});

// ---------------------------------------------------------------------
// And what a grant that is still there is not: nothing here touches a working session
// ---------------------------------------------------------------------

test('a grant that is there is unaffected: writes keep landing on schedule and the control stays on', async () => {
  const scene = await autoSaveSession({ idle: IDLE_MS });
  const reads = scene.fs.env.queryPermissionCalls;

  for (const version of ['Firefox 140', 'Firefox 141']) {
    typeInto(scene.section.querySelector('.ev-prop-value'), version);
    await tick();
    await until(`the scheduled write for ${version} landed`, () => written(scene.fs) !== null
      && written(scene.fs).includes(version));
    // “On schedule”, pinned on the app's own two moments rather than on the poll that noticed the
    // file change: the write ran from the timer the app armed for the change, that timer was armed
    // for the idle delay it was given and no longer, and the file was closed within a save's worth of
    // work of it running. A loaded box may run that timer late and charge that lateness to itself;
    // what it cannot do is move the delay the app asked for or the work the save costs.
    assertWrittenOnDueTime(scene.writes.at(-1), scene.timers,
      { idle: IDLE_MS, label: `the scheduled write for ${version}` });
    scene.fs.env.files.delete('index.html'); // so the next change is seen as a write, not an old file
  }

  assert.ok(scene.fs.env.queryPermissionCalls > reads,
    'every write quietly read the grant and found it — which is the whole of what the folder was asked');
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'no dialog');
  assert.equal(scene.fs.env.requestPermissionCalls, 0, 'no permission request');
  assert.equal(autoSaveControl(scene.document).checked, true, 'the control is still on');
  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'available, and still explaining itself rather than reporting writes');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and caught up');

  scene.control.click(); // no timer outlives the check
  await tick();
});

test('a write that fails with the folder grant still in place leaves the control on — a failed write is not a lost grant', async () => {
  // The pair of tickets 10 and 11 turn on this difference, so it is pinned from both sides in one
  // file: a grant gone takes the control off for the session; the disk objecting over a folder that
  // is still in hand does not, and the next quiet moment writes.
  const scene = await autoSaveSession({ idle: IDLE_MS });
  scene.fs.env.failNextWrite = 'the disk said no';
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  await until('the scheduled write reached the file and the disk refused it',
    () => scene.fs.env.failNextWrite === null);

  assert.deepEqual(controlReading(scene.document), [true, false, AUTO_SAVE_SENTENCE],
    'the control is untouched: on, available, and saying the same thing');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the change stands flagged as unwritten');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  await until('and the next scheduled write landed', () => written(scene.fs) !== null
    && written(scene.fs).includes('Firefox 141'));
  // “Carried straight on” is the ordinary schedule running, not a hurry-up: the write the grant let
  // through ran from the timer the app armed for the change, at the idle delay it was given, and
  // landed on the folder within a save's worth of work of that timer — the same promise a working
  // session makes, with one failed write in the middle of it.
  assertWrittenOnDueTime(scene.writes.at(-1), scene.timers,
    { idle: IDLE_MS, label: 'the write after the disk objected' });
  assert.equal(autoSaveControl(scene.document).checked, true, 'the schedule carried straight on');

  scene.control.click();
  await tick();
});
