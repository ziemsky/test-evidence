// .scratch/auto-save/07 — a write whose moment has come waits for a file being copied into the
// folder, and runs the moment that copy lets go.
//
// Spec D5 names three blockers; ticket 06 landed the first (a drag in progress) and this file the
// second, the **asset copy in progress**: a pasted screenshot, an attached file, or a renamed
// attachment still writing into the assets folder. The signal did not exist before this ticket —
// there was no count of running folder copies — so the checks below drive each of the three copies
// with its write held open at the folder seam, and watch what the schedule does around it: held
// while the copy runs, written once the moment the copy ends, with no new delay and never one write
// per blocker. The copy that fails, throws or is declined belongs here as loudly as the copy that
// succeeds, because that is the path where a count goes wrong and a phantom copy holds every later
// write forever.
//
// The order the ticket exists to guarantee is the one a document can be damaged by: the picture or
// the renamed file is on disk *before* the document that names it is written, so a saved file never
// points at an asset that was never written. The checks that hold that claim read the folder's
// contents at the instant the document's own writer opens, which is the only moment at which it can
// be seen at all.
//
// Everything runs on the portable suite's fake folder-capable browser (spec Seam 1), the same seam
// the save, in-place-save, screenshot-paste, file-attachment and rename suites use: it holds the
// folder's files, records the writers opened on the document's own file and every time two of them
// overlapped, and can be told to make a write or a removal fail. What this file cannot say is what
// belongs to a real page — that the bytes reaching the folder are the PNG the browser's own encoder
// produced, through the app's real decode-and-re-encode pipeline. That is the sibling check's job:
// test/auto-save-asset-copy-blocker.chromium.js, which fakes this same folder seam inside a real
// page the way the schedule and drag browser checks fake it, because a headless browser is never
// handed a real folder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  assertWrittenOnDueTime,
  cpuMicros,
  createFileSystemEnv,
  documentHandleKey,
  loadSectionWithBody,
  operationLines,
  pasteImage,
  recordTimers,
  sectionAction,
  stubImagePipeline,
  tick,
} from './helpers.js';

// ---------------------------------------------------------------------
// The session, and the readings every check takes from it
// ---------------------------------------------------------------------

/** Remember the picked folder in the env's IndexedDB before load (the save suites' pattern). */
function rememberFolder(fs) {
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
}

/** The two numbers of the schedule (Seam 2), set after load and before the change under test. */
function setDelays(window, { idle, ceiling }) {
  window.__evidence.autoSaveIdleDelay = idle;
  window.__evidence.autoSaveCeilingDelay = ceiling;
}

// Every check runs on one pair: an idle delay far longer than anything a check does, and a ceiling
// short enough to be the write that comes due. So the write a check holds back is due long before
// the copy is released, and a release that armed a fresh idle delay instead of writing would show
// up as the write never arriving inside the bound the check watches for.
const IDLE = 600;
const CEILING = 300;

/** How far after a blocker lets go a held write must land for the check to call it "immediately". */
const NO_NEW_DELAY_MS = 400; // against an idle delay of IDLE: no re-armed delay fits in this

/** Authored rows of markup, booted as document content rather than built by clicking. */
const propertyRow = (key = 'Browser', value = 'Firefox 139') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

const fileRow = (href = 'assets/notes.pdf', label = 'notes.pdf') =>
  `<div class="ev-file"><a href="${href}" target="_blank" rel="noopener">${label}</a></div>`;

const commentRow = (text = 'Checkout worked') =>
  `<div class="ev-comment"><span class="ev-text ev-comment-text">${text}</span></div>`;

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

const POLLS = 800; // 16 seconds of watching: a budget for *whether* to keep looking, and
// never a bound on when anything happened, which is what the folder seam and the timer seam are for

/** Poll for a condition the app reaches asynchronously, and name the claim if it never does. */
async function until(label, fn, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return;
    await wait(20);
  }
  assert.fail(label);
}

/**
 * How long the app took from `start` to write the document's own file, or null while nothing landed
 * inside the watching budget. The answer is the write's own moment at the folder seam minus `start`,
 * never the instant a poll happened to look: `npm test` fans ninety-odd jsdom files out over every
 * core, and a poll's `setTimeout(…, 20)` steps are as late as that load makes them. The budget is
 * therefore only ever about *whether* to keep watching; every bound a check makes is on the number
 * this returns, which no amount of contention can move.
 */
