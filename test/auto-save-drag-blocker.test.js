// .scratch/auto-save/06 — a write whose moment has come during a drag waits, and runs the
// instant that drag ends.
//
// A **blocker** (spec D5) is a state the app already keeps that holds a due write; a write held
// by one is a **pending write**: it runs the moment the last blocker lets go, with no new delay,
// and never one write per released blocker. The blocker this ticket lands is the app's one
// pointer drag — a leaf row, a whole section, or a table-of-contents entry — observed as an
// event at the two places the app ends a drag, never polled. What is deliberately *not* a
// blocker is pinned here too, explicitly, so the list cannot quietly grow: an open toolbox, an
// open panel, and a focused text field hold nothing, because the serializer strips every mark
// the app puts on the live page.
//
// Everything runs on the portable suite's fake folder-capable browser (Seam 1), on the app's own
// drag machinery driven with real pointer events (the 0026/0055 pattern: the pointer lifecycle
// is jsdom's, the geometry is stubbed the way the screenshot-drop suite stubs it). The two
// numbers of the schedule come from the app's one override object (Seam 2), exactly as the
// schedule and ceiling suites set them; nothing here waits on the feature's real 15 or 60
// seconds. What belongs to a real page — a drag through real layout — is the browser check.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  assertArmedForDelay,
  assertNoTurnBetween,
  assertWroteWithinSaveWork,
  assertWroteWithoutWaiting,
  createFileSystemEnv,
  cpuMicros,
  documentHandleKey,
  loadApp,
  recordTimers,
  recordWrites,
  tick,
  timerOwing,
  toolboxOver,
} from './helpers.js';

// ---------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load, the way the rename suite does. */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/** The two numbers of the schedule, set after load and before the change being tested. */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

/**
 * A session that is *dirty before it drags*: one authored change starts the schedule, and the
 * drag is then started on top of a write that is due. The ceiling stays far out so the only thing
 * that can ever write here is the idle delay the check was given.
 */
async function dirtySession({ idle = 1500, ceiling = 600000 } = {}) {
  const fs = createFileSystemEnv();
  rememberFolder(fs);
  const app = loadApp(bootOver(TREE), { fs });
  await tick(); // boot restores the remembered folder: this is an in-place session
  const timers = recordTimers(app.window); // every delay the app asks the browser to wait for
  setDelays(app.window, { idle, ceiling });

  const control = autoSaveControl(app.document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 0, 'the folder was already chosen, so the tick asked for nothing');
  assert.equal(fs.env.writableOpens, 0, 'and a tick over an unchanged document wrote nothing');

  // One authored change, in the way every other auto-save suite makes one: the author's typing,
  // in the live field.
  app.document.querySelector('.ev-prop-value').textContent = 'Firefox 140';
  await tick(); // the app's own unsaved-changes rule sees the change here
  assert.deepEqual(saveReading(app.document), ['Save!', true, false],
    'the document is unsaved, the schedule is armed, and nothing has been written yet');

  // Every “when did it land” below is read off the folder seam, not off the moment a poll noticed
  // it: `writes[i].at` is the instant the app closed the file over, which no amount of load on the
  // machine running this suite can move.
  return { fs, control, writes: recordWrites(fs), timers, ...app };
}

// ---------------------------------------------------------------------
// The starting document, as authored markup (the 0026 drag suite's pattern)
// ---------------------------------------------------------------------

const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

const commentRow = (text) =>
  `<div class="ev-comment"><span class="ev-text ev-comment-text">${text}</span></div>`;

/** 1 "Alpha" (property, comment) and 2 "Beta" (comment), authored. */
const TREE = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('Alpha', propertyRow() + commentRow('Checkout worked')) +
  authored('Beta', commentRow('Card declined')) +
  '</main>';

function bootOver(main) {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
}

