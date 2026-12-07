import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, addFirstSection, sectionAction, endAddAction, assertCaretAtEnd,
  stubImagePipeline, pasteImage, waitFor, subsectionAfterContent,
} from './helpers.js';

// .scratch/focus-anchored-adds/09 (spec A2, the `+ section` column of the rule table — that tool is the
// section add family's `+ section: top` now, and this file drives it under its current name below):
// `+ section: top` from the bottom toolbox stops jumping to the very end of the document.
// Working anywhere inside top-level section 2 of five — in a row, in a nested
// subsection, on a picture inside a row strip — the author presses it and a new *top-level*
// section appears immediately after section 2, which becomes section 3, with everything
// after it renumbered. The walk out is to the anchor's nearest *top-level* ancestor: the
// new section is always a direct child of the evidence root at depth one, and never a
// sibling of the nested section the author happens to be sitting in (inserting next to a
// nested section is what a section's own toolbox already does, and stays out of scope).
// With nothing focused the add does what it does today: immediately before the toolbox,
// which sits after the last top-level section — and the toolbox keeps that position no
// matter where in the document the insert happened.
//
// Seam (the one the add-content, add-section-buttons and the anchored-add suites use):
// focus a content field, click the toolbox button, and read the evidence root's children
// as a class-name list plus every section number. Whether the focused title really scrolls
// into view mid-document belongs to test/focus-anchored-add-section.chromium.js — jsdom has
// no layout at all.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly and
// never assumes where the click left focus.

const root = (document) => document.getElementById('evidence');

/**
 * The evidence root's children, named for the part each one plays in placement: the title row,
 * the top-level sections in order, and the add toolbox. The shared section palette that
 * the right-click seam opens is chrome and never takes part in placement, so it is left
 * out of the list instead of written into every expectation.
 */
const rootList = (document) => [...root(document).children]
  .filter((el) => !el.matches('[data-section-palette]'))
  .map((el) => (el.matches('.ev-section') ? 'ev-section'
    : el.matches('.ev-doc-title') ? 'ev-doc-title'
    : el.matches('[data-add-toolbox]') ? 'ev-end-add-toolbox' : el.className));

const topSections = (document) => [...root(document).querySelectorAll(':scope > .ev-section')];

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const rowsIn = (body, rowClass) => [...body.querySelectorAll(`:scope > .${rowClass}`)];

const sectionsIn = (body) => rowsIn(body, 'ev-section');

const picturesIn = (strip) => [...strip.querySelectorAll(':scope > .ev-screenshot')];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

const numText = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;

/** Every section number, in document order: correct numbering at every depth. */
const nums = (document) => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

const titles = (document) => topSections(document).map((section) => titleOf(section).textContent);

const toolbox = (document) => root(document).querySelector(':scope > [data-add-toolbox]');

/** The document title: focusing it is how the app holds no anchor at all. */
const docTitle = (document) => document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');

/**
 * A top-level section appended at the end — the document is built the way an author
 * builds one, and every later insert in these checks is anchored, so building has to
 * hold no anchor: the document title is focused first, which is what makes the toolbox
 * `+ section` take the append-after-the-last-section fallback.
 */
function addTopSection(document, label) {
  docTitle(document).focus();
  endAddAction(document, 'add-section-top');
  const section = topSections(document).at(-1);
  titleOf(section).textContent = label;
  return section;
}

/**
 * Make the picture itself the focus target, through the app's own document-level
 * focus-in seam. No harness can do it by moving focus: a bare picture has no tabindex,
 * so a real click on one leaves focus on BODY (measured in
 * test/focus-anchored-screenshot-add.chromium.js). Spec A1 names the target, so this
 * drives the focus event and moves no focus of its own — what is under test is the
 * placement the app gives that focus.
 */
const focusPicture = (window, picture) =>
  picture.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));

/** Paste `count` screenshots into a body through the app's own paste flow. */
async function addPictures(window, section, body, count) {
  for (let i = 0; i < count; i++) {
    sectionAction(section, 'add-screenshot').click();
    pasteImage(window, body.querySelector('.ev-screenshot-pending'));
    await waitFor(() => body.querySelectorAll(':scope > .ev-shot-row > .ev-screenshot').length === i + 1);
  }
}

/**
 * Five top-level sections, so a section inserted after the second is provably in the
 * middle of the document and the toolbox is provably not near it. The second holds a
 * comment, then a nested subsection with rows and a row strip of its own — so the
 * anchors these checks use are deep inside section 2, while its own body is a place a
 * wrong answer could land and section 3's body is another. The last section ends the
 * document with a subsection, which is where today's fallback walk ends.
 */
