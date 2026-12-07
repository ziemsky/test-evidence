import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, loadSectionWithBody, addFirstSection, sectionAction, endAddAction, assertCaretAtEnd,
  pressScreenshotTool, screenshotRowAfterContent, stubImagePipeline,
  subsectionAfterContent,
} from './helpers.js';

// .scratch/focus-anchored-adds/08 (spec A2, the `+ subsection` column of the rule
// table — the tool the family calls `+ section: sub` today; every `+ subsection` below names that one
// verb): two cases of one action. Focused on a row in the middle of a list of
// evidence, `+ section: sub` creates a section *immediately after that row* — a child
// section can now be inserted between two rows where it belongs instead of only
// trailing the body, because rows and sections are ordinary siblings in a section body,
// which is exactly the shape drag-and-drop and a section's own `+ section: sib` already
// produce. Focused on a section title, it becomes the *first child* of that
// section's body, so a new child section heads the section's content rather than
// piling up under the last one. With nothing focused, `+ section: sub` still goes to the
// last child of the last top-level section, and on an empty document a top-level
// section is created first and the new section lands inside it.
//
// Seam (the one the add-content, add-section-buttons and the row-after-add suites use):
// focus a content field, click the toolbox button, and read a section body's children
// as a class-name list — plus the section numbers, since a mid-body insert renumbers at
// every depth. Placement, focus and the caret are read off the live DOM; nothing here
// reaches for the remembered anchor or any other bookkeeping.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly
// and never assumes where the click left focus. What a real click does to focus, and
// whether the new section really scrolls into view mid-document, belong to
// test/focus-anchored-subsection-add.chromium.js — jsdom has no layout at all.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const rowsIn = (body, rowClass) => [...body.querySelectorAll(`:scope > .${rowClass}`)];

const sectionsIn = (body) => rowsIn(body, 'ev-section');

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

const numText = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;

/** Every section number, in document order: correct numbering at every depth. */
const nums = (document) => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

/** The document title: focusing it is how the app holds no anchor at all. */
const docTitle = (document) => document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');

const picturesIn = (strip) => [...strip.querySelectorAll(':scope > .ev-screenshot')];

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

/**
 * The document every structural check runs on. The first top-level section holds a
 * comment, a code row, a subsection, and a code row *after* that subsection — so a row
 * in the middle of it has rows on both sides and a section beside it, and "immediately
 * after this row", "at the end of this body" and "at the head of this body" are three
 * provably different places. The second section ends the document with a subsection,
 * which is where the ending-section fallback would go and where a nested insert must
 * not end up.
 */
const COMMENT_ROW = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';
const CODE_ROW = '<div class="ev-code"><span class="ev-text ev-code-text"></span></div>';

// The first section's body as authored markup, through ticket 01's fixture seam: a section
// toolbox's `+ code` starts the body it is made in
// (.scratch/section-palette-head-adds/04), and this shape needs a row on *each side* of the
// child section — which is no longer a shape any toolbox click makes. The document it boots
// is the one the old clicks built: same rows, same order, same depths.
const FIRST_BODY = COMMENT_ROW + CODE_ROW
  + '<section class="ev-section"><h2 class="ev-title">'
  + '<span class="ev-text ev-title-text">Inner</span></h2>'
  + '<div class="ev-body">' + COMMENT_ROW + CODE_ROW + '</div></section>'
  + CODE_ROW;