const sections = (document) => [...document.querySelectorAll('#evidence .ev-section')];
const sectionByTitle = (document, title) =>
  sections(document).find(
    (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === title,
  );
const bodyOf = (section) => section.querySelector(':scope > .ev-body');
const tocEntries = (document) => [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
const titlesInOrder = (document) =>
  sections(document).map((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent);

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

/** Poll for a condition the app reaches asynchronously, and name the claim if it never does. */
async function until(label, fn, tries = 800) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return true;
    await wait(20);
  }
  assert.fail(label);
}

/**
 * How long it takes the app to write from `start`, or null if it never does within `tries` polls.
 * The answer is the write's own moment — `writes[0].at`, the instant the folder layer closed the
 * file over — minus `start`, never the instant a poll happened to look: `npm test` runs ninety-odd
 * files at once and a poll's own `setTimeout(…, 20)` steps land as late as that load makes them.
 * So the polls are only ever a budget for *whether* to keep waiting, generous enough that a loaded
 * machine never turns a green app red, and every bound a check puts on *when* names that number.
 */
async function timeToWrite(scene, start, tries = 800) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (scene.writes.length >= 1) return scene.writes[0].at - start;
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

/**
 * The saved file read as markup rather than as a string: an evidence file carries this app's one
 * inline <style> and <script>, and their source names every control and mark by attribute, so
 * searching the whole file for a class would find the program, not what was written by accident.
 */
function savedDocument(saved) {
  const dom = new JSDOM(saved).window.document;
  dom.querySelectorAll('script, style').forEach((node) => node.remove());
  return dom;
}

// ---------------------------------------------------------------------
// The app's own drag machinery, driven the way the drag suites drive it
// ---------------------------------------------------------------------

function pointerEvent(window, type, x, y, button = 0) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  Object.defineProperty(ev, 'button', { value: button });
  return ev;
}

const press = (window, handle, x, y) => handle.dispatchEvent(pointerEvent(window, 'pointerdown', x, y));
const moveTo = (window, document, x, y) => document.dispatchEvent(pointerEvent(window, 'pointermove', x, y));
const release = (window, document) => document.dispatchEvent(pointerEvent(window, 'pointerup', 0, 0));
const escape = (window, document) =>
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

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

/**
 * Give one section's body real geometry: its items stacked 40px tall from y=100, and hit-testing
 * pointing inside that section. A pointer over a gap then previews a line in that body, and a
 * release there performs the move — the drop the app would make in a real page.
 */
function stubBodyGeometry(window, section) {
  const body = bodyOf(section);
  const items = [...body.children].filter((el) =>
    el.matches('.ev-comment, .ev-code, .ev-property, .ev-file, .ev-url, .ev-screenshot, .ev-section'));
  const rects = items.map((el, i) => setRect(el, 0, 100 + 40 * i, 300, 140 + 40 * i));
  setRect(body, 0, 100, 300, 140 + 40 * Math.max(items.length - 1, 0));
  window.document.elementFromPoint = () => section.querySelector(':scope > .ev-title > .ev-title-text');
  return { items, rects };
}

/**
 * Give the TOC tree real geometry (the toc-drag suite's stub): rows 24px tall from y=40, a panel
 * box, and hit-testing that resolves a pointer to the row under it.
 */
function stubTocGeometry(window, document) {
  const entries = tocEntries(document);
  let y = 40;
  const rows = entries.map((entry) => {
    const top = y;
    const bottom = top + 24;
    entry.getBoundingClientRect = () => ({
      left: 0, top, right: 240, bottom, x: 0, y: top, width: 240, height: 24, toJSON: () => ({}),
    });
    y = bottom;
    return { entry, top, bottom };
  });
  setRect(document.getElementById('toc-panel'), 0, 0, 240, 800);
  const tree = document.getElementById('toc-tree');
  window.document.elementFromPoint = (x, py) => {
    if (x < 0 || x > 240) return null;
    if (py < rows[0].top) return null;
    if (py > rows[rows.length - 1].bottom) {
      return py <= rows[rows.length - 1].bottom + 8 ? tree : null;
    }
    const row = rows.find((r) => py >= r.top && py < r.bottom);
    return row ? row.entry : null;
  };
  return rows;
}

/** The app's own signal that a drag owns the page — the state the blocker reads, not a new one. */
function assertDragging(document, label) {
  assert.equal(document.body.classList.contains('ev-dragging-active'), true,
    `${label}: the app's own pointer drag owns the page`);
}

/**
 * Let go of the drag, and mark both clocks at that instant. Every check below measures the write a
 * release owes from this mark, and measures it in work: the save from here to the closed file holds
 * no timer, so a busy machine can stretch how long it takes and not how much it is.
 */
function releaseAndMark(scene, letGo) {
  scene.releasedCpu = cpuMicros();
  scene.releasedWall = Date.now();
  letGo();
}

