// .scratch/auto-save/03 — ticking the Auto-save control chooses the folder and saves once.
//
// The tick is a real author gesture, so it earns what a timer never can: the folder grant. It
// does that by driving the save path's gesture half exactly as the author's first press of Save
// does — the same explanation, one folder dialog, the handle stored for this document (spec D3).
// Two things it does differently from a Save press, and both are pinned here: it writes only when
// there is something to write (the tick buys the folder, not the bytes), and a dialog it is
// refused never downloads a copy — it leaves the session in download-fallback mode for the Save
// button, exactly as a refused Save press does, and switches itself back off and grey with D6's
// reason.
//
// Everything runs on the portable suite's fake folder-capable browser — the one seam at which the
// folder grant can be exercised at all: it counts the dialogs opened and the permissions asked
// for, records the bytes written to the document's own file, and can be told to decline the next
// dialog. Nothing here waits on a timer (the schedule is ticket 04) and nothing here is about
// layout (that is the Chromium check).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addFirstSection,
  createFileSystemEnv,
  dispatchClick,
  documentHandleKey,
  loadApp,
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

/** How the author reads the Save button: its label, its unsaved-changes light, its reachability. */
function saveReading(document) {
  const save = document.getElementById('save-btn');
  return [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled];
}

/**
 * One page session in a folder-capable browser, driven up to the moment the author reaches for
 * the Auto-save control: a section with a property row typed into, so one authored change is
 * outstanding, no folder chosen yet, and nothing written. Each check then says what the tick does.
 * `folderName` is the folder the author picks when the dialog opens — an arbitrary one by default,
 * and a named one for a check that points the app somewhere other than the document's own directory.
 */
async function tickingSession({ folderName, ...loadOptions } = {}) {
  const fs = createFileSystemEnv({ folderName });
  const app = loadApp(undefined, { fs, ...loadOptions });
  await tick();
  const section = addFirstSection(app.document);
  sectionAction(section, 'add-property').click();
  section.querySelector('.ev-prop-value').textContent = 'Firefox 139';
  await tick();
  assert.deepEqual(saveReading(app.document), ['Save!', true, false],
    'the session starts with one unwritten change and no folder yet');
  return { fs, section, ...app };
}

/** The author's hand on the control: one press, and whatever the app does with it. */
function tickControl(document) {
  const control = autoSaveControl(document);
  control.click();
  return control;
}

/**
 * What a folder dialog was asked for, as a plain value. Two page sessions live in two page
 * contexts, so their option objects are not comparable to each other directly; their entries are.
 */
function folderAsk(options) {
  return Object.entries(options).sort();
}

test('ticking Auto-save opens exactly the folder dialog a first press of Save opens, and stores that folder for this document', async () => {
  const bySave = await tickingSession();
  bySave.document.getElementById('save-btn').click();
  await tick();

  const byTick = await tickingSession();
  tickControl(byTick.document);
  await tick();

  assert.equal(byTick.fs.env.pickerCalls.length, 1, 'the tick opened exactly one folder dialog');
  assert.deepEqual(folderAsk(byTick.fs.env.pickerCalls[0]), folderAsk(bySave.fs.env.pickerCalls[0]),
    'the very dialog the first press of Save opens, options and all');
  assert.deepEqual(folderAsk(byTick.fs.env.pickerCalls[0]), [['id', 'evidence-root'], ['mode', 'readwrite']],
    'and it is the app’s one ask for a folder: readwrite, its remembered folder id, nothing else');
  assert.equal(bySave.fs.env.requestPermissionCalls, 0, 'neither route asked for permission first');
  assert.equal(byTick.fs.env.idbHandles.get(documentHandleKey()), byTick.fs.env.pickedDir,
    'the folder the tick chose is stored for this document, as a Save press stores it');
  assert.equal(autoSaveControl(byTick.document).checked, true, 'and Auto-save stayed on');
});

test('a tick on a document that has not changed asks for the folder, and writes it only if there is something to write', async () => {
  const fs = createFileSystemEnv();
  const { document, downloads } = loadApp(undefined, { fs });
  await tick();

  tickControl(document);
  await tick();

  assert.equal(fs.env.pickerCalls.length, 1, 'the tick buys the folder even before a word is typed');
  assert.equal(fs.env.writableOpens, 0, 'with nothing outstanding, no writer was opened');
  assert.equal(fs.env.files.has('index.html'), false, 'and nothing was written into the folder');
  assert.deepEqual(downloads.filter((entry) => entry.name), [], 'and nothing was downloaded');
  assert.equal(autoSaveControl(document).checked, true, 'the control is on, folder and all');
  assert.deepEqual(saveReading(document), ['Save', false, false],
    'and the Save button still reads what it read before: nothing outstanding');
});

