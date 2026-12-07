import { latestOperationResult } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionAction, loadApp, downloadText, addFirstSection, appSource } from './helpers.js';

// 0017: delete & section-delete confirmation (SPEC §10).
// Seams: the UI buttons + the live DOM, and the saved file text.
// confirm() is a browser primitive jsdom does not implement, so tests stub
// window.confirm on the window (same pattern as the download stubs in helpers.js).

// .scratch/section-add-family/01: the starting tree is authored markup, not a document
// assembled by clicking a section toolbox's `+ subsection` twice. That tool is one of the
// three the section-add family moves, so a delete check must not be measuring a body order
// that a section toolbox happened to write. The markup below is the very tree the two
// clicks produced — 0040's untitled root section, an untitled 1.1, and a 1.2 titled
// "Login" — in the same order and at the same depth, and the app stamps the same numbering
// and chrome on it as on a UI-built one.
const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

/** The SPEC's example tree (1 / 1.1 / 1.2 "Login") as the document it boots from. */
const TREE_MAIN = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('', authored('') + authored('Login')) + '</main>';

/** The same tree one subsection short: 1 / 1.1, both untitled. */
const ONE_CHILD_MAIN = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('', authored('')) + '</main>';

const bootOver = (main) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
};

/**
 * Read the SPEC's example tree out of the booted document: section 1 (untitled) with
 * subsections 1.1 and 1.2, where 1.2 is titled "Login". Returns both subsections.
 */
function buildTree(document) {
  const s1 = document.querySelector('#evidence > .ev-section');
  const [s11, s12] = s1.querySelectorAll(':scope > .ev-body > .ev-section');
  assert.equal(s12.querySelector(':scope > .ev-title > .ev-title-text').textContent, 'Login',
    'the authored tree is the one the check measures: 1 / 1.1 / 1.2 Login');
  return { s1, s11, s12 };
}

const sectionDeleteButton = (section) =>
  sectionAction(section, 'delete');

test('deleting a titled section asks confirm() with the locked wording, then removes the subtree', () => {
  const { window, document } = loadApp(bootOver(TREE_MAIN));
  const calls = [];
  window.confirm = (msg) => { calls.push(msg); return true; };
  const { s12 } = buildTree(document);

  sectionDeleteButton(s12).click();

  assert.deepEqual(calls, ['Delete section "1.2 Login" and all of its contents?'], 'locked wording: number + title');
  assert.equal(s12.isConnected, false, 'the section subtree is removed from the DOM');
});

test('deleting an untitled section uses the untitled wording', () => {
  const { window, document } = loadApp(bootOver(ONE_CHILD_MAIN));
  const calls = [];
  window.confirm = (msg) => { calls.push(msg); return true; };

  const s11 = document.querySelector('#evidence > .ev-section > .ev-body > .ev-section');
  assert.equal(s11.querySelector(':scope > .ev-title > .ev-title-text').textContent, '',
    'precondition: the authored subsection is untitled');

  sectionDeleteButton(s11).click();

  assert.deepEqual(calls, ['Delete this untitled section and all of its contents?'], 'locked untitled wording');
  assert.equal(s11.isConnected, false, 'untitled section subtree removed on approval');
});

test('declining the confirmation leaves the section and its contents untouched', () => {
  const { window, document } = loadApp(bootOver(TREE_MAIN));
  window.confirm = () => false;
  const { s12 } = buildTree(document);
  sectionAction(s12, 'add-comment').click();
  const comment = s12.querySelector(':scope > .ev-body > .ev-comment');

  sectionDeleteButton(s12).click();

  assert.equal(s12.isConnected, true, 'section stays in the DOM');
  assert.equal(comment.isConnected, true, 'nested content stays');
  assert.ok(s12.querySelector(':scope > .ev-body > .ev-comment'), 'content still a child of the body');
  const nums = [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);
  assert.deepEqual(nums, ['1', '1.1', '1.2'], 'numbering unchanged on decline');
});

