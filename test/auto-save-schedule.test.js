// .scratch/auto-save/04 — the document saves itself when the author stops.
//
// With the Auto-save control ticked, one timer is armed for one due time (spec D4): the
// earlier of the **idle delay** since the last authored change and the **ceiling** since the
// document went dirty. When it fires, the write it starts is the unattended save ticket 01
// built, into the folder the tick earned in ticket 03 — so this is not a second save path,
// and nothing here waits on the feature's real 15 or 60 seconds: the two numbers are read off
// the app's one override object at the moment each timer is armed (Seam 2), and every check
// sets them to its own short pair.
//
// Everything runs on the portable suite's fake folder-capable browser (Seam 1), the same seam
// the save, in-place-save, unattended-save and tick suites use: it reports the folder grant,
// counts the dialogs opened and the permissions requested, counts the writers opened on the
// document's own file and records when two of them overlapped, records the bytes written
// there, and lists every download. What belongs to the real browser — where the control sits,
// what a real click and a rebuilt toolbar do — is pinned in test/auto-save-control.chromium.js,
// which asserts no timing at all. What later tickets own is named in their own suites: the
// blockers that hold a due write (06–08), the hidden tab (09), the lost grant (10), the retry
// and the refusal strip (11), and the log names for unattended writes (12).

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  createFileSystemEnv,
  recordWrites,
  dispatchContextMenu,
  documentHandleKey,
  loadSectionWithBody,
  sectionAction,
  tick,
} from './helpers.js';

// D1's sentence, so a check can say the control kept explaining itself through a write rather
// than turning into a status line.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, the way the rename suite does. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/**
 * The two numbers of the schedule, set after load and before the change being tested: the app
 * reads them where it arms each timer, so a check never waits on the real fifteen seconds and
 * never reaches into the timer itself.
 */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

/** Authored rows of markup, booted as document content rather than built by clicking. */
const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

const commentRow = (text = 'Checkout worked') =>
  `<div class="ev-comment"><span class="ev-text ev-comment-text">${text}</span></div>`;

const fileRow = (href = 'assets/notes.pdf', label = 'notes.pdf') =>
  `<div class="ev-file"><a href="${href}" target="_blank" rel="noopener">${label}</a></div>`;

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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every poll below waits far longer than the delay the check asked the app for, so a loaded
// machine — `npm test` runs the portable suite several files at a time — never turns a green app
// red by running one of its timers late. What each check *does* hold the app to is that it kept the
// delay value it was given and never wrote before that delay had run out.
const POLLS = 150; // 3 seconds of watching, against delays of a fraction of that

/** Poll for a condition the app reaches asynchronously, and name the claim if it never does. */
async function until(label, fn, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return true;
    await wait(20);
  }
  assert.fail(label);
}

/**
 * Wait for a scheduled write to land, and report how long that took from `start`. The window is
 * generous so a busy machine never turns a check red on its own — `npm test` fans ninety-odd jsdom
 * files over every core, and a poll's own sleeps are as late as that makes them. What the number
 * returned is built from is the write's own instant at the folder seam (`recordWrites`, installed by
 * the session helpers as `fs.recordedWrites`), never the instant a poll happened to look, so a check
 * that compares elapsed time against the delays the app was told to use is measuring the app.
 */
async function untilWritten(fs, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (written(fs) !== null) {
      const landed = fs.recordedWrites.at(-1);
      return landed ? landed.at - start : Date.now() - start;
    }
    await wait(20);
  }
  return null;
}

/** Wait for the app to have opened `count` writers on the document's own file. */
async function untilWrites(fs, count, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fs.env.writableOpens >= count) return true;
    await wait(20);
  }
  return false;
}

/**
 * One page session in a folder-capable browser, with Auto-save on and the schedule on the
 * check's own short delays. The folder is already remembered, so the tick is silent and writes
 * nothing: the document booted clean, and a clean document is never written. Each check then
 * makes one authored change and says when the app writes it.
 */
async function scheduledSession({ rows = propertyRow(), idle = 500, ceiling = 60000 } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadSectionWithBody(rows, { fs });
  recordWrites(fs);
  await tick(); // boot restores the remembered folder: this is an in-place session
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
  assert.equal(fs.env.writableOpens, 0, 'and a tick over an unchanged document wrote nothing');
  assert.deepEqual(saveReading(app.document), ['Save', false, false],
    'the session starts with Auto-save on, nothing outstanding, and nothing written');

  return { fs, control, ...app };
}

