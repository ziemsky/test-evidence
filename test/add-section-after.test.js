import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { sectionAction, loadApp, downloadText, appSource, addFirstSection, assertCaretAtEnd } from './helpers.js';

// 0028/0086: the shared section palette carries the sibling verb — named "+ section after" then, and
// `+ section: sib` since .scratch/section-add-family/02 (SPEC §3, §11 — the tool inserts a sibling at the
// same depth, immediately after the section its toolbox was opened on).
// Seams: the UI buttons + the live DOM, and the saved file text (the same
// pattern as the seams comments in test/add-section-buttons.test.js and
// test/delete.test.js).

const allSections = (document) => [...document.querySelectorAll('#evidence .ev-section')];
const topSections = (document) => [...document.querySelectorAll('#evidence > .ev-section')];
// This suite measures the section toolbox's `+ section: sib` — the button the shared palette carries for
// the section it was opened on. The add toolbox at the foot of the document carries the same verb now
// (.scratch/section-add-family/04), and it is not this suite's button: every read below names the
// palette these checks are about, so a second surface cannot be mistaken for a duplicated one.
const afterButtons = (document) =>
  [...document.querySelectorAll('#evidence > .ev-section-palette button[data-action="add-section-sib"]')];
const nums = (document) => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

function assertCaretInsideEmptyTextNode(document, field) {
  const selection = document.defaultView.getSelection();
  assert.equal(selection.anchorNode.nodeType, 3, 'the caret is inside a text insertion point');
  assert.equal(selection.anchorNode.parentNode, field, 'the insertion point belongs to the focused title');
  assert.equal(selection.anchorNode.textContent, '', 'the insertion point is empty');
  assert.equal(selection.anchorOffset, 0, 'the caret is at the start of the empty insertion point');
}

/** Click the `+ section: sib` of the toolbox summoned on the given section. */
const clickAfter = (section) =>
  sectionAction(section, 'add-section-sib').click();

// .scratch/section-add-family/01: the starting trees this suite used to grow by clicking a
// section toolbox's `+ subsection` are asked for as authored markup instead. `+ subsection` is
// one of the three section-add tools the family moves (.scratch/section-add-family/03), so the
// body order, the sibling slots and the depth these checks read must never be an accident of
// where that tool happened to land. The markup below is the very tree the clicks made — same
// sections, same body order, same depths, same untitled titles — and the app stamps numbering
// and chrome on it exactly as it does on a UI-grown tree. The `+ section: sib` clicks stay:
// that verb is the behaviour this suite measures.
const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

/** 1 / 1.1 / 1.1.1, all untitled, authored — the tree the locked-order and depth-3 checks start from. */
const DEEP_MAIN = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('', authored('', authored(''))) + '</main>';

/** 1 / 1.1 / 1.2 titled "Login", authored — the tree the nested-sibling check starts from. */
const SIBLING_MAIN = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('', authored('') + authored('Login')) + '</main>';

const bootOver = (main) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
};

/**
 * Read the authored 1 / 1.1 / 1.1.1 out of the booted document by identity: one top-level
 * section, its subsection, and that subsection's own child. Exactly the three sections the
 * two `+ subsection` clicks used to build, at depths 0, 1 and 2.
 */
function readDeep(document) {
  const s1 = document.querySelector('#evidence > .ev-section');
  const s11 = s1.querySelector(':scope > .ev-body > .ev-section');
  const s111 = s11.querySelector(':scope > .ev-body > .ev-section');
  assert.ok(s1 && s11 && s111, 'the authored tree is the 1 / 1.1 / 1.1.1 it claims');
  assert.equal(allSections(document).length, 3, 'and it holds nothing else: three sections, one per depth');
  return { s1, s11, s111 };
}

/**
 * Read the authored 1 / 1.1 / 1.2 out of the booted document by identity, where the second
 * subsection is the one titled "Login" — the same section the check used to title by hand
 * after building the tree with `+ subsection`.
 */
function readSiblings(document) {
  const s1 = document.querySelector('#evidence > .ev-section');
  const [s11, s12] = s1.querySelectorAll(':scope > .ev-body > .ev-section');
  assert.equal(s11.querySelector(':scope > .ev-title > .ev-title-text').textContent, '',
    'the authored 1.1 is untitled');
  assert.equal(s12.querySelector(':scope > .ev-title > .ev-title-text').textContent, 'Login',
    'the authored tree is the one the check measures: 1 / 1.1 / 1.2 Login');
  return { s1, s11, s12 };
}

