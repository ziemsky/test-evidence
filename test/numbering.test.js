import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { sectionAction, loadApp, appSource, downloadText } from './helpers.js';

// 0016: section auto-numbering (SPEC §7).
// Seams: the UI buttons + the live DOM, and the saved file text.
// Expected values are the SPEC's worked example: 1, 1.1, 1.2, 1.2.1.

const nums = (document) =>
  [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

// 0029: the single standalone + section button (SPEC §11). 0040: bare
// boot — it sits below the title row until the first section exists.
const clickAddSection = (document) =>
  document.querySelector('button[data-action="add-section-top"]').click();

test('position numbering matches the SPEC example: 1, 1.1, 1.2, 1.2.1, 2, built through the UI', () => {
  // Deliberately built by clicking: what this check measures is the numbering after each of the
  // section-add tools runs, so the tree is the sequence of adds and there is no fixture to move
  // to markup. (.scratch/section-add-family/01 left it for that reason.)
  const { document } = loadApp();
  assert.deepEqual(nums(document), [], 'bare boot: no sections, no numbers');

  clickAddSection(document);
  assert.deepEqual(nums(document), ['1'], 'the first section is 1');

  const s1 = document.querySelector('#evidence > .ev-section');
  sectionAction(s1, 'add-section-sub').click();
  assert.deepEqual(nums(document), ['1', '1.1'], 'first subsection is 1.1');
  sectionAction(s1, 'add-section-sub').click();
  assert.deepEqual(nums(document), ['1', '1.1', '1.2'], 'second subsection is 1.2');

  const s12 = s1.querySelectorAll(':scope > .ev-body > .ev-section')[1];
  sectionAction(s12, 'add-section-sub').click();
  assert.deepEqual(
    nums(document),
    ['1', '1.1', '1.2', '1.2.1'],
    'grandchild is parent prefix + index; whole tree in document order',
  );

  clickAddSection(document);
  assert.deepEqual(
    nums(document),
    ['1', '1.1', '1.2', '1.2.1', '2'],
    '+ section appends a new root number',
  );
});

test('renumber() runs after every add, for any item type', () => {
  const { document } = loadApp();
  clickAddSection(document); // + section (the first — 0040 bare boot)
  const s1 = document.querySelector('#evidence > .ev-section');
  assert.deepEqual(nums(document), ['1']);

  clickAddSection(document); // + section
  assert.deepEqual(nums(document), ['1', '2']);
  sectionAction(s1, 'add-section-sub').click(); // + subsection
  assert.deepEqual(nums(document), ['1', '1.1', '2']);
  sectionAction(s1, 'add-comment').click(); // + comment
  assert.deepEqual(nums(document), ['1', '1.1', '2'], 'comment add leaves the numbering consistent');
  sectionAction(s1, 'add-property').click(); // + property
  assert.deepEqual(nums(document), ['1', '1.1', '2'], 'property add leaves the numbering consistent');
});

// .scratch/section-add-family/01: the seam for a starting document — replace the boot <main> of
// the app source with the markup the check boots over. Authored sections are numbered by the app
// exactly as sections made by the section-add tools are.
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

test('the number is chrome: a title that looks like a number is untouched, in the DOM and in the saved file', async () => {
  // .scratch/section-add-family/01: the nested section whose number sits past the title here is
  // part of the document this check boots over, not grown by the section toolbox's
  // `+ subsection` — a tool the section-add family moves (.scratch/section-add-family/03).
  const { document, downloads } = loadApp(bootOver(
    `<main id="evidence"><h1 class="ev-doc-title">` +
    '<span class="ev-text ev-doc-title-text"></span></h1>' +
    authored('1.2 Login', authored('')) + '</main>',
  ));
  const s1 = document.querySelector('#evidence > .ev-section');
  assert.ok(s1.querySelector(':scope > .ev-body > .ev-section'), 'the boot document nests a section');

  assert.equal(nums(document)[0], '1', 'computed number stays position-based, not title-derived');
  assert.equal(s1.querySelector('.ev-title-text').textContent, '1.2 Login', 'title data is exactly the user text');

  document.getElementById('save-btn').click();
  const text = await downloadText(downloads.find((d) => d.name));
  const saved = new JSDOM(text).window.document;
  assert.equal(saved.querySelectorAll('.ev-num').length, 0, 'no numbering spans in the saved file');
  assert.equal(
    saved.querySelector('.ev-title-text').textContent,
    '1.2 Login',
    'saved title carries no numbering prefix',
  );
});