/** The claim every check makes at the moment the drag ends: one write, right away, the moved bytes. */
async function assertWroteImmediately(scene, { moved }) {
  const elapsed = await timeToWrite(scene, scene.releasedWall);
  assert.notEqual(elapsed, null,
    'the held write ran the instant the drag ended — no new delay');
  // “Right away” is stated on the app's own two moments, not on a stopwatch: no schedule timer was
  // armed and run between the release and the closed file — so there was no wait in the write — and
  // all that lies between them is work, which a loaded machine can stretch on the clock and cannot
  // inflate at all. The idle delays these sessions are given are far longer than that work, so a
  // write with no wait in front of it is the one the release owed.
  assertWroteWithoutWaiting(scene.writes[0], scene.timers, scene.releasedCpu,
    'the held write ran on the release, not on a fresh wait');
  assertNoTurnBetween(scene.timers, scene.releasedWall, scene.writes[0].at,
    'and the release wrote in its own turn, before the loop moved on');
  assertWroteWithinSaveWork(scene.writes[0], scene.releasedCpu,
    "and nothing but the save's own work lay between the release and the closed file");
  await wait(120); // long enough for a second write for the same change to show up if one ran
  assert.equal(scene.fs.env.writableOpens, 1,
    'exactly one writer on the document file — one held write, not one per change or per blocker');
  const saved = savedDocument(written(scene.fs));
  moved(saved);
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads exactly what it reads after a press of Save');
}

// ---------------------------------------------------------------------
// A leaf row
// ---------------------------------------------------------------------

test('a write due during a leaf-row drag does not write, and runs the moment the drop ends the drag', async () => {
  const scene = await dirtySession({ idle: 1500 });
  const alpha = sectionByTitle(scene.document, 'Alpha');
  const beta = sectionByTitle(scene.document, 'Beta');
  const row = bodyOf(alpha).querySelector('.ev-comment');
  stubBodyGeometry(scene.window, beta);

  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 120, 125); // past the ~4px threshold: the drag is in flight
  assertDragging(scene.document, 'a row drag');
  moveTo(scene.window, scene.document, 120, 200); // over Beta's body: the line previews there
  assert.equal(
    scene.document.querySelector('.ev-drop-line').parentElement,
    bodyOf(beta),
    'the drop line is previewed inside Beta, so this release really is a drop',
  );

  // The idle delay runs out mid-drag. The author's hand is on the page: nothing is written.
  await wait(1700);
  assert.equal(written(scene.fs), null,
    'the write came due while the row was in the air, and the app kept its hands off the file');
  assert.equal(scene.fs.env.writableOpens, 0, 'not even a writer was opened');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the Save button still says the change is unwritten');

  releaseAndMark(scene, () => release(scene.window, scene.document)); // the drop: the previewed move happens
  assert.equal(bodyOf(beta).querySelectorAll('.ev-comment').length, 2,
    'Beta holds its own comment and the one just dropped');
  assert.equal(bodyOf(beta).lastElementChild, row, 'the row moved into Beta');
  assert.equal(bodyOf(alpha).querySelector('.ev-comment'), null, 'and Alpha no longer holds it');
  await assertWroteImmediately(scene, {
    moved: (saved) => {
      const savedBeta = [...saved.querySelectorAll('#evidence .ev-section')]
        .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Beta');
      assert.ok(
        [...savedBeta.querySelectorAll('.ev-comment .ev-comment-text')]
          .some((t) => t.textContent === 'Checkout worked'),
        'the bytes the held write produced are the moved document: the row is in its new section',
      );
      const savedAlpha = [...saved.querySelectorAll('#evidence .ev-section')]
        .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      assert.equal(savedAlpha.querySelectorAll('.ev-comment').length, 0,
        'and the section it left has no copy of it');
      assert.ok(written(scene.fs).includes('Firefox 140'), 'and the typed change is in them too');
      assert.equal(written(scene.fs), scene.window.__evidence.serialize(),
        'they are exactly the bytes a press of Save at that moment would have produced');
    },
  });

  await endSession(scene);
});

