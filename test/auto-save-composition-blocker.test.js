// .scratch/auto-save/08 — the app never saves a word the author has not finished composing.
//
// A write whose moment has come while an input-method composition is open waits, and runs the
// moment that word is committed — with no new delay, and once. This is the third and last
// **blocker** (spec D5), and the only one of the three that protects *content* rather than the
// author's attention: a half-committed word can already be sitting in the page, and there is no
// undo behind a file written with a fragment in it.
//
// The boundary is not a document change the app can see, so this ticket is the first in the repo
// to listen for composition at all: the app hears `compositionstart` and `compositionend` at the
// document level, which covers every editable field the document has. These checks drive that
// boundary by dispatching the events on the field under test — they need no special event class,
// and no check here depends on a browser engine actually composing text. What belongs to a real
// page — a composition a real IME seam drives — is test/auto-save-composition-blocker.chromium.js.
//
// Everything else runs where every other auto-save check runs: the portable suite's fake
// folder-capable browser (Seam 1), and the schedule's two numbers read from the app's one override
// object (Seam 2). Nothing here waits on the feature's real 15 or 60 seconds.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  assertNoTurnBetween,
  assertWroteWithinSaveWork,
  assertWroteWithoutWaiting,
  cpuMicros,
  createFileSystemEnv,
  documentHandleKey,
  endAddAction,
  loadApp,
  recordTimers,
  recordWrites,
  tick,
} from './helpers.js';

// ---------------------------------------------------------------------
// The starting document: one section holding every kind of content the
// document has, so every editable field kind is reachable in every check.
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

const codeRow = (text) =>
  `<div class="ev-code"><span class="ev-text ev-code-text">${text}</span></div>`;

const screenshotRow = (caption) =>
  '<div class="ev-shot-row"><div class="ev-screenshot"><img class="ev-img" alt="Basket page" ' +
  'src="assets/basket.png"><span class="ev-text ev-caption">' + caption + '</span></div></div>';

const TREE = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text">Checkout</span></h1>' +
  authored('Alpha',
    propertyRow() + commentRow('Checkout worked') + codeRow('retry(3)') +
    screenshotRow('Basket page')) +
  authored('Beta', commentRow('Card declined')) +
  '</main>';

function bootOver(main) {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
}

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
 * A session that is ticked, quiet and ready: the control is on, the document is clean, and the
 * ceiling stays far out so the only thing that can write is the idle delay the check was given.
 * Each check then makes its own change — here, always through a field the author is editing.
 */