function buildDocument() {
  const app = loadSectionWithBody(FIRST_BODY);
  const first = app.section;
  endAddAction(app.document, 'add-section-top');
  const ending = [...app.document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(ending, 'add-comment').click();
  // The document ends in a subsection, which is what the ending-section fallback walks into.
  const trailing = subsectionAfterContent(ending);
  sectionAction(trailing, 'add-comment').click();
  const inner = sectionsIn(bodyOf(first))[0];
  return { ...app, first, inner, ending, trailing };
}

const OUTER = ['ev-comment', 'ev-code', 'ev-section', 'ev-code'];
const INNER = ['ev-comment', 'ev-code'];
const ENDING = ['ev-comment', 'ev-section'];
const TRAILING = ['ev-comment'];
const BUILT_NUMS = ['1', '1.1', '2', '2.1'];

/**
 * A body holding one row of every kind the rule table names as a leaf row, away from
 * the end of the document, plus a section that ends in a subsection so the fallback is
 * a different place from any anchored answer.
 */
function buildRowDocument(document) {
  const first = addFirstSection(document);
  sectionAction(first, 'add-comment').click();
  // Each row after the first comes from the toolbox of the row that should sit above it, which
  // adds after the row it was opened on. A section toolbox's `+ code`, `+ property` and
  // `+ url` now start the body they are made in
  // (.scratch/section-palette-head-adds/04), and this shape reads top to bottom.
  const firstBody = bodyOf(first);
  sectionAction(rowsIn(firstBody, 'ev-comment')[0], 'add-code').click();
  sectionAction(rowsIn(firstBody, 'ev-code')[0], 'add-property').click();
  sectionAction(rowsIn(firstBody, 'ev-property')[0], 'add-url').click();
  endAddAction(document, 'add-section-top');
  const second = [...document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  const trailing = subsectionAfterContent(second);
  sectionAction(trailing, 'add-comment').click();
  return { first, second, trailing };
}

const ROWS = ['ev-comment', 'ev-code', 'ev-property', 'ev-url'];

/**
 * Every kind of row a `+ subsection` can be anchored on, and how the author gets a
 * focus into it. A file row is in the spec's row list but has no editable field — its
 * name is a link and renaming goes through a prompt — so it is not a focus anchor at
 * all; `test/focus-anchored-file-add.test.js` pins what a focused *row* means for the
 * file add instead.
 */
const ROW_ANCHORS = [
  { label: 'a comment row', pick: (body) => rowsIn(body, 'ev-comment')[0],
    focus: (row) => fieldOf(row, '.ev-comment-text').focus() },
  { label: 'a code row', pick: (body) => rowsIn(body, 'ev-code')[0],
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

// ---------------------------------------------------------------------------
// A row in the middle of a body: the new section lands right after it.
// ---------------------------------------------------------------------------

test('a focused row in the middle of a body puts + subsection immediately after it', () => {
  const { document, first, inner, ending, trailing } = buildDocument();
  const firstBody = bodyOf(first);
  assert.deepEqual(classList(firstBody), OUTER, 'the body holds rows around a child section');
  assert.deepEqual(nums(document), BUILT_NUMS, 'the built document is numbered');

  const anchored = rowsIn(firstBody, 'ev-code')[0];
  const following = sectionsIn(firstBody)[0];
  assert.equal(anchored.nextElementSibling, following, 'the focused row sits between a row and a section');

  fieldOf(anchored, '.ev-code-text').focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-section', 'ev-section', 'ev-code'],
    'the new section went between the focused row and the row that followed it');
  const added = sectionsIn(firstBody).find((section) => section !== following);
  assert.equal(added.previousElementSibling, anchored, 'the new section follows the focused row');
  assert.equal(added.nextElementSibling, following,
    'the section that used to follow the row still follows it, after the new one');
  assert.equal(added.parentElement, firstBody,
    'the new section is a sibling of the rows — the shape drag-and-drop produces');
  assert.deepEqual(classList(bodyOf(inner)), INNER, 'nothing went inside the existing subsection');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'nothing was appended at the document end');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING,
    'nothing went down the trailing subsection the fallback walks to');
  assert.deepEqual(nums(document), ['1', '1.1', '1.2', '2', '2.1'],
    'renumbering ran after the insert: the new section is 1.1 and the old one became 1.2');
});

for (const { label, pick, focus } of ROW_ANCHORS) {
  test(`+ subsection lands after ${label}`, () => {
    const { document } = loadApp();
    const { first, second, trailing } = buildRowDocument(document);
    const firstBody = bodyOf(first);
    assert.deepEqual(classList(firstBody), ROWS, 'the body holds one row of every kind');

    const anchored = pick(firstBody);
    const at = [...firstBody.children].indexOf(anchored);
    focus(anchored);
    assert.ok(document.activeElement.closest('.ev-section'), 'the anchor field holds the focus');

    endAddAction(document, 'add-section-sub');

    assert.deepEqual(classList(firstBody),
      [...ROWS.slice(0, at + 1), 'ev-section', ...ROWS.slice(at + 1)],
      `the new section landed immediately after ${label}, in the same body`);
    assert.deepEqual(nums(document), ['1', '1.1', '2', '2.1'],
      'the inserted section is numbered in place at its depth');
    assert.deepEqual(classList(bodyOf(trailing)), ['ev-comment'],
      'the subsection that ends the document gained nothing');
    assert.deepEqual(classList(bodyOf(second)), ['ev-comment', 'ev-section'],
      'the last top-level section gained nothing');
  });
}

// ---------------------------------------------------------------------------
// A focused section title: the new section starts that section.
// ---------------------------------------------------------------------------

test('a focused section title puts + subsection first in that section body', () => {
  const { document, first, inner, ending, trailing } = buildDocument();
  const firstBody = bodyOf(first);

  titleOf(first).focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody), ['ev-section', ...OUTER],
    'the new child section heads the section, ahead of its rows and its own child section');
  const added = firstBody.firstElementChild;
  assert.ok(added.matches('.ev-section'), 'what starts the body is a section');
  assert.equal(numText(added), '1.1', 'the new section takes the first number under its parent');
  assert.equal(numText(inner), '1.2', 'the subsection that was there renumbered behind it');
  assert.deepEqual(nums(document), ['1', '1.1', '1.2', '2', '2.1'],
    'the numbering is right at every depth');
  assert.deepEqual(classList(bodyOf(inner)), INNER, 'the new section did not go inside the existing one');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'nothing landed at the document end');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING, 'nor in the trailing subsection');
});