function buildDocument(document) {
  const [one, two, three, four, five] = [1, 2, 3, 4, 5]
    .map((n) => addTopSection(document, `Section ${n}`));

  sectionAction(two, 'add-comment').click();
  const deep = subsectionAfterContent(two);
  titleOf(deep).textContent = 'Deep';
  sectionAction(deep, 'add-comment').click();
  // The code row comes from the comment's own toolbox, which adds after the row it was opened
  // on. A section toolbox's `+ code` starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this shape wants the deep body read top to
  // bottom.
  sectionAction(rowsIn(bodyOf(deep), 'ev-comment')[0], 'add-code').click();
  sectionAction(three, 'add-comment').click();
  sectionAction(five, 'add-comment').click();
  const trailing = subsectionAfterContent(five);
  sectionAction(trailing, 'add-comment').click();

  return { one, two, deep, three, four, five, trailing };
}

const BUILT_TITLES = ['Section 1', 'Section 2', 'Section 3', 'Section 4', 'Section 5'];
const BUILT_NUMS = ['1', '2', '2.1', '3', '4', '5', '5.1'];

// ---------------------------------------------------------------------------
// The anchor's nearest top-level ancestor, for every kind of focus in it.
// ---------------------------------------------------------------------------

test('a row deep inside a nested subsection puts + section after the whole top-level section', () => {
  const { document } = loadApp();
  const { two, deep, three, trailing } = buildDocument(document);
  assert.deepEqual(titles(document), BUILT_TITLES, 'the document holds five top-level sections');
  assert.deepEqual(nums(document), BUILT_NUMS, '…numbered at every depth');

  const anchored = rowsIn(bodyOf(deep), 'ev-code')[0];
  fieldOf(anchored, '.ev-code-text').focus();
  endAddAction(document, 'add-section-top');

  assert.deepEqual(rootList(document),
    ['ev-doc-title', 'ev-section', 'ev-section', 'ev-section', 'ev-section', 'ev-section', 'ev-section',
      'ev-end-add-toolbox'],
    'the root gained one top-level section between section 2 and section 3, with the toolbox still last');
  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', '', 'Section 3', 'Section 4', 'Section 5'],
    'the new section sits immediately after the section the author is inside');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '6', '6.1'],
    'everything after it renumbered, nested numbering included');
  assert.equal(topSections(document)[2].previousElementSibling, two,
    'the new section follows top-level section 2');
  assert.equal(topSections(document)[2].nextElementSibling, three,
    '…and comes before top-level section 3, the following top-level sibling');
  assert.deepEqual(classList(bodyOf(deep)), ['ev-comment', 'ev-code'],
    'the body the author is actually in gained nothing');
  assert.deepEqual(classList(bodyOf(two)), ['ev-comment', 'ev-section'],
    'nor did the body that holds the nested section');
  assert.deepEqual(classList(bodyOf(trailing)), ['ev-comment'],
    'and nothing landed down the trailing subsection the fallback walks to');
});

test('the new section is a top-level section at depth one, not a sibling of a nested one', () => {
  const { document } = loadApp();
  const { two, deep } = buildDocument(document);

  fieldOf(rowsIn(bodyOf(deep), 'ev-comment')[0], '.ev-comment-text').focus();
  endAddAction(document, 'add-section-top');
  const added = topSections(document)[2];

  assert.ok(added.matches('.ev-section'), 'what was added is a section');
  assert.equal(added.parentElement, root(document), 'it is a direct child of the evidence root');
  assert.equal(added.closest('#evidence > .ev-section > .ev-body'), null,
    'it is not inside any section body');
  assert.equal(numText(added), '3', 'it is numbered in place at the top level');
  assert.notEqual(added.parentElement, bodyOf(two),
    'it did not become a sibling of the nested section the author was in — that is what the section toolbox already does');
  assert.equal(sectionsIn(bodyOf(deep)).length, 0, 'and the subsection the author is in gained no sibling');
});

test('a focused top-level section title puts + section immediately after that section', () => {
  const { document } = loadApp();
  const { one, two, three } = buildDocument(document);

  titleOf(one).focus();
  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document),
    ['Section 1', '', 'Section 2', 'Section 3', 'Section 4', 'Section 5'],
    'the new section starts where section 2 used to start');
  assert.deepEqual(nums(document), ['1', '2', '3', '3.1', '4', '5', '6', '6.1'],
    'the focused section keeps its number and everything after it moves down one');
  assert.equal(topSections(document)[1].previousElementSibling, one, 'it follows the focused section');
  assert.equal(topSections(document)[1].nextElementSibling, two,
    '…and comes before the section that followed it, not before section 3');
  assert.deepEqual(classList(bodyOf(three)), ['ev-comment'], 'nothing went into a later body');
});

