// .scratch/auto-save/01 — the unattended save: the app's existing save path
// reached without a gesture. Everything here runs on the portable suite's fake
// folder-capable browser (the seam the save and in-place-save suites already
// use): it reports the folder grant, counts the folder dialogs opened and the
// permissions requested, counts the writers opened on the document's own file,
// and records the bytes written there.
//
// What the schedule does with this path — when it fires, what it waits for —
// belongs to the later auto-save tickets. Nothing here waits on a timer or
// asserts on layout; the check is about what a write the author did not ask for
// is allowed to do, which is fully observable at this seam.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addFirstSection,
  createFileSystemEnv,
  loadApp,
  sectionAction,
  tick,
} from './helpers.js';

/**
 * One page session driven the way its author drives it: a section with a
 * property row typed into, one press of Save (which opens the one folder dialog
 * and writes those bytes), then a second authored change. The session is then
 * exactly where the app would write for itself — folder grant held, one change
 * outstanding — and each check says who writes it: the author's Save press or
 * the unattended save.
 */
async function authorSession() {
  const fs = createFileSystemEnv();
  const app = loadApp(undefined, { fs });
  await tick();
  const section = addFirstSection(app.document);
  sectionAction(section, 'add-property').click();
  const value = section.querySelector('.ev-prop-value');
  value.textContent = 'Firefox 139';
  app.document.getElementById('save-btn').click();
  await tick();
  assert.ok(fs.env.files.get('index.html').includes('Firefox 139'),
    'the author pressed Save once: it chose the folder and wrote the document');
  value.textContent = 'Firefox 140';
  return { fs, ...app };
}

/** The bytes recorded on the document's own file once `write` has had its turn. */
async function bytesAfter(write) {
  const scene = await authorSession();
  await write(scene.window, scene.document);
  await tick();
  return scene.fs.env.files.get('index.html');
}

/**
 * The Save button once `write` has had its turn, as the author reads it: its
 * label, its unsaved-changes light, and whether it is clickable.
 */
async function saveButtonAfter(write) {
  const scene = await authorSession();
  await write(scene.window, scene.document);
  await tick();
  const save = scene.document.getElementById('save-btn');
  return [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled];
}

/**
 * The Save button the moment `write` starts, mid-save: its label, its
 * unsaved-changes light, and whether it is clickable. Read synchronously after
 * the call, because that is the moment the label must already have changed, and
 * deliberately before the write settles.
 */
async function saveButtonDuring(write) {
  const scene = await authorSession();
  const running = write(scene.window, scene.document);
  const save = scene.document.getElementById('save-btn');
  const state = [save.textContent, save.classList.contains('has-unsaved-changes'), save.disabled];
  await running;
  await tick();
  return state;
}

const byTheAuthor = (window, document) => { document.getElementById('save-btn').click(); };
const byTheApp = (window) => window.__evidence.unattendedSave();

test('an unattended save writes the document file with the bytes a press of Save writes', async () => {
  const pressed = await bytesAfter(byTheAuthor);
  const unattended = await bytesAfter(byTheApp);

  assert.ok(pressed.includes('Firefox 140'), 'the author save wrote the change');
  assert.ok(unattended.includes('Firefox 140'), 'the unattended save wrote the change');
  assert.equal(unattended, pressed, 'the same document state is written as the same bytes');
});

test('an unattended save opens no folder dialog and requests no permission', async () => {
  const scene = await authorSession();
  const dialogsAfterTheAuthor = scene.fs.env.pickerCalls.length;
  const requestsAfterTheAuthor = scene.fs.env.requestPermissionCalls;
  assert.equal(dialogsAfterTheAuthor, 1, 'the author opened exactly one dialog to choose the folder');

  assert.equal(await scene.window.__evidence.unattendedSave(), true, 'the write happened');
  assert.equal(scene.fs.env.pickerCalls.length, dialogsAfterTheAuthor, 'the app opened no dialog');
  assert.equal(scene.fs.env.requestPermissionCalls, requestsAfterTheAuthor, 'the app requested no permission');
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and the bytes landed');
});

test('an unattended save with no folder chosen writes nothing, opens no dialog, requests no permission, downloads nothing, and reports that it did not write', async () => {
  const fs = createFileSystemEnv();
  const { document, window, downloads } = loadApp(undefined, { fs });
  await tick();
  const section = addFirstSection(document);
  sectionAction(section, 'add-property').click();
  section.querySelector('.ev-prop-value').textContent = 'Firefox 139';

  assert.equal(await window.__evidence.unattendedSave(), false, 'it reports that it did not write');
  await tick();
  assert.equal(fs.env.files.has('index.html'), false, 'nothing written into any folder');
  assert.equal(fs.env.pickerCalls.length, 0, 'no folder dialog from a timer');
  assert.equal(fs.env.requestPermissionCalls, 0, 'no permission request from a timer');
  assert.deepEqual(downloads.filter((entry) => entry.name), [], 'no downloaded copy');
});

