// .scratch/auto-save/12 — the log names the writes the app made itself.
//
// The operation log is this app's record of what happened to the document, and until now it was
// silent about the writes the author never asked for: the unattended write reached the log not at
// all, while the two failures earlier tickets had to notice (a grant gone, a disk objecting)
// recorded themselves from their own branches. D11 makes the whole feature honest in one place: an
// unattended write is an *operation*, begun when the write begins and finished when it ends, named
// `Auto-save` and reading `Auto-save completed` — or `Auto-save failed — ` plus the folder layer's
// own words. A save triggered by ticking the control stays an ordinary `Save`: the tick is a press
// of Save by another route (D3), and nothing is recorded for the toggle itself.
//
// What that costs in honesty is the second half of the ticket, and the half a careless
// implementation gets wrong in both directions. A write that never happened — a document that was
// clean, a control the author had unticked, a write already in flight — leaves nothing in the log,
// because there was no attempt. And a write a blocker *was* holding is not a failure either: it
// logs nothing while it waits and exactly one record when it runs, so holding a write off the
// author's hand never reads in the record as a broken one.
//
// Everything here is read at the two seams the feature already has: Seam 1, the portable suite's
// fake folder-capable browser, which reports the grant, throws on request with a message of the
// check's choosing, and counts writers; and Seam 2, the schedule's two numbers, so no check waits
// on the real 15 or 60 seconds. The log itself is the app's own channel — the same
// `Operation started:` / `Operation finished:` pair the operation-logging, save and in-place-save
// suites already read — so every assertion below is on lines the app really prints, in the order it
// prints them. Where a claim needs a write's own moment rather than a line, it is read from
// `recordWrites`: the instant the folder layer closed the file over, which no amount of load on the
// machine running this suite can move. Where a check claims a write *came due and stayed silent*, it
// shows the due-tick itself in `recordTimers` — the schedule's own arming and firing — because a
// longer `wait` proves nothing about that on a machine running ninety-odd check files at once, and a
// silent log with nothing scheduled is a weaker claim than a silent log after a tick that arrived.
// The polls below are budgets for *whether* to keep looking, never the thing a bound rests on.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appSource,
  createFileSystemEnv,
  documentHandleKey,
  loadSectionWithBody,
  operationLines,
  recordTimers,
  recordWrites,
  sectionAction,
  tick,
} from './helpers.js';

// The two numbers of the schedule (Seam 2) every session here runs on: a quiet moment short enough
// for a portable check to wait out, and a ceiling far enough behind it that nothing here leans on
// it. Nothing anywhere waits on the feature's real 15 or 60 seconds.
const IDLE_MS = 150;
const CEILING_MS = 600000;

// The watching budget every poll runs on. It decides only *that* a fact has arrived — a write
// landed, a record was printed — and never *when*, which is why a machine running ninety-odd check
// files at once can stretch a wait arbitrarily and still be told the truth about the app.
const POLLS = 400;
const POLL_STEP_MS = 20;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(label, fn, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return true;
    await wait(POLL_STEP_MS);
  }
  assert.fail(label);
}

// ---------------------------------------------------------------------
// Reading the log
// ---------------------------------------------------------------------

/** Every operation line printed since `from`: the app's log, in the order it printed it. */
const logged = (scene, from = 0) => operationLines(scene.window, from);

/** Only the records of writes the app started by itself: the `Auto-save` lines. */
const unattendedRecords = (scene, from = 0) =>
  logged(scene, from).filter((line) => line.includes(': Auto-save'));

/** The finished half of every failed unattended record, in order. */
const failedRecords = (scene, from = 0) =>
  logged(scene, from).filter((line) => line.startsWith('Operation finished: Auto-save — error — '));

/** The finished half of every successful unattended record, in order. */
const completedRecords = (scene, from = 0) =>
  logged(scene, from).filter((line) => line.startsWith('Operation finished: Auto-save — success — '));

/**
 * A record read as the app's own shape: `Operation started: <name>` followed by
 * `Operation finished: <name> — <outcome> — <sentence>`. Nothing below asserts a private format or
 * an internal record; every check reads the two lines every other operation in this app leaves,
 * which is the point of D11 — an unattended write is not a second log, it is the one log with its
 * own name.
 */