test('ticking after the author has already pressed Save writes at once and opens no dialog', async () => {
  const scene = await tickingSession();
  scene.document.getElementById('save-btn').click();
  await tick();
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 139'), 'the author saved once');

  scene.section.querySelector('.ev-prop-value').textContent = 'Firefox 140';
  tickControl(scene.document);
  await tick();

  assert.equal(scene.fs.env.pickerCalls.length, 1, 'the folder was chosen: the tick asked for none');
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and the tick wrote');
});

/**
 * The pair of lines the app's operation surface reports for one save, with its clock blanked: the
 * wording and the count are what a tick has to match, not the moment the write landed.
 */
function saveReport(lines) {
  assert.equal(lines.length, 2, `one save reports a start and a finish, nothing else: ${lines}`);
  assert.equal(lines[0], 'Operation started: Save');
  assert.match(lines[1], /^Operation finished: Save — success — Saved \d{2}:\d{2}:\d{2}$/,
    'and it is recorded as an ordinary Save');
  return lines[1].replace(/\d{2}:\d{2}:\d{2}/, 'clock');
}

test('the tick writes the same bytes a press of Save writes for the same document state', async () => {
  const bySave = await tickingSession();
  bySave.document.getElementById('save-btn').click();
  await tick();

  const byTick = await tickingSession();
  tickControl(byTick.document);
  await tick();

  const pressed = bySave.fs.env.files.get('index.html');
  const written = byTick.fs.env.files.get('index.html');
  assert.ok(pressed.includes('Firefox 139'), 'both wrote the author’s change');
  assert.equal(written, pressed, 'and the tick wrote exactly the bytes the Save button writes');
});

test('after the tick writes, the app considers the document saved exactly as it does after a press of Save', async () => {
  const bySave = await tickingSession();
  bySave.document.getElementById('save-btn').click();
  await tick();

  const byTick = await tickingSession();
  tickControl(byTick.document);
  await tick();

  assert.deepEqual(saveReading(bySave.document), ['Saved', false, false],
    'a press of Save leaves a plain, unlit Saved button');
  assert.deepEqual(saveReading(byTick.document), saveReading(bySave.document),
    'so does the tick: the Save button is the whole signal, whoever made the write');
});

test('the operation log records the tick’s save as an ordinary Save, and never the toggle', async () => {
  const bySave = await tickingSession();
  const savedByHand = bySave.window.__operationLogs.length;
  bySave.document.getElementById('save-btn').click();
  await tick();

  const byTick = await tickingSession();
  const logged = byTick.window.__operationLogs.length;
  const control = tickControl(byTick.document);
  await tick();

  assert.deepEqual(saveReport(operationLines(byTick.window, logged)),
    saveReport(operationLines(bySave.window, savedByHand)),
    'the log cannot tell a tick’s save from the author’s own');

  const afterSave = byTick.window.__operationLogs.length;
  control.click(); // untick
  await tick();
  assert.deepEqual(operationLines(byTick.window, afterSave), [],
    'and the toggle itself is never an operation');
});

test('a tick that has nothing to write reports nothing to the log either', async () => {
  const fs = createFileSystemEnv();
  const { document, window } = loadApp(undefined, { fs });
  await tick();
  const logged = window.__operationLogs.length;

  tickControl(document);
  await tick();

  assert.equal(fs.env.pickerCalls.length, 1, 'the folder was still asked for');
  assert.deepEqual(operationLines(window, logged), [],
    'and nothing that never happened was reported as having happened');
});

// D6's second grey reason: the page session is saving by download, so there is no folder an
// unattended save could write into. The Save button is not greyed in that session — it downloads —
// which is exactly the difference the checks below pin, and the reason the control cannot be offered.
const NEEDS_A_FOLDER = 'Auto-save needs a folder. This page is saving by download; reload the file '
  + 'in Chrome or Edge to choose a folder.';

// D1's sentence, unchanged by the author's gestures: the check about a write in flight needs it to
// say that the control keeps explaining itself rather than turning into a status line.
const AUTO_SAVE_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you '
  + 'chose for Save. Turning this on asks you for that folder. Auto-save turns itself off when the '
  + 'page reloads.';

/** The state of a greyed control the author cannot reach: off, disabled, and saying why. */
function assertGreyed(document, reason) {
  const control = autoSaveControl(document);
  assert.equal(control.checked, false, 'the control switched itself back off');
  assert.equal(control.disabled, true, 'and greyed out');
  assert.equal(control.title, reason, 'and its tooltip says exactly why (D6, verbatim)');
}

test('declining the dialog the tick opened switches the control off, greys it, and says why', async () => {
  const scene = await tickingSession();
  scene.fs.env.declineNextPicker = true;

  tickControl(scene.document);
  await tick();

  assert.equal(scene.fs.env.pickerCalls.length, 1, 'the tick asked once, and was refused');
  assertGreyed(scene.document, NEEDS_A_FOLDER);
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [],
    'a refused tick writes nothing anywhere: not into a folder, and not as a downloaded copy');
});