test('deleting a comment is immediate, no confirmation', () => {
  const { window, document } = loadApp();
  const calls = [];
  window.confirm = (msg) => { calls.push(msg); return false; };
  const s1 = addFirstSection(document);
  sectionAction(s1, 'add-comment').click();
  const comment = s1.querySelector(':scope > .ev-body > .ev-comment');

  sectionAction(comment, 'delete').click();

  assert.deepEqual(calls, [], 'no confirmation for leaf deletes');
  assert.equal(comment.isConnected, false, 'comment removed even though confirm would have declined');
});

test('deleting a property is immediate, no confirmation', () => {
  const { window, document } = loadApp();
  const calls = [];
  window.confirm = (msg) => { calls.push(msg); return false; };
  const s1 = addFirstSection(document);
  for (let i = 0; i < 3; i++) sectionAction(s1, 'add-property').click();
  const prop = s1.querySelector(':scope > .ev-body > .ev-property');

  sectionAction(prop, 'delete').click();

  assert.deepEqual(calls, [], 'no confirmation for leaf deletes');
  assert.equal(prop.isConnected, false, 'property removed');
  assert.equal(s1.querySelectorAll(':scope > .ev-body > .ev-property').length, 2, 'three added, one deleted');
});

test('renumber() runs after a section delete', () => {
  const { window, document } = loadApp(bootOver(TREE_MAIN));
  window.confirm = () => true;
  const nums = () => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);
  const { s11 } = buildTree(document);
  assert.deepEqual(nums(), ['1', '1.1', '1.2'], 'precondition');

  sectionDeleteButton(s11).click();

  assert.deepEqual(nums(), ['1', '1.1'], 'former 1.2 renumbers to 1.1');
});

test('renumber() runs after a leaf delete', () => {
  const { window, document } = loadApp();
  window.confirm = () => true;
  const s1 = addFirstSection(document);
  sectionAction(s1, 'add-property').click();
  // delete a property; numbering must stay consistent (nothing else to renumber, but it runs)
  s1.querySelector(':scope > .ev-body > .ev-property').querySelector('[data-action="delete"]').click();
  const nums = () => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);
  assert.deepEqual(nums(), ['1'], 'numbering intact after a leaf delete');
});

test('a delete reports completion without triggering a save', () => {
  const { window, document, downloads } = loadApp(bootOver(TREE_MAIN));
  window.confirm = () => true;
  const { s11, s12 } = buildTree(document);
  sectionAction(s11, 'add-property').click();

  sectionDeleteButton(s12).click();
  const prop = s11.querySelector(':scope > .ev-body > .ev-property');
  sectionAction(prop, 'delete').click();

  assert.deepEqual(downloads, [], 'neither delete caused a download');
  assert.equal(latestOperationResult(document).message, 'Delete completed');
  assert.equal(latestOperationResult(document).outcome, 'success');
});

test('an explicit save after a delete persists the removal, without the numbering', async () => {
  const first = loadApp(bootOver(TREE_MAIN));
  first.window.confirm = () => true;
  const { s11 } = buildTree(first.document);
  sectionDeleteButton(s11).click();
  first.document.getElementById('save-btn').click();
  const savedText = await downloadText(first.downloads.find((d) => d.name));

  const second = loadApp(savedText);
  const doc = second.document;
  const s1 = doc.querySelector('#evidence > .ev-section');
  const sections = s1.querySelectorAll(':scope > .ev-body > .ev-section');
  assert.equal(sections.length, 1, 'deleted subtree is gone from the saved file');
  assert.equal(sections[0].querySelector(':scope > .ev-title > .ev-title-text').textContent, 'Login', 'the surviving 1.2 is the Login section');
  assert.equal(sections[0].querySelector(':scope > .ev-title > .ev-num').textContent, '1.1', 'numbering recomputed on boot, not restored from the file');
});
