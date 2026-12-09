import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  addFirstSection,
  appSource,
  createFileSystemEnv,
  dispatchContextMenu,
  downloadText,
  loadApp,
  pasteImage,
  sectionAction,
  stubImagePipeline,
  waitFor,
} from './helpers.js';

const ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];
const ROW_ACTIONS = [
  ...ADDS,
  'row-valign-top', 'row-valign-middle', 'row-valign-bottom',
  'row-halign-left', 'row-halign-center', 'row-halign-right',
];
const paletteOf = (document) => document.querySelector('#evidence > .ev-section-palette');
const bodyOf = (section) => section.querySelector(':scope > .ev-body');
const tagsOf = (body) => [...body.children].map((row) => '.' + row.className.split(' ')[0]);

// .scratch/section-add-family/01, judged against the fixture rule: makeShotRow keeps building
// its picture with `addFirstSection`, a section toolbox `+ screenshot` and a paste, because no
// check reads where that strip landed — the body is empty when it is made, so the strip is its
// only child, and an authored markup could not carry the blob-backed shot the paste pipeline
// paints. What is authored instead: for the stay-within-the-section check, the second
// top-level section and its one comment, which the standalone `+ section` button and that
// section's `+ comment` used to click into existence. Every row (and image) toolbox add click
// stays — each check's measured placement.
const COMMENT_ROW = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';

const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

const bootOver = (main) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
};

function openPalette(window, target) {
  dispatchContextMenu(window, target);
  return paletteOf(window.document);
}

async function makeShotRow({ fs, main } = {}) {
  // `main` boots the app over authored sections instead of a bare document; the shot row is
  // still made here, because a check that wants one wants the app's own pasted shot.
  const app = loadApp(main ? bootOver(main) : undefined, fs ? { fs } : {});
  stubImagePipeline(app.window);
  // A bare boot has no section, so the shot lands in the one addFirstSection builds; a booted
  // `main` already has its sections and the shot lands in the first of those.
  const section = main
    ? app.document.querySelector('#evidence > .ev-section')
    : addFirstSection(app.document);
  sectionAction(section, 'add-screenshot').click();
  pasteImage(app.window, section.querySelector('.ev-screenshot-pending'));
  await waitFor(() => section.querySelector('.ev-shot-row .ev-screenshot'));
  return { ...app, section, body: bodyOf(section), row: section.querySelector('.ev-shot-row') };
}

test('screenshot row toolbox puts all six content adds before its unchanged row controls', async () => {
  const { window, row } = await makeShotRow();
  const palette = openPalette(window, row);
  assert.deepEqual([...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action), ROW_ACTIONS);
  assert.deepEqual([...palette.querySelectorAll(':scope > button .ev-action-label')].slice(0, 6)
    .map((label) => label.textContent), ['+ comment', '+ code', '+ property', '+ screenshot', '+ file', '+ url']);
  assert.equal(row.hasAttribute('data-palette-active'), true);
});

test('non-screenshot row adds insert after the whole row as body-level content', async () => {
  const { window, document, section, body, row } = await makeShotRow({
    main: '<main id="evidence"><h1 class="ev-doc-title">' +
      '<span class="ev-text ev-doc-title-text"></span></h1>' +
      authored('') + authored('', COMMENT_ROW) + '</main>',
  });
  const nextSection = [...document.querySelectorAll('#evidence > .ev-section')][1];
  const nextTags = tagsOf(bodyOf(nextSection));

  for (const [action, selector] of [
    ['add-comment', '.ev-comment'], ['add-code', '.ev-code'],
    ['add-property', '.ev-property'], ['add-url', '.ev-url'],
  ]) {
    openPalette(window, row).querySelector(`[data-action="${action}"]`).click();
    assert.equal(row.nextElementSibling.matches(selector), true, `${action} follows the whole row`);
    assert.equal(row.nextElementSibling.parentElement, body, `${action} is a body-level element`);
  }
  assert.equal(document.activeElement, row.nextElementSibling.querySelector('.ev-url-input'), 'URL add keeps its auto-focus');
  assert.deepEqual(tagsOf(bodyOf(nextSection)), nextTags, 'adds stay within the owning section');
  assert.equal(body.querySelectorAll(':scope > .ev-shot-row').length, 1, 'adds never split the row');
});