/** Type into a field the way the other suites do: the text the author types, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

/**
 * The saved file read as markup rather than as a string. A saved evidence file carries this app's
 * one inline <style> and <script>, and their source names every control and mark by attribute, so
 * searching the whole file for chrome would find the program, not what was written by accident.
 */
function savedMarkup(saved) {
  const savedDom = new JSDOM(saved).window.document;
  savedDom.querySelectorAll('script, style').forEach((node) => node.remove());
  return savedDom.documentElement.outerHTML;
}

/**
 * Watch the one moment at which a write is provably in flight: the instant the fake folder hands
 * the app a writer on the document's own file. `at` is called there and its reading kept; `hold`
 * keeps that writer open until the check releases it, so a check can act while a write runs.
 */
function watchTheWrite(fs, at, { hold = false } = {}) {
  const folder = fs.env.pickedDir;
  const seen = [];
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (name, options) => {
    const file = await fileOf(name, options);
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      seen.push(at ? at() : null);
      if (hold) {
        const closeOf = writable.close.bind(writable);
        writable.close = async () => { await gate; await closeOf(); };
      }
      return writable;
    };
    return file;
  };
  return { seen, release };
}

/**
 * The claim every kind of authored change has to carry: the app counts it as a change, and the
 * file it then writes by itself is exactly the bytes the page was holding — no Save pressed, one
 * writer, nothing downloaded.
 */
async function assertWritesTheChange(scene, what, change) {
  const before = scene.window.__evidence.serialize();
  change();
  await until(`${what}: the app counts this as an authored change`,
    () => scene.window.__evidence.serialize() !== before);
  const held = scene.window.__evidence.serialize();

  const elapsed = await untilWritten(scene.fs, Date.now());
  assert.notEqual(elapsed, null, `${what}: the app wrote it by itself, with no Save pressed`);
  assert.equal(written(scene.fs), held, `${what}: with exactly the bytes the page was holding`);
  assert.equal(scene.fs.env.writableOpens, 1, 'and exactly one writer on the document file');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'and no downloaded copy');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads what it reads after a press of Save');
}

// ---------------------------------------------------------------------
// The shape of the schedule: one due time, two rules (spec D4)
// ---------------------------------------------------------------------

test('the two numbers of the schedule sit on the app’s one override object, and a value a check sets is kept', async () => {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const fresh = loadSectionWithBody(propertyRow(), { fs });
  recordWrites(fs);
  await tick();

  assert.deepEqual(
    [fresh.window.__evidence.autoSaveIdleDelay, fresh.window.__evidence.autoSaveCeilingDelay],
    [15000, 60000],
    'the idle delay and the ceiling are published where the app’s other injectable constants live',
  );

  // …and they are read when the timer is armed, so a check that sets a short pair before the
  // change it is testing gets that pair, not the feature’s fifteen seconds. The bound sits many
  // times above the pair the check set and far below the app’s own 15000ms: a schedule that ignored
  // the check’s value would sit out this check entirely and write nothing.
  setDelays(fresh.window, { idle: 300, ceiling: 60000 });
  autoSaveControl(fresh.document).click();
  await tick();
  typeInto(fresh.section.querySelector('.ev-prop-value'), 'Firefox 140');
  const start = Date.now();
  await tick();

  const elapsed = (await untilWritten(fs, start)) ?? 99000;
  assert.ok(elapsed < 5000,
    `the check’s 300ms idle delay is the delay the app used (wrote after ${elapsed}ms — the app’s own `
    + '15000ms would have outlasted this check entirely)');
  assert.ok(written(fs).includes('Firefox 140'), 'and it wrote the change');
});