async function timeToWrite(writes, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (writes.length > 0 && writes[0].bytes !== null) return writes[0].at - start;
    await wait(20);
  }
  return null;
}

/**
 * One page session in a folder-capable browser with Auto-save on, on the check's own two numbers.
 * The folder is remembered, so the tick is silent and writes nothing: the document booted clean.
 * `rows` is what the document arrived with, so a check that renames an attachment has an attachment.
 */
async function session({ rows = propertyRow(), idle = IDLE, ceiling = CEILING } = {}) {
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

/**
 * End a session the way the brief demands: the control comes off, which disarms whatever is still
 * scheduled, and the window closes, so no check leaves a timer holding the event loop open.
 */
async function endSession(scene) {
  if (scene.control.checked) scene.control.click();
  await tick();
  scene.window.close();
}

/** Type into a field the way the other suites do: the text the author types, in the live field. */
function typeInto(element, text) {
  element.textContent = text;
}

/** The saved file read as markup rather than as a string (the program names every class itself). */
function savedDocument(saved) {
  const dom = new JSDOM(saved).window.document;
  dom.querySelectorAll('script, style').forEach((node) => node.remove());
  return dom;
}

/**
 * Every write the app makes to the document's own file, in order, each recorded at the instant its
 * writer was handed over: `assetsAtOpen` lists the assets whose bytes had *landed* in the folder at
 * that instant — an asset whose writer was merely opened counts as absent, because the fake folder
 * keeps it empty until that writer closes — which is the only way to see that a copy landed before
 * the document naming it was written rather than after; `bytes` is what the file held once closed.
 */
function watchDocumentWrites(fs) {
  const writes = [];
  const folder = fs.env.pickedDir;
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (name, options) => {
    const file = await fileOf(name, options);
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      const entry = {
        atOpen: Date.now(),
        assetsAtOpen: [...fs.env.assetsFiles.entries()]
          .filter(([, bytes]) => bytes !== null)
          .map(([asset]) => asset),
        bytes: null,
      };
      const closeOf = writable.close.bind(writable);
      writable.close = async () => {
        await closeOf();
        entry.at = Date.now(); // the write's own moment, not a poll's
        entry.cpu = cpuMicros(); // and how much work this process had done by it
        entry.bytes = fs.env.files.get(name);
        writes.push(entry);
      };
      return writable;
    };
    return file;
  };
  return writes;
}

/**
 * Hold every copy into the assets folder open from the instant its writer is handed over until the
 * check releases it, and record one entry per copy: the asset name, the folder's assets at that
 * instant, and `closed` once the bytes have landed. This is the seam at which "a copy is still
 * running" exists at all — the fake folder writes synchronously otherwise — and releasing it is
 * what a check compares the schedule's moment against.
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
        const copy = { name: fname, closed: false, release };
        copies.push(copy);
        const closeOf = writable.close.bind(writable);
        writable.close = async () => {
          await gate;
          await closeOf();
          copy.closed = true;
        };
        return writable;
      };
      return file;
    };
    return dir;
  };
  return copies;
}

/**
 * Release the held copy at the given index — the moment the block lets go, which every bound below
 * is measured from — and say which one a check meant.
 */
function releaseCopy(copies, index = 0) {
  assert.ok(copies.length > index, 'the copy the check is waiting for is running');
  copies[index].release();
  return Date.now();
}

// ---------------------------------------------------------------------
// The three copies, each driven the same way: at the start, during, and after
// ---------------------------------------------------------------------

test('a write due while no copy is running is untouched by any of this: on time, one writer per change', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  holdAssetCopies(scene.fs); // the copies are watched from here on, and never started in this check

  const value = scene.section.querySelector('.ev-prop-value');
  typeInto(value, 'Firefox 140');
  const changedAt = Date.now();
  const first = await timeToWrite(writes, changedAt);
  assert.notEqual(first, null, 'the first change was written on its own, with no copy anywhere');
  assert.ok(first >= CEILING - 1,
    `and on the ceiling, never early: ${first}ms after the change, against the ${CEILING}ms this `
    + 'session was given');
  assertWrittenOnDueTime(writes[0], scene.timers,
    { idle: CEILING, label: 'the due write with no copy running' });

  typeInto(value, 'Firefox 141');
  await until('the second change was written too', () => writes.length >= 2);
  assert.equal(scene.fs.env.writableOpens, 2, 'one writer per change, and no more');
  assert.ok(writes[1].bytes.includes('Firefox 141'), 'each carrying the document as the page held it');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document reads saved');

  await endSession(scene);
});

