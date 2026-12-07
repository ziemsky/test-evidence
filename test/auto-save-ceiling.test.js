// .scratch/auto-save/05 — the ceiling: at least once a minute.
//
// The idle delay alone is not auto-save. The due time is one expression (spec D4):
//
//     min(lastAuthoredChange + idle delay, dirtySince + ceiling delay)
//
// and the half this suite owns is the second one: **the ceiling**, counted from the moment the
// document became unsaved and *not* moved by the changes that follow it. An author who edits for
// twenty minutes without a fifteen-second pause is the author the feature exists for, and a
// schedule that re-armed the ceiling at every change would leave that author entirely unsaved — it
// would simply keep pushing its own due time out. So the claims here are the two bounds on one
// long stream of changes, and the anchor of the interval:
//
//   * the stream is written **inside the first ceiling interval** after the document went
//     unsaved, while the author is still in the middle of it;
//   * it is written **never more than once per interval** — at least one file per interval, never
//     two;
//   * a stream longer than two intervals therefore produces **at least two files**, each a newer
//     version of the document than the one before;
//   * the interval runs from the moment the document **went unsaved**, not from the last change,
//     and a save the author asks for restarts it, because that is when the document went clean;
//   * and a change that lands **inside** a ceiling write — bytes the write cannot cover — buys no
//     second file in the interval that has just produced one: the interval runs again from the write;
//   * and the ceiling stays one half of one expression: set against the idle delay, the **earlier**
//     number writes in both orders, and the later one writes nothing behind it;
//   * and on its own the ceiling never writes a document that is not unsaved, and writes nothing at
//     all once the author has taken the control off.
//
// Everything runs on the portable suite’s fake folder-capable browser (Seam 1) with the two
// numbers of the schedule set on the app’s one override object (Seam 2), so no check here waits on
// the feature’s real 15 or 60 seconds. Every checkpoint a check waits on is armed strictly after
// the app’s own timer for the same moment, so a loaded machine delays both together and keeps their
// order.
//
// **How the “never late either” half is pinned, and why it holds at any load.** `npm test` fans
// every check file into its own process, one per core, next to whatever else the box is running;
// measured on this tree, that alone puts a second or more between a timer being due and the browser
// running it, and a poll’s own `setTimeout(…, 20)` steps are just as late. So no bound here is
// allowed to be a stopwatch: each one is built out of two facts the scheduler cannot move. The
// first is what the app *asked for* — `recordTimers` in `test/helpers.js` records the delay the app
// handed `window.setTimeout` and the instant that timer ran, so the moment the app owed a write is
// `armedAt + delay`, its own promise, read with no reference to when anything was noticed. The
// second is where the write landed at the folder seam — `recordWrites`, the instant the file was
// closed over — bounded by the timer that owed it plus `SAVE_WORK_CPU_MS`, a figure in *work*, since
// from that timer to that instant the unattended save is promises through the folder layer and holds
// no timer of its own. Together they say exactly what the file always said — the app armed one interval and
// wrote when it came due — while charging the machine for the machine’s own lateness, which is
// what it is. The lower bounds are untouched: a timer cannot fire before it is due, so those
// already pinned the app rather than the box.
//
// What this suite does not re-assert is what tickets 01, 03 and 04 already pinned about the write
// itself (no dialog, no permission request, no download, no second writer, the Save button’s
// `Saving…`/`Saved`, the control never re-rendered) and what tickets 06–12 own (a write held by a
// drag, an asset copy or a composition; a hidden tab; a failed write; the log names). Ticket 04’s
// real-browser check, `test/auto-save-schedule.chromium.js`, already pins the feature’s real two
// numbers by value on a real page; a second browser check for a timing rule that must never wait
// on real timings would add nothing, so this ticket lands portable checks only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertWrittenOnDueTime,
  createFileSystemEnv,
  documentHandleKey,
  loadSectionWithBody,
  recordTimers,
  recordWrites,
  tick,
} from './helpers.js';

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env’s IndexedDB before load, as the schedule suite does. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/**
 * The two numbers of the schedule, set after load and before the changes being tested (Seam 2).
 * The idle delay is always set far beyond anything a check does, so every write a check sees inside
 * a stream can only be the ceiling: the stream never pauses long enough for the idle half to
 * mature, and nothing is left waiting on the feature’s fifteen seconds.
 */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