test('an unattended save whose folder permission is gone writes nothing, asks for nothing, and reports that it did not write', async () => {
  const scene = await authorSession();
  scene.fs.env.permission = 'denied'; // the grant disappeared mid-session
  const dialogs = scene.fs.env.pickerCalls.length;
  const requests = scene.fs.env.requestPermissionCalls;

  assert.equal(await scene.window.__evidence.unattendedSave(), false, 'it reports that it did not write');
  await tick();
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'it did not open a dialog to fix it');
  assert.equal(scene.fs.env.requestPermissionCalls, requests, 'it did not request permission to fix it');
  assert.ok(!scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and it wrote nothing');
});

test('an unattended save never asks for the permission only a gesture could earn, for a folder awaiting re-approval', async () => {
  const scene = await authorSession();
  scene.fs.env.permission = 'prompt'; // a reopened file: the handle is remembered, its grant is not approved
  const dialogs = scene.fs.env.pickerCalls.length;
  const requests = scene.fs.env.requestPermissionCalls;

  assert.equal(await scene.window.__evidence.unattendedSave(), false, 'it reports that it did not write');
  await tick();
  assert.equal(scene.fs.env.requestPermissionCalls, requests, 'it did not request permission');
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'and it opened no dialog to earn approval');
  assert.ok(!scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and it wrote nothing');
});

test('an unattended save that could not write leaves a folder session saving into its folder', async () => {
  const scene = await authorSession();
  scene.fs.env.permission = 'denied';
  assert.equal(await scene.window.__evidence.unattendedSave(), false, 'the app could not write');
  await tick();

  // The author's own Save press afterwards still takes the folder path it has
  // always taken: the app did not quietly switch the session to downloading.
  scene.document.getElementById('save-btn').click();
  await tick();
  assert.equal(scene.fs.env.pickerCalls.length, 2, 'the gesture opened its dialog again');
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and wrote in place');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'neither path downloaded');
});

test('an unattended save that could not write leaves a session that declined its folder still downloading', async () => {
  const fs = createFileSystemEnv();
  const { document, window, downloads } = loadApp(undefined, { fs });
  await tick();
  fs.env.declineNextPicker = true;
  document.getElementById('save-btn').click(); // declined: this is a download session now
  await tick();
  assert.equal(downloads.filter((entry) => entry.name).length, 1, 'the declined Save downloaded');

  const section = addFirstSection(document);
  sectionAction(section, 'add-property').click();
  section.querySelector('.ev-prop-value').textContent = 'Firefox 139';

  assert.equal(await window.__evidence.unattendedSave(), false, 'the app writes nothing itself');
  await tick();
  assert.equal(downloads.filter((entry) => entry.name).length, 1, 'and wrote no extra copy');

  document.getElementById('save-btn').click();
  await tick();
  assert.equal(downloads.filter((entry) => entry.name).length, 2, "the author's Save still downloads");
  assert.equal(fs.env.pickerCalls.length, 1, 'and the session asked for a folder no further time');
});

test('an unattended save that could not write leaves a session with no folder to write into still downloading', async () => {
  const { document, window, downloads } = loadApp(); // no handle store: download mode from boot
  await tick();
  const section = addFirstSection(document);
  sectionAction(section, 'add-property').click();
  section.querySelector('.ev-prop-value').textContent = 'Firefox 139';

  assert.equal(await window.__evidence.unattendedSave(), false, 'the app writes nothing itself');
  await tick();
  assert.deepEqual(downloads.filter((entry) => entry.name), [], 'no copy appeared');

  document.getElementById('save-btn').click();
  await tick();
  assert.equal(downloads.filter((entry) => entry.name).length, 1, 'the Save button downloads as before');
});

test('an unattended save that writes downloads nothing', async () => {
  const scene = await authorSession();
  assert.equal(await scene.window.__evidence.unattendedSave(), true, 'the write happened');
  await tick();
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'into the chosen folder');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'and nowhere else');
});

test('an unattended save whose write fails reports that it did not write and leaves the change flagged as unsaved', async () => {
  const scene = await authorSession();
  scene.fs.env.failNextWrite = 'disk full';

  assert.equal(await scene.window.__evidence.unattendedSave(), false, 'it reports that it did not write');
  await tick();
  const save = scene.document.getElementById('save-btn');
  assert.equal(save.textContent, 'Save!', 'the unsaved indication still stands');
  assert.equal(save.classList.contains('has-unsaved-changes'), true, 'and it still glows');
  assert.deepEqual(scene.downloads.filter((entry) => entry.name), [], 'the failure path downloads nothing');
});