async function session({ idle = 1500, ceiling = 600000 } = {}) {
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
  assert.equal(written(fs), null, 'nothing has been written yet');

  // Every “when did it land” below is read off the folder seam, not off the moment a poll noticed
  // it: `writes[i].at` is the instant the app closed the file over, which no amount of load on the
  // machine running this suite can move.
  return { fs, control, writes: recordWrites(fs), timers, ...app };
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
 * How long it takes the app to put bytes other than `before` on the document's file, or null if it
 * never does within `tries` polls. A check that has already had one write measures the next one —
 * again off the instant that write landed at the folder seam, never off when a poll saw it.
 */
async function timeToRewrite(scene, before, start, tries = 800) {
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

/**
 * The saved file read as markup rather than as a string: an evidence file carries this app's one
 * inline <style> and <script>, and their source names every control and mark by attribute, so
 * searching the whole file for a word would find the program, not what was written by accident.
 */
function savedDocument(saved) {
  const dom = new JSDOM(saved).window.document;
  dom.querySelectorAll('script, style').forEach((node) => node.remove());
  return dom;
}

// ---------------------------------------------------------------------
// The composition boundary, driven on the field under test
// ---------------------------------------------------------------------

/**
 * Open and close a composition. These are ordinary bubbling events, which is all the app's
 * document-level listener needs: no check here depends on an engine composing text.
 *
 * Ending one marks the work clock in `scene`: every check that says the held write ran "the moment
 * the word let go" measures from that mark, in work rather than on the wall clock.
 */
function compositionEvent(field, type) {
  const view = field.ownerDocument.defaultView;
  return new view.Event(type, { bubbles: true, cancelable: true });
}

function startComposition(field) {
  field.dispatchEvent(compositionEvent(field, 'compositionstart'));
}

function endComposition(field, scene) {
  scene.releasedCpu = cpuMicros();
  scene.releasedWall = Date.now();
  field.dispatchEvent(compositionEvent(field, 'compositionend'));
}

/**
 * What the author's keystrokes leave standing in a field — the page's text, under a composition or
 * with none open. Writing it here rather than setting textContent directly is what lets a real
 * <input> (the URL field) be typed into the same way as a contenteditable span.
 */
function typeInto(field, text) {
  if (field.tagName === 'INPUT') {
    field.value = text;
    field.dispatchEvent(new field.ownerDocument.defaultView.Event('input', { bubbles: true }));
    return;
  }
  field.textContent = text;
}

/** Put the field in edit mode and move the caret into it, as an author typing into it would. */
function enterField(field) {
  field.focus();
  return field;
}

/**
 * The claim every hold check makes at the moment the composition ends: one write, right away, and
 * only the committed word in it. "Right away" is measured as the save's own worth of *work* —
 * `SAVE_WORK_CPU_MS` in `test/helpers.js` — from the mark the release left in `scene`: from that
 * event to the closed file the unattended save holds no timer, so what it costs is work, which load
 * cannot inflate. The hold sessions are given idle delays far longer than that, which is what makes
 * "no new delay" a claim about the release rather than a stopwatch.
 */
async function assertWroteImmediately(scene, { committed, not }) {
  const elapsed = await timeToWrite(scene, scene.releasedWall);
  assert.notEqual(elapsed, null,
    'the held write ran the instant the composition ended — no new delay');
  assertWroteWithoutWaiting(scene.writes[0], scene.timers, scene.releasedCpu,
    'the held write ran on the composition ending, with no new delay');
  assertNoTurnBetween(scene.timers, scene.releasedWall, scene.writes[0].at,
    'and the word letting go wrote in its own turn, before the loop moved on');
  assertWroteWithinSaveWork(scene.writes[0], scene.releasedCpu,
    "and nothing but the save's own work lay between the word letting go and the closed file");
  await wait(120); // long enough for a second write for the same change to show up if one ran
  assert.equal(scene.fs.env.writableOpens, 1,
    'exactly one writer on the document file — one held write, not one per change or per release');
  const saved = written(scene.fs);
  assert.ok(saved.includes(committed), 'the committed word is in the bytes the write produced');
  assert.ok(!saved.includes(not), 'and nothing of the uncommitted stage is in them');
  assert.equal(saved, scene.window.__evidence.serialize(),
    'they are exactly the bytes a press of Save at that moment would have produced');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the Save button reads exactly what it reads after a press of Save');
}

/** The claim every hold check makes while the composition is still open. */
function assertHeld(fs, scene, label) {
  assert.equal(written(fs), null,
    `${label}: the write came due while the word was still being composed, and nothing was written`);
  assert.equal(fs.env.writableOpens, 0, `${label}: not even a writer was opened`);
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    `${label}: and the Save button still says the change is unwritten`);
}

// ---------------------------------------------------------------------
// Every editable field the document has
// ---------------------------------------------------------------------

/**
 * The editable kinds the document has — the same list the app's own EDITABLE_SELECTOR gives, plus
 * the URL field, which is a real <input> rather than a contenteditable span and so arrives through
 * the app's own add-URL flow. A composition in any one of them blocks the schedule's write.
 */
const FIELD_KINDS = [
  {
    label: 'a section title',
    field: (document) => document.querySelector('.ev-section .ev-title-text'),
  },
  {
    label: 'the document title',
    field: (document) => document.querySelector('.ev-doc-title-text'),
  },
  {
    label: 'a comment',
    field: (document) => document.querySelector('.ev-comment-text'),
  },
  {
    label: 'a code block',
    field: (document) => document.querySelector('.ev-code-text'),
  },
  {
    label: 'a property key',
    field: (document) => document.querySelector('.ev-prop-key'),
  },
  {
    label: 'a property value',
    field: (document) => document.querySelector('.ev-prop-value'),
  },
  {
    label: 'a screenshot caption',
    field: (document) => document.querySelector('.ev-caption'),
  },
  {
    label: 'a URL field',
    field: (document) => {
      endAddAction(document, 'add-url'); // the app's own row, with the editor it builds
      return document.querySelector('.ev-url-input');
    },
    uncommitted: 'kankou',
    committed: 'example.com/checkout',
  },
];

for (const kind of FIELD_KINDS) {
  const uncommitted = kind.uncommitted || 'nihon';
  const committed = kind.committed || '日本';

  test(`a write due during a composition in ${kind.label} waits, and runs the moment it ends`, async () => {
    const scene = await session({ idle: 1500 });
    const field = kind.field(scene.document);
    assert.ok(field, `the document has ${kind.label}`);
    enterField(field);
    await tick();

    startComposition(field);
    typeInto(field, uncommitted);
    await tick();
    assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
      `${kind.label}: the half-typed word is a change, and it is unwritten`);

    await wait(1700); // well past the idle delay, with the word still not committed
    assertHeld(scene.fs, scene, kind.label);
    assert.ok(String(field.textContent || field.value).includes(uncommitted),
      `${kind.label}: the uncommitted text is sitting in the page — a write now would save it`);

    typeInto(field, committed); // the IME commits the word
    endComposition(field, scene);
    await assertWroteImmediately(scene, { committed, not: uncommitted });

    await endSession(scene);
  });
}