test('every section control row carries + section: sib in its family group, the group at the head of the toolbox — top-level and nested, any depth', () => {
  const { document } = loadApp(bootOver(DEEP_MAIN));
  const { s1, s11, s111 } = readDeep(document); // a top-level, a nested and a depth-3 section

  // .scratch/section-add-family/03 rewrote the locked list, and the group's place in it moved once
  // after the feature shipped: the section add family leads as one group (`top`, `sub`, `sib`), then
  // the six content adds, then the clipboard and delete tools. The three verbs' placement rules are
  // unchanged; their names, labels and slots are not.
  const lockedOrder = [
    'add-section-top', 'add-section-sub', 'add-section-sib',
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
    'copy', 'copy-element', 'paste-after', 'paste-here', 'delete',
  ];
  for (const section of [s1, s11, s111]) {
    const actions = [...document.querySelector('#evidence > .ev-section-palette').querySelectorAll(':scope > button')]
      .map((b) => b.dataset.action);
    assert.deepEqual(actions, lockedOrder, 'control row actions in the locked §3 order');
    const after = sectionAction(section, 'add-section-sib');
    assert.equal(after.textContent, '+ section: sib', 'locked label');
  }
});

test('the button is chrome and inherits the existing section-palette hover treatment — no button-specific CSS', () => {
  const { document } = loadApp();
  addFirstSection(document);
  const after = afterButtons(document)[0];
  assert.ok(after, 'a + section: sib button exists');
  const controls = after.parentElement;
  assert.equal(controls.className, 'ev-controls ev-section-palette', 'the button lives in the shared palette');
  assert.ok(controls.hasAttribute('data-chrome'), 'the control span is chrome');
  assert.equal(controls.parentElement.id, 'evidence', 'the shared palette is outside section content');

  // The palette treatment comes from the shared rail rule and no rule may key
  // on the new button itself (0028 inherits as-is).
  const css = /<style>([\s\S]*?)<\/style>/.exec(appSource())[1];
  assert.ok(!css.includes('add-section-sib'), 'no CSS rule mentions the new button');
  assert.match(css, /#evidence > \.ev-section-palette\s*\{[\s\S]*opacity:\s*0;/, 'the shared palette is hidden at rest');
  assert.match(css, /#evidence > \.ev-section-palette\[data-palette-visible\]/, 'the shared palette has an active state');
});

test('a top-level click inserts a new top-level section immediately after the clicked one, renumbers, and focuses its empty title', () => {
  const { document, window } = loadApp();
  const s1 = addFirstSection(document);
  s1.querySelector('.ev-title-text').textContent = 'Setup';
  clickAfter(s1); // 2
  topSections(document)[1].querySelector('.ev-title-text').textContent = 'Results';

  clickAfter(s1); // the new section must land between Setup and Results

  const titles = topSections(document).map((s) => s.querySelector('.ev-title-text').textContent);
  assert.deepEqual(titles, ['Setup', '', 'Results'], 'positional sibling insert at top level');
  assert.deepEqual(nums(document), ['1', '2', '3'], 'renumbered');
  const newSection = topSections(document)[1];
  assert.equal(newSection.querySelector('.ev-title-text').textContent, '', 'empty title');
  assert.equal(document.activeElement, newSection.querySelector('.ev-title-text'), 'focus on the new empty title');
  assertCaretAtEnd(newSection.querySelector('.ev-title-text'));
  assertCaretInsideEmptyTextNode(document, newSection.querySelector('.ev-title-text'));
  assert.notEqual(window.getComputedStyle(newSection.querySelector('.ev-title-text')).caretColor, 'auto',
    'the focused title uses a visible system highlight caret');
});

test('a click on a sub-section makes a new sibling immediately after it, inside the same parent, renumbered', () => {
  const { document, window } = loadApp(bootOver(SIBLING_MAIN));
  const { s1, s11, s12 } = readSiblings(document); // 1.1 untitled, 1.2 titled "Login"

  clickAfter(s11);

  const sibs = s1.querySelectorAll(':scope > .ev-body > .ev-section');
  assert.equal(sibs.length, 3, 'the new section is in the same parent body');
  assert.equal(sibs[1], s11.nextElementSibling, 'immediately after the clicked section');
  assert.equal(sibs[2], s12, 'the Login section follows the new one');
  assert.deepEqual(nums(document), ['1', '1.1', '1.2', '1.3'], 'renumbered within the parent');
  assert.equal(topSections(document).length, 1, 'no top-level section was created');
  const newTitle = sibs[1].querySelector(':scope > .ev-title > .ev-title-text');
  assert.equal(newTitle.textContent, '', 'empty title');
  assert.equal(document.activeElement, newTitle, 'focus on the new empty title');
  assertCaretInsideEmptyTextNode(document, newTitle);
  assert.notEqual(window.getComputedStyle(newTitle).caretColor, 'auto',
    'the focused sub-section title uses a visible system highlight caret');
});

test('focused section title caret is blue in bright mode and orange in dark mode', () => {
  const { document, window } = loadApp();
  const title = addFirstSection(document).querySelector('.ev-title-text');

  document.documentElement.setAttribute('data-theme', 'light');
  assert.equal(window.getComputedStyle(document.documentElement)
    .getPropertyValue('--ev-title-caret-color').trim(), '#0078d7');
  assert.equal(window.getComputedStyle(title).caretColor, 'var(--ev-title-caret-color)');

  document.documentElement.setAttribute('data-theme', 'dark');
  assert.equal(window.getComputedStyle(document.documentElement)
    .getPropertyValue('--ev-title-caret-color').trim(), '#ff9800');
});

test('an empty focused section title keeps a text caret after its last character is deleted', () => {
  const { document, window } = loadApp();
  const title = addFirstSection(document).querySelector('.ev-title-text');
  title.textContent = 'X';
  title.focus();
  title.textContent = '';
  title.dispatchEvent(new window.InputEvent('input', {
    bubbles: true,
    inputType: 'deleteContentBackward',
  }));

  assert.equal(document.activeElement, title);
  assertCaretInsideEmptyTextNode(document, title);
});

test('the insertion works at any depth — a depth-3 click makes a depth-3 sibling', () => {
  const { document } = loadApp(bootOver(DEEP_MAIN));
  const { s11, s111 } = readDeep(document); // the depth-3 section is the one being clicked

  clickAfter(s111);

  const sibs = s11.querySelectorAll(':scope > .ev-body > .ev-section');
  assert.equal(sibs.length, 2, 'depth-3 body now has two sections');
  assert.equal(sibs[1].parentElement, s11.querySelector(':scope > .ev-body'), 'the new sibling sits in the same depth-3 body');
  assert.deepEqual(nums(document), ['1', '1.1', '1.1.1', '1.1.2'], 'renumbered at depth 3');
  assert.equal(document.activeElement, sibs[1].querySelector(':scope > .ev-title > .ev-title-text'), 'focus follows the new section');
});

test('the chrome re-render after add and delete leaves the rows correct — no orphaned or missing row buttons', () => {
  const { window, document } = loadApp();
  const s1 = addFirstSection(document);
  clickAfter(s1);
  clickAfter(topSections(document)[1]);
  assert.equal(afterButtons(document).length, 1, 'the shared palette carries one + section: sib action');

  // delete the middle section through the UI: its row button must not survive
  window.confirm = () => true;
  sectionAction(topSections(document)[1], 'delete').click();

  assert.equal(afterButtons(document).length, 1, 'the shared palette remains singular after the delete');
});

test('the add toolbox stays single and below the last top-level section after a row add (0115)', () => {
  const { document } = loadApp();
  const s1 = addFirstSection(document);
  clickAfter(s1);
  const buttons = [...document.querySelectorAll('.ev-add-section-btn')];
  assert.equal(buttons.length, 1, 'exactly one + section action');
  assert.equal(
    buttons[0].parentElement,
    topSections(document).at(-1).nextElementSibling,
    'the toolbox follows the last top-level section',
  );
});

test('the saved file text holds no section-add tools — chrome is stripped, never persisted, and the new section itself persists', async () => {
  const { document, downloads } = loadApp();
  const s1 = addFirstSection(document);
  clickAfter(s1);
  document.getElementById('save-btn').click();
  const text = await downloadText(downloads.find((d) => d.name));
  const saved = new JSDOM(text).window.document;
  assert.equal(saved.querySelectorAll('[data-chrome]').length, 0, 'no data-chrome elements');
  assert.ok(!text.includes('data-action="add-section-sib"'), 'no add-section-sib action in the file text');
  assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 2, 'the inserted section IS persisted');

  const second = loadApp(text);
  assert.equal(topSections(second.document).length, 2, 'both sections adopted on reload');
  assert.equal(afterButtons(second.document).length, 1, 'the shared palette re-rendered at boot');
});