function recordPair(lines, label = 'one operation') {
  assert.equal(lines.length, 2, `${label}: a started line and a finished line, saw ${lines.length}`);
  const [started, finished] = lines;
  const name = started.replace('Operation started: ', '');
  assert.ok(started.startsWith('Operation started: ') && name.length > 0, `${label}: ${started}`);
  const head = `Operation finished: ${name} — `;
  assert.ok(finished.startsWith(head),
    `${label}: the finished line names the operation the started line opened — ${finished}`);
  const [outcome, ...rest] = finished.slice(head.length).split(' — ');
  return { name, outcome, sentence: rest.join(' — ') };
}

/** The result sentence of a finished record on its own, for reading a list of failures. */
const finishedSentence = (line) => line.replace(/^Operation finished: [^—]+— [^—]+— /, '');

/**
 * An author’s save record with its clock reading collapsed to what it is. Two page sessions stamp two
 * different seconds, so a check that wants the record of a tick-triggered save to match the record of
 * a pressed Save has to compare their shape and leave the wall clock out — otherwise it goes red
 * whenever the two writes fall on either side of a second boundary, which is a fact about the machine
 * running the suite and not about the app.
 */
function saveShape(lines, label) {
  const pair = recordPair(lines, label);
  assert.match(pair.sentence, /^Saved \d{2}:\d{2}:\d{2}$/, `${label}: reads as a timestamp`);
  return { ...pair, sentence: 'Saved <time>' };
}

// ---------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, so the tick is silent. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/** Set the schedule's two numbers after load and before the change being tested (Seam 2). */
function setDelays(window, { idle = IDLE_MS, ceiling = CEILING_MS } = {}) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

const commentRow = (text = 'Checkout worked') =>
  `<div class="ev-comment"><span class="ev-text ev-comment-text">${text}</span></div>`;

/** The one Auto-save control in the live page. */
function autoSaveControl(document) {
  const controls = document.querySelectorAll('#auto-save-toggle');
  assert.equal(controls.length, 1, 'the toolbar holds exactly one Auto-save control');
  return controls[0];
}

/** How the author reads the Save button: its label and its unsaved-changes light. */
function saveReading(document) {
  const save = document.getElementById('save-btn');
  return [save.textContent, save.classList.contains('has-unsaved-changes')];
}

/** The writes the folder closed over, as `recordWrites` stamps them. */
const landed = (scene) => scene.writes.length;

/**
 * The schedule's own arming, read off the seam the app arms it through: every `setTimeout` whose
 * callback is `runScheduledAutoSave`. `dueTicks` are the ones that actually ran.
 *
 * A check that says "the moment arrived and the log stayed shut" needs this, because elapsed wall
 * clock proves nothing about whether the app's timer ran; the app's own record of arming it, with
 * the delay it asked for, and of it firing, does.
 */
const scheduledArming = (scene) => scene.timers.filter((t) => t.name === 'runScheduledAutoSave');
const dueTicks = (scene) => scheduledArming(scene).filter((t) => t.firedAt !== null);

/**
 * Prove a due-tick arrived — and arrived *while the hold was on*, at or after `after`, the instant the
 * check put the blocker in place. Read off the seam the app arms through: `setTimeout` entries whose
 * callback is `runScheduledAutoSave`, with the delay it asked for and the moment it fired. Elapsed wall
 * clock proves nothing about whether the app's timer ran; this does. The delay is only bounded, never
 * matched: `armAutoSave` hands `setTimeout` `dueTime - Date.now()`, so the same quiet moment is armed at
 * 150ms or 149ms depending on a millisecond boundary, and a re-arm mid-hold may hand it a smaller one.
 */
function assertDue(scene, label, after = 0) {
  const [late] = dueTicks(scene).filter((t) => t.firedAt >= after);
  assert.ok(late,
    `${label}: the app’s own schedule timer ran with the hold on, per the seam that armed it`);
  assert.ok(late.delay <= IDLE_MS,
    `${label}: and it waited no longer than the idle moment this suite set (${late.delay}ms)`);
  return late;
}