test('a pasted screenshot still being copied holds the write that is due; it runs when the copy lands', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  stubImagePipeline(scene.window);

  // Before the copy: the schedule works exactly as ticket 04 left it.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the paste was written', () => writes.length >= 1);

  // During the copy: the author pastes a screenshot; its PNG is being written when the next due
  // time arrives.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  sectionAction(scene.section, 'add-screenshot').click();
  pasteImage(scene.window, scene.document.body);
  await until('the pasted screenshot has its asset writer open, still copying', () => copies.length >= 1);
  assert.equal(copies[0].closed, false, 'and the copy has not finished');

  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1,
    'the due write did not start: the copy into the folder is still running');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the author still sees the change standing unsaved');

  // After the copy: the held write runs, once, with no new delay, and the picture is on disk first.
  const shot = copies[0].name;
  const releasedAt = releaseCopy(copies);
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, releasedAt);
  assert.notEqual(since, null,
    'the write ran the moment the copy landed, rather than waiting out another idle delay');
  assert.ok(since <= NO_NEW_DELAY_MS,
    `and it landed ${since}ms after the release — no new delay, against an idle delay of ${IDLE}ms`);
  assert.equal(shot, scene.section.querySelector('.ev-screenshot img.ev-img').getAttribute('src')
    .slice('assets/'.length), 'the pasted picture names the asset the copy wrote');
  const saved = savedDocument(writes[1].bytes);
  assert.ok([...saved.querySelectorAll('.ev-screenshot img.ev-img')]
    .some((img) => img.getAttribute('src') === `assets/${shot}`),
  'and the bytes the held write produced carry the pasted picture');
  assert.ok(writes[1].assetsAtOpen.includes(shot),
    'the picture was in the folder before the document that names it was written');

  // And the count is back to zero: the next change is written on its own delay, as always.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await until('a change after the copy is written as usual', () => writes.length >= 3);
  assert.equal(scene.fs.env.writableOpens, 3, 'one writer each, and no copy left holding anything');
  assert.deepEqual(scene.fs.env.writableOverlaps, [], 'and no two writers on the document file overlapped');

  await endSession(scene);
});

test('an attached file still being copied holds the write that is due; it runs when the copy lands', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.sourceFile = makeFile(scene.window, 'invoice.pdf', 'invoice bytes');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the attach was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  sectionAction(scene.section, 'add-file').click();
  await until('the attached file has its asset writer open, still copying', () => copies.length >= 1);
  assert.equal(copies[0].name, 'invoice.pdf', 'and it is copying the picked name');

  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write waited for the copy');
  assert.equal(scene.section.querySelector('.ev-file'), null,
    'and the document has no row for a file that is not on disk yet');

  const releasedAt = releaseCopy(copies);
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, releasedAt);
  assert.notEqual(since, null, 'the held write ran the moment the copy landed');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  const saved = savedDocument(writes[1].bytes);
  assert.ok([...saved.querySelectorAll('.ev-file > a')]
    .some((link) => link.getAttribute('href') === 'assets/invoice.pdf'),
  'and the bytes name the attached file');
  assert.ok(writes[1].assetsAtOpen.includes('invoice.pdf'),
    'which was in the folder before the document naming it was written');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await until('a change after the attach is written as usual', () => writes.length >= 3);
  assert.equal(scene.fs.env.writableOpens, 3, 'one writer each, and no copy left holding anything');
  assert.deepEqual(scene.fs.env.writableOverlaps, [],
    'and no two writers on the document file overlapped');

  await endSession(scene);
});