/** Authored rows of markup, booted as document content rather than built by clicking. */
const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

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

/** The bytes recorded on the document’s own file, or null while nothing has been written. */
function written(fs) {
  return fs.env.files.has('index.html') ? fs.env.files.get('index.html') : null;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One page session in a folder-capable browser with Auto-save on, on the check’s own two numbers.
 * The folder is already remembered, so the tick is silent and writes nothing: the document booted
 * clean, and a clean document is never written.
 */
async function scheduledSession({ rows = propertyRow(), idle, ceiling } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(rows, { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  const timers = recordTimers(app.window); // every delay the app asks the browser to wait for
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked nothing');
  assert.equal(fs.env.writableOpens, 0, 'and a tick over an unchanged document wrote nothing');

  return { fs, control, timers, ...app };
}

/** Type into a field the way the other suites do: the text the author types, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

/**
 * Every write the app finishes on the document’s own file, in order, each as the instant the file was
 * closed over and the bytes it held then — the shared folder-seam `recordWrites` from
 * `test/helpers.js`. `writes.length` is how many files the ceiling produced, the gap between two
 * entries is the interval the rate bound counts, and `bytes` tells one file from the next. The
 * schedule keeps its own timer to itself, so this is the only seam wide enough to see the rate at
 * all, and the only one whose moments are the app’s rather than a poll’s.
 */

/**
 * Hold the next write to the document’s own file open from the instant its writer is handed over
 * until the check releases it, and report that instant in `seen`. This is how a check puts an
 * authored change inside a write that is already running: the bytes being written were serialized
 * before the writer opened, so a change made here is one the write cannot cover.
 */
function holdTheWrite(fs, atClose) {
  const seen = [];
  const closed = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const folder = fs.env.pickedDir;
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (name, options) => {
    const file = await fileOf(name, options);
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      seen.push(Date.now());
      const closeOf = writable.close.bind(writable);
      writable.close = async () => {
        await gate;
        await closeOf();
        // Read the author’s signal at the instant the file was closed over, before anything else the
        // app does in that moment — including, in a check watching for it, another write.
        closed.push({ at: Date.now(), save: atClose ? atClose() : null });
      };
      return writable;
    };
    return file;
  };
  return { seen, closed, release };
}

// Every checkpoint below is watched for far longer than the interval the check asked the app for, so
// a loaded machine — `npm test` runs several portable files at a time — never turns a green app red
// by running one of its timers late. What the checks hold the app to is when a write landed relative
// to the numbers the app was given, never whether a poll noticed it.
const POLLS = 150; // 3 seconds of watching, against intervals of a fraction of that

/** Poll until `fn` holds, or the settle window runs out: the app writes across several tasks. */
async function until(label, fn, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return;
    await wait(20);
  }
  assert.fail(label);
}

/**
 * A stream of authored changes with no pause: one every `step` ms, `rounds` times. The gaps stay
 * far shorter than any idle delay a check sets, so the stream never offers the idle half of the due
 * time a chance to mature — only the ceiling can write it. Returns the versions in the order the
 * author typed them and the instant the first change was made, which is where the ceiling starts.
 * The versions are zero-padded to one width so no version is a substring of another, and a saved
 * file can be read back as exactly one of them.
 */
async function stream(value, { rounds, step, marker }) {
  const typed = [];
  const at = [];
  const start = Date.now();
  for (let round = 0; round < rounds; round++) {
    const version = `${marker} ${String(round).padStart(3, '0')}`;
    typeInto(value, version);
    typed.push(version);
    at.push(Date.now());
    await wait(step);
  }
  return { typed, at, start, end: at[at.length - 1] };
}

/**
 * Which version of the document each file holds, as the index of the change that produced it.
 * `serialize()` writes the document as the page held it at the moment of the write, and each change
 * replaces the field’s text, so a file answers exactly one of the versions the author typed.
 */
function versions(writes, typed) {
  return writes.map((write) => {
    const index = typed.findIndex((version) => write.bytes.includes(version));
    assert.ok(index >= 0, 'every file the app wrote holds a version the author had actually typed');
    return index;
  });
}

/**
 * A machine running this suite runs several files at once, so a timer can arrive late: measured on
 * this box during a full run, the app’s interval landed up to 300ms after it was due. That
 * scheduler’s lateness is charged to the scheduler — see the header — so the only slack any bound
 * below carries is `SAVE_WORK_CPU_MS`, the work between the app’s own timer running and the file
 * being closed over. What a check still needs a wall-clock allowance for is one of its own sleeps,
 * which is what this constant names; it never appears in a bound about the app.
 */
const LOAD_ALLOWANCE_MS = 600;

/**
 * The two load-proof facts behind every “and it was not late either” below, taken together for one
 * write: the moment the app armed it for (`armedAt + delay`, the delay it asked the browser for,
 * read off the app’s own promise rather than off the wall clock) was never later than the moment
 * the schedule owed it; and the write landed within a turn of the instant that timer ran. A
 * schedule that re-armed the ceiling at every change fails the first of these — its owed moment
 * moves out with the stream — and a schedule that sat on a due write fails the second, whatever
 * either machine was doing at the time.
 */

/** The gaps between consecutive writes, in order: what the rate bound counts. */
function writeGaps(writes) {
  return writes.slice(1).map((write, i) => write.at - writes[i].at);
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
// One long stream, measured against both bounds (spec D4, U13)
// ---------------------------------------------------------------------

test('a stream of changes with no pause is written inside the first ceiling interval, never more than once per interval, and so at least twice over three intervals', async () => {
  // 5.2 seconds of changes every 130ms, against a 1500ms ceiling and a 20-second idle delay: three
  // and a half ceiling intervals, with no pause anywhere near the idle delay. Each bound on its own
  // is not enough — a schedule that wrote on every change would satisfy “inside the first interval”
  // and fail the rate, and a schedule that re-armed the ceiling per change would satisfy the rate
  // over zero files and fail everything else.
  const CEILING = 1500;
  const IDLE = 20000;
  const STEP = 130;
  const ROUNDS = 40; // ≈ 5200ms of stream

  const scene = await scheduledSession({ idle: IDLE, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const value = scene.section.querySelector('.ev-prop-value');

  const { typed, start, end } = await stream(value, { rounds: ROUNDS, step: STEP, marker: 'Firefox' });
  const streamMs = ROUNDS * STEP;
  const observedMs = end - start; // what the stream actually took: a loaded box only ever runs a step late

  // **At least one file per interval.** The first write landed inside the first ceiling interval
  // after the document went unsaved — while this stream was still running, three intervals short of
  // its end. A ceiling re-armed at each change could only have written after the stream stopped.
  assert.ok(writes.length >= 1,
    `the file changed during a stream of ${ROUNDS} changes with no pause: the ceiling wrote for an `
    + 'author who never stopped to type');
  const lateness = writes[0].at - start;
  assert.ok(lateness >= CEILING,
    `the first write landed ${lateness}ms after the document went unsaved: never before the `
    + `${CEILING}ms ceiling had run`);
  assertWrittenOnDueTime(writes[0], scene.timers, {
    idle: CEILING, label: 'the first ceiling interval of the stream',
    });

  // **Never two files in one interval.** Every pair of consecutive writes is a whole interval apart.
  const gaps = writeGaps(writes);
  assert.ok(gaps.every((gap) => gap >= CEILING - 1), // 1ms for clock granularity only
    `no two writes landed inside one ceiling interval — the gaps were [${gaps.join(', ')}]ms, every `
    + `one of them at least ${CEILING}ms`);
  const intervals = Math.ceil(observedMs / CEILING);
  assert.ok(writes.length <= intervals,
    `${writes.length} files over ${observedMs}ms of stream (${streamMs}ms of changes asked for, on a `
    + `box that let the steps run ${observedMs - streamMs}ms long) is never more than one per ceiling `
    + `interval (${intervals} intervals in that window)`);

  // **So at least two files, each a newer document.** A stream three and a half intervals long is
  // not one save, and the files are different versions: each holds the version the author was on
  // when the app wrote it, and none of them is the state the document was in when it went dirty.
  assert.ok(writes.length >= 2,
    `a stream longer than two ceiling intervals produced ${writes.length} file(s), not one: the `
    + 'author is never left more than one interval behind the file');
  const seen = versions(writes, typed);
  assert.ok(seen.every((index, i) => i === 0 || index > seen[i - 1]),
    `each file held a newer version than the one before it (${seen.join(' → ')})`);
  assert.ok(seen[0] > 0,
    `and the first file was version ${seen[0]} of ${ROUNDS}, not the document as it was when it went `
    + 'unsaved: the ceiling catches up with the author, it does not fall back to an old version');

  assert.deepEqual(scene.fs.env.writableOverlaps, [],
    'and the document’s own file never had two writers open at once');
  assert.equal(scene.control.checked, true, 'the control stayed on throughout, untouched by any write');
  await endSession(scene);
});

// ---------------------------------------------------------------------
// Where the interval starts (spec D4: “the ceiling is measured from the moment
// the document became unsaved, not from the last change”)
// ---------------------------------------------------------------------

test('the interval that writes an author mid-stream started when the document went unsaved, and the next interval starts where it went unsaved again', async () => {
  // Sixteen changes 200ms apart against a 900ms ceiling and a 20-second idle delay: the stream runs
  // over three intervals, no gap in it is anywhere near the interval, and none of it is anywhere
  // near the idle delay. Anchored where the spec anchors it, the first file lands about 900ms after
  // the *first* change, holding a version from the middle of the stream while the author is still
  // typing. Anchored on the last change instead, every change pushes the due time a full interval
  // further out: the first file would hold the version the stream ended on, and would land only after
  // the author stopped. The interval after that file starts where the document became unsaved again,
  // which is the first change after the write.
  const CEILING = 900;
  const STEP = 200;
  // First change to last: ≈ 3000ms, over three intervals. The stream is deliberately long enough that
  // the "a full interval before the last change" claim below has the same load allowance the timing
  // bounds carry (2100ms of room against a 900 + 600ms ceiling), so no bound in this check turns into
  // a stopwatch that only holds on an idle machine.
  const ROUNDS = 16;

  const scene = await scheduledSession({ idle: 20000, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const value = scene.section.querySelector('.ev-prop-value');

  const { typed, at, start, end } = await stream(value, { rounds: ROUNDS, step: STEP, marker: 'Firefox' });

  assert.ok(writes.length >= 1,
    `a stream of ${ROUNDS} changes with no pause ended with nothing written: the ceiling never came `
    + 'due, because every change pushed it further out instead of staying where it belongs');
  const lateness = writes[0].at - start;
  assert.ok(lateness >= CEILING,
    `the first file landed ${lateness}ms after the first change: never before the ${CEILING}ms `
    + 'ceiling had run');
  assertWrittenOnDueTime(writes[0], scene.timers, {
    idle: CEILING,
    label: 'the first interval, counted from the moment the document went unsaved',
    });
  const firstVersion = versions(writes, typed)[0];
  assert.ok(firstVersion > 0 && firstVersion < ROUNDS - 1,
    `and that file holds version ${firstVersion} of ${ROUNDS}: the document as the author had it `
    + 'part-way through the stream — neither the state it went unsaved in, nor the state the stream '
    + 'ended in, which is what an interval measured from the last change would have written');
  assert.ok(writes[0].at < end - CEILING,
    `and it was on the disk ${end - writes[0].at}ms before the author’s last change, a full interval `
    + 'before it: the ceiling was already running long before that change existed');
  const gaps = writeGaps(writes);
  assert.ok(gaps.every((gap) => gap >= CEILING - 1), // 1ms for clock granularity only
    `and the stream was still written at most once per interval — the gaps were [${gaps.join(', ')}]ms`);

  // The next interval starts where the document became unsaved again: the first change after the
  // write, not the last change before it and not the write’s own moment.
  const again = at.find((when) => when > writes[0].at);
  assert.ok(again > writes[0].at, 'a change after the write made the document unsaved again');
  await until('the second ceiling interval wrote the document again', () => writes.length >= 2);
  const secondLateness = writes[1].at - again;
  assert.ok(secondLateness >= CEILING,
    `the second file landed ${secondLateness}ms after that change: a full interval, counted from the `
    + 'moment the document became unsaved again');
  assertWrittenOnDueTime(writes[1], scene.timers, {
    idle: CEILING,
    label: 'the interval that restarted where the document went unsaved again',
    });
  const later = versions(writes, typed);
  assert.ok(later.length >= 2 && later[1] > firstVersion,
    `and that file is a newer version of the document than the first one was (${firstVersion} → `
    + `${later[1]})`);

  await endSession(scene);
});


// ---------------------------------------------------------------------
// A save the author asks for restarts the interval (spec D4; ticket 04 pinned
// “the author’s Save satisfies the schedule”, which here is an interval)
// ---------------------------------------------------------------------

test('a save the author asks for mid-stream restarts the ceiling, because that is when the document went clean', async () => {
  const CEILING = 1200;
  const STEP = 150;
  const scene = await scheduledSession({ idle: 20000, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const value = scene.section.querySelector('.ev-prop-value');

  // The author types for a while, well inside the first interval, and presses Save.
  const typed = [];
  for (let round = 0; round < 4; round++) {
    typed.push(`Firefox ${140 + round}`);
    typeInto(value, typed[round]);
    await wait(STEP);
  }
  const pressedAt = Date.now();
  scene.document.getElementById('save-btn').click();
  await tick();
  // Wait on the fact, not on a stopwatch: the press’s own write landing is what closes the document
  // out, and a loaded machine can take longer than any fixed sleep would allow.
  await until('the author’s own Save had written the document', () => writes.length >= 1);

  assert.equal(writes.length, 1, 'the press wrote the document once, before any interval matured');
  assert.ok(writes[0].bytes.includes(typed[3]), 'and it carried everything typed up to the press');

  // Then the author keeps going, at the same pace, for two ceiling intervals’ worth of changes. The
  // interval starts from clean at the press, so no unattended write is due until an interval has
  // run since the document became unsaved again. A schedule still holding an interval that began
  // before the press would write here, seconds early — a second file for changes the author had
  // just saved by hand.
  const after = await stream(value, { rounds: 12, step: 200, marker: 'Chrome' });
  const late = writes.slice(1);

  assert.ok(late.length >= 1,
    'the stream kept earning writes after the press: restarting the interval did not stop it');
  // No unattended write inside an interval of the press. The author had just saved by hand, and a
  // schedule still holding an interval that began before the press would write here, seconds early:
  // a second file for changes that were already on the disk.
  const lateMs = late.map((write) => write.at - pressedAt);
  assert.ok(lateMs.every((ms) => ms >= CEILING - 1), // 1ms for clock granularity only
    `no unattended write landed within a ceiling interval of the author’s press — they arrived `
    + `[${lateMs.join(', ')}]ms after it`);
  // And it is not late either. The interval runs from the moment the document went unsaved again,
  // which is the first change after the press; neither bound is measured across this check’s own
  // pacing, because the press and that change are the app’s moments, not the test’s.
  const resumedAt = after.at[0];
  const since = late[0].at - resumedAt;
  assert.ok(since >= CEILING - 1, // 1ms for clock granularity only
    `the first unattended write after the press landed ${since}ms after the document went unsaved `
    + `again: a whole interval, restarted at the press`);
  assertWrittenOnDueTime(late[0], scene.timers, {
    idle: CEILING, label: 'the interval the author’s own Save restarted',
    });
  assert.ok(late.length <= Math.ceil((after.end - pressedAt) / CEILING),
    `${late.length} writes over ${after.end - pressedAt}ms of stream after the press is still at most `
    + 'one per interval');
  assert.ok(after.typed.some((version) => late[0].bytes.includes(version)),
    'and it wrote a change made after the press, not the ones the author had already saved');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The second bound, in the one case that can break it: a change that lands
// while a ceiling write is already running, so the write cannot cover it
// ---------------------------------------------------------------------

test('a change that lands while a ceiling write is running does not buy a second file inside the same interval', async () => {
  // The ceiling is counted from the moment the document became unsaved, and a write that lands while
  // it is unsaved puts everything it did not cover in exactly that position: unsaved since the write.
  // Keep that older moment and the next due time is already in the past the moment the author types
  // again, and the interval that has just produced a file produces another one seconds later — two
  // files inside one ceiling interval, which D4 rules out. So the interval restarts at the write, and
  // the change the write missed is written when that interval runs out, with nothing lost.
  const CEILING = 600;
  const scene = await scheduledSession({ idle: 20000, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const held = holdTheWrite(scene.fs, () => saveReading(scene.document));
  const value = scene.section.querySelector('.ev-prop-value');
  const title = scene.section.querySelector('.ev-title-text');

  typeInto(value, 'Firefox 140');
  await until('the ceiling write started', () => held.seen.length >= 1);
  typeInto(title, 'Checkout flow'); // a change lands inside the write, which cannot cover it
  await tick();
  held.release();
  await until('the running write finished', () => held.closed.length >= 1);
  const writtenAt = held.closed[0].at;

  assert.equal(writes.length, 1,
    'the write that could not cover the newest change produced one file, not a second one on its '
    + 'heels: one ceiling interval does not hand out two files');
  assert.deepEqual(held.closed[0].save, ['Saving...', true, true],
    'and at the instant the file was closed over the document still reads saving: that write is not '
    + 'over until the app has taken note of it');
  assert.ok(writes[0].bytes.includes('Firefox 140') && !writes[0].bytes.includes('Checkout flow'),
    'the bytes that landed were the document as it stood when the write opened, not as it stood when '
    + 'it closed');
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and once that write is over the document reads unsaved: it did not cover the newest change, '
    + 'which is the same position a press of Save would have left it in');

  typeInto(value, 'Firefox 141'); // the author keeps working
  const resumed = Date.now(); // the moment the document went unsaved again, after the held write
  await tick();
  await wait(Math.round(CEILING * 0.5));
  assert.equal(writes.length, 1,
    `no second file landed within half a ceiling interval of the first — ${writes.length - 1} in the `
    + `${Math.round(CEILING * 0.5)}ms since it, against an interval of ${CEILING}ms`);

  await until('the next ceiling interval, counted from the write that had just run, wrote the document',
    () => writes.length >= 2);
  const since = writes[1].at - writtenAt;
  assert.ok(since >= CEILING - 1, // 1ms for clock granularity only
    `and it landed ${since}ms after that write: a whole ceiling interval at least, never two in one`);
  assertWrittenOnDueTime(writes[1], scene.timers, {
    idle: CEILING,
    label: 'the interval restarted by the change the held write could not cover',
    });
  assert.ok(writes[1].bytes.includes('Checkout flow') && writes[1].bytes.includes('Firefox 141'),
    'and that file carries the change the running write missed along with the one made after it');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document is saved');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The guarantee the feature is named for: an author who never stops editing is
// written in every interval, at five intervals long
// ---------------------------------------------------------------------

test('an author who edits for five ceiling intervals without a pause is written in every one of them', async () => {
  // Seven and a fifth seconds of changes every 180ms against a 1200ms ceiling: five and a half
  // intervals, and no gap anywhere near the thirty-second idle delay. The claim is that the author is
  // never left more than one interval behind the file — “at least once a minute” at the feature’s own
  // numbers — which is a bound on *every* gap the stream produces: from the first change to the first
  // file, between consecutive files, and from the last change of the stream to the file that follows
  // it. None of it may be a fifteen-second wait for a pause that never comes.
  const CEILING = 1200;
  const STEP = 180;
  const ROUNDS = 40; // ≈ 7200ms of stream

  const scene = await scheduledSession({ idle: 30000, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const value = scene.section.querySelector('.ev-prop-value');

  const { typed, start } = await stream(value, { rounds: ROUNDS, step: STEP, marker: 'Safari' });
  const streamMs = ROUNDS * STEP;

  assert.ok(writes.length >= 4,
    `${writes.length} writes over ${streamMs}ms of stream is at least one for each of the four whole `
    + 'ceiling intervals the stream walks through: an author who never pauses is never left more than '
    + 'one interval behind the file');
  const gaps = writeGaps(writes);
  assert.ok(gaps.every((gap) => gap >= CEILING - 1), // 1ms for clock granularity only
    `never two files in one interval — the gaps were [${gaps.join(', ')}]ms, every one of them at `
    + `least the ${CEILING}ms interval`);
  // And never a whole interval without a file: each write after the first was owed one interval from
  // the file before it — that interval starts at most one ${STEP}ms change late — and landed with the
  // timer the app armed for it, which no loaded scheduler can move.
  writes.slice(1).forEach((write, index) => assertWrittenOnDueTime(write, scene.timers,
    { idle: CEILING, label: `interval ${index + 2} of the stream` }));
  const first = writes[0].at - start;
  assert.ok(first >= CEILING,
    `and the first interval of the stream produced its file no earlier than its ${CEILING}ms ceiling `
    + `(${first}ms)`);
  assertWrittenOnDueTime(writes[0], scene.timers, { idle: CEILING, label: 'interval 1 of the stream' });

  const seen = versions(writes, typed);
  assert.ok(seen.every((index, i) => i === 0 || index > seen[i - 1]),
    `every file was a newer version of the document than the one before it (${seen.join(' → ')})`);
  assert.deepEqual(scene.fs.env.writableOverlaps, [],
    'and the document’s own file never had two writers open at once');

  // The last change of the stream, and the interval that answers it. The author stopped typing, but
  // nothing about this document invites a fifteen-second pause: the change was made a moment after
  // the previous file, so the idle half of the due time has barely started. The ceiling is what puts
  // the author’s work on disk.
  const lastWritten = writes.length;
  await until('the interval after the stream wrote the author’s last change', () => writes.length >= lastWritten + 1);
  const tail = writes[writes.length - 1].at - writes[lastWritten - 1].at;
  assert.ok(tail >= CEILING - 1,
    `and it came ${tail}ms after the file before it — one interval from the moment the document went `
    + 'unsaved again, not the idle delay for a pause the author never took');
  assertWrittenOnDueTime(writes[writes.length - 1], scene.timers,
    { idle: CEILING, label: 'the interval that answers the last change' });
  const lastVersion = versions(writes.slice(-1), typed)[0];
  assert.equal(lastVersion, ROUNDS - 1,
    `and the file holds version ${lastVersion}: the very change that ended the stream is on the disk`
  );

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The ceiling is only half of one expression. Set against the idle delay it
// has to behave two ways at once: the earlier number writes, whichever of the
// two it is, and the later one writes nothing behind it.
// ---------------------------------------------------------------------

test('the two numbers are independent: the earlier of them writes, in both orders, and the later one writes nothing behind it', async () => {
  // The same session shape twice, with the two numbers the other way round: 600ms against 1600ms
  // and 1600ms against 600ms. Whichever is shorter is the one that writes, and it writes exactly
  // once — so the schedule is one minimum of two independent numbers, not one delay used twice and
  // not a pair that has to be remembered separately. Neither number here is the feature’s own, and
  // no check waits on fifteen or sixty seconds.
  const EARLY = 600;
  const LATE = 1600;

  for (const order of ['ceiling first', 'idle first']) {
    const idle = order === 'ceiling first' ? LATE : EARLY;
    const ceiling = order === 'ceiling first' ? EARLY : LATE;

    const scene = await scheduledSession({ idle, ceiling });
    const writes = recordWrites(scene.fs);
    const value = scene.section.querySelector('.ev-prop-value');

    typeInto(value, 'Firefox 140');
    const changedAt = Date.now();
    await wait(Math.round(EARLY * 0.5));
    assert.equal(writes.length, 0,
    `${order}: half way to the shorter of the two numbers, with the longer one still ${LATE}ms away, `
    + 'nothing has been written');

    await until(`${order}: the shorter of the two numbers wrote the change`, () => writes.length >= 1);
    const at = writes[0].at - changedAt;
    assert.ok(at >= EARLY - 1, // 1ms for clock granularity only
      `${order}: the change was written ${at}ms after it was made, never before the shorter number `
      + `(${EARLY}ms) had run`);
    assertWrittenOnDueTime(writes[0], scene.timers,
      { idle: EARLY, label: `${order}: the shorter of the two numbers, armed as one due time` });

    // Now let the longer number mature as well. What this holds the schedule to is that one change
    // carries one due time: the write that answered the shorter number consumed it, so the longer
    // number has no write of its own — a schedule that armed a timer per number, or re-armed after
    // writing, writes twice here. That the document being clean is what stops an idle document from
    // being written over and over is the next check's claim, and ticket 04's.
    await wait(LATE - EARLY + LOAD_ALLOWANCE_MS);
    assert.equal(writes.length, 1,
      `${order}: the longer of the two numbers matured and wrote nothing behind the first write — one `
      + 'change carries one due time, and the shorter number already spent it');
    assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
      `${order}: and the document reads saved, which is what stopped the second number`);
    assert.equal(scene.fs.env.writableOpens, 1, `${order}: one change, one writer`);

    await endSession(scene);
  }
});

// ---------------------------------------------------------------------
// What the ceiling must never do on its own: write a document that is not
// unsaved, or write anything once the author has taken the control off. The
// idle delay is set beyond each check, so the ceiling is the only number that
// could ever fire — 04 pins the same rules for the schedule in general, and
// these two lines are the ceiling’s own side of them.
// ---------------------------------------------------------------------

test('with nothing outstanding the ceiling writes nothing, and with the control off it writes nothing at all', async () => {
  const CEILING = 300;
  const WAIT = CEILING * 3 + LOAD_ALLOWANCE_MS; // four ceiling intervals of doing nothing

  const scene = await scheduledSession({ idle: 20000, ceiling: CEILING });
  const writes = recordWrites(scene.fs);
  const value = scene.section.querySelector('.ev-prop-value');

  await wait(WAIT);
  assert.equal(writes.length, 0,
    `a ticked control, an untouched document and four ceiling intervals: nothing was written — the `
    + 'ceiling runs from the moment the document went unsaved, and it has never gone unsaved');
  assert.equal(scene.fs.env.writableOpens, 0, 'and no writer was opened on the document file at all');
  assert.deepEqual(saveReading(scene.document), ['Save', false, false],
    'and the Save button never once lit for a write that never happened');

  // A change starts a ceiling, and taking the control off takes the ceiling away with it — the
  // change is made first here, which is the order 04’s untick check does not drive.
  typeInto(value, 'Firefox 140');
  await tick();
  scene.control.click();
  await tick();
  assert.equal(scene.control.checked, false, 'the control is off');

  await wait(WAIT);
  assert.equal(writes.length, 0,
    'four ceiling intervals after a change the author left unsaved, with the control off: nothing was '
    + 'written, because there is no schedule left to run');
  assert.equal(scene.fs.env.writableOpens, 0, 'and no writer was opened at all');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the document stands unsaved, exactly as it did before Auto-save existed');

  await endSession(scene);
});