// ---------------------------------------------------------------------
// The bytes: only what the author committed ever reaches the file
// ---------------------------------------------------------------------

test('the bytes written after a committed composition carry the committed word and none of the uncommitted stage', async () => {
  const scene = await session({ idle: 1500 });
  const field = enterField(scene.document.querySelector('.ev-comment-text'));
  const original = field.textContent;

  startComposition(field);
  // A realistic IME run: the raw keystrokes appear one after another, each still uncommitted.
  for (const fragment of ['n', 'ni', 'nihon']) {
    typeInto(field, original + fragment);
    await tick();
  }
  await wait(1700); // the idle delay runs out with the word still not committed
  assertHeld(scene.fs, scene, 'a comment mid-composition');
  const midComposition = scene.window.__evidence.serialize();
  assert.ok(midComposition.includes('nihon'),
    'the page as it stands right now really does hold the uncommitted fragment — a write now would '
    + 'put in the file a word the author never typed');

  typeInto(field, `${original}日本`);
  endComposition(field, scene);
  await until('the held write ran', () => written(scene.fs) !== null);
  const saved = savedDocument(written(scene.fs));
  const commented = saved.querySelector('.ev-comment .ev-comment-text').textContent;
  assert.equal(commented, `${original}日本`,
    'the file holds the sentence with the committed word in it');
  assert.ok(!written(scene.fs).includes('nihon'),
    'and no trace of the n / ni / nihon stages the author passed through on the way to it');
  assert.equal(written(scene.fs), scene.window.__evidence.serialize(),
    'one write, the whole document, exactly as a press of Save at that moment would have written it');
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer for the whole composition');

  await endSession(scene);
});