test('a tick the author refused leaves the rest of the session saving by download, exactly as a refused Save press does', async () => {
  const scene = await tickingSession();
  scene.fs.env.declineNextPicker = true;
  tickControl(scene.document);
  await tick();

  // The Save button's behaviour for the rest of the page session is the behaviour it has always had
  // after a refused dialog: a download, and no further folder dialogs.
  scene.section.querySelector('.ev-prop-value').textContent = 'Firefox 140';
  scene.document.getElementById('save-btn').click();
  await tick();
  const downloaded = scene.downloads.filter((entry) => entry.name);
  assert.equal(downloaded.length, 1, 'the Save button downloads, as it does today');
  assert.equal(scene.fs.env.pickerCalls.length, 1, 'and the session asked for a folder no further time');

  assertGreyed(scene.document, NEEDS_A_FOLDER);
  assert.equal(scene.fs.env.files.has('index.html'), false, 'nothing reached any folder');

  // And the control stays out of reach for the rest of that session: a click on it asks for nothing.
  dispatchClick(scene.window, autoSaveControl(scene.document));
  await tick();
  assertGreyed(scene.document, NEEDS_A_FOLDER);
  assert.equal(scene.fs.env.pickerCalls.length, 1, 'a greyed control is never taken to a folder dialog');
});

test('a page session that already saves by download starts with the control off, greyed, and saying why', async () => {
  const { document } = loadApp(); // folder-capable browser, no handle store: download mode from boot
  await tick();
  assertGreyed(document, NEEDS_A_FOLDER);
  assert.equal(document.getElementById('save-btn').disabled, false,
    'while the Save beside it stays enabled, because it may download');
});

test('the control is not greyed for the instant a write is running, and keeps explaining itself', async () => {
  const scene = await tickingSession();
  scene.document.getElementById('save-btn').click(); // the folder is chosen: the next tick is silent
  await tick();
  scene.section.querySelector('.ev-prop-value').textContent = 'Firefox 140';

  // The moment to look is the one the toolbar would flicker through: the document's own file has a
  // writer open and the save has not finished with it yet. That moment is where the fake browser
  // hands out the writable, so the check reads the control there.
  const folder = scene.fs.env.pickedDir;
  const handedOut = [];
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (name, options) => {
    const file = await fileOf(name, options);
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      const control = autoSaveControl(scene.document);
      handedOut.push([
        control.checked, control.disabled, control.title, ...saveReading(scene.document),
      ]);
      return writable;
    };
    return file;
  };

  tickControl(scene.document);
  await tick();

  assert.equal(handedOut.length, 1, 'the check saw the moment the document file was being written');
  assert.deepEqual(handedOut[0], [true, false, AUTO_SAVE_SENTENCE, 'Saving...', true, true],
    'the write is running, the Save button says so — and the control is still on, still enabled, '
    + 'still saying the same thing');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and once the write is done the control is unchanged, so it never had a moment to flicker');
});

test('unticking writes nothing extra, removes nothing, and leaves the saved state where it was', async () => {
  const scene = await tickingSession();
  const control = tickControl(scene.document);
  await tick();
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false], 'the tick wrote once');
  const bytes = scene.fs.env.files.get('index.html');
  const opened = scene.fs.env.writableOpens;
  const downloaded = scene.downloads.filter((entry) => entry.name).length;
  const logged = scene.window.__operationLogs.length;

  control.click();
  await tick();

  assert.equal(autoSaveControl(scene.document).checked, false, 'the control is off');
  assert.equal(scene.fs.env.writableOpens, opened, 'unticking opened no writer');
  assert.equal(scene.downloads.filter((entry) => entry.name).length, downloaded,
    'and put no downloaded copy anywhere else');
  assert.equal(scene.fs.env.files.get('index.html'), bytes,
    'the file the tick wrote is left exactly as it was — what is written stays written');
  assert.deepEqual(saveReading(scene.document), ['Saved', false, false],
    'and the document is still considered saved');
  assert.deepEqual(operationLines(scene.window, logged), [], 'and the untick reports nothing of its own');
});

test('a tick that points at some other folder keeps the rule a Save press already has: a correctly-named copy is written there', async () => {
  const byTick = await tickingSession({ folderName: 'Downloads' });
  tickControl(byTick.document);
  await tick();

  const bySave = await tickingSession({ folderName: 'Downloads' });
  bySave.document.getElementById('save-btn').click();
  await tick();

  assert.deepEqual([...byTick.fs.env.files.keys()], ['index.html'],
    'one file, named for the document rather than for the folder the author pointed at');
  assert.deepEqual([...byTick.fs.env.files.keys()], [...bySave.fs.env.files.keys()],
    'and exactly what a press of Save in the same spot writes — the tick adds no rule of its own');
  assert.ok(byTick.fs.env.files.get('index.html').includes('Firefox 139'), 'the change is in it');
  assert.deepEqual(saveReading(byTick.document), ['Saved', false, false],
    'and the app considers the document saved, as a Save press leaves it');
});