test('a focused subsection title puts + subsection first in its own body', () => {
  const { document, first, inner, ending, trailing } = buildDocument();

  titleOf(inner).focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(bodyOf(inner)), ['ev-section', ...INNER],
    'the new section heads the subsection whose title is focused');
  assert.deepEqual(classList(bodyOf(first)), OUTER,
    'it did not land in the body the focused heading sits in');
  assert.deepEqual(nums(document), ['1', '1.1', '1.1.1', '2', '2.1'],
    'a subsection of a subsection is numbered at its own depth');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'the document end gained nothing');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING, 'the trailing subsection gained nothing');
});

test('a subsection added inside a nested subsection nests to a third level', () => {
  const { document, first, inner } = buildDocument();

  // Two adds, each anchored by the last one: the author works downward from a nested
  // heading and every new section stays at the level they are working at.
  titleOf(inner).focus();
  endAddAction(document, 'add-section-sub');
  const grandchild = sectionsIn(bodyOf(inner))[0];
  assert.equal(numText(grandchild), '1.1.1', 'the second level is in place');

  titleOf(grandchild).focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(bodyOf(grandchild)), ['ev-section'],
    'the third level went inside the second, not beside it');
  assert.deepEqual(classList(bodyOf(inner)), ['ev-section', ...INNER],
    'the second-level body is unchanged apart from the section it already had');
  assert.deepEqual(nums(document), ['1', '1.1', '1.1.1', '1.1.1.1', '2', '2.1'],
    'numbering is correct four levels down');
  assert.deepEqual(classList(bodyOf(first)), OUTER, 'nothing surfaced to the top level');
});

test('a row inside a nested subsection anchors + subsection at that nesting level', () => {
  const { document, first, inner, ending, trailing } = buildDocument();
  const innerBody = bodyOf(inner);
  const anchored = rowsIn(innerBody, 'ev-comment')[0];

  fieldOf(anchored, '.ev-comment-text').focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(innerBody), ['ev-comment', 'ev-section', 'ev-code'],
    'the section went after the row the author is in, inside the subsection');
  assert.deepEqual(nums(document), ['1', '1.1', '1.1.1', '2', '2.1'],
    'the new section is numbered at the depth it was inserted at');
  assert.deepEqual(classList(bodyOf(first)), OUTER, 'the body around the subsection gained nothing');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'the document end gained nothing');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING, 'the trailing subsection gained nothing');
});