test('a composition the author abandons ends the block the same way, and the pending write still runs', async () => {
  const scene = await session({ idle: 1500 });
  const field = enterField(scene.document.querySelector('.ev-comment-text'));
  const original = field.textContent;

  startComposition(field);
  typeInto(field, `${original}nihon`);
  await tick();
  await wait(1700);
  assertHeld(scene.fs, scene, 'a comment with a rejected word in it');

  // The author backs out of the word: the fragment goes, and the composition ends anyway.
  typeInto(field, original);
  endComposition(field, scene);
  await assertWroteImmediately(scene, { committed: original, not: 'nihon' });
  assert.ok(written(scene.fs).includes('Checkout worked'),
    'the field is left exactly as the author left it, and the file says so');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// A block that must not be held open forever
// ---------------------------------------------------------------------

test('a composition still open when the field loses focus ends the block, and the held write runs', async () => {
  const scene = await session({ idle: 300, ceiling: 600000 });
  const field = enterField(scene.document.querySelector('.ev-comment-text'));
  const other = scene.document.querySelector('.ev-prop-value');

  startComposition(field);
  typeInto(field, `${field.textContent}nihon`);
  await tick();
  await wait(500); // several idle delays, with the composition open and the field then left
  assert.equal(written(scene.fs), null, 'the write was held by the open composition');

  const blurCpu = cpuMicros();
  const blur = Date.now();
  other.focus(); // the author simply clicks away: no compositionend, no committed word
  assert.notEqual(scene.document.activeElement, field,
    'the field with the open composition lost focus — the app never saw a compositionend');
  const released = await timeToWrite(scene, blur);
  assert.notEqual(released, null, 'the write ran once the field was left');
  assertWroteWithoutWaiting(scene.writes[0], scene.timers, blurCpu,
    'and it ran on the field being left, with no new delay');
  assertNoTurnBetween(scene.timers, blur, scene.writes[0].at,
    'and the field being left wrote in its own turn, before the loop moved on');
  assertWroteWithinSaveWork(scene.writes[0], blurCpu,
    "with nothing but the save's own work between the field being left and the closed file");
  assert.equal(scene.fs.env.writableOpens, 1, 'and it ran once');
  assert.ok(written(scene.fs).includes('nihon'),
    'the bytes are whatever the field was left holding — the block is released, not relitigated');

  // And the block really is gone: the next change is written on its own delay, with no
  // composition ever closed.
  const before = written(scene.fs);
  typeInto(scene.document.querySelector('.ev-comment-text'), '日本確認');
  await tick();
  const start = Date.now();
  const elapsed = await timeToRewrite(scene, before, start);
  assert.notEqual(elapsed, null, 'a later change is written on time: no phantom composition is left blocking');
  assert.ok(elapsed >= 300, 'and it waited its idle delay: leaving the field mid-word let go of the '
    + 'block it was holding, it did not earn a write of its own');
  assert.ok(written(scene.fs).includes('日本確認'), 'with the later change in it');
  assert.equal(scene.fs.env.writableOpens, 2,
    'two writes for two changes, and no third for a composition that never ended');

  await endSession(scene);
});

/**
 * The same release in the one editable field that is an <input> rather than a contenteditable span,
 * and the one whose blur does work of its own: a URL row closes its editor and re-renders the link.
 * A write held by a composition in that field must run after the row has been closed, so the file
 * carries the address and the label the author was typing rather than the row as it stood mid-blur.
 */
test('a composition left behind in a URL field ends the block too, and the file carries what was typed into it', async () => {
  const scene = await session({ idle: 300, ceiling: 600000 });
  endAddAction(scene.document, 'add-url'); // the app's own row, opened in its own edit mode
  const row = scene.document.querySelector('.ev-url');
  assert.equal(row.hasAttribute('data-editing'), true, 'the row is open in its editor');
  const urlInput = row.querySelector(':scope > .ev-url-editor > .ev-url-input');
  const textInput = row.querySelector(':scope > .ev-url-editor > .ev-text-input');
  const typed = 'Checkout 日本';

  typeInto(urlInput, 'example.com/checkout');
  enterField(textInput);
  startComposition(textInput);
  typeInto(textInput, typed); // the label is mid-word, in an editor that has not closed
  await tick();

  await wait(500); // several idle delays, with the composition open
  assertHeld(scene.fs, scene, 'a URL field mid-composition');

  const blurCpu = cpuMicros();
  const blur = Date.now();
  scene.document.querySelector('.ev-section .ev-title-text').focus(); // the author clicks away
  assert.notEqual(scene.document.activeElement, textInput, 'the URL editor lost focus');
  const released = await timeToWrite(scene, blur);
  assert.notEqual(released, null, 'the held write ran once the field was left');
  assertWroteWithoutWaiting(scene.writes[0], scene.timers, blurCpu,
    'and it ran on the editor being left, with no new delay');
  assertNoTurnBetween(scene.timers, blur, scene.writes[0].at,
    'and the editor being left wrote in its own turn, before the loop moved on');
  assertWroteWithinSaveWork(scene.writes[0], blurCpu,
    "with nothing but the save's own work between the editor being left and the closed file");

  const savedRow = savedDocument(written(scene.fs)).querySelector('.ev-url');
  assert.equal(savedRow.getAttribute('data-text'), typed,
    'the file carries the label the author was typing');
  assert.equal(savedRow.querySelector('.ev-url-link').getAttribute('href'),
    'https://example.com/checkout', 'and the address typed beside it');
  assert.equal(savedRow.querySelector('.ev-url-link').textContent, typed,
    'and the row reads as it would after a press of Save at that moment');
  assert.equal(scene.fs.env.writableOpens, 1, 'one write for the whole thing');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// What this ticket must not disturb
// ---------------------------------------------------------------------

test('plain typing with no composition is unaffected: the idle delay still fires on time', async () => {
  const scene = await session({ idle: 250, ceiling: 600000 });
  const field = enterField(scene.document.querySelector('.ev-prop-value'));
  const start = Date.now();
  typeInto(field, 'Firefox 141'); // keystrokes, no composition anywhere
  await tick();
  await wait(120);
  assert.equal(written(scene.fs), null, 'well inside the idle delay, nothing has been written');
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null, 'past the idle delay the write ran, composition or no composition');
  assert.ok(elapsed >= 250, 'and it kept its delay, not less');
  assert.ok(written(scene.fs).includes('Firefox 141'), 'with the typed change in the bytes');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer for the change');

  await endSession(scene);
});

test('a composition that ended before the due time holds nothing: the write arrives on time', async () => {
  const scene = await session({ idle: 250, ceiling: 600000 });
  const field = enterField(scene.document.querySelector('.ev-comment-text'));

  startComposition(field);
  typeInto(field, `${field.textContent}nihon`);
  typeInto(field, `${field.textContent}日本`);
  endComposition(field, scene); // the word is committed well before the write is due
  await tick();

  const start = Date.now();
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null, 'the write was not held past its idle delay by a composition already over');
  assert.ok(elapsed >= 250, 'and it still waited its idle delay, not less');
  assert.ok(written(scene.fs).includes('日本'), 'with the committed word in the bytes');
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer, on the delay, as ever');

  await endSession(scene);
});

test('a composition that ends with nothing pending earns no write of its own', async () => {
  const scene = await session({ idle: 300, ceiling: 600000 });
  const field = enterField(scene.document.querySelector('.ev-comment-text'));
  await wait(500); // nothing outstanding at all: Auto-save is not a heartbeat
  assert.equal(written(scene.fs), null, 'an untouched document was never armed and never written');

  startComposition(field);
  endComposition(field, scene);
  await wait(500);
  assert.equal(scene.fs.env.writableOpens, 0,
    'ending a composition with nothing held wrote nothing: the release is not a change');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The blocker list in combination
// ---------------------------------------------------------------------

test('one write for several blockers: a composition ending under a drag still up writes nothing', async () => {
  const scene = await session({ idle: 300, ceiling: 600000 });
  const field = enterField(scene.document.querySelector('.ev-prop-value'));
  typeInto(field, '日本'); // an authored change, and an open composition on top of it
  startComposition(field);

  // A second blocker, the drag ticket 06 established, over the same change.
  const row = scene.document.querySelector('.ev-comment');
  const beta = [...scene.document.querySelectorAll('#evidence .ev-section')].find(
    (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Beta',
  );
  stubBodyGeometry(scene.window, beta);
  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 120, 125); // past the threshold: the drag owns the page
  assert.equal(scene.document.body.classList.contains('ev-dragging-active'), true,
    'a drag is up while the composition is still open');

  await wait(500); // the idle delay runs out under both blockers
  assert.equal(written(scene.fs), null, 'the due write is held by the pair of them');
  assert.equal(scene.fs.env.writableOpens, 0, 'no writer at all');

  endComposition(field, scene); // the word is committed, but the author is still holding the row
  await wait(300);
  assert.equal(written(scene.fs), null,
    'the composition letting go wrote nothing: the drag still owns the page (D5, one write per run)');
  assert.equal(scene.fs.env.writableOpens, 0, 'and not one writer was opened for it');

  const letGoCpu = cpuMicros();
  const letGoWall = Date.now();
  release(scene.window, scene.document); // the last blocker lets go
  const start = Date.now();
  const elapsed = await timeToWrite(scene, start);
  assert.notEqual(elapsed, null, 'the write the last blocker released ran the moment it let go');
  assertWroteWithoutWaiting(scene.writes.at(-1), scene.timers, letGoCpu,
    'and it ran on the last blocker letting go, with no new delay');
  assertNoTurnBetween(scene.timers, letGoWall, scene.writes.at(-1).at,
    'and the last blocker letting go wrote in its own turn, before the loop moved on');
  assertWroteWithinSaveWork(scene.writes.at(-1), letGoCpu,
    "with nothing but the save's own work between that release and the closed file");
  assert.equal(scene.fs.env.writableOpens, 1,
    'exactly one writer for one change — never one per blocker');
  assert.ok(written(scene.fs).includes('日本'), 'and it carries the committed word');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The drag machinery the combination check needs (jsdom has no layout —
// the 0055 pattern every drag suite uses)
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

/** Give one section's body real geometry, so a pointer over it previews a drop inside it. */
function stubBodyGeometry(window, section) {
  const body = section.querySelector(':scope > .ev-body');
  const items = [...body.children].filter((el) =>
    el.matches('.ev-comment, .ev-code, .ev-property, .ev-file, .ev-url, .ev-screenshot, .ev-section'));
  const rects = items.map((el, i) => setRect(el, 0, 100 + 40 * i, 300, 140 + 40 * i));
  setRect(body, 0, 100, 300, 140 + 40 * Math.max(items.length - 1, 0));
  window.document.elementFromPoint = () => section.querySelector(':scope > .ev-title > .ev-title-text');
  return { items, rects };
}