test('a focused nested section title still puts + section at the top level', () => {
  const { document } = loadApp();
  const { two, deep, three } = buildDocument(document);

  titleOf(deep).focus();
  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', '', 'Section 3', 'Section 4', 'Section 5'],
    'a focused subsection sends the add out to its top-level ancestor, not beside itself');
  assert.deepEqual(classList(bodyOf(two)), ['ev-comment', 'ev-section'],
    'the body that holds the focused subsection gained nothing — the new section is not its sibling');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '6', '6.1'],
    'the focused subsection keeps its number at its own depth');
  assert.equal(topSections(document)[2].previousElementSibling, two,
    'the new section follows the top-level section that contains the focused heading');
  assert.equal(topSections(document)[2].nextElementSibling, three,
    '…immediately before the following top-level section');
});

test('a picture inside a row strip deep in the document puts + section after its top-level section', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  const { two, deep, three } = buildDocument(document);
  await addPictures(window, deep, bodyOf(deep), 2);
  const strip = rowsIn(bodyOf(deep), 'ev-shot-row')[0];
  assert.ok(strip, 'the nested subsection holds a row strip of its own');
  const stripChildren = classList(strip);

  focusPicture(window, picturesIn(strip)[0]);
  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', '', 'Section 3', 'Section 4', 'Section 5'],
    'the new section landed after the top-level section holding that strip');
  assert.deepEqual(classList(strip), stripChildren,
    'the strip gained nothing, and no section was inserted inside it');
  assert.equal(picturesIn(strip).length, 2, 'both pictures are still in their strip');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '6', '6.1'],
    'numbering ran after the insert');
  assert.equal(topSections(document)[2].nextElementSibling, three,
    'the insert came before the following top-level section, not at the document end');
});

test('a focused caption of that strip puts + section at the top level too', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  const { two, deep, three } = buildDocument(document);
  await addPictures(window, deep, bodyOf(deep), 2);
  const strip = rowsIn(bodyOf(deep), 'ev-shot-row')[0];

  fieldOf(picturesIn(strip)[1], '.ev-caption').focus();
  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', '', 'Section 3', 'Section 4', 'Section 5'],
    'a caption anchors the whole strip, and the strip walks out to its top-level section');
  assert.deepEqual(classList(bodyOf(two)), ['ev-comment', 'ev-section'],
    'the section body around the strip gained nothing');
  assert.equal(topSections(document)[2].previousElementSibling, two,
    'the new section still follows the top-level section that holds the strip');
  assert.equal(topSections(document)[2].nextElementSibling, three,
    '…immediately before the following top-level section');
});

/**
 * Every kind of row the rule table names as an anchor, and how the author gets a focus
 * into it. A file row is in the spec's row list but has no editable field — its name is
 * a link and renaming goes through a prompt — so it is not a focus anchor at all.
 */
const ROW_ANCHORS = [
  { label: 'a comment row', pick: (body) => rowsIn(body, 'ev-comment')[0],
    focus: (row) => fieldOf(row, '.ev-comment-text').focus() },
  { label: 'a row in a nested subsection', pick: (body) => rowsIn(body, 'ev-code')[0],
    focus: (row) => fieldOf(row, '.ev-code-text').focus() },
  { label: 'a property row from its key', pick: (body) => rowsIn(body, 'ev-property')[0],
    focus: (row) => fieldOf(row, '.ev-prop-key').focus() },
  { label: 'a property row from its value', pick: (body) => rowsIn(body, 'ev-property')[0],
    focus: (row) => fieldOf(row, '.ev-prop-value').focus() },
  // A URL row is editable only while it is open in edit mode, and the anchor it names
  // is the row, not the temporary input inside it.
  { label: 'a URL row open for editing', pick: (body) => rowsIn(body, 'ev-url')[0],
    focus: (row) => {
      sectionAction(row, 'edit').click();
      assert.ok(fieldOf(row, '.ev-url-editor > .ev-url-input'), 'the URL row opened in edit mode');
    } },
];