// The author started this gesture, so the app may ask what the Save button asks. It may not ask
// anything else, and it may not ask more than once for the same session.
const EXPLAIN_FOLDER = 'In the next step, select the folder containing this HTML file.';

/** Every question the page puts to the author, in the order it puts them. */
function recordQuestions(window) {
  const asked = [];
  window.alert = (message) => { asked.push(message); };
  window.confirm = (message) => { asked.push(message); return true; };
  window.prompt = (message) => { asked.push(message); return ''; };
  return asked;
}

test('a folder the handle store will not keep does not leave the Save button stuck on Saving', async () => {
  // The author picked a folder; the page session then cannot promise to remember it (a real store can
  // refuse: quota, a store closed on it). Not about what a failed save says — that is ticket 11 — but
  // about what ticket 03 must never do: leave the Save button reading ‘Saving…’ for the rest of the
  // session, with no dialog open to explain what went wrong.
  const fs = createFileSystemEnv();
  fs.env.idbPutFails = true;
  const { document } = loadApp(undefined, { fs });
  await tick();
  const control = autoSaveControl(document);
  control.click();
  await tick();
  assert.equal(fs.env.pickerCalls.length, 1, 'the tick asked once');
  assert.equal(fs.env.idbHandles.size, 0, 'and the store refused to keep the folder it was handed');
  assert.equal(fs.env.files.size, 0, 'so nothing was written');
  assert.equal(control.checked, true, 'the author’s tick stands as they left it');
  assert.notEqual(saveReading(document)[0], 'Saving…', 'and the app finished what the tick started');
});

test('ticking asks the author nothing a first press of Save would not have asked, and never twice', async () => {
  const cleanSave = loadApp(undefined, { fs: createFileSystemEnv() });
  await tick();
  const askedBySave = recordQuestions(cleanSave.window);
  cleanSave.document.getElementById('save-btn').click();
  await tick();

  const cleanTick = loadApp(undefined, { fs: createFileSystemEnv() });
  await tick();
  const askedByTick = recordQuestions(cleanTick.window);
  tickControl(cleanTick.document);
  await tick();

  assert.deepEqual(askedBySave, [], 'an untouched document: the first Save press asks nothing');
  assert.deepEqual(askedByTick, askedBySave, 'and a tick on it asks nothing either');

  const dirtySave = await tickingSession();
  const askedBySaveWhileDirty = recordQuestions(dirtySave.window);
  dirtySave.document.getElementById('save-btn').click();
  await tick();
  dirtySave.document.getElementById('save-btn').click();
  await tick();

  const dirtyTick = await tickingSession();
  const askedByTickWhileDirty = recordQuestions(dirtyTick.window);
  tickControl(dirtyTick.document);
  await tick();
  dirtyTick.document.getElementById('save-btn').click();
  await tick();

  assert.deepEqual(askedBySaveWhileDirty, [EXPLAIN_FOLDER],
    'with changes outstanding, the first Save press explains the folder once');
  assert.deepEqual(askedByTickWhileDirty, askedBySaveWhileDirty,
    'the tick explains it once, in exactly those words, and asks the author nothing else');
});

test('a tick whose write fails is reported in the Save path’s own words, and leaves nothing marked saved', async () => {
  const byTick = await tickingSession();
  const logged = byTick.window.__operationLogs.length;
  byTick.fs.env.failNextWrite = 'the disk said no';
  const control = tickControl(byTick.document);
  await tick();

  const bySave = await tickingSession();
  const pressed = bySave.window.__operationLogs.length;
  bySave.fs.env.failNextWrite = 'the disk said no';
  bySave.document.getElementById('save-btn').click();
  await tick();

  const failed = operationLines(byTick.window, logged);
  assert.deepEqual(failed, operationLines(bySave.window, pressed),
    'a tick that could not write says so exactly as a press of Save does — same lines, same order');
  assert.equal(failed.length, 2, 'a start and a finish');
  assert.equal(failed[0], 'Operation started: Save');
  assert.match(failed[1], /^Operation finished: Save — error — Save failed — the disk said no$/,
    'in a Save’s words, not a new kind of Auto-save line');
  assert.deepEqual(saveReading(byTick.document), saveReading(bySave.document),
    'and the Save button still flags the change, as it does for a failed press (U39)');
  assert.equal(control.checked, true,
    'the control stays on: a failed write is the author’s folder working, not a reason to give up (U24)');
});
