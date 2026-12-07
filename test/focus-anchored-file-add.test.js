import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  loadApp, appSource, addFirstSection, sectionAction, endAddAction, createFileSystemEnv,
  documentHandleKey, latestOperationResult, pressScreenshotTool, screenshotRowAfterContent,
  stubImagePipeline, pasteImage, waitFor, subsectionAfterContent,
} from './helpers.js';

// .scratch/focus-anchored-adds/04 (spec A1, A2): the slowest add in the app obeys the
// same rule as the fastest one. The author focuses a row, clicks `+ file`, and the
// browser hands off to a folder handle, a permission check, a file picker and an asset
// write — seconds later the new file row appears immediately after the row they had
// focused. The destination is resolved *after* the write, never before the dialog opens,
// and an anchor that left the document during the round trip lands the row at the
// document end instead of failing or vanishing.
//
// Seam (the same one the attachment suite uses): the fake File System Access
// environment in helpers.js, plus the live DOM. Placement is read as a section body's
// list of children; the round trip is driven by holding the source picker open until
// the test says otherwise. Nothing here reaches for the remembered anchor or any other
// bookkeeping.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly.
// What a real click does to focus, and the round trip in a real browser, belong to
// test/focus-anchored-file-add.chromium.js.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const rowsIn = (body, rowClass) => [...body.querySelectorAll(`:scope > .${rowClass}`)];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

const fileLink = (row) => row.querySelector(':scope > a');

/** Press the `+ file` shortcut (Ctrl+L) where the focus is. */
const pressShortcut = (window, target, key) =>
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  }));

/**
 * Two top-level sections, three rows in the first and one in the last, so an anchored
 * file row and the ending-section fallback are provably different places. Every row is
 * built through the app's own tools.
 */
function buildDocument(document) {
  const first = addFirstSection(document);
  sectionAction(first, 'add-comment').click();
  const [commentRow] = [...bodyOf(first).querySelectorAll(':scope > .ev-comment')];
  // The code row comes from the comment's own toolbox, which adds after the row it was opened
  // on. A section toolbox's `+ code` starts the body it is made in
  // (.scratch/section-palette-head-adds/03, 04), and this shape wants a row on each side of
  // the code row.
  sectionAction(commentRow, 'add-code').click();
  const [codeRow] = [...bodyOf(first).querySelectorAll(':scope > .ev-code')];
  // The second comment comes from the code row's own toolbox, which adds after the row it
  // was opened on. A section toolbox's `+ comment` starts the body it is made in
  // (.scratch/section-palette-head-adds/03), and this shape wants a comment on each side of
  // the code row.
  sectionAction(codeRow, 'add-comment').click();
  endAddAction(document, 'add-section-top');
  const second = [...document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  return { first, second };
}

/**
 * Keep the source picker open until the test releases it, which is how a check gets an
 * author doing something to the document *while the dialog is up*. Everything up to the
 * picker — folder handle, permission check — has already run, and everything after it
 * (the asset write, then the insert) only runs on release.
 */
function holdSourcePicker(window, env) {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  window.showOpenFilePicker = (options) => {
    env.sourcePickerCalls.push(options);
    return pending.then(() => {
      const file = env.sourceFile;
      return file ? [{ kind: 'file', name: file.name, getFile: () => Promise.resolve(file) }] : [];
    });
  };
  return () => release();
}

// ---------------------------------------------------------------------------
// A focused row anchors the file add — the slowest add obeys the fastest rule.
// ---------------------------------------------------------------------------

test('a focused comment row anchors the add toolbox + file immediately after it', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-comment')[0];
  const following = anchored.nextElementSibling;
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-code', 'ev-comment'], 'section 1 holds three rows');

  fieldOf(anchored, '.ev-comment-text').focus();
  fs.env.sourceFile = new window.File(['receipt bytes'], 'order receipt.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-file', 'ev-code', 'ev-comment'],
    'the file row sits directly below the row the author had focused');
  assert.equal(anchored.nextElementSibling.nextElementSibling, following,
    'the row that followed the focused one still follows');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
  assert.equal(fileLink(anchored.nextElementSibling).textContent, 'order receipt.json');
  assert.equal(latestOperationResult(document).message, 'File attached: order receipt.json');
  assert.equal(latestOperationResult(document).outcome, 'success');
});