test('a renamed attachment holds the write that is due, and the bytes it then writes name the new file', async () => {
  const scene = await session({ rows: `${propertyRow()}${fileRow()}` });
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.assetsFiles.set('notes.pdf', new scene.window.Blob(['the notes']));
  const prompts = [];
  scene.window.prompt = (label, value) => { prompts.push([label, value]); return 'invoice-notes.pdf'; };

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the rename was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  scene.document.querySelector('.ev-file [data-action="rename-file"]').click();
  await until('the renamed attachment has its asset writer open, still copying', () => copies.length >= 1);
  assert.deepEqual(prompts, [['Rename "notes.pdf" to:', 'notes.pdf']],
    'the rename went the way the author drives it, prompted with the old name as its own default');
  assert.equal(copies[0].name, 'invoice-notes.pdf', 'and the bytes are going to the new name');

  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write waited for the rename');
  assert.equal(scene.document.querySelector('.ev-file > a').getAttribute('href'), 'assets/notes.pdf',
    'the live reference has not moved over yet');
  assert.ok(scene.fs.env.assetsFiles.has('notes.pdf')
    && scene.fs.env.assetsFiles.get('invoice-notes.pdf') === null,
  'and the folder still holds the old file while the new name has no bytes yet: the rename is mid-flight');

  const releasedAt = releaseCopy(copies);
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, releasedAt);
  assert.notEqual(since, null, 'the held write ran the moment the rename finished');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  const saved = savedDocument(writes[1].bytes);
  const hrefs = [...saved.querySelectorAll('.ev-file > a')].map((link) => link.getAttribute('href'));
  assert.deepEqual(hrefs, ['assets/invoice-notes.pdf'],
    'the bytes name the new file, and the old name is gone from them: the write never raced the rename');
  assert.ok(writes[1].assetsAtOpen.includes('invoice-notes.pdf'),
    'the new file was in the folder when that document was written');
  assert.ok(!writes[1].assetsAtOpen.includes('notes.pdf'),
    'and the old one had already been removed, so the saved file points at exactly one real file');
  assert.deepEqual(scene.fs.env.removedAssets, ['notes.pdf'], 'the old file was removed from the folder');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await until('a change after the rename is written as usual', () => writes.length >= 3);
  assert.equal(scene.fs.env.writableOpens, 3, 'one writer each, and no rename left holding anything');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// More than one thing holding the write at once: one write, not one per blocker (spec D5)
// ---------------------------------------------------------------------

test('two copies into the folder at once hold one write: the first to finish writes nothing', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  stubImagePipeline(scene.window);
  scene.fs.env.sourceFile = makeFile(scene.window, 'report.csv', 'a,b,c');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the copies was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  sectionAction(scene.section, 'add-screenshot').click();
  pasteImage(scene.window, scene.document.body);
  await until('the pasted screenshot is copying', () => copies.length >= 1);
  sectionAction(scene.section, 'add-file').click();
  await until('the attached file is copying beside it', () => copies.length >= 2);

  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'both copies hold the write');

  releaseCopy(copies, 0); // the first copy lets go while the second is still running
  await wait(200); // plenty inside the bound, far short of an idle delay
  assert.equal(copies[0].closed, true, 'one copy has finished');
  assert.equal(copies[1].closed, false, 'the other is still writing into the folder');
  assert.equal(scene.fs.env.writableOpens, 1,
    'and nothing was written: one write is held by the last copy still running, not one per copy');

  const releasedAt = releaseCopy(copies, 1);
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, releasedAt);
  assert.notEqual(since, null, 'the write ran when the last copy let go');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  await wait(200);
  assert.equal(scene.fs.env.writableOpens, 2,
    'exactly one write for the two copies — the held write is one write, never one per blocker');

  await endSession(scene);
});