test('a cancelled row drag still ends the block, and the pending write runs', async () => {
  const scene = await dirtySession({ idle: 1500 });
  const alpha = sectionByTitle(scene.document, 'Alpha');
  const row = bodyOf(alpha).querySelector('.ev-comment');
  stubBodyGeometry(scene.window, sectionByTitle(scene.document, 'Beta'));

  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 120, 125);
  assertDragging(scene.document, 'a row drag');

  await wait(1700); // due mid-drag, held
  assert.equal(written(scene.fs), null, 'nothing was written while the author held the row');

  releaseAndMark(scene, () => escape(scene.window, scene.document)); // the author drops it back where it started
  assert.equal(scene.document.body.classList.contains('ev-dragging-active'), false,
    'the block is gone — the page is the author\'s again');
  assert.equal(titlesInOrder(scene.document).length, 2, 'and nothing moved');
  await assertWroteImmediately(scene, {
    moved: (saved) => {
      assert.ok(written(scene.fs).includes('Firefox 140'),
        'the held write wrote the change it was already holding, nothing more and nothing less');
      const savedAlpha = [...saved.querySelectorAll('#evidence .ev-section')]
        .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      assert.equal(savedAlpha.querySelectorAll('.ev-comment').length, 1,
        'and a cancelled drag moved nothing in the bytes it wrote');
    },
  });

  await endSession(scene);
});

// ---------------------------------------------------------------------
// A whole section
// ---------------------------------------------------------------------

test('a write due during a section drag does not write, and runs the moment the drop ends the drag', async () => {
  const scene = await dirtySession({ idle: 1500 });
  const beta = sectionByTitle(scene.document, 'Beta');
  const alpha = sectionByTitle(scene.document, 'Alpha');
  stubBodyGeometry(scene.window, alpha);

  press(scene.window, beta.querySelector(':scope > .ev-title > .ev-drag-handle'), 100, 40);
  moveTo(scene.window, scene.document, 120, 45);
  assertDragging(scene.document, 'a section drag');
  moveTo(scene.window, scene.document, 120, 200); // Alpha's body: Beta becomes a subsection
  assert.equal(
    scene.document.querySelector('.ev-drop-line').parentElement,
    bodyOf(alpha),
    'the drop line is previewed inside Alpha, so this release really is a drop',
  );

  await wait(1700);
  assert.equal(written(scene.fs), null, 'the write came due mid-drag and waited');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer at all');

  releaseAndMark(scene, () => release(scene.window, scene.document));
  assert.deepEqual(titlesInOrder(scene.document), ['Alpha', 'Beta'],
    'Beta moved inside Alpha — a subtree drag');
  await assertWroteImmediately(scene, {
    moved: (saved) => {
      const savedAlpha = [...saved.querySelectorAll('#evidence .ev-section')]
        .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      assert.equal(
        savedAlpha.querySelector(':scope > .ev-body > .ev-section > .ev-title > .ev-title-text')
          .textContent,
        'Beta',
        'the bytes the held write produced carry the whole section where it was dropped',
      );
      assert.equal(written(scene.fs), scene.window.__evidence.serialize(),
        'and they are exactly the bytes a press of Save at that moment would have produced');
    },
  });

  await endSession(scene);
});

// ---------------------------------------------------------------------
// What is *not* a blocker, pinned one at a time so the list cannot grow
// ---------------------------------------------------------------------

/**
 * The shared shape of the three non-blocker checks: with the state named in `open` standing, a
 * write whose time has come arrives **on time** — the idle delay runs out and the file changes,
 * exactly as it would have with nothing open at all.
 */
async function assertWritesOnTime(scene, label, open) {
  const idle = 250;
  setDelays(scene.window, { idle, ceiling: 600000 });
  // `open` puts the state in place and hands back a reading of whether it still stands, so the check
  // can say the write landed *in the middle of* it rather than after it happened to go away.
  const stillOpen = open();
  const before = Date.now();
  typeChange(scene);
  const elapsed = await timeToWrite(scene, before);
  assert.ok(stillOpen(),
    `${label}: still standing where the write landed — the write ran during it, not after it closed`);
  assert.notEqual(elapsed, null,
    `${label}: a write due with ${label} open is not held — it ran ${elapsed}ms in`);
  assert.ok(elapsed >= idle,
    `${label}: and it still waited its idle delay, not less`);
  // And "on time" is the app's own moment, not the wall clock's: the write came from the schedule
  // timer the app armed for the idle delay this check set, and it landed when that timer ran. A
  // loaded machine may run that timer late; it cannot move either fact.
  const write = scene.writes[0];
  const timer = timerOwing(scene.timers, 'runScheduledAutoSave', write.at);
  assert.ok(timer, `${label}: the write ran from the app's own schedule timer, not from anything else`);
  assertArmedForDelay(timer, idle, `${label}: the ${label} neither hurried the wait nor stretched it`);
  assertWroteWithinSaveWork(write, timer.firedCpu, `${label}: and the file was closed after that timer ran`);
  assertNoTurnBetween(scene.timers, timer.firedAt, write.at,
    `${label}: and the file closed inside the very turn that timer ran`);
  assert.ok(written(scene.fs).includes('Firefox 141'), `${label}: the change is in the bytes`);
  assert.equal(scene.fs.env.writableOpens, 1, `${label}: one write for one change`);
}