test('a focused code row anchors + file after the row, and the run keeps its place', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-code')[0];

  fieldOf(anchored, '.ev-code-text').focus();
  fs.env.sourceFile = new window.File(['one'], 'first.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));
  fs.env.sourceFile = new window.File(['two'], 'second.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelectorAll('.ev-file').length === 2);

  // A file row carries no editable field, so the anchor is still the focused code row
  // and the run grows upward from it, immediately below the row the author is in.
  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-file', 'ev-file', 'ev-comment'],
    'both file rows landed below the focused code row, newest closest to it',
  );
  assert.equal(fileLink(rowsIn(firstBody, 'ev-file')[0]).textContent, 'second.json');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the document end gained nothing');
});

test('an anchored file add carries the authored link, the row chrome and the save target', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);

  fieldOf(rowsIn(firstBody, 'ev-comment')[0], '.ev-comment-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'field notes.txt');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.equal(fs.env.pickerCalls.length, 1, 'the evidence folder was picked once');
  assert.equal(fs.env.pickerCalls[0].mode, 'readwrite');
  assert.equal(fs.env.idbHandles.get(documentHandleKey()), fs.env.pickedDir,
    'the picked folder is still remembered as the save target');
  assert.equal(fs.env.files.size, 0, 'an anchored add does not save the HTML document');
  assert.equal(document.getElementById('mode-indicator'), null, 'the session is not in fallback mode');
  const addFile = document.querySelector('#evidence > [data-add-toolbox] > button[data-action="add-file"]');
  assert.equal(addFile.disabled, false, 'the file action stays available after an anchored add');

  const row = rowsIn(firstBody, 'ev-file')[0];
  assert.equal(fileLink(row).getAttribute('href'), 'assets/field%20notes.txt');
  assert.ok(row.querySelector(':scope > .ev-drag-handle[data-chrome]'), 'the row gained its drag handle');
  assert.ok(row.querySelector(':scope > .ev-controls'), 'the row gained its controls');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'only the insertion point changed');

  document.getElementById('save-btn').click();
  await waitFor(() => typeof fs.env.files.get('index.html') === 'string'
    && fs.env.files.get('index.html').includes('field notes.txt'));
  const saved = new JSDOM(fs.env.files.get('index.html')).window.document;
  const savedBodies = [...saved.querySelectorAll('#evidence > .ev-section')]
    .map((section) => [...section.querySelector(':scope > .ev-body').children].map((child) => child.className));
  assert.deepEqual(savedBodies, [['ev-comment', 'ev-file', 'ev-code', 'ev-comment'], ['ev-comment']],
    'the saved document carries the file row where it landed, and nothing else');
});

// ---------------------------------------------------------------------------
// A screenshot row strip anchors it too — after the whole strip, never inside it.
// ---------------------------------------------------------------------------