test('a copy that finishes while a drag still owns the page writes nothing; the drag ending does', async () => {
  const scene = await session({ rows: `${propertyRow()}${commentRow()}` });
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  stubImagePipeline(scene.window);
  stubBodyGeometry(scene.window, scene.section);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before both blockers was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  // Two different blockers up at once: an asset copy into the folder, and the app's own pointer
  // drag owning the page. The copy starts first, because a drag owns the app's other handlers.
  sectionAction(scene.section, 'add-screenshot').click();
  pasteImage(scene.window, scene.document.body);
  await until('the pasted screenshot is copying', () => copies.length >= 1);
  const row = scene.section.querySelector('.ev-comment');
  press(scene.window, row.querySelector('.ev-drag-handle'), 100, 120);
  moveTo(scene.window, scene.document, 100, 160);
  assertDragging(scene.document, 'the drag has the page');

  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write is held by both blockers');

  releaseCopy(copies); // the copy lets go with the drag still up
  await wait(200);
  assert.equal(copies[0].closed, true, 'the copy has finished');
  assertDragging(scene.document, 'the drag still has the page');
  assert.equal(scene.fs.env.writableOpens, 1,
    'and nothing was written: the write belongs to the blocker that is still holding it');

  escape(scene.window, scene.document); // the author cancels the drag, the last blocker lets go
  const releasedAt = Date.now();
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, releasedAt);
  assert.notEqual(since, null, 'the held write ran the moment the drag let go');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  await wait(200);
  assert.equal(scene.fs.env.writableOpens, 2, 'one write for both blockers clearing');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The copies that do not finish: failure and refusal end the block just as success does
// ---------------------------------------------------------------------

test('a screenshot copy that fails ends the block, and the write carries no reference to a picture that never arrived', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  stubImagePipeline(scene.window);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the failed paste was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  sectionAction(scene.section, 'add-screenshot').click();
  pasteImage(scene.window, scene.document.body);
  await until('the pasted screenshot has its asset writer open, still copying', () => copies.length >= 1);
  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write did not start while the copy ran');

  // The bytes have been handed over and the folder refuses to finish the file: the copy ends badly,
  // in the middle of the span, with a write already held.
  scene.fs.env.failNextAssetClose = 'the disk said no';
  const failedAt = releaseCopy(copies);
  await until('the failed copy has reported itself and let go',
    () => operationLines(scene.window).some((line) => line.includes('Screenshot failed — the disk said no')));
  const since = await timeToCopyThenWrite(scene.fs, writes, 1, failedAt);
  assert.notEqual(since, null,
    'the pending write still ran: a copy that failed ends the block exactly as one that succeeded');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after the copy let go, with no new delay`);
  assert.equal(scene.fs.env.writableOpens, 2,
    'exactly one write for the failure: the held one, and no write of the failed copy’s own');
  const saved = savedDocument(writes[1].bytes);
  assert.deepEqual([...saved.querySelectorAll('.ev-screenshot img.ev-img')]
    .map((img) => img.getAttribute('src')).filter((src) => src.startsWith('assets/')), [],
  'and the bytes name no asset that never landed: the author is left with the placeholder, as before');
  assert.ok(writes[1].bytes.includes('Firefox 141'), 'the change they made is written all the same');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document reads saved');

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 142');
  await until('a change after the failed copy is written as usual', () => writes.length >= 3);
  assert.equal(scene.fs.env.writableOpens, 3, 'no phantom copy was left holding the schedule');

  await endSession(scene);
});

test('a rename whose old file refuses to go still ends the block, and the write names what is on disk', async () => {
  const scene = await session({ rows: `${propertyRow()}${fileRow()}` });
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.assetsFiles.set('notes.pdf', new scene.window.Blob(['the notes']));
  scene.window.prompt = () => 'invoice-notes.pdf';
  scene.fs.env.failNextRemoveEntry = 'the file is open elsewhere';

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the rename was written', () => writes.length >= 1);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  await wait(50);
  scene.document.querySelector('.ev-file [data-action="rename-file"]').click();
  await until('the rename is copying to the new name', () => copies.length >= 1);
  await until('the write has come due and been held', () => Date.now() - writes[0].atOpen > IDLE);
  assert.equal(scene.fs.env.writableOpens, 1, 'the due write waited for the rename');

  const renamedAt = releaseCopy(copies); // the copy lands; the removal of the old file then fails
  await until('the half-failed rename has reported itself',
    () => operationLines(scene.window).some((line) => line.includes('Rename failed — the file is open elsewhere')));

  const since = await timeToCopyThenWrite(scene.fs, writes, 1, renamedAt);
  assert.notEqual(since, null, 'the pending write still ran once the copy let go');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  const hrefs = [...savedDocument(writes[1].bytes).querySelectorAll('.ev-file > a')]
    .map((link) => link.getAttribute('href'));
  assert.deepEqual(hrefs, ['assets/invoice-notes.pdf'],
    'the rename stands, as the app has always let it: the document names the new file');
  assert.ok(writes[1].assetsAtOpen.includes('invoice-notes.pdf'),
    'and that file really is in the folder the document was written into');
  assert.ok(writes[1].assetsAtOpen.includes('notes.pdf'),
    'the orphaned old file is still there too, exactly as the failed removal left it');

  await endSession(scene);
});

// The refusal that happens *inside* the span — the overwrite question the app asks once it has
// found the name taken — is the one that could strand a count in the air, since the picker and the
// rename prompt are both answered outside it. Refusing it ends the block exactly as a copy that
// lands does, and the folder keeps the file it already had.
test('an attached file the author refuses to overwrite ends the block, and the held write still runs', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);

  // One file lands first, so the next file of that name is a collision the app asks about. Its copy
  // is caught and released like any other, which is what makes the folder seam live for the refusal.
  scene.fs.env.sourceFile = makeFile(scene.window, 'invoice.pdf', 'the first invoice');
  sectionAction(scene.section, 'add-file').click();
  await until('the first file is copying into the folder', () => copies.length >= 1);
  releaseCopy(copies);
  await until('the first file was attached', () => scene.fs.env.assetsFiles.get('invoice.pdf') !== null);
  const landed = scene.fs.env.assetsFiles.get('invoice.pdf');

  // The picker answers late, so the copy span — which starts before the file is read — is open while
  // the overwrite question is being decided, and the write that comes due inside it is held.
  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the change before the refusal was written', () => (written(scene.fs) || '').includes('Firefox 140'));
  const writersBefore = scene.fs.env.writableOpens;

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 141');
  const spanOpenedAt = Date.now();
  slowSourceRead(scene.window, 700);
  const confirmations = [];
  scene.window.confirm = (message) => { confirmations.push(message); return false; };
  scene.fs.env.sourceFile = makeFile(scene.window, 'invoice.pdf', 'the invoice that never lands');
  sectionAction(scene.section, 'add-file').click();

  // Both due times arrive while the file is still being read and the question has not been asked,
  // so the only writer standing is the one from before. The refusal and the write it releases land
  // in the same breath — the answer returns inside the span, and the span ends on it — which is why
  // the held write is measured from the moment the question was asked rather than watched for before.
  await until('both due times have passed with the copy still being decided',
    () => Date.now() - spanOpenedAt > IDLE + 60);
  assert.equal(scene.fs.env.writableOpens, writersBefore,
    'the due write did not start: the refused copy held the folder count just as a landing one does');

  await until('the overwrite question was asked, copy running and all', () => confirmations.length === 1);
  const refusedAt = Date.now();
  const since = await timeToWriter(writes, writersBefore + 1, refusedAt);
  assert.notEqual(since, null, 'the held write ran as soon as the refusal let go');
  assert.ok(since <= NO_NEW_DELAY_MS, `and ${since}ms after it, with no new delay`);
  await wait(200);
  assert.equal(scene.fs.env.writableOpens, writersBefore + 1,
    'exactly one write for the refusal: the held one, and no write of the refused copy’s own');
  assert.equal(copies.length, 1,
    'and the refused overwrite opened no copy of its own: the only one was the first attach');
  assert.equal(scene.fs.env.assetsFiles.get('invoice.pdf'), landed,
    'and the file in the folder is still the one that was already there');
  assert.equal(scene.section.querySelectorAll('.ev-file').length, 1,
    'the page gained no row for a file that was never copied');
  assert.ok(written(scene.fs).includes('Firefox 141'), 'and the change they made is written all the same');

  await endSession(scene);
});

test('a file the author declines to pick leaves no copy running: the change is written once, on time', async () => {
  const scene = await session();
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.declineNextSourcePicker = true;

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await tick();
  sectionAction(scene.section, 'add-file').click();
  await until('the picker was asked for and declined', () => scene.fs.env.sourcePickerCalls.length === 1);

  // A counter left up by a refusal would hold every write that follows forever. This is the check
  // that says it does not: the change is written on its own delay, once, like any other.
  const first = await timeToWrite(writes, Date.now());
  assert.notEqual(first, null, 'the change was written, refusal and all');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer');
  assert.equal(copies.length, 0, 'and no copy into the folder was ever started');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document reads saved');

  await endSession(scene);
});

test('a rename the author cancels leaves no copy running: the change is written once, on time', async () => {
  const scene = await session({ rows: `${propertyRow()}${fileRow()}` });
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  scene.fs.env.assetsFiles.set('notes.pdf', new scene.window.Blob(['the notes']));
  scene.window.prompt = () => null; // Escape on the name prompt: a silent no-op

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  scene.document.querySelector('.ev-file [data-action="rename-file"]').click();
  await wait(50); // the prompt is answered synchronously; a cancelled rename is a silent no-op

  const first = await timeToWrite(writes, Date.now());
  assert.notEqual(first, null, 'the change was written, cancellation and all');
  assert.equal(scene.fs.env.writableOpens, 1, 'exactly one writer');
  assert.equal(copies.length, 0, 'and no copy into the folder was ever started');
  assert.ok(written(scene.fs).includes('assets/notes.pdf'),
    'and the document still names the file that is on disk');

  await endSession(scene);
});

test('a copy that ends with nothing pending earns no write of its own, and the paste is still written on schedule', async () => {
  // Nothing here has a write due: the idle delay is the only term, and it is longer than the check.
  // So a write seen at the instant the copy lets go would be the release earning one, and a write
  // never seen at all would be the paste's own change lost.
  const scene = await session({ idle: 1500, ceiling: 60000 });
  const writes = watchDocumentWrites(scene.fs);
  const copies = holdAssetCopies(scene.fs);
  stubImagePipeline(scene.window);

  sectionAction(scene.section, 'add-screenshot').click();
  pasteImage(scene.window, scene.document.body);
  await until('the paste is copying', () => copies.length >= 1);
  releaseCopy(copies);
  await until('the copy has landed', () => copies[0].closed);
  await wait(300);
  assert.equal(scene.fs.env.writableOpens, 0,
    'letting go of a copy that was holding nothing started no write of its own');

  await until('the pasted screenshot is written on its own idle delay', () => writes.length >= 1);
  assert.equal(scene.fs.env.writableOpens, 1, 'one writer, on the schedule and not on the release');
  assert.ok(writes[0].bytes.includes(`assets/${copies[0].name}`),
    'and the bytes carry the picture the copy wrote');

  await endSession(scene);
});

// ---------------------------------------------------------------------
// The document's own write holds the same count, so a due write waits for it too (spec D8)
// ---------------------------------------------------------------------

test('a due write never starts while the app is writing the document, and the save lets go without running one', async () => {
  const scene = await session();
  const held = holdOneDocumentWrite(scene.fs);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  scene.document.getElementById('save-btn').click();
  await until('the author’s press has the document file open', () => held.seen.length >= 1);
  assert.deepEqual(saveReading(scene.document), ['Saving...', true, true],
    'and the app is writing the document');

  await wait(400); // the scheduled moment for the same change arrives inside that write
  assert.equal(scene.fs.env.writableOpens, 1,
    'no second writer opened on the document’s own file while the save held the folder count');
  assert.deepEqual(scene.fs.env.writableOverlaps, [], 'and no two writers ever overlapped');

  held.release();
  await until('the save has finished', () => held.closed.length >= 1);
  await wait(200);
  assert.equal(scene.fs.env.writableOpens, 1,
    'and letting go of the document’s own write started nothing of its own: that write answered the '
    + 'document, and the schedule has nothing left to catch up');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'and the document reads saved');

  await endSession(scene);
});

test('a change that lands inside the document’s own write waits for the schedule, not for the write’s heels', async () => {
  // The document write holds the same count, so a moment that comes due inside it is held rather
  // than quietly dropped. What it must not do is answer that change with a second file the instant
  // the file closes: the write left the document unsaved again, and D4's rate says the interval
  // starts over at that write. This is the direction the shared count could easily get wrong.
  const scene = await session({ idle: 20000, ceiling: 300 });
  const writes = watchDocumentWrites(scene.fs);
  const held = holdOneDocumentWrite(scene.fs);

  typeInto(scene.section.querySelector('.ev-prop-value'), 'Firefox 140');
  await until('the ceiling write has the document file open', () => held.seen.length >= 1);
  typeInto(scene.section.querySelector('.ev-title-text'), 'Checkout flow'); // inside the write
  await wait(200); // long enough for the moment this change is due to arrive inside the write
  assert.equal(scene.fs.env.writableOpens, 1,
    'and no second writer opened while the document’s own write held the folder count');

  held.release();
  await until('that write has finished', () => held.closed.length >= 1);
  const closedAt = held.closed[0];
  await wait(100);
  assert.equal(writes.length, 1,
    'the write that could not cover the newest change produced no second file on its heels');
  assert.deepEqual(saveReading(scene.document), ['Save!', true, false],
    'and the document reads unsaved, exactly as a press of Save would have left it');

  await until('the next interval wrote the document', () => writes.length >= 2);
  const since = writes[1].atOpen - closedAt;
  assert.ok(since >= 200,
    `and it landed ${since}ms after that write: a fresh interval, not the write’s own release`);
  assert.ok(since <= 900, `and no later than an interval and its allowance (${since}ms)`);
  assert.ok(writes[1].bytes.includes('Checkout flow') && writes[1].bytes.includes('Firefox 140'),
    'and the file carries the change the running write missed along with the one it had already made');

  await endSession(scene);
});

/** The app's own signal that a drag owns the page — the state the blocker reads, not a new one. */
function assertDragging(document, label) {
  assert.equal(document.body.classList.contains('ev-dragging-active'), true,
    `${label}: the app's own pointer drag owns the page`);
}

// ---------------------------------------------------------------------
// The seams the checks drive the copies through
// ---------------------------------------------------------------------

/** A File the fake source picker will hand the app. */
function makeFile(window, name, text) {
  return new window.File([text], name);
}

/**
 * Make the source picker's file arrive late, so a decision taken inside the copy span — the
 * overwrite question — has a span wide enough for a write to come due inside it.
 */
function slowSourceRead(window, ms) {
  const pickOf = window.showOpenFilePicker;
  window.showOpenFilePicker = async (options) => {
    const picked = await pickOf(options);
    if (!picked || !picked[0]) return picked;
    const fileOf = picked[0].getFile.bind(picked[0]);
    picked[0].getFile = async () => {
      await wait(ms);
      return fileOf();
    };
    return picked;
  };
}

/**
 * Time from a blocker letting go to the held write landing, watching only writes after `index` of
 * `writes`. The bound is what proves "no further delay": the idle delay this session runs on is far
 * longer than any bound a check uses.
 */
async function timeToCopyThenWrite(fs, writes, index, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (writes.length > index) return writes[index].at - start;
    await wait(20);
  }
  return null;
}