test('an authored change is not written before the idle delay, and is written once the delay has passed', async () => {
  const scene = await scheduledSession({ idle: 1200 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  const start = Date.now();
  await tick(); // the app's own unsaved-changes rule sees the change here

  await wait(250);
  assert.equal(written(scene.fs), null,
    '250ms into a 1200ms idle delay: the author is still working, and nothing has been written');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the Save button still says the change is unwritten');

  const elapsed = await untilWritten(scene.fs, start);
  assert.notEqual(elapsed, null, 'once the idle delay has passed, the app writes it');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer on the document file — one change, one write');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'and the change is in the bytes it wrote');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads exactly what it reads after a press of Save');
});

test('a stream of changes with no pause is written once the idle delay has passed since the last of them, and once for the whole stream', async () => {
  const scene = await scheduledSession({ idle: 1500 });
  const value = scene.section.querySelector('.ev-prop-value');
  const start = Date.now();

  // Four changes a tenth of a second apart — every gap far shorter than the idle delay, so no gap
  // of the stream can be what let a write through. Never one idle delay of quiet, and never an
  // idle delay since the last of them until the stream stops.
  for (const version of ['Firefox 140', 'Firefox 141', 'Firefox 142', 'Firefox 143']) {
    typeInto(value, version);
    await tick();
    await wait(100);
    assert.equal(written(scene.fs), null, `${version}: mid-stream the app keeps its hands off the file`);
  }

  // A third of an idle delay past the last change, and well short of an idle delay measured from
  // the first: the idle clock runs from the last authored change, not from the first one and not
  // per change.
  await wait(500);
  assert.equal(written(scene.fs), null, 'the idle delay is still running from the last change');

  const elapsed = await untilWritten(scene.fs, start);
  assert.notEqual(elapsed, null, 'the pause is long enough: the stream is written');
  assert.ok(written(scene.fs).includes('Firefox 143'), 'written as one write, with the last change in it');
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer for four changes — the app does not write per change');
});

test('the ceiling is measured from the moment the document went dirty, and is not re-armed by the changes that follow', async () => {
  // The idle delay sits beyond the whole stream, so nothing that writes here can be the idle half
  // of the expression: the stream never pauses, and the ceiling is the only thing that can write.
  //
  // The claim is read as a fact, not as a stopwatch: a stream of changes longer than the ceiling is
  // written *while the author is still in the middle of it*. A schedule that re-armed the ceiling at
  // each change could only write once the ceiling had run since the *last* change, which is after
  // the stream has stopped — so a file still untouched at the end of a long stream is what would say
  // the ceiling had been moved. A bound on the elapsed time would make that claim on a quiet machine
  // and flake on a loaded one, so only the floor is timed: a timer cannot arrive before its due.
  // This is the case the ceiling exists for — an author who never stops to type.
  const scene = await scheduledSession({ idle: 9000, ceiling: 900 });
  const value = scene.section.querySelector('.ev-prop-value');
  const start = Date.now();

  typeInto(value, 'Firefox 140');
  await tick();
  await wait(250);
  assert.equal(written(scene.fs), null,
    '250ms into a 900ms ceiling, mid-stream: the ceiling has not run and nothing is written');

  let landedAfter = null;
  let changes = 1;
  const typed = ['Firefox 140'];
  for (let round = 0; round < 40 && landedAfter === null; round++) {
    await wait(50);
    changes += 1;
    const version = `Firefox ${139 + changes}`;
    typed.push(version);
    typeInto(value, version);
    await tick();
    if (written(scene.fs) !== null) landedAfter = changes;
  }

  assert.notEqual(landedAfter, null,
    `the file changed with ${changes} changes made and the stream still running: the ceiling, counted `
    + 'from the moment the document went dirty, wrote an author who never paused');
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= scene.window.__evidence.autoSaveCeilingDelay,
    `and it landed ${elapsed}ms after the document went dirty, never before the 900ms ceiling ran`);
  const saved = written(scene.fs);
  assert.ok(typed.slice(1).some((version) => saved.includes(version)),
    'and it wrote the document as the author had it part-way through the stream, not as it was when '
    + 'it went dirty');

  // Nothing of the schedule may outlive the check: the control comes off, and with it the timer.
  // (That a schedule writes only once per ceiling is ticket 05's to pin.)
  scene.control.click();
  await tick();
});