// The strip is reached through a screenshot's caption: the caption is an editable
// field, and the screenshot it belongs to — and through it the row strip around it —
// is what a body-level add anchors on.
test('a screenshot row strip anchors + file after the whole strip, focused from a caption', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  stubImagePipeline(window);
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  // The strip the fixture wants at the end of the body, through the shared seam: a section
  // toolbox's `+ screenshot` starts the body it is made in
  // (.scratch/section-palette-head-adds/06), so this anchors on the body's last row instead.
  await screenshotRowAfterContent(window, first, { count: 2 });
  // A row below the strip, so "after the whole strip" and "at the end of the body"
  // are provably different places. The strip's own toolbox makes it: a section toolbox's
  // `+ comment` starts the body (.scratch/section-palette-head-adds/03), and this shape
  // wants the row below the strip.
  pressScreenshotTool(window, rowsIn(firstBody, 'ev-shot-row')[0], 'add-comment');
  const before = ['ev-comment', 'ev-code', 'ev-comment', 'ev-shot-row', 'ev-comment'];
  assert.deepEqual(classList(firstBody), before, 'the strip sits between two rows');
  const strip = rowsIn(firstBody, 'ev-shot-row')[0];
  assert.equal(strip.querySelectorAll(':scope > .ev-screenshot').length, 2, 'the strip holds two pictures');

  strip.querySelector(':scope > .ev-screenshot > .ev-caption').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'capture.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-comment', 'ev-shot-row', 'ev-file', 'ev-comment'],
    'the file row went after the whole strip');
  assert.equal(strip.querySelectorAll(':scope > .ev-screenshot').length, 2, 'the strip was not joined');
  assert.ok(strip.nextElementSibling.matches('.ev-file'), 'the file row sits below the strip');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

// A screenshot from before row strips is a plain body child, and the placement table
// already reads one as an ordinary row.
test('a screenshot sitting flat in a body anchors + file after the screenshot', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(appSource().replace(
    '<main id="evidence">',
    '<main id="evidence"><section class="ev-section"><h2 class="ev-title">'
      + '<span class="ev-title-text">Flat</span></h2><div class="ev-body">'
      + '<div class="ev-comment"><span class="ev-text ev-comment-text">note</span></div>'
      + '<div class="ev-screenshot"><img class="ev-img" src="assets/a.png">'
      + '<span class="ev-text ev-caption">flat shot</span></div>'
      + '<div class="ev-comment"><span class="ev-text ev-comment-text">below</span></div>'
      + '</div></section>',
  ), { fs });
  const body = document.querySelector('#evidence .ev-body');
  assert.deepEqual(classList(body), ['ev-comment', 'ev-screenshot', 'ev-comment'],
    'the document holds a flat screenshot between two comments');

  body.querySelector(':scope > .ev-screenshot > .ev-caption').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'flat.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(body), ['ev-comment', 'ev-screenshot', 'ev-file', 'ev-comment'],
    'the file row went immediately after the flat screenshot');
});

// ---------------------------------------------------------------------------
// The destination is resolved after the write. A resolver consulted before the dialog
// opens is the bug this ticket exists to prevent, so each check below changes the
// document while the picker is genuinely still open and asserts the answer the late
// resolve gives — never the answer the click would have given.
// ---------------------------------------------------------------------------

test('the anchored file add holds its destination until the picker closes', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const releasePicker = holdSourcePicker(window, fs.env);

  fieldOf(rowsIn(firstBody, 'ev-comment')[0], '.ev-comment-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'late.json');
  endAddAction(document, 'add-file');
  await waitFor(() => fs.env.sourcePickerCalls.length === 1);
  assert.equal(fs.env.pickerCalls.length, 1, 'the folder handle was acquired before the file picker');
  assert.equal(document.querySelector('.ev-file'), null, 'nothing has been inserted yet');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-code', 'ev-comment'],
    'the anchored body is untouched while the dialog is open');

  releasePicker();
  await waitFor(() => document.querySelector('.ev-file'));
  assert.equal(fs.env.assetsFiles.get('late.json') !== undefined, true, 'the asset was written');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-file', 'ev-code', 'ev-comment'],
    'the row landed after the anchored row once the write had finished');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a file row whose anchor is deleted while the picker is open lands at the document end', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const endingBody = bodyOf(second);
  const releasePicker = holdSourcePicker(window, fs.env);

  fieldOf(rowsIn(firstBody, 'ev-comment')[0], '.ev-comment-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'orphan.json');
  endAddAction(document, 'add-file');
  await waitFor(() => fs.env.sourcePickerCalls.length === 1);

  // The author deletes the row they had focused, with the dialog still up.
  const anchored = rowsIn(firstBody, 'ev-comment')[0];
  sectionAction(anchored, 'delete').click();
  assert.ok(!anchored.isConnected, 'the anchored row really left the document');
  assert.deepEqual(classList(firstBody), ['ev-code', 'ev-comment'], 'and the body shrank as it did');

  releasePicker();
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(firstBody), ['ev-code', 'ev-comment'],
    'the file row did not land where the deleted anchor was');
  assert.deepEqual(classList(endingBody), ['ev-comment', 'ev-file'],
    'it took the document-end fallback instead of vanishing');
  assert.equal(latestOperationResult(document).message, 'File attached: orphan.json');
  assert.equal(latestOperationResult(document).outcome, 'success');
});