for (const { label, pick, focus } of ROW_ANCHORS) {
  test(`+ section lands after the top-level section holding ${label}`, () => {
    const { document } = loadApp();
    const two = addTopSection(document, 'Section 1');
    addTopSection(document, 'Section 2');
    addTopSection(document, 'Section 3');
    sectionAction(two, 'add-comment').click();
    // Each row after the first comes from the toolbox of the row that should sit above it,
    // which adds after the row it was opened on. A section toolbox's `+ code`, `+ property`
    // and `+ url` now start the body they are made in
    // (.scratch/section-palette-head-adds/04), and this shape reads top to bottom.
    const builtBody = bodyOf(two);
    sectionAction(rowsIn(builtBody, 'ev-comment')[0], 'add-code').click();
    sectionAction(rowsIn(builtBody, 'ev-code')[0], 'add-property').click();
    sectionAction(rowsIn(builtBody, 'ev-property')[0], 'add-url').click();
    // This body ends in a URL row, whose only field is the input its edit mode opens — so the
    // subsection anchors there explicitly rather than through `subsectionAfterContent`, which
    // needs a field a row shows all the time. The child section still trails the body's rows.
    sectionAction(rowsIn(builtBody, 'ev-url')[0], 'edit').click();
    endAddAction(document, 'add-section-sub');
    const deep = sectionsIn(bodyOf(two))[0];
    sectionAction(deep, 'add-code').click();

    const anchorBody = label === 'a row in a nested subsection' ? bodyOf(deep) : bodyOf(two);
    const anchored = pick(anchorBody);
    focus(anchored);
    assert.ok(document.activeElement.closest('.ev-section'), 'the anchor field holds the focus');

    endAddAction(document, 'add-section-top');

    assert.deepEqual(titles(document), ['Section 1', '', 'Section 2', 'Section 3'],
      `the section landed after the top-level section holding ${label}, not at the document end`);
    assert.deepEqual(nums(document), ['1', '1.1', '2', '3', '4'],
      'the new section is numbered in place and the sections after it moved down');
    assert.deepEqual(classList(bodyOf(two)), ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-section'],
      'the anchored body itself gained nothing — a top-level add never grows a body');
  });
}

// ---------------------------------------------------------------------------
// What the new section looks like, and where the focus lands.
// ---------------------------------------------------------------------------

test('an anchored top-level section gets its title focused with the caret at the end', () => {
  const { document } = loadApp();
  const { deep } = buildDocument(document);

  fieldOf(rowsIn(bodyOf(deep), 'ev-comment')[0], '.ev-comment-text').focus();
  endAddAction(document, 'add-section-top');
  const added = topSections(document)[2];

  assert.equal(document.activeElement, titleOf(added), 'the title field of the new section holds focus');
  assertCaretAtEnd(titleOf(added));
  assert.equal(titleOf(added).textContent, '', 'its title is empty, as any new section is');
});

test('a run of + section presses grows downward from the focus', () => {
  const { document } = loadApp();
  const { deep } = buildDocument(document);

  fieldOf(rowsIn(bodyOf(deep), 'ev-code')[0], '.ev-code-text').focus();
  endAddAction(document, 'add-section-top');
  titleOf(topSections(document)[2]).textContent = 'Inserted';
  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', 'Inserted', '', 'Section 3', 'Section 4', 'Section 5'],
    'the second press landed after the section the first one made, because its title holds the focus');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '6', '7', '7.1'],
    'and everything after both of them renumbered again');
});

test('property alignment runs after the insert and the group keeps its column', () => {
  const { window, document } = loadApp();
  window.__evidence.measureKeyWidth = (key) => (key.textContent || '').length * 10;
  Object.defineProperty(window.Element.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return this.classList && this.classList.contains('ev-body') ? 500 : 0;
    },
  });

  const one = addTopSection(document, 'Section 1');
  const oneBody = bodyOf(one);
  sectionAction(one, 'add-property').click();
  fieldOf(rowsIn(oneBody, 'ev-property')[0], '.ev-prop-key').textContent = 'a-key';
  sectionAction(one, 'add-property').click();
  fieldOf(rowsIn(oneBody, 'ev-property')[1], '.ev-prop-key').textContent = 'a-longer-key';
  const stamps = () => rowsIn(oneBody, 'ev-property').map((row) => row.getAttribute('data-key-w'));
  assert.deepEqual(stamps(), ['50', '50'],
    'the group was last stamped when the second key was still empty, so both rows sit at 50');

  fieldOf(rowsIn(oneBody, 'ev-property')[0], '.ev-prop-key').focus();
  endAddAction(document, 'add-section-top');

  assert.deepEqual(rootList(document),
    ['ev-doc-title', 'ev-section', 'ev-section', 'ev-end-add-toolbox'],
    'the new section went in after the section holding those rows');
  assert.deepEqual(stamps(), ['120', '120'],
    'alignProps ran after the insert and the group is aligned over its longer key');
});