/**
 * The same claim read off the writers opened on the document's own file rather than the log, timed
 * at the instant the writer was handed over — again the app's moment, not the poll's.
 */
async function timeToWriter(writes, count, start, tries = POLLS) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (writes.length >= count) return writes[count - 1].atOpen - start;
    await wait(20);
  }
  return null;
}

/** Hold the next write to the document's own file open until the check releases it. */
function holdOneDocumentWrite(fs) {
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
        closed.push(Date.now());
      };
      return writable;
    };
    return file;
  };
  return { seen, closed, release };
}

// The app's own pointer drag, driven the way the drag suites drive it (the 0055 geometry stub).

function pointerEvent(window, type, x, y, button = 0) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  Object.defineProperty(ev, 'button', { value: button });
  return ev;
}

const press = (window, handle, x, y) => handle.dispatchEvent(pointerEvent(window, 'pointerdown', x, y));
const moveTo = (window, document, x, y) => document.dispatchEvent(pointerEvent(window, 'pointermove', x, y));
const escape = (window, document) =>
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

/** Stub an element's rendered box (jsdom has no layout — the 0055 pattern). */
function setRect(el, left, top, right, bottom) {
  const rect = {
    left, top, right, bottom,
    x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => rect;
  return rect;
}

/** Give a section's body real geometry, so a press on a handle becomes the app's own drag. */
function stubBodyGeometry(window, section) {
  const body = section.querySelector(':scope > .ev-body');
  const items = [...body.children].filter((el) =>
    el.matches('.ev-comment, .ev-code, .ev-property, .ev-file, .ev-url, .ev-screenshot, .ev-section'));
  items.forEach((el, i) => setRect(el, 0, 100 + 40 * i, 300, 140 + 40 * i));
  setRect(body, 0, 100, 300, 140 + 40 * Math.max(items.length - 1, 0));
  window.document.elementFromPoint = () => section.querySelector(':scope > .ev-title > .ev-title-text');
}