test('an empty section body takes the subsection as its only child', () => {
  const { document } = buildDocument();
  endAddAction(document, 'add-section-top');
  const fresh = [...document.querySelectorAll('#evidence > .ev-section')].pop();
  assert.equal(bodyOf(fresh).children.length, 0, 'the new section body is empty');

  titleOf(fresh).focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(bodyOf(fresh)), ['ev-section'],
    'the subsection is the body\'s only child — there was no first child to insert before');
  assert.deepEqual(nums(document), ['1', '1.1', '2', '2.1', '3', '3.1'],
    'the child section is numbered under the section whose title was focused');
});

// ---------------------------------------------------------------------------
// A screenshot row strip: the new section goes after the whole strip.
// ---------------------------------------------------------------------------

test('a focused screenshot caption puts + subsection after the whole row strip', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-comment').click();
  await screenshotRowAfterContent(window, first, { count: 2 });
  const strip = rowsIn(firstBody, 'ev-shot-row')[0];
  // The comment below the strip comes from the strip's own toolbox — the surface that adds
  // after the whole strip. A section toolbox's + comment starts the body it is made in
  // (.scratch/section-palette-head-adds/03), and this shape wants the comment at the end.
  pressScreenshotTool(window, strip, 'add-comment');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-shot-row', 'ev-comment'],
    'the body holds a strip between two comments');

  fieldOf(picturesIn(strip)[0], '.ev-caption').focus();
  const stripChildren = classList(strip);
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-shot-row', 'ev-section', 'ev-comment'],
    'the section lands after the whole strip, before the comment that followed it');
  assert.deepEqual(classList(strip), stripChildren,
    'the strip gained nothing: an add grows a strip, it never splits one');
  assert.equal(picturesIn(strip).length, 2, 'both pictures are still in their strip');
  assert.equal(strip.contains(firstBody.querySelector(':scope > .ev-section')), false,
    'the new section is not inside the strip');
  assert.deepEqual(nums(document), ['1', '1.1'], 'the inserted section is numbered');
});

test('a focused picture puts + subsection after the whole row strip too', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-comment').click();
  await screenshotRowAfterContent(window, first, { count: 2 });
  const strip = rowsIn(firstBody, 'ev-shot-row')[0];

  focusPicture(window, picturesIn(strip)[1]);
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-shot-row', 'ev-section'],
    'the section follows the strip, whatever picture of it the author was on');
  assert.equal(picturesIn(strip).length, 2, 'the strip still holds both pictures');
});

// ---------------------------------------------------------------------------
// What the new section looks like, and where the caret lands.
// ---------------------------------------------------------------------------

/** The locked §3 shape of a section, and the chrome it carries. */
function shapeOf(section) {
  const title = section.querySelector(':scope > h2.ev-title');
  return {
    tag: section.tagName,
    className: section.className,
    titleTag: title.tagName,
    titleChildren: [...title.children].map((el) => ({
      className: el.className,
      chrome: el.hasAttribute('data-chrome'),
      editable: el.getAttribute('contenteditable'),
    })),
    bodyClass: section.querySelector(':scope > .ev-body').className,
    bodyChildren: classList(section.querySelector(':scope > .ev-body')),
  };
}

test('an anchored subsection has the same shape and chrome as any other new section', () => {
  const { document, first, inner } = buildDocument();
  const anchored = rowsIn(bodyOf(first), 'ev-comment')[0];

  fieldOf(anchored, '.ev-comment-text').focus();
  endAddAction(document, 'add-section-sub');
  const added = sectionsIn(bodyOf(first)).find((section) => section !== inner);

  const other = loadApp().document;
  const paletteSection = addFirstSection(other);
  sectionAction(paletteSection, 'add-section-sub').click();
  const built = sectionsIn(bodyOf(paletteSection))[0];

  assert.deepEqual(shapeOf(added), shapeOf(built),
    'the anchored subsection is built like the one the section toolbox builds');
  assert.equal(titleOf(added).textContent, '', 'its title is empty');
  assert.equal(document.activeElement, titleOf(added), 'its title field holds focus');
  assertCaretAtEnd(titleOf(added));
});