test('an anchor deleted with its whole section while the picker is open lands at the document end', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const releasePicker = holdSourcePicker(window, fs.env);

  fieldOf(rowsIn(firstBody, 'ev-code')[0], '.ev-code-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'section.json');
  endAddAction(document, 'add-file');
  await waitFor(() => fs.env.sourcePickerCalls.length === 1);

  window.confirm = () => true; // deleting a section asks first, exactly as today
  sectionAction(first, 'delete').click();
  assert.ok(!first.isConnected, 'the section that owned the anchor is gone');

  releasePicker();
  await waitFor(() => document.querySelector('.ev-file'));

  const remaining = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(remaining.length, 1, 'one top-level section is left');
  assert.deepEqual(classList(bodyOf(remaining[0])), ['ev-comment', 'ev-file'],
    'the file row appended to the section that ends the document');
  assert.equal(document.querySelectorAll('.ev-file').length, 1, 'exactly one file row exists');
});

test('a file row added after every section went away mid-pick still lands in the document', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const releasePicker = holdSourcePicker(window, fs.env);

  fieldOf(rowsIn(firstBody, 'ev-comment')[0], '.ev-comment-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'last.json');
  endAddAction(document, 'add-file');
  await waitFor(() => fs.env.sourcePickerCalls.length === 1);

  window.confirm = () => true; // section deletes ask first, exactly as today
  sectionAction(second, 'delete').click();
  sectionAction(first, 'delete').click();
  assert.equal(document.querySelector('#evidence > .ev-section'), null, 'no section is left');

  releasePicker();
  await waitFor(() => document.querySelector('.ev-file'));

  const sections = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(sections.length, 1, 'the add created the top-level section it needs, as an empty document does');
  assert.deepEqual(classList(bodyOf(sections[0])), ['ev-file'], 'and the file row went into it');
  assert.equal(sections[0].nextElementSibling, document.querySelector('#evidence > [data-add-toolbox]'),
    'the section sits before the add toolbox');
});

// ---------------------------------------------------------------------------
// Nothing focused: today's ending-section fallback, pinned on its own.
// ---------------------------------------------------------------------------

test('with nothing focused, + file still appends to the deepest trailing subsection', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const endingBody = bodyOf(second);

  // A subsection now ends the document, so the fallback has a deeper body to walk into
  // than the last top-level section's.
  const trailingSub = subsectionAfterContent(second);
  assert.ok(trailingSub, 'the fixture ends in a subsection');

  // The built document holds focus in the last row the last section grew, so focusing
  // the title is what reaches "nothing anchored at all".
  document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text').focus();
  fs.env.sourceFile = new window.File(['bytes'], 'appended.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(bodyOf(trailingSub)), ['ev-file'],
    '+ file with nothing focused reached the subsection that ends the document');
  assert.deepEqual(classList(endingBody), ['ev-comment', 'ev-section'],
    '+ file did not stop at the last top-level section');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-code', 'ev-comment'],
    '+ file grew nothing away from the document end');
});