/** A second authored change, so a non-blocker check measures a schedule that has to run again. */
function typeChange(scene) {
  scene.document.querySelector('.ev-prop-value').textContent = 'Firefox 141';
}

test('an open toolbox is not a blocker: a write due with a section toolbox open fires on time', async () => {
  const scene = await dirtySession({ idle: 600000 }); // nothing writes until the check re-arms it
  await assertWritesOnTime(scene, 'an open toolbox', () => {
    const toolbox = toolboxOver(scene.window, sectionByTitle(scene.document, 'Alpha'), 'section');
    assert.ok(toolbox.isConnected, 'the toolbox over that section is open');
    return () => toolbox.isConnected;
  });
  await endSession(scene);
});

test('an open panel is not a blocker: a write due with the Help panel open fires on time', async () => {
  const scene = await dirtySession({ idle: 600000 });
  await assertWritesOnTime(scene, 'an open panel', () => {
    scene.document.getElementById('help-toggle').click();
    assert.equal(scene.document.body.classList.contains('help-open'), true,
      'the Help panel is open');
    assert.ok(scene.document.getElementById('help-panel'), 'and mounted in the page');
    return () => scene.document.body.classList.contains('help-open');
  });
  await endSession(scene);
});

test('a focused text field is not a blocker: a write due mid-editing fires on time', async () => {
  const scene = await dirtySession({ idle: 600000 });
  await assertWritesOnTime(scene, 'a focused field', () => {
    const field = scene.document.querySelector('.ev-prop-value');
    field.setAttribute('contenteditable', 'true');
    field.focus();
    assert.equal(scene.document.activeElement, field, 'the author is in the middle of that field');
    return () => scene.document.activeElement === field;
  });
  await endSession(scene);
});

test('a handle press that never becomes a drag holds nothing: the write runs while the finger is down', async () => {
  const scene = await dirtySession({ idle: 250, ceiling: 600000 });
  const row = bodyOf(sectionByTitle(scene.document, 'Alpha')).querySelector('.ev-comment');
  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 101, 121); // ~1.4px: a press, not a drag
  assert.equal(scene.document.body.classList.contains('ev-dragging-active'), false,
    'the app does not treat a press as a drag owning the page');

  const start = Date.now();
  await wait(300); // the idle delay has run out, with a finger still on the handle
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null,
    'the write ran on time, finger still on the handle');
  assert.ok(Date.now() - start >= 250, 'and not before its idle delay');
  // Which "on time" is pinned to the app's own two facts, not to a wall-clock allowance a loaded
  // box can blow: the delay the schedule armed, and the instant its own timer ran. The press that
  // never became a drag neither holds the write nor hurries it.
  const write = scene.writes[0];
  const timer = timerOwing(scene.timers, 'runScheduledAutoSave', write.at);
  assert.ok(timer, 'the write ran from the app\'s own schedule timer, not from the press or the move');
  assertArmedForDelay(timer, 250,
    'the handle press that never became a drag changed nothing about the wait');
  assertWroteWithinSaveWork(write, timer.firedCpu, 'the write ran on time, finger still on the handle');
  assertNoTurnBetween(scene.timers, timer.firedAt, write.at,
    'and the file closed inside the very turn that timer ran');
  release(scene.window, scene.document);
  await endSession(scene);
});

// ---------------------------------------------------------------------
// What stays exactly as it was
// ---------------------------------------------------------------------

test('a write due in a drag-free moment is untouched: one change, one write, at the idle delay', async () => {
  const scene = await dirtySession({ idle: 250, ceiling: 600000 });
  const start = Date.now();
  await wait(120);
  assert.equal(written(scene.fs), null, 'well inside the idle delay, nothing has been written');
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null, 'past the idle delay the write ran, with no drag anywhere');
  assert.ok(elapsed >= 250, 'and it kept its delay');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer for the change');
  assert.ok(written(scene.fs).includes('Firefox 140'), 'with the change in the bytes');
  await endSession(scene);
});