test('a ticked control left in an untouched document writes nothing, however long it waits', async () => {
  // A minute and a half of feature time in three-quarters of a second of real time: 100ms idle,
  // 250ms ceiling. Auto-save is not a heartbeat — it has nothing to do while nothing is outstanding.
  const scene = await scheduledSession({ idle: 100, ceiling: 250 });
  const permissions = scene.fs.env.queryPermissionCalls;
  await wait(1200);

  assert.equal(written(scene.fs), null, 'nothing was written');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened on the document file at all');
  assert.equal(scene.fs.env.pickerCalls.length, 0, 'no folder dialog');
  assert.equal(scene.fs.env.queryPermissionCalls, permissions,
    'and the quiet read of the folder grant was never repeated for a write with no reason to run');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'no downloaded copy');
  assert.deepEqual(saveReading(scene.document), ['Save', false, false],
    'and the Save button never once lit for a write that never happened');
  assert.equal(scene.control.checked, true, 'the control is still on, waiting for something to write');
});

// ---------------------------------------------------------------------
// What arms the schedule — and what does not
// ---------------------------------------------------------------------

test('typing in a field arms the schedule', async () => {
  const scene = await scheduledSession();
  await assertWritesTheChange(scene, 'typing',
    () => typeInto(scene.section.querySelector('.ev-title-text'), 'Checkout flow'));
});

test('an add arms the schedule', async () => {
  const scene = await scheduledSession();
  await assertWritesTheChange(scene, 'the add',
    () => sectionAction(scene.section, 'add-comment').click());
  assert.ok(savedMarkup(written(scene.fs)).includes('ev-comment'), 'the added row is in the bytes it wrote');
});

test('a delete arms the schedule', async () => {
  const scene = await scheduledSession({ rows: propertyRow() + commentRow() });
  scene.window.confirm = () => true; // the app asks before deleting; here the author answers yes
  await assertWritesTheChange(scene, 'the delete',
    () => sectionAction(scene.section, 'delete').click());
  assert.equal(scene.document.querySelectorAll('#evidence > .ev-section').length, 0,
    'the section is gone from the page, and from the file the app wrote');
});

test('a move arms the schedule', async () => {
  const scene = await scheduledSession({ rows: propertyRow() + commentRow() });
  const body = scene.section.querySelector(':scope > .ev-body');
  const property = scene.section.querySelector('.ev-property');
  await assertWritesTheChange(scene, 'the move', () => {
    assert.equal(scene.window.__evidence.moveElement(property, body, null), true, 'the move happened');
  });
  assert.equal(body.lastElementChild, property, 'the moved row is where the author put it');
});

test('a paste arms the schedule', async () => {
  const scene = await scheduledSession();
  const property = scene.section.querySelector('.ev-property');
  await assertWritesTheChange(scene, 'the paste', () => {
    sectionAction(property, 'copy-element').click();
    sectionAction(property, 'paste-after').click();
  });
  assert.equal(scene.section.querySelectorAll('.ev-property').length, 2,
    'the pasted row is in the page, and it is in the bytes the app wrote');
});

test('renaming an attached file arms the schedule', async () => {
  const scene = await scheduledSession({ rows: fileRow() });
  scene.fs.env.assetsFiles.set('notes.pdf', new scene.window.Blob(['the attached notes']));
  scene.window.prompt = () => 'plan.pdf'; // the author's answer to the app's rename question

  await assertWritesTheChange(scene, 'the rename',
    () => scene.document.querySelector('.ev-file [data-action="rename-file"]').click());
  assert.ok(written(scene.fs).includes('assets/plan.pdf'),
    'the attachment is under its new name in the bytes the app wrote');
  assert.deepEqual([...scene.fs.env.assetsFiles.keys()], ['plan.pdf'],
    'and the asset itself moved, within the same folder');
});