/** The bytes the document's own file holds, or null while the folder has never been asked for it. */
function written(fs) {
  return fs.env.files.has('index.html') ? fs.env.files.get('index.html') : null;
}

/** The author's typing, in the live field — the change every other auto-save suite makes. */
function typeInto(scene, text) {
  scene.section.querySelector('.ev-prop-value').textContent = text;
  return tick(); // the app's own unsaved-changes rule counts the change here
}

/**
 * One page session in a folder-capable browser, the folder remembered before boot so a tick asks
 * for nothing. `ticked` is whether the author has the control on: the checks pinning what a session
 * says about writes it did *not* make need it both ways.
 */
async function session({ body = propertyRow(), ticked = true } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(body, { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  setDelays(app.window);
  const timers = recordTimers(app.window); // before any change, so no arming is missed
  const control = autoSaveControl(app.document);
  if (ticked) {
    control.click();
    await tick();
    assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
    assert.equal(fs.env.writableOpens, 0, 'and a tick over an unchanged document wrote nothing');
    assert.deepEqual(app.window.__operationLogs, [],
      'and the tick over a clean document recorded nothing: the log marker can sit at zero from here');
  }
  return { fs, control, writes: recordWrites(fs), timers, ...app };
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

/**
 * One page session whose folder was remembered before boot and whose document already has a change
 * outstanding — the state both an author's press and a tick of the control find the app in.
 */
async function dirtySession() {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(propertyRow(), { fs });
  await tick();
  setDelays(app.window);
  await typeInto(app, 'Firefox 140');
  assert.deepEqual(saveReading(app.document), ['Save!', true], 'one change, unwritten');
  return { fs, control: autoSaveControl(app.document), writes: recordWrites(fs), ...app };
}

/**
 * Tick the control on over a document that already has a change outstanding (D3's press of Save by
 * another route) and hand back the record it left.
 */
async function tickOverADirtyDocument() {
  const scene = await dirtySession();
  const from = scene.window.__operationLogs.length;
  scene.control.click();
  await until('the write the tick started has landed', () => landed(scene) >= 1);
  await tick(); // the record closes with the write, and this reads the pair, not half of it
  return { ...scene, record: logged(scene, from) };
}

/**
 * Press Save the way the author does, over the same document, and hand back the record it left. This
 * is the fixed point every "the tick reads like a press" claim is measured against, and this ticket
 * leaves it exactly as the save suite and the in-place-save suite found it.
 */
async function pressSaveOverADirtyDocument() {
  const scene = await dirtySession();
  const from = scene.window.__operationLogs.length;
  scene.document.getElementById('save-btn').click();
  await until('the write the author asked for has landed', () => landed(scene) >= 1);
  await tick(); // and its record with it
  return { ...scene, record: logged(scene, from) };
}

/**
 * Watch the one moment a write is provably in flight: the instant the fake folder hands the app a
 * writer on the document's own file. The writer is held open until the check releases it, so a check
 * can let a scheduled moment arrive while a write runs.
 */
function holdTheWrite(fs) {
  const folder = fs.env.pickedDir;
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (entryName, options) => {
    const file = await fileOf(entryName, options);
    if (entryName !== 'index.html') return file;
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      const closeOf = writable.close.bind(writable);
      writable.close = async () => { await gate; await closeOf(); };
      return writable;
    };
    return file;
  };
  return { release: () => release() };
}

/**
 * Hold every copy into the assets folder open from the instant its writer is handed over until the
 * check releases it, recording one entry per copy. This is the seam at which "an asset copy is
 * still running" exists at all — the fake folder writes synchronously otherwise — and that count is
 * the blocker the schedule reads.
 */
function holdAssetCopies(fs) {
  const copies = [];
  const folder = fs.env.pickedDir;
  const dirOf = folder.getDirectoryHandle.bind(folder);
  folder.getDirectoryHandle = async (name, options) => {
    const dir = await dirOf(name, options);
    if (name !== 'assets') return dir;
    const fileOf = dir.getFileHandle.bind(dir);
    dir.getFileHandle = async (fname, fopts) => {
      const file = await fileOf(fname, fopts);
      const writableOf = file.createWritable.bind(file);
      file.createWritable = async () => {
        const writable = await writableOf();
        let release = null;
        const gate = new Promise((resolve) => { release = resolve; });
        copies.push({ name: fname, release });
        const closeOf = writable.close.bind(writable);
        writable.close = async () => { await gate; await closeOf(); };
        return writable;
      };
      return file;
    };
    return dir;
  };
  return copies;
}

/** jsdom changes no visibility of its own, so a check defines it, as the visibility suite does. */
function setVisibility(scene, hidden) {
  const { document, window } = scene;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true, get: () => (hidden ? 'hidden' : 'visible'),
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true, get: () => hidden,
  });
  document.dispatchEvent(new window.Event('visibilitychange'));
  if (!hidden) {
    delete document.visibilityState;
    delete document.hidden;
  }
}