test('after an unattended save the Save button reads exactly as it reads after a press of Save', async () => {
  const afterPress = await saveButtonAfter(byTheAuthor);
  const afterUnattended = await saveButtonAfter(byTheApp);

  assert.deepEqual(afterPress, ['Saved', false, false], 'a press of Save leaves a plain, unlit Saved button');
  assert.deepEqual(afterUnattended, afterPress, 'so does an unattended save');
});

test('an unattended save writes nothing while the document is clean', async () => {
  const fs = createFileSystemEnv();
  const { document, window } = loadApp(undefined, { fs });
  await tick();
  document.getElementById('save-btn').click(); // the author's press: folder chosen, document written
  await tick();
  const opened = fs.env.writableOpens;
  const written = fs.env.files.get('index.html');

  assert.equal(await window.__evidence.unattendedSave(), false, 'nothing outstanding, so nothing written');
  await tick();
  assert.equal(fs.env.writableOpens, opened, 'no writer was opened on the document file');
  assert.equal(fs.env.files.get('index.html'), written, 'and the file was left as it was');
});

test('an unattended save does not start while a save is in flight, and opens no second writer on the document file', async () => {
  const scene = await authorSession();

  scene.document.getElementById('save-btn').click(); // the author's save is now in flight
  assert.equal(scene.document.getElementById('save-btn').textContent, 'Saving...', 'a save is running');
  const pending = scene.window.__evidence.unattendedSave();

  assert.equal(await pending, false, 'the unattended save stood aside');
  await tick();
  assert.deepEqual(scene.fs.env.writableOverlaps, [], 'the document file never had two writers open');
  assert.equal(scene.fs.env.writableOpens, 2, 'one writer for each of the two saves that ran');
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'the author save wrote the change');
});

test('an unattended save in flight holds the document file: an author save landing mid-write opens no second writer', async () => {
  const scene = await authorSession();
  const openedByTheAuthor = scene.fs.env.writableOpens;
  const running = scene.window.__evidence.unattendedSave();

  // The author reaches for Save while the app is writing: both the button and
  // the keyboard shortcut. Neither may open a writer on a file that has one.
  const save = scene.document.getElementById('save-btn');
  save.click();
  scene.window.dispatchEvent(new scene.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  await tick();

  assert.equal(await running, true, 'the unattended save wrote');
  await tick();
  assert.equal(scene.fs.env.writableOpens - openedByTheAuthor, 1, 'only the app wrote; the save landing mid-write was refused');
  assert.deepEqual(scene.fs.env.writableOverlaps, [], 'the document file never had two writers open');
  assert.ok(scene.fs.env.files.get('index.html').includes('Firefox 140'), 'and the change is on disk');
});

test('a second unattended save does not start while one is in flight', async () => {
  const scene = await authorSession();
  const openedSoFar = scene.fs.env.writableOpens;
  const first = scene.window.__evidence.unattendedSave();
  const second = scene.window.__evidence.unattendedSave();

  assert.equal(await second, false, 'the second unattended save stood aside');
  assert.equal(await first, true, 'the first one wrote');
  await tick();
  assert.equal(scene.fs.env.writableOpens - openedSoFar, 1, 'exactly one writer opened on the document file');
  assert.deepEqual(scene.fs.env.writableOverlaps, [], 'and it never had two writers open');
});

test("while it runs an unattended save drives the Save button exactly as the author's save does", async () => {
  const duringAuthorSave = await saveButtonDuring(byTheAuthor);
  const duringUnattendedSave = await saveButtonDuring(byTheApp);

  assert.deepEqual(duringAuthorSave, ['Saving...', true, true],
    'mid-save the author sees a Saving button that cannot be pressed again');
  assert.deepEqual(duringUnattendedSave, duringAuthorSave,
    'mid-unattended-save the author sees the same thing, including a button that refuses a second save');
});

test('an unattended save asks the author nothing, not even when its write fails', async () => {
  const scene = await authorSession();
  const asked = [];
  for (const ask of ['alert', 'confirm', 'prompt']) {
    scene.window[ask] = (message) => { asked.push(message); return true; };
  }
  scene.fs.env.failNextWrite = 'disk full';
  const dialogs = scene.fs.env.pickerCalls.length;

  assert.equal(await scene.window.__evidence.unattendedSave(), false, 'the write failed');
  await tick();
  assert.deepEqual(asked, [], 'a write the author did not ask for never interrupts the author');
  assert.equal(scene.fs.env.pickerCalls.length, dialogs, 'and never sends them to a folder dialog');
});