test('the marks the app puts on the live page neither arm the schedule nor reach the bytes it writes', async () => {
  // One real change, then a steady stream of everything the app stamps on its own: the toolbox a
  // right-click summons and the ownership marks it leaves behind, the section numbers, the
  // property-key and evidence-column measurements. None of it is an authored change, so the write
  // the change earned still lands on its own idle delay — while the stamps are still arriving, and
  // the stream outlasts that delay by a margin no machine can shrink — and once, with none of the
  // app's marks in the file. An implementation that counted the stamps as changes would keep
  // pushing that due time out and never write inside the stream at all.
  const scene = await scheduledSession({ rows: propertyRow() + commentRow(), idle: 700 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  const held = scene.window.__evidence.serialize();

  let landed = null;
  for (let round = 0; round < 30 && landed === null; round++) {
    dispatchContextMenu(scene.window, scene.section.querySelector('.ev-title-text'));
    scene.window.__evidence.renumber();
    scene.window.__evidence.alignProps();
    scene.window.__evidence.alignEvidenceColumns();
    await wait(60);
    landed = written(scene.fs) !== null ? round : landed;
  }

  assert.notEqual(landed, null,
    `the change was written ${landed} rounds into a stream of the app’s own marks that ran for longer `
    + 'than the 700ms idle delay: the stamps neither armed a write of their own nor pushed the one '
    + 'the change earned out of the stream');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one write for one authored change');
  assert.equal(written(scene.fs), held, 'and the bytes carry the author’s change and none of the app’s marks');
  const saved = savedMarkup(written(scene.fs));
  assert.ok(!saved.includes('data-chrome'), 'no toolbox markup');
  assert.ok(!saved.includes('data-key-w'), 'no property-key measurement');
  assert.ok(!saved.includes('--ev-gutter-width'), 'no evidence-column measurement');
  assert.ok(!saved.includes('data-palette-active'), 'no palette ownership mark');
});

// ---------------------------------------------------------------------
// What a scheduled write looks like, and what it never does
// ---------------------------------------------------------------------

test('during an unattended write the Save button reads Saving…, and afterwards it reads Saved with the unsaved light off', async () => {
  const scene = await scheduledSession({ idle: 120 });
  const midWrite = watchTheWrite(scene.fs, () => saveReading(scene.document));

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  assert.notEqual(await untilWritten(scene.fs, Date.now()), null, 'the scheduled write ran');

  assert.equal(midWrite.seen.length, 1, 'the check saw the moment the document file was being written');
  assert.deepEqual(midWrite.seen[0], ['Saving...', true, true],
    'mid-write the Save button says so and refuses a second press — exactly the state a save the '
    + 'author asked for puts it in (D9)');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and afterwards it reads saved, the unsaved-changes indication off, exactly as after the author’s own save (U16)');
});

test('the control never changes appearance during a write, and is never re-rendered as part of one', async () => {
  const scene = await scheduledSession({ idle: 120 });
  const toolbar = scene.document.getElementById('toolbar');
  const midWrite = watchTheWrite(scene.fs, () => [
    scene.control.checked, scene.control.disabled, scene.control.title,
    scene.document.getElementById('auto-save-toggle') === scene.control,
    scene.document.getElementById('toolbar') === toolbar,
  ]);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  assert.notEqual(await untilWritten(scene.fs, Date.now()), null, 'the scheduled write ran');

  assert.equal(midWrite.seen.length, 1, 'the check saw the moment the document file was being written');
  assert.deepEqual(midWrite.seen[0], [true, false, AUTO_SAVE_SENTENCE, true, true],
    'mid-write the control is still ticked, still available, still explaining itself in the same '
    + 'words, and still the element the author ticked: a write rebuilds no toolbar and borrows no '
    + 'look of its own (D9)');
});

test('an unattended write opens no dialog, requests no permission, downloads nothing, and never changes how the page session saves', async () => {
  const scene = await scheduledSession({ idle: 120 });
  const dialogs = scene.fs.env.pickerCalls.length;
  const requests = scene.fs.env.requestPermissionCalls;

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  assert.ok(await untilWrites(scene.fs, 1), 'the first scheduled write ran');
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'a timer opened no folder dialog');
  assert.equal(scene.fs.env.requestPermissionCalls, requests, 'and asked for no permission');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'and downloaded no copy');

  // Nor does an unattended write change the kind of session this is: the next authored change goes
  // to the same file in the same folder, still without a dialog and still without a download.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await tick();
  assert.ok(await untilWrites(scene.fs, 2), 'the second scheduled write ran');
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'still no folder dialog');
  assert.equal(scene.fs.env.requestPermissionCalls, requests, 'still no permission request');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'still no downloaded copy');
  assert.ok(written(scene.fs).includes('Firefox 141'), 'and it landed in the document’s own file');

  // The document is clean again, so give the author something to press Save for: that gesture goes
  // to the same file, without a dialog, exactly as it did before Auto-save existed.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await tick();
  scene.document.getElementById('save-btn').click();
  await tick();
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'the author’s own Save still writes without asking');
  assert.equal(scene.fs.env.writableOpens, 3, 'and it opened a writer on the document’s own file');
  assert.ok(written(scene.fs).includes('Firefox 142'), 'the session never dropped to download-fallback');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'nothing was downloaded anywhere');
});