// The composition boundary, driven as the ordinary bubbling events the app's document-level
// listener hears: no check here needs an engine actually composing text.
const compositionEvent = (field, type) =>
  new field.ownerDocument.defaultView.Event(type, { bubbles: true, cancelable: true });

// The app's own pointer drag, driven the way the drag suites drive it: a handle pressed, a move
// wide enough to become a drag, and Escape to let go of it where it started.
function pointerEvent(window, type, x, y) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  Object.defineProperty(ev, 'button', { value: 0 });
  return ev;
}

/** Stub an element's rendered box (jsdom has no layout — the 0055 pattern). */
function setRect(el, left, top, right, bottom) {
  const rect = {
    left, top, right, bottom,
    x: left, y: top, width: right - left, height: bottom - top,
    toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => rect;
  return rect;
}

/** Give one section's body the geometry a leaf-row drag previews against. */
function stubBodyGeometry(window, section) {
  const body = section.querySelector(':scope > .ev-body');
  const items = [...body.children].filter((el) =>
    el.matches('.ev-comment, .ev-code, .ev-property, .ev-file, .ev-url, .ev-screenshot, .ev-section'));
  items.forEach((el, i) => setRect(el, 0, 100 + 40 * i, 300, 140 + 40 * i));
  setRect(body, 0, 100, 300, 140 + 40 * Math.max(items.length - 1, 0));
  window.document.elementFromPoint = () => section.querySelector(':scope > .ev-title > .ev-title-text');
}

// ---------------------------------------------------------------------
// The write the app made on its own, named
// ---------------------------------------------------------------------

test('a write the app made on its own is recorded as Auto-save completed', async () => {
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  await until('the scheduled write landed', () => landed(scene) >= 1);

  assert.deepEqual(recordPair(logged(scene, from), 'the unattended write'), {
    name: 'Auto-save',
    outcome: 'success',
    sentence: 'Auto-save completed',
  }, 'the same started/finished pair every operation leaves, in the unattended names of D11');
  assert.ok(scene.writes[0].bytes.includes('Firefox 140'),
    'and it is the record of the write that landed — the bytes the page was holding');
  assert.equal(completedRecords(scene, from).length, 1, 'one record for one write');
  assert.equal(scene.fs.env.writableOpens, 1, 'and one writer, which is the write that record names');

  await endSession(scene);
});

test('the record opens when the write opens, so a write never reaches the folder unrecorded', async () => {
  const scene = await session();
  const inFlight = holdTheWrite(scene.fs); // the writer stays open until the check lets it close
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  await until('the scheduled write had its writer open', () => scene.fs.env.writableOpens >= 1);

  assert.deepEqual(logged(scene, from), ['Operation started: Auto-save'],
    'the started line is already standing while the bytes are still going: the record belongs to the '
    + 'write, not to whatever noticed it finished');

  inFlight.release();
  await until('the write closed', () => landed(scene) >= 1);
  assert.deepEqual(recordPair(logged(scene, from), 'the write that closed'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  }, 'and it is finished by the write itself, once');

  await endSession(scene);
});

test('the unattended record has the shape an author’s save leaves, and differs only in name and sentence', async () => {
  const pressed = await pressSaveOverADirtyDocument();
  const press = recordPair(pressed.record, 'a press of Save');

  const scene = await session();
  await typeInto(scene, 'Firefox 140');
  await until('the scheduled write landed', () => landed(scene) >= 1);
  // This session ticked over a clean document, which is why its whole log is the one write below.
  const schedule = recordPair(logged(scene, 0), 'an unattended write');

  assert.equal(press.name, 'Save', 'a press is still the operation the save suite reads');
  assert.match(press.sentence, /^Saved \d{2}:\d{2}:\d{2}$/,
    'with its `Saved <time>` result exactly as the save and in-place-save suites pin it — untouched here');
  assert.equal(schedule.name, 'Auto-save', 'the name is one of the two things that tell them apart');
  assert.equal(schedule.outcome, press.outcome, 'same outcome channel, same pair of lines');
  assert.equal(schedule.sentence, 'Auto-save completed');
  assert.notEqual(schedule.sentence, press.sentence, 'the result sentence is the other');

  await endSession(pressed);
  await endSession(scene);
});

// ---------------------------------------------------------------------
// A failed write, with the folder’s own reason
// ---------------------------------------------------------------------

test('a failed unattended write is recorded as Auto-save failed, with the reason the folder gave', async () => {
  const reason = 'the disk on this machine is full';
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  scene.fs.env.failNextWrite = reason;
  await typeInto(scene, 'Firefox 140');
  await until('the scheduled write reached the folder and was refused',
    () => failedRecords(scene, from).length >= 1);

  assert.deepEqual(recordPair(logged(scene, from).slice(0, 2), 'the refused write'), {
    name: 'Auto-save',
    outcome: 'error',
    sentence: `Auto-save failed — ${reason}`,
  }, 'the failure pair of D11, with the folder layer’s own words as the reason');
  assert.equal(landed(scene), 0, 'and the record says what the folder did: no file was ever closed over');

  await endSession(scene);
});

test('each failed attempt reports the reason the folder threw it, and no generic phrase stands in', async () => {
  const reasons = ['the disk on this machine is full', 'the file is open in another program'];
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  scene.fs.env.failNextWrite = reasons[0];
  await typeInto(scene, 'Firefox 140');
  await until('the first attempt was refused', () => failedRecords(scene, from).length >= 1);
  scene.fs.env.failNextWrite = reasons[1]; // the retry ticket 11 armed is the second attempt
  await until('the retry was refused too', () => failedRecords(scene, from).length >= 2);
  await endSession(scene); // stop the schedule before it can add anything to the reading

  const failures = failedRecords(scene, from);
  assert.equal(failures.length, 2, 'two attempts, two records');
  assert.deepEqual(failures.map(finishedSentence), [
    `Auto-save failed — ${reasons[0]}`,
    `Auto-save failed — ${reasons[1]}`,
  ], 'each attempt carries the reason the folder threw it, verbatim, in the order the folder threw them');
  assert.ok(!failures.some((line) => line.includes('the folder permission was lost')),
    'a write the disk refused never borrows ticket 10’s reason for a folder that has gone');
  assert.ok(!failures.some((line) => /save failed(?! —)/i.test(line.replace('Auto-save failed — ', ''))),
    'and the reason is never a restatement of the fact that it failed');
});

test('a write abandoned for a missing grant leaves one record, not one for the attempt and one for the abandonment', async () => {
  const scene = await session();
  await typeInto(scene, 'Firefox 140');
  await until('the first write landed', () => landed(scene) >= 1);
  await tick(); // the finished line of that write is printed once its close resolves
  const from = scene.window.__operationLogs.length;

  scene.fs.env.permission = 'prompt'; // the grant disappears between writes
  await typeInto(scene, 'Firefox 141');
  await until('the abandoned write was recorded', () => logged(scene, from).length >= 1);
  // And it stays put: the abandonment takes the schedule down with it (ticket 10), so this session
  // prints nothing further. One attempt, one record — the write half and the abandonment do not each
  // report the same act, which is what a second log line for one write would look like.
  await wait(5 * IDLE_MS);

  assert.deepEqual(recordPair(logged(scene, from), 'the abandoned write'), {
    name: 'Auto-save',
    outcome: 'error',
    sentence: 'Auto-save failed — the folder permission was lost',
  }, 'the abandonment is the failed unattended write it was, in the same names as any other');
  assert.equal(logged(scene, from).length, 2, 'exactly one pair for it');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The author’s own save, unchanged
// ---------------------------------------------------------------------

test('the save a tick triggers is recorded exactly as a save the author pressed is recorded', async () => {
  const ticked = await tickOverADirtyDocument();
  const pressed = await pressSaveOverADirtyDocument();

  // Not the clock reading: the two sessions stamp two different seconds, and crossing a second
  // boundary between them is a fact about the machine, not the app. The records must agree in shape.
  assert.deepEqual(saveShape(ticked.record, 'the tick’s save'),
    saveShape(pressed.record, 'a press of Save'),
    'same operation name, same outcome, same kind of result sentence: the tick is a press of Save by another route (D3)');
  assert.equal(recordPair(ticked.record, 'the tick’s save').name, 'Save',
    'and it is recorded as a save, not as an auto-save');

  await endSession(ticked);
  await endSession(pressed);
});

test('nothing is recorded for the toggle itself', async () => {
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  scene.control.click(); // the author takes it back off
  await tick();
  scene.control.click(); // and puts it on again, over a document with nothing outstanding
  await tick();
  await wait(5 * IDLE_MS);

  assert.deepEqual(logged(scene, from), [],
    'a tick and an untick are not operations of their own; only the save a tick triggered is (D3)');
  assert.equal(scene.fs.env.writableOpens, 0, 'and neither opened a writer, which is why there is nothing to record');

  await endSession(scene);
});

test('a tick’s save and a scheduled write are told apart, and neither borrows the other’s name', async () => {
  const scene = await tickOverADirtyDocument();
  // The same session goes on scheduled: one more change, written by the app rather than by the author.
  await typeInto(scene, 'Firefox 141');
  await until('the scheduled write landed', () => landed(scene) >= 2);

  const lines = logged(scene, 0);
  assert.equal(lines.length, 4, 'two writes, two records, nothing else');
  assert.deepEqual(recordPair(lines.slice(0, 2), 'the write the author asked for'), {
    name: 'Save', outcome: 'success', sentence: lines[1].replace('Operation finished: Save — success — ', ''),
  });
  assert.deepEqual(recordPair(lines.slice(2, 4), 'the write the app asked for'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  });
  assert.match(lines[1].replace('Operation finished: Save — success — ', ''), /^Saved \d{2}:\d{2}:\d{2}$/);
  assert.ok(!lines.some((line) => line.includes('Auto-save') && line.startsWith('Operation finished: Save')),
    'nothing cross-names the two in either direction');
  assert.equal(new Set(lines.map((line) => line.split(': ')[1].split(' — ')[0])).size, 2,
    'two operations, two names, exactly as D11 words them');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// A write that never happened says nothing
// ---------------------------------------------------------------------

test('a clean document logs nothing: a ticked control left alone records no operation', async () => {
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  await wait(20 * IDLE_MS); // minutes of feature time, in the schedule’s own numbers

  assert.deepEqual(scheduledArming(scene), [],
    'the proof is stronger than the silence: the schedule was never armed at all, so no due-tick could '
    + 'have come and found a clean document to write (D8)');
  assert.deepEqual(logged(scene, from), [], 'Auto-save is not a heartbeat, and the log says so too');
  assert.equal(scene.fs.env.writableOpens, 0, 'and there was no attempt to record');

  await endSession(scene);
});

test('an unticked control records nothing: a change it was never asked to write leaves no line', async () => {
  const scene = await session({ ticked: false });
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  await wait(20 * IDLE_MS);

  assert.deepEqual(scheduledArming(scene), [],
    'an unticked control never armed the schedule once, which is why the silence below is the app’s and '
    + 'not a timer that failed to run');
  assert.deepEqual(logged(scene, from), [], 'the schedule never ran, so the log stayed silent');
  assert.equal(landed(scene), 0, 'and nothing was written');
  assert.deepEqual(saveReading(scene.document), ['Save!', true],
    'the author still reads the unwritten change on the Save button, which is the whole signal (D9)');

  await endSession(scene);
});

test('a write that stood aside for a write already in flight records nothing for itself', async () => {
  const scene = await session();
  const inFlight = holdTheWrite(scene.fs);
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  scene.document.getElementById('save-btn').click(); // the author’s press wins the folder
  assert.deepEqual(saveReading(scene.document), ['Saving...', true], 'and its write is in flight');
  const held = scene.window.performance.now(); // everything due after this instant is due mid-flight

  await wait(5 * IDLE_MS); // the scheduled moment arrives in the middle of it
  assertDue(scene, 'the schedule came due while a write was already running', held);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write stood aside rather than starting');
  assert.deepEqual(logged(scene, from), ['Operation started: Save'],
    'the only record standing is the author’s own write, still open — a write that never started has '
    + 'nothing to say, in the log as on the disk');

  inFlight.release();
  await until('the write in flight finished', () => landed(scene) >= 1);
  assert.deepEqual(recordPair(logged(scene, from), 'the author’s write'), {
    name: 'Save', outcome: 'success', sentence: logged(scene, from)[1].replace('Operation finished: Save — success — ', ''),
  });
  assert.equal(unattendedRecords(scene, from).length, 0,
    'and once it had finished, the satisfied schedule had no write left to record (D4)');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// A write that was held is not a write that failed
// ---------------------------------------------------------------------

test('a write held by a composition logs nothing while the word is open, and one record once it is committed', async () => {
  const scene = await session({ body: propertyRow() + commentRow() });
  const field = scene.section.querySelector('.ev-prop-value');
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  field.focus();
  field.dispatchEvent(compositionEvent(field, 'compositionstart'));
  const held = scene.window.performance.now(); // everything due after this instant is due mid-word

  await wait(5 * IDLE_MS); // the schedule came due and found the author mid-word
  assertDue(scene, 'the schedule came due mid-word', held);
  assert.deepEqual(logged(scene, from), [],
    'a write the app is holding is not an attempt, and least of all a failed one');
  assert.equal(landed(scene), 0, 'and nothing was written while the word was open');

  field.dispatchEvent(compositionEvent(field, 'compositionend'));
  await until('the held write ran the moment the word let go', () => landed(scene) >= 1);

  assert.deepEqual(recordPair(logged(scene, from), 'the write a composition was holding'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  }, 'held through the composition, recorded once when it ran');

  await endSession(scene);
});

test('a write held by a hidden tab logs nothing out of sight, and one record when the tab is back', async () => {
  const scene = await session();
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  setVisibility(scene, true); // the author switches away
  const held = scene.window.performance.now(); // everything due after this instant is out of sight
  await wait(5 * IDLE_MS);

  assertDue(scene, 'the schedule came due while the tab was out of sight', held);
  assert.deepEqual(logged(scene, from), [], 'a pending write held by the tab leaves nothing in the log');
  assert.equal(landed(scene), 0, 'and jsdom runs every timer on time, so nothing ran is the app’s doing, not the machine’s');

  setVisibility(scene, false); // and comes back: the write that tab owes runs now (D10)
  await until('the write the hidden tab owed ran', () => landed(scene) >= 1);

  assert.deepEqual(recordPair(logged(scene, from), 'the write a hidden tab was holding'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  }, 'one record, for the write that actually happened');

  await endSession(scene);
});

test('a write held by a drag logs nothing while the author holds the page, and one record when they let go', async () => {
  const scene = await session({ body: propertyRow() + commentRow() });
  stubBodyGeometry(scene.window, scene.section);
  const row = scene.section.querySelector('.ev-comment');
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 140');
  row.querySelector('.ev-drag-handle')
    .dispatchEvent(pointerEvent(scene.window, 'pointerdown', 100, 120));
  scene.document.dispatchEvent(pointerEvent(scene.window, 'pointermove', 130, 130));
  assert.equal(scene.document.body.classList.contains('ev-dragging-active'), true,
    'the app’s own pointer drag owns the page');
  const held = scene.window.performance.now(); // everything due after this instant is due mid-drag

  await wait(5 * IDLE_MS); // due mid-drag, and held
  assertDue(scene, 'the schedule came due mid-drag', held);
  assert.deepEqual(unattendedRecords(scene, from), [],
    'the app holding a write off an author’s hand is not a failure, and the log does not read like one '
    + '(the drag records its own `Move`, which is the drag’s act and not the write’s)');
  assert.equal(landed(scene), 0, 'and nothing was written while the row was in the air');

  scene.document.dispatchEvent(new scene.window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  })); // the author drops it back where it started
  assert.equal(scene.document.body.classList.contains('ev-dragging-active'), false,
    'the page is the author’s again');
  await until('the held write ran the moment the drag let go', () => landed(scene) >= 1);

  assert.deepEqual(recordPair(unattendedRecords(scene, from), 'the write a drag was holding'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  }, 'nothing for the hold, one record for the write');

  await endSession(scene);
});

test('a write held by an asset copy logs nothing while the copy runs, and one record when it lands', async () => {
  const scene = await session({ body: propertyRow() + commentRow() });
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.sourceFile = new scene.window.File(['invoice bytes'], 'invoice.pdf');

  await typeInto(scene, 'Firefox 140');
  await until('the change before the attach was written', () => landed(scene) >= 1);
  await tick(); // and its record with it: the marker below sits after the whole first write
  const from = scene.window.__operationLogs.length;

  await typeInto(scene, 'Firefox 141');
  await wait(IDLE_MS / 2);
  sectionAction(scene.section, 'add-file').click();
  await until('the attached file has its asset writer open, still copying', () => copies.length >= 1);
  assert.equal(copies[0].name, 'invoice.pdf', 'and it is copying the picked name');
  const midCopy = scene.window.performance.now(); // everything due after this instant is due mid-copy

  await wait(5 * IDLE_MS); // due while the copy is running, and held
  assertDue(scene, 'the schedule came due while the asset was still copying', midCopy);
  assert.deepEqual(unattendedRecords(scene, from), [],
    'a document written ahead of the picture it names would be a lie; the log does not claim one, and '
    + 'holding the write is not a failure');
  assert.equal(landed(scene), 1, 'and the document still holds only the write that came before');

  copies[0].release();
  await until('the held write ran the moment the copy landed', () => landed(scene) >= 2);

  assert.deepEqual(recordPair(unattendedRecords(scene, from), 'the write a copy was holding'), {
    name: 'Auto-save', outcome: 'success', sentence: 'Auto-save completed',
  }, 'one record for the write the copy was holding');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// One set of names, spelled once
// ---------------------------------------------------------------------

test('the unattended write’s log names are constants the three paths share', () => {
  const source = appSource();

  assert.match(source, /var AUTO_SAVE_OPERATION = 'Auto-save';/,
    'the operation name is named once');
  assert.match(source, /var AUTO_SAVE_COMPLETED = 'Auto-save completed';/,
    'D11’s success sentence is named once, exactly as the spec words it');
  assert.match(source, /var AUTO_SAVE_FAILED = 'Auto-save failed — ';/,
    'D11’s failure prefix is named once, em dash and spacing as the spec words it');
  assert.equal((source.match(/'Auto-save completed'/g) || []).length, 1,
    'and the success sentence is spelled in exactly one place');
  assert.equal((source.match(/'Auto-save failed — /g) || []).length, 1,
    'and so is the failure prefix: the abandoned write and the refused one report from the same words');
});

test('an unattended write reaches the log through the same operation mechanism as an authored one', () => {
  const source = appSource();

  // The write half takes the operation and the sentence it reports; the unattended save hands it
  // both, and nothing passes `null` to skip the record any more.
  assert.match(source, /await writeDocumentInPlace\(operation, AUTO_SAVE_COMPLETED\);/,
    'the unattended write carries the operation it opened, and its own sentence');
  assert.ok(!/writeDocumentInPlace\(null\)/.test(source),
    'and no write reaches the folder without a record of itself');
  assert.match(source, /operation = beginOperation\(AUTO_SAVE_OPERATION\);/,
    'the record opens when the write opens, on the same beginOperation an author’s click runs');
  assert.match(source, /noteUnattendedWriteFailure\(err, operation\)/,
    'and it is the write’s own record the failure finishes, so a failed attempt cannot double-count');
});