test('row-level file add follows the row and keeps the shared attachment flow', async () => {
  const fs = createFileSystemEnv();
  const { window, body, row } = await makeShotRow({ fs });
  fs.env.sourceFile = new window.File(['evidence'], 'row-after.png', { type: 'image/png' });
  openPalette(window, row).querySelector('[data-action="add-file"]').click();
  await waitFor(() => body.querySelector('.ev-file'));
  assert.equal(row.nextElementSibling.matches('.ev-file'), true);
  assert.equal(row.nextElementSibling.querySelector('a').textContent, 'row-after.png');

  const fallback = await makeShotRow();
  assert.equal(openPalette(fallback.window, fallback.row).querySelector('[data-action="add-file"]').disabled, true);
});

test('row-level screenshot joins the triggering row even when another screenshot row follows', async () => {
  const { window, section, body, row } = await makeShotRow();
  const followingRow = window.document.createElement('div');
  followingRow.className = 'ev-shot-row';
  body.appendChild(followingRow);

  openPalette(window, row).querySelector('[data-action="add-screenshot"]').click();
  const pending = row.querySelector('.ev-screenshot-pending');
  assert.ok(pending);
  assert.equal(row.lastElementChild, pending, 'placeholder is appended to the triggering row');
  assert.equal(followingRow.querySelector('.ev-screenshot-pending'), null);
  assert.equal(body.querySelectorAll('.ev-screenshot-pending').length, 1);
});

test('image toolbox screenshot add lands after that image inside its row', async () => {
  const { window, section, row } = await makeShotRow();
  sectionAction(section, 'add-screenshot').click();
  pasteImage(window, section.querySelector('.ev-screenshot-pending'));
  await waitFor(() => row.querySelectorAll(':scope > .ev-screenshot').length === 2);
  assert.notEqual(window.document.activeElement, row.querySelector('.ev-caption'), 'pasted images do not auto-focus captions');
  const [first, second] = row.querySelectorAll(':scope > .ev-screenshot');

  const palette = openPalette(window, first.querySelector(':scope > .ev-img'));
  // .scratch/image-add-tools/05 and 06: a picture's toolbox now holds all six content adds, four of
  // which cut the row. The add that grows the row is read here, and it still lands where it always did.
  assert.deepEqual([...palette.querySelectorAll(':scope > button[data-action^="add-"]')]
    .map((button) => button.dataset.action),
    ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url']);
  assert.equal(palette.querySelector(':scope > button[data-action="add-screenshot"]').textContent.trim(), '+ screenshot');
  palette.querySelector('[data-action="add-screenshot"]').click();
  const pending = row.querySelector('.ev-screenshot-pending');
  assert.equal(first.nextElementSibling, pending);
  assert.equal(pending.nextElementSibling, second);
  assert.equal(row.querySelectorAll('.ev-screenshot-pending').length, 1);
});

test('pending screenshot is exclusive across section, row, and image toolboxes', async () => {
  const { window, section, row } = await makeShotRow();
  const image = row.querySelector('.ev-img');

  sectionAction(section, 'add-screenshot').click();
  assert.equal(section.querySelectorAll('.ev-screenshot-pending').length, 1);
  openPalette(window, row).querySelector('[data-action="add-screenshot"]').click();
  assert.equal(section.querySelectorAll('.ev-screenshot-pending').length, 1);
  assert.equal(row.querySelector('.ev-screenshot-pending'), row.lastElementChild);
  openPalette(window, image).querySelector('[data-action="add-screenshot"]').click();
  assert.equal(section.querySelectorAll('.ev-screenshot-pending').length, 1);
  assert.equal(image.closest('.ev-screenshot').nextElementSibling, row.querySelector('.ev-screenshot-pending'));
});

test('screenshot row and image toolbox chrome is stripped on save', async () => {
  const { window, document, row, downloads } = await makeShotRow();
  openPalette(window, row).querySelector('[data-action="add-comment"]').click();
  const image = row.querySelector('.ev-img');
  openPalette(window, image).querySelector('[data-action="add-screenshot"]').click();
  document.getElementById('save-btn').click();
  const savedDocument = new JSDOM(await downloadText(downloads.find((entry) => entry.name))).window.document;
  assert.equal(savedDocument.querySelector('#evidence > .ev-section-palette'), null);
  assert.equal(savedDocument.querySelector('[data-palette-active]'), null);
  assert.equal(savedDocument.querySelectorAll('#evidence [data-chrome]').length, 0);
  assert.equal(savedDocument.querySelector('.ev-shot-row .ev-screenshot-pending'), null);
  assert.equal(savedDocument.querySelector('.ev-shot-row + .ev-comment')?.matches('.ev-comment'), true,
    'the body-level comment persists after the row');
});