test('a write that is due does not start while a write is in flight, and opens no second writer on the document file', async () => {
  const scene = await scheduledSession({ idle: 40 });
  const midWrite = watchTheWrite(scene.fs, null, { hold: true });

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick(); // a write is scheduled, 40ms out
  scene.document.getElementById('save-btn').click();
  assert.deepEqual(saveReading(scene.document), ['Saving...', true, true], 'the author’s write is in flight');

  await wait(200); // the scheduled moment arrives in the middle of it
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write stood aside rather than starting');
  assert.deepEqual(scene.fs.env.writableOverlaps, [],
    'and the document’s own file never had two writers open (D8)');

  midWrite.release();
  await wait(80);
  assert.equal(scene.fs.env.writableOpens, 1, 'still one write, once the running one finished');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'and it carried the change');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'the document counts as saved');
});

// ---------------------------------------------------------------------
// The author stays the one in charge
// ---------------------------------------------------------------------

test('a Save the author presses while a write is scheduled leaves exactly one write for that change', async () => {
  const scene = await scheduledSession({ idle: 300 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();

  scene.document.getElementById('save-btn').click();
  await tick();
  const bytes = written(scene.fs);
  assert.ok(bytes && bytes.includes('Firefox 140'), 'the author’s press wrote the change');
  assert.equal(scene.fs.env.writableOpens, 1, 'one write');

  await wait(500); // well past the scheduled moment, which is now simply dropped
  assert.equal(scene.fs.env.writableOpens, 1, 'the write that had been scheduled never started');
  assert.equal(written(scene.fs), bytes, 'and the file was not touched a second time');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'the schedule is satisfied');
});

test('the keyboard Save shortcut while a write is scheduled also leaves exactly one write', async () => {
  const scene = await scheduledSession({ idle: 300 });
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();

  // The app listens for the shortcut on the document, which is where a real keypress lands.
  scene.document.dispatchEvent(new scene.window.KeyboardEvent('keydown',
    { key: 's', ctrlKey: true, bubbles: true }));
  await tick();
  const bytes = written(scene.fs);
  assert.ok(bytes && bytes.includes('Firefox 140'), 'the shortcut wrote the change');
  assert.equal(scene.fs.env.writableOpens, 1, 'one write');

  await wait(500);
  assert.equal(scene.fs.env.writableOpens, 1, 'and the scheduled write for the same change never ran');
});

test('unticking stops the schedule: a change made afterwards is never written on its own', async () => {
  const scene = await scheduledSession({ idle: 100, ceiling: 250 });
  scene.control.click(); // untick
  assert.equal(scene.control.checked, false, 'the control is off');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  await wait(1500); // fifteen idle delays and six ceilings, in feature time

  assert.equal(written(scene.fs), null, 'nothing was written');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened at all');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the change stands unsaved exactly as it did before Auto-save existed');

  scene.document.getElementById('save-btn').click();
  await tick();
  assert.ok(written(scene.fs).includes('Firefox 140'), 'the Save button still writes, control off or on');
});

test('unticking while a write is running lets that write finish, and starts no other', async () => {
  const scene = await scheduledSession({ idle: 40 });
  const midWrite = watchTheWrite(scene.fs, null, { hold: true });

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  await until('the scheduled write had started', () => midWrite.seen.length === 1);

  scene.control.click(); // the author changes their mind while the app is half-way through writing
  assert.equal(scene.control.checked, false, 'the control is off');
  midWrite.release();
  await wait(120);

  assert.ok(written(scene.fs) && written(scene.fs).includes('Firefox 140'),
    'the write that had already started finished, change and all: a half-written document is worse '
    + 'than an unwritten one');
  assert.equal(scene.fs.env.writableOpens, 1, 'and no second write ran after the untick');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the document is left honestly saved, not left reading unsaved by an untick that came too late');
});