test('a released blocker earns no write of its own: a second drag with nothing pending writes nothing', async () => {
  const scene = await dirtySession({ idle: 300, ceiling: 600000 });
  const row = bodyOf(sectionByTitle(scene.document, 'Alpha')).querySelector('.ev-comment');
  const beta = sectionByTitle(scene.document, 'Beta');
  stubBodyGeometry(scene.window, beta);

  // First drag: due mid-drag, held, and released into the one write this change gets.
  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 120, 125);
  await wait(400);
  assert.equal(written(scene.fs), null, 'held by the drag');
  release(scene.window, scene.document);
  await until('the held write ran', () => written(scene.fs) !== null);
  assert.equal(scene.fs.env.writableOpens, 1, 'one write, for the one change');

  // Second drag — a TOC entry, cancelled — with nothing outstanding. Ending it is not a write.
  stubTocGeometry(scene.window, scene.document);
  press(scene.window, tocEntries(scene.document)[1], 120, 52);
  moveTo(scene.window, scene.document, 200, 52);
  assertDragging(scene.document, 'the second drag');
  await wait(400);
  escape(scene.window, scene.document);
  await wait(400);
  assert.equal(scene.fs.env.writableOpens, 1,
    'the second drag ended with nothing pending, and no second write ran');
  assert.ok(written(scene.fs).includes('Firefox 140'),
    'and the file still holds exactly the one write it earned');
  await endSession(scene);
});

test('taking the control off during a drag stops the held write from ever starting', async () => {
  const scene = await dirtySession({ idle: 300, ceiling: 600000 });
  const row = bodyOf(sectionByTitle(scene.document, 'Alpha')).querySelector('.ev-comment');
  stubBodyGeometry(scene.window, sectionByTitle(scene.document, 'Beta'));

  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 120, 125);
  await wait(400);
  assert.equal(written(scene.fs), null, 'the write is held by the drag');

  scene.control.click(); // the author turns Auto-save off while the row is still in the air
  await tick();
  release(scene.window, scene.document);
  await wait(400);
  assert.equal(written(scene.fs), null,
    'and the write that was only held, never started, does not run after the control came off');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer was opened at all');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the change stands unsaved, exactly as an untick has always left it');
  scene.window.close();
});

// ---------------------------------------------------------------------
// A table-of-contents entry
// ---------------------------------------------------------------------

test('a write due during a TOC-entry drag does not write, and runs the moment the drop ends the drag', async () => {
  const scene = await dirtySession({ idle: 1500 });
  const rows = stubTocGeometry(scene.window, scene.document);
  const beta = sectionByTitle(scene.document, 'Beta');
  const alpha = sectionByTitle(scene.document, 'Alpha');
  const entry = tocEntries(scene.document)[1]; // 2 Beta

  press(scene.window, entry, 120, rows[1].top + 12);
  moveTo(scene.window, scene.document, 200, rows[0].top + 12); // INSIDE band of 1 Alpha
  assertDragging(scene.document, 'a TOC drag');
  assert.equal(
    scene.document.querySelector('.ev-drop-line').parentElement,
    scene.document.getElementById('toc-tree'),
    'the drop line is previewed in the tree, so this release really is a drop',
  );

  await wait(1700);
  assert.equal(written(scene.fs), null, 'the write came due mid-drag and waited');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer at all');

  releaseAndMark(scene, () => release(scene.window, scene.document));
  assert.equal(beta.parentElement, bodyOf(alpha), 'Beta is Alpha\'s subsection now');
  await assertWroteImmediately(scene, {
    moved: (saved) => {
      const savedAlpha = [...saved.querySelectorAll('#evidence .ev-section')]
        .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      assert.equal(
        savedAlpha.querySelector(':scope > .ev-body > .ev-section > .ev-title > .ev-title-text')
          .textContent,
        'Beta',
        'the bytes the held write produced carry the re-nested section',
      );
      assert.equal(written(scene.fs), scene.window.__evidence.serialize(),
        'and they are exactly the bytes a press of Save at that moment would have produced');
    },
  });

  await endSession(scene);
});