test('the add toolbox stays after the last top-level section whatever the anchor', () => {
  const { document } = loadApp();
  const { five, trailing } = buildDocument(document);
  const lastBefore = topSections(document).at(-1);
  assert.equal(toolbox(document).previousElementSibling, lastBefore,
    'the toolbox starts after the last top-level section');

  fieldOf(rowsIn(bodyOf(trailing), 'ev-comment')[0], '.ev-comment-text').focus();
  endAddAction(document, 'add-section-top');

  const tops = topSections(document);
  assert.equal(tops.length, 6, 'a sixth top-level section exists');
  assert.equal(tops[4], five, 'the section holding the focused anchor is still fifth');
  assert.equal(five.nextElementSibling, tops[5],
    'the new section went immediately after it');
  assert.deepEqual(titles(document),
    ['Section 1', 'Section 2', 'Section 3', 'Section 4', 'Section 5', ''],
    'section 5 was the last one, so the new section is the new last one');
  assert.equal(toolbox(document).parentElement, root(document),
    'the toolbox is still a child of the evidence root');
  assert.equal(toolbox(document).previousElementSibling, tops.at(-1),
    'and still sits after the last top-level section, wherever the insert happened');
  assert.equal(document.querySelectorAll('.ev-add-section-btn').length, 1,
    'chrome refreshed: still exactly one + section button, in the toolbox');
});

// ---------------------------------------------------------------------------
// Nothing focused: today's fallback, unchanged.
// ---------------------------------------------------------------------------

test('with nothing focused, + section still goes immediately before the toolbox', () => {
  const { document } = loadApp();
  const { two, trailing } = buildDocument(document);

  docTitle(document).focus();
  assert.equal(document.activeElement, docTitle(document), 'the document title holds the focus');
  endAddAction(document, 'add-section-top');

  assert.deepEqual(rootList(document),
    ['ev-doc-title', 'ev-section', 'ev-section', 'ev-section', 'ev-section', 'ev-section', 'ev-section',
      'ev-end-add-toolbox'],
    'the new section went last, with the toolbox after it');
  assert.deepEqual(titles(document), [...BUILT_TITLES, ''],
    'the new section is the last top-level section');
  assert.equal(root(document).querySelector(':scope > .ev-section:last-of-type').nextElementSibling,
    toolbox(document), 'immediately before the toolbox');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '5.1', '6'],
    'numbered last, exactly as today');
  assert.deepEqual(classList(bodyOf(trailing)), ['ev-comment'],
    'nothing went down the trailing subsection — the fallback for + section never did');
  assert.deepEqual(classList(bodyOf(two)), ['ev-comment', 'ev-section'],
    'and nothing grew near the earlier sections');
});

test('an anchor that left the document falls back to immediately before the toolbox', () => {
  const { window, document } = loadApp();
  window.confirm = () => true;
  const { deep } = buildDocument(document);
  const anchored = rowsIn(bodyOf(deep), 'ev-comment')[0];

  fieldOf(anchored, '.ev-comment-text').focus();
  sectionAction(anchored, 'delete').click();

  endAddAction(document, 'add-section-top');

  assert.deepEqual(titles(document), [...BUILT_TITLES, ''],
    'the add took the fallback instead of inserting after the section that held the deleted row');
  assert.deepEqual(nums(document), ['1', '2', '2.1', '3', '4', '5', '5.1', '6'],
    'the numbering stayed correct after the delete and the fallback insert');
  assert.equal(toolbox(document).previousElementSibling, topSections(document).at(-1),
    'the toolbox still follows the last top-level section');
});

test('an empty document gets its first section before the toolbox, as today', () => {
  const { document } = loadApp();
  assert.equal(topSections(document).length, 0, 'bare boot: no sections');

  endAddAction(document, 'add-section-top');

  const [first] = topSections(document);
  assert.ok(first, 'the first top-level section exists');
  assert.equal(first.nextElementSibling, toolbox(document), 'the toolbox follows it');
  assert.equal(document.activeElement, titleOf(first), 'its title field holds focus');
  assert.deepEqual(nums(document), ['1'], 'and the numbering starts from scratch');
});