test('the + file shortcut lands the row exactly where its button lands', async () => {
  const clicked = { fs: createFileSystemEnv() };
  const pressed = { fs: createFileSystemEnv() };
  clicked.app = loadApp(undefined, { fs: clicked.fs });
  pressed.app = loadApp(undefined, { fs: pressed.fs });
  const clickedRows = buildDocument(clicked.app.document);
  const pressedRows = buildDocument(pressed.app.document);

  const clickedAnchor = fieldOf(rowsIn(bodyOf(clickedRows.first), 'ev-comment')[0], '.ev-comment-text');
  const pressedAnchor = fieldOf(rowsIn(bodyOf(pressedRows.first), 'ev-comment')[0], '.ev-comment-text');
  clickedAnchor.focus();
  pressedAnchor.focus();

  clicked.fs.env.sourceFile = new clicked.app.window.File(['same'], 'button.json');
  endAddAction(clicked.app.document, 'add-file');
  await waitFor(() => clicked.app.document.querySelector('.ev-file'));

  pressed.fs.env.sourceFile = new pressed.app.window.File(['same'], 'shortcut.json');
  pressShortcut(pressed.app.window, pressed.app.document.activeElement, 'l');
  await waitFor(() => pressed.app.document.querySelector('.ev-file'));

  assert.deepEqual(classList(bodyOf(pressedRows.first)), classList(bodyOf(clickedRows.first)),
    '+ file by Ctrl+L grew the same shape as + file by button');
  assert.deepEqual(classList(bodyOf(pressedRows.second)), classList(bodyOf(clickedRows.second)),
    '+ file by Ctrl+L left the same shape at the document end');
});

// ---------------------------------------------------------------------------
// Only the insertion point changes: the focus and caret handling the attachment suite
// already pins stays exactly where it was, because a file row has no editable field to
// land a caret in.
// ---------------------------------------------------------------------------

test('an anchored file add leaves the author exactly where they were typing', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first } = buildDocument(document);
  const firstBody = bodyOf(first);
  const field = fieldOf(rowsIn(firstBody, 'ev-comment')[0], '.ev-comment-text');

  field.focus();
  fs.env.sourceFile = new window.File(['bytes'], 'quiet.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.equal(document.activeElement, field, 'the caret stays in the field the author was in');
  assert.ok(document.activeElement.closest('.ev-comment'), '…inside the anchored row, not the new one');
});

// ---------------------------------------------------------------------------
// The two cases 04's widened anchored set reaches but no other suite pins.
// ---------------------------------------------------------------------------

test('a focused section title puts the toolbox + file first in that section body', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-code', 'ev-comment'],
    'section 1 holds three rows');

  first.querySelector(':scope > .ev-title > .ev-title-text').focus();
  fs.env.sourceFile = new window.File(['receipt bytes'], 'section receipt.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  assert.deepEqual(classList(firstBody), ['ev-file', 'ev-comment', 'ev-code', 'ev-comment'],
    'the file row starts the section whose title was focused — 07 gave every content add, '
    + 'the slow one included, the same section answer');
  assert.equal(fileLink(firstBody.querySelector(':scope > .ev-file')).textContent,
    'section receipt.json', 'and the row that landed there carries the chosen filename');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'],
    'the ending section gained nothing: the fallback is what a section anchor replaces');
});

test('the toolbox + file opens a section when the document has none left', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  buildDocument(document);
  // An author who deleted every section: the empty-document path the add toolbox keeps,
  // now reached through the same resolver the file add asks at insert time.
  [...document.querySelectorAll('#evidence > .ev-section')].forEach((s) => s.remove());
  assert.equal(document.querySelector('#evidence > .ev-section'), null, 'no section left');

  fs.env.sourceFile = new window.File(['last bytes'], 'last one.json');
  endAddAction(document, 'add-file');
  await waitFor(() => document.querySelector('.ev-file'));

  const sections = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(sections.length, 1, 'the add opened exactly one section to hold the row');
  assert.deepEqual(classList(bodyOf(sections[0])), ['ev-file'], 'the row landed in that section');
  assert.equal(fileLink(bodyOf(sections[0]).querySelector(':scope > .ev-file')).textContent,
    'last one.json', 'and it carries the chosen filename');
});