test('property alignment runs after a mid-body insert and the group stays aligned', () => {
  const { window, document } = loadApp();
  window.__evidence.measureKeyWidth = (key) => (key.textContent || '').length * 10;
  Object.defineProperty(window.Element.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return this.classList && this.classList.contains('ev-body') ? 500 : 0;
    },
  });

  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-property').click();
  fieldOf(rowsIn(firstBody, 'ev-property')[0], '.ev-prop-key').textContent = 'a-key';
  sectionAction(first, 'add-property').click();
  fieldOf(rowsIn(firstBody, 'ev-property')[1], '.ev-prop-key').textContent = 'a-longer-key';
  const stamps = () => rowsIn(firstBody, 'ev-property').map((row) => row.getAttribute('data-key-w'));
  assert.deepEqual(stamps(), ['50', '50'],
    'the group was last stamped when the second key was still empty, so both rows sit at 50');

  fieldOf(rowsIn(firstBody, 'ev-property')[0], '.ev-prop-key').focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody), ['ev-property', 'ev-section', 'ev-property'],
    'the section went between the two property rows');
  assert.deepEqual(stamps(), ['120', '120'],
    'alignProps ran after the insert and re-stamped the group over the section sitting inside it');
});

// ---------------------------------------------------------------------------
// Nothing focused: today's fallback, unchanged.
// ---------------------------------------------------------------------------

test('with nothing focused, + subsection still goes to the last child of the last top-level section', () => {
  const { document, first, inner, ending, trailing } = buildDocument();

  docTitle(document).focus();
  assert.equal(document.activeElement, docTitle(document), 'the document title holds the focus');
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(bodyOf(ending)), [...ENDING, 'ev-section'],
    'the new section is the last child of the last top-level section');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING,
    'it did not go into the trailing subsection — that walk belongs to the content adds');
  assert.deepEqual(nums(document), ['1', '1.1', '2', '2.1', '2.2'],
    'and it is numbered as the last child of section 2');
  assert.deepEqual(classList(bodyOf(first)), OUTER, 'nothing grew away from the end');
  assert.deepEqual(classList(bodyOf(inner)), INNER, 'nothing grew in the nested body');
});

test('an anchor that left the document falls back to the last top-level section', () => {
  const { window, document, first, ending, trailing } = buildDocument();
  window.confirm = () => true;
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-comment')[0];

  fieldOf(anchored, '.ev-comment-text').focus();
  sectionAction(anchored, 'delete').click();

  endAddAction(document, 'add-section-sub');

  assert.deepEqual(classList(firstBody), ['ev-code', 'ev-section', 'ev-code'],
    'the anchored comment is gone, and nothing was inserted where it was');
  assert.deepEqual(classList(bodyOf(ending)), [...ENDING, 'ev-section'],
    'the add took the fallback instead');
  assert.deepEqual(nums(document), ['1', '1.1', '2', '2.1', '2.2'], 'the numbering stayed correct');
});

test('an empty document creates a top-level section first and puts the subsection in it', () => {
  const { document } = loadApp();
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 0, 'bare boot: no sections');

  endAddAction(document, 'add-section-sub');

  const [parent] = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.ok(parent, 'a top-level section was created first');
  assert.deepEqual(classList(bodyOf(parent)), ['ev-section'], 'the requested subsection is nested in it');
  assert.deepEqual(nums(document), ['1', '1.1'], 'and the numbering starts from scratch');
  assert.equal(document.activeElement, titleOf(sectionsIn(bodyOf(parent))[0]),
    'the subsection title takes focus on an empty document too');
});
