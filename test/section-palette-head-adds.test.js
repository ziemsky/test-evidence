import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  loadSectionWithBody,
  appSource,
  createFileSystemEnv,
  endAddAction,
  operationLines,
  pasteImage,
  dispatchContextMenu,
  sectionAction,
  sectionBodyClasses,
  elementClasses,
  endAddButton,
  pressScreenshotTool,
  toolboxOver,
  toolboxTool,
  stubImagePipeline,
  tick,
  waitFor,
} from './helpers.js';

// .scratch/section-palette-head-adds/03 (spec, "Adds from a section's right-click toolbox
// start that section"): the toolbox an author summons over a section heading answers for
// the section as a whole, and the add this ticket moves — `+ comment` — *starts* that
// section: the new element
// becomes the first child of the section's own body, ahead of the rows already there and
// ahead of any child section, exactly where the add toolbox puts content under a focused
// heading. The two surfaces ask one shared answer for it, so they cannot drift apart.
//
// Seam (the one every placement suite uses, and the one the spec names): right-click the
// heading to summon the toolbox, click its `+` tool, and read the section body back as an
// ordered list of child class names. Nothing here reaches into the app's placement code,
// its focus anchor or any other bookkeeping.
//
// The tracer bullet for the feature, opened by `+ comment` in 03. The `+ code`, `+ property`,
// `+ URL` and `+ file` adds joined the same answer in 04 and `+ subsection` in 05, each in its
// own block below; `+ screenshot` arrives in 06, the deeper shapes are ticket 07's, and the
// surfaces that keep their own answers — rows, strips, pictures, the add toolbox — are 08's.
//
// A jsdom click never moves focus, so a check that needs an element focused says so; no
// check here assumes what the right-click or the tool click did to the caret.

const COMMENT_ROW = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';
const CODE_ROW = '<div class="ev-code"><span class="ev-text ev-code-text"></span></div>';
const PROPERTY_ROW = '<div class="ev-property"><span class="ev-text ev-prop-key"></span>'
  + '<span class="ev-sep">:</span><span class="ev-text ev-prop-value"></span></div>';
// A saved file row, authored the way test/content-alignment.test.js authors one: the app mounts its
// chrome over it at boot, its six + tools included, like any other content row.
const FILE_ROW = '<div class="ev-file"><a href="assets/log.txt">log.txt</a></div>';
const authoredSection = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;
const NESTED_SECTION = (inner) => authoredSection(inner, COMMENT_ROW);

// The chrome every screenshot strip carries ahead of its pictures. Any list of a strip's children —
// read back through `elementClasses` — starts with these two, so a check that means the pictures says
// so by spreading this rather than re-typing the pair.
const STRIP_CHROME = ['.ev-drag-handle', '.ev-row-controls'];

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/**
 * One app function, read out of the app source: from its `function` keyword to the first dedented
 * closing brace, which is where this file's two-space indentation puts it. This is the seam for
 * claims about the answer itself — that one function owns it, and that a rule sits inside it —
 * which no DOM read can see.
 */
function functionOf(name) {
  const source = appSource();
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `the app still defines ${name}`);
  const end = source.indexOf('\n  }', at);
  assert.ok(end > 0, `${name} is a function this check can read`);
  return source.slice(at, end + 4);
}

/** Every section number in the document, in document order: the read the numbering suite makes. */
const nums = (document) =>
  [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

/** A section holding two rows and a child section: the body a heading-anchored add has to
 *  go in front of, and the child it must not fall into. */
function appWithFullBody() {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  const child = bodyOf(app.section).querySelector(':scope > .ev-section');
  return { ...app, child };
}

test('a section toolbox\'s + comment starts the section it was opened on', () => {
  const { section, child } = appWithFullBody();
  assert.deepEqual(sectionBodyClasses(section), ['.ev-comment', '.ev-code', '.ev-section'],
    'the body starts as two rows and a child section');

  sectionAction(section, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(section),
    ['.ev-comment', '.ev-comment', '.ev-code', '.ev-section'],
    '+ comment became the body\'s first child, ahead of the rows and the child section');
  assert.deepEqual(sectionBodyClasses(child), ['.ev-comment'],
    'the add went into the section the heading heads, not into its child section');
});

test('a section toolbox\'s + comment starts a nested section the same way', () => {
  const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Inner'));
  const outer = app.section;
  const inner = bodyOf(outer).querySelector(':scope > .ev-section');
  const innerBody = bodyOf(inner);
  const heldRow = innerBody.firstElementChild;
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-comment'],
    'the nested section already holds a row');

  sectionAction(inner, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(inner), ['.ev-comment', '.ev-comment'],
    'the new row starts the nested body, it does not trail it');
  assert.notEqual(innerBody.firstElementChild, heldRow,
    'the row at the nested body\'s head is the one the toolbox just made, not the row already there');
  assert.deepEqual(sectionBodyClasses(outer), ['.ev-comment', '.ev-section'],
    'the section around it gained nothing of its own, so the add did not start the parent instead');
});

test('an empty section body takes the toolbox\'s + comment as its only child', () => {
  const app = loadSectionWithBody('');
  assert.equal(sectionBodyClasses(app.section).length, 0, 'the body starts empty');

  sectionAction(app.section, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment'],
    'the new row is the body\'s first and only child');
});

test('a section toolbox asks again for each add, so its second add pushes the first down', () => {
  const app = loadSectionWithBody(CODE_ROW);
  const body = bodyOf(app.section);

  // Two adds in a row from the same toolbox. If the placement remembered the child the body
  // had when the toolbox opened, or the element it had just made, the second comment would
  // land behind the first. It lands in front of it: the answer is asked again, against the
  // child sitting at the head now.
  sectionAction(app.section, 'add-comment').click();
  const madeFirst = body.firstElementChild;
  sectionAction(app.section, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-comment', '.ev-code'],
    'both comments start the section, ahead of the row it started with');
  assert.notEqual(body.firstElementChild, madeFirst,
    'the comment made last is the one at the head');
});

// The other edge of the shared answer, kept from 07: a section that owns no body of its own
// answers nothing, and an add that takes that answer does not happen rather than landing
// somewhere nearby.
test('a section with no body of its own gives no answer, and the add does nothing', () => {
  const app = loadSectionWithBody(CODE_ROW);
  bodyOf(app.section).remove();
  assert.equal(bodyOf(app.section), null, 'the section owns no body at all');

  sectionAction(app.section, 'add-comment').click();

  assert.equal(app.document.querySelectorAll('.ev-comment').length, 0,
    'the add made no row anywhere in the document');
  assert.equal(bodyOf(app.section), null, 'and it did not create a body to hold one');
});

// The two surfaces that add at a section — the section toolbox and the add toolbox with a
// focused heading — ask one named answer for what "start the section" means. Named because
// it is the placement they share, not the condition that reaches it: a heading is only one
// of the two ways there. Grepping the app source is the seam for the one answer itself,
// which no DOM read can see.
test('both surfaces ask one shared answer for where a section starts', () => {
  assert.equal((appSource().match(/function sectionStartPlacement\(/g) || []).length, 1,
    'exactly one sectionStartPlacement answers where a section starts');
  assert.match(functionOf('sectionStartPlacement'),
    /reference:\s*body\.firstElementChild/,
    'the answer names the body\'s first child outright — a placement, not a fallback that '
    + 'happens to land there because nothing else was focused');
  for (const surface of ['anchoredEndAddPlacement', 'clickedAddPlacement']) {
    assert.ok(functionOf(surface).includes('sectionStartPlacement('),
      `${surface} goes through the shared answer`);
  }
});

// The ticket's point in one line: the section toolbox and the add toolbox with the heading
// focused answer the same place. Read side by side here, so a later ticket that moves one
// surface without the other shows up as a difference in shape rather than in a name.
test('the section toolbox and a focused heading put the row in the same slot', () => {
  const viaToolbox = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  sectionAction(viaToolbox.section, 'add-comment').click();

  const viaHeading = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  viaHeading.section.querySelector(':scope > .ev-title > .ev-title-text').focus();
  endAddAction(viaHeading.document, 'add-comment');

  assert.deepEqual(sectionBodyClasses(viaToolbox.section),
    sectionBodyClasses(viaHeading.section),
    'both surfaces start the section the heading heads');
  for (const app of [viaToolbox, viaHeading]) {
    const added = bodyOf(app.section).firstElementChild;
    assert.ok(added.matches('.ev-comment'), 'the row at the head is the one the add made');
    assert.equal(added.parentElement, bodyOf(app.section),
      'it is a child of the section body, not of the section element beside its heading');
  }
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/04: four more of the section toolbox's `+` tools
// take the same answer — a code snippet, a key/value property, a URL row and an attached
// file each land as the body's first child, exactly like the comment above, with everything
// the body already held keeping its order behind the new row.
// ---------------------------------------------------------------------------

test('a section toolbox\'s + code starts the section it was opened on', () => {
  const app = loadSectionWithBody(COMMENT_ROW + PROPERTY_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const heldFirst = body.firstElementChild;
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-property', '.ev-section'],
    'the body starts as two rows and a child section');

  sectionAction(app.section, 'add-code').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-code', '.ev-comment', '.ev-property', '.ev-section'],
    '+ code became the body\'s first child, and everything the body held kept its order behind it');
  assert.equal(body.children[1], heldFirst,
    'the row that was at the head is the same row, now in second place');
});

test('a section toolbox\'s + property starts the section it was opened on', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const heldFirst = body.firstElementChild;
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-code', '.ev-section'],
    'the body starts as two rows and a child section');

  sectionAction(app.section, 'add-property').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-property', '.ev-comment', '.ev-code', '.ev-section'],
    '+ property became the body\'s first child, and everything the body held kept its order behind it');
  assert.equal(body.children[1], heldFirst,
    'the row that was at the head is the same row, now in second place');
});

test('a section toolbox\'s + url starts the section it was opened on', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const heldFirst = body.firstElementChild;
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-code', '.ev-section'],
    'the body starts as two rows and a child section');

  sectionAction(app.section, 'add-url').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-url', '.ev-comment', '.ev-code', '.ev-section'],
    '+ url became the body\'s first child, and everything the body held kept its order behind it');
  assert.equal(body.children[1], heldFirst,
    'the row that was at the head is the same row, now in second place');
});

// The slowest add obeys the same rule as the fastest one. `+ file` takes its placement at
// click time and inserts only once the folder handle, the picker and the asset write have
// finished — the native picker is modal to the page, so nothing can have moved the document
// in that time. This check reads the row back after the write, where the row would sit at
// the body's end if the answer had been the old one.
test('a section toolbox\'s + file starts the section once the picker and the write have finished', async () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'), { fs });
  const body = bodyOf(app.section);
  const heldFirst = body.firstElementChild;
  fs.env.sourceFile = new app.window.File(['evidence bytes'], 'evidence.txt');

  sectionAction(app.section, 'add-file').click();
  await waitFor(() => body.querySelector(':scope > .ev-file'));

  assert.ok(fs.env.assetsFiles.get('evidence.txt'),
    'the asset landed in the session folder before the row was made');
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-file', '.ev-comment', '.ev-code', '.ev-section'],
    '+ file became the body\'s first child, and everything the body held kept its order behind it');
  assert.equal(body.children[1], heldFirst,
    'the row that was at the head is the same row, now in second place');
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/05: `+ subsection`. A child section is body-level
// content like any row, so the section toolbox gives it the same shared answer: the new
// section becomes the body's first child, ahead of its rows and ahead of any subsection
// that was already there. A section heads its parent's content rather than trailing it.
// ---------------------------------------------------------------------------

test('a section toolbox\'s + subsection makes the new section head its parent\'s body', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Older'));
  const body = bodyOf(app.section);
  const older = body.querySelector(':scope > .ev-section');
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-code', '.ev-section'],
    'the body starts as two rows and an older child section');

  sectionAction(app.section, 'add-section-sub').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-section', '.ev-comment', '.ev-code', '.ev-section'],
    '+ subsection became the body\'s first child, ahead of the rows and of the older subsection');
  assert.equal(body.children[3], older,
    'the subsection that was already there is the same element, now last');
});

// The bookkeeping the new insertion point could disturb: a mid-body and a head-of-body
// section both renumber in document order, exactly as the numbering suite's worked example
// has it (1, 1.1, 1.2). This is the same read the existing numbering suite makes; the whole
// suite passes untouched.
test('a section toolbox\'s + subsection is numbered in document order', () => {
  const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Older'));
  const body = bodyOf(app.section);
  const older = body.querySelector(':scope > .ev-section');

  sectionAction(app.section, 'add-section-sub').click();

  assert.deepEqual(nums(app.document), ['1', '1.1', '1.2'],
    'every section number reads in document order after the insert');
  assert.equal(body.firstElementChild.querySelector(':scope > .ev-title > .ev-num').textContent, '1.1',
    'the new subsection takes the first number under its parent');
  assert.equal(older.querySelector(':scope > .ev-title > .ev-num').textContent, '1.2',
    'the subsection it heads renumbered behind it');
});

// Section identity, the ticket's own wording: the heading `1.1` answers for the section it
// heads. The new child goes first inside `1.1` — not into `1` around it, and not down into
// the deepest trailing subsection the ending-section walk would pick.
test('a subsection heading\'s + subsection starts that subsection, not its parent or its deepest child', () => {
  const app = loadSectionWithBody(
    COMMENT_ROW + authoredSection('Inner', COMMENT_ROW + authoredSection('Deepest', COMMENT_ROW)),
  );
  const outerBody = bodyOf(app.section);
  const inner = outerBody.querySelector(':scope > .ev-section');
  const deepest = bodyOf(inner).querySelector(':scope > .ev-section');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
    'the document starts as 1 with a comment and 1.1, and 1.1 ends in 1.1.1');

  sectionAction(inner, 'add-section-sub').click();

  assert.deepEqual(sectionBodyClasses(inner), ['.ev-section', '.ev-comment', '.ev-section'],
    'the new section is 1.1\'s first child, ahead of its row and of its own child section');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
    'the section around the heading gained nothing of its own');
  assert.deepEqual(sectionBodyClasses(deepest), ['.ev-comment'],
    'the deepest trailing subsection gained nothing — the answer never walks down into it');
  assert.deepEqual(nums(app.document), ['1', '1.1', '1.1.1', '1.1.2'],
    'the new section takes the number of the heading it was summoned on, and the deeper '
    + 'subsection it now precedes renumbered behind it');
  assert.equal(bodyOf(inner).firstElementChild.querySelector(':scope > .ev-title > .ev-num').textContent,
    '1.1.1', 'the new section is numbered at the depth of the heading, not at the top level');
});

// The two edges of the shared answer, held for `+ subsection` as they are held for the rows.
test('an empty section body takes the toolbox\'s + subsection as its only child', () => {
  const app = loadSectionWithBody('');
  assert.equal(sectionBodyClasses(app.section).length, 0, 'the body starts empty');

  sectionAction(app.section, 'add-section-sub').click();

  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-section'],
    'the new child section is the body\'s first and only child');
});

test('a section with no body of its own gives its + subsection no answer, and the add does nothing', () => {
  const app = loadSectionWithBody(CODE_ROW);
  bodyOf(app.section).remove();
  assert.equal(bodyOf(app.section), null, 'the section owns no body at all');

  sectionAction(app.section, 'add-section-sub').click();

  assert.equal(app.document.querySelectorAll('.ev-section').length, 1,
    'the add made no section anywhere in the document');
  assert.equal(bodyOf(app.section), null, 'and it did not create a body to hold one');
});

// Not a special case: the section toolbox and the add toolbox with the heading focused answer
// the same slot for a child section too, read side by side.
test('a section toolbox\'s + subsection and a focused heading\'s put the section in the same slot', () => {
  const viaToolbox = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Older'));
  sectionAction(viaToolbox.section, 'add-section-sub').click();

  const viaHeading = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Older'));
  viaHeading.section.querySelector(':scope > .ev-title > .ev-title-text').focus();
  endAddAction(viaHeading.document, 'add-section-sub');

  assert.deepEqual(sectionBodyClasses(viaToolbox.section), sectionBodyClasses(viaHeading.section),
    'both surfaces start the section the heading heads, with a child section');
  for (const app of [viaToolbox, viaHeading]) {
    const body = bodyOf(app.section);
    assert.ok(body.firstElementChild.matches('.ev-section'),
      'what heads the body is the child section the add made');
    assert.equal(
      body.lastElementChild.querySelector(':scope > .ev-title > .ev-title-text').textContent,
      'Older',
      'and it landed in front of the subsection the body was authored with, not behind it',
    );
  }
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/06: `+ screenshot`. The section toolbox's last `+` tool
// joins the shared answer too, and with it the rule for a section body's imagery: the pending
// screenshot joins the strip that *heads* the body as that strip's first image — behind the
// strip's own chrome, ahead of the pictures already there — and when the body does not begin
// with a strip, the add opens a strip of its own at the head. The strip rule lives inside
// sectionStartPlacement, so the section toolbox and a focused heading cannot answer it apart.
// ---------------------------------------------------------------------------

const PICTURE = (name) => '<div class="ev-screenshot"><img class="ev-img" src="assets/' + name
  + '.png" alt=""><span class="ev-text ev-caption"></span></div>';
const STRIP = (inner) => `<div class="ev-shot-row">${inner}</div>`;

/** A body that begins with a strip of two pictures, then a row, then a child section. */
function appWithLeadingStrip(options) {
  const app = loadSectionWithBody(
    STRIP(PICTURE('one') + PICTURE('two')) + COMMENT_ROW + NESTED_SECTION('Inner'),
    options,
  );
  const body = bodyOf(app.section);
  return { ...app, body, strip: body.firstElementChild };
}

test('the leading-strip rule lives inside the shared section answer, not beside it', () => {
  const answer = functionOf('sectionStartPlacement');
  assert.match(answer, /action === 'add-screenshot'/,
    'the shared answer is what asks whether this add is the screenshot one');
  assert.match(answer, /firstElementChild[\s\S]{0,160}matches\('\.ev-shot-row'\)/,
    'and it reads the body\'s own first child for a leading strip');
  assert.match(answer, /:scope > \.ev-screenshot/,
    'and it places in front of the strip\'s first image element, keeping the strip\'s chrome ahead');
  for (const surface of ['anchoredEndAddPlacement', 'clickedAddPlacement']) {
    assert.match(functionOf(surface), /sectionStartPlacement\([^)]*,\s*action\)/,
      `${surface} hands the action to that one answer, so the strip rule reaches both surfaces `
      + 'from one place');
  }
});

test('a section toolbox\'s + screenshot joins the strip that heads the body as its first image', () => {
  const { section, body, strip } = appWithLeadingStrip();
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot', '.ev-screenshot'], 'the strip opens with its chrome, then its two pictures');
  assert.deepEqual(sectionBodyClasses(section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
    'the body starts with the strip');

  sectionAction(section, 'add-screenshot').click();

  assert.equal(body.firstElementChild, strip,
    'the body still begins with the strip it began with — the add did not open a strip of its own');
  const pending = section.ownerDocument.querySelectorAll('#evidence .ev-screenshot-pending');
  assert.equal(pending.length, 1, 'exactly one pending placeholder');
  assert.equal(pending[0].parentElement, strip, 'the placeholder joined the leading strip');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot-pending', '.ev-screenshot', '.ev-screenshot'],
    'the placeholder sits behind the strip\'s drag handle and control strip and ahead of its '
    + 'first picture');
  assert.deepEqual(sectionBodyClasses(section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
    'the body gained nothing of its own: the imagery is still one strip at its head');
});

// The ticket's "both toolboxes give the same answer", read side by side: the section toolbox and
// the add toolbox with that section's heading focused land in the same place inside the same strip.
test('a focused heading\'s + screenshot joins the leading strip in the same slot as the section toolbox\'s', () => {
  const viaToolbox = appWithLeadingStrip();
  sectionAction(viaToolbox.section, 'add-screenshot').click();

  const viaHeading = appWithLeadingStrip();
  viaHeading.section.querySelector(':scope > .ev-title > .ev-title-text').focus();
  endAddAction(viaHeading.document, 'add-screenshot');

  for (const app of [viaToolbox, viaHeading]) {
    const pending = app.document.querySelectorAll('#evidence .ev-screenshot-pending');
    assert.equal(pending.length, 1, 'one placeholder per surface');
    assert.equal(pending[0].parentElement, app.strip,
      'both surfaces joined the strip that heads the body');
    assert.deepEqual(elementClasses(app.strip), [...STRIP_CHROME,
      '.ev-screenshot-pending', '.ev-screenshot', '.ev-screenshot'],
      'and both put it behind the strip\'s chrome, ahead of its first picture');
  }
  assert.deepEqual(sectionBodyClasses(viaToolbox.section), sectionBodyClasses(viaHeading.section),
    'the two bodies read identically afterwards — one answer, not two rules');
});

// The rule is read off the body's *own first child*, so a strip that sits anywhere else in the body
// is not the head of the section's imagery. The strip here is also the body's last child, which is
// exactly where the old answer put the placeholder — joining it is what this check forbids.
test('a strip further down the body is not joined — the answer reads the body\'s own first child', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + STRIP(PICTURE('one')));
  const body = bodyOf(app.section);
  const strip = body.lastElementChild;
  assert.ok(strip.matches('.ev-shot-row'), 'the body ends with a strip and starts with a row');

  sectionAction(app.section, 'add-screenshot').click();

  const pending = app.document.querySelector('#evidence .ev-screenshot-pending');
  assert.equal(pending.parentElement, body, 'the placeholder opened a strip of its own at the head');
  assert.equal(body.firstElementChild, pending, 'at the very head of the body, ahead of the rows');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME, '.ev-screenshot'],
    'the strip that was already there kept its one picture and its place at the body\'s end');
});

// An empty leading strip — its chrome only — takes the pending image as its only content child,
// so a section whose imagery has no pictures yet still gets one strip at its head.
test('a leading strip holding no picture takes the pending screenshot as its only content child', () => {
  const app = loadSectionWithBody(STRIP('') + COMMENT_ROW);
  const body = bodyOf(app.section);
  const strip = body.firstElementChild;
  assert.ok(strip.matches('.ev-shot-row'), 'the body starts with a strip');

  sectionAction(app.section, 'add-screenshot').click();

  const pending = app.document.querySelectorAll('#evidence .ev-screenshot-pending');
  assert.equal(pending.length, 1, 'exactly one pending placeholder');
  assert.equal(pending[0].parentElement, strip, 'the empty leading strip took it');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot-pending'],
    'the placeholder is the strip\'s only content child, behind its chrome');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row', '.ev-comment'],
    'the body gained no second strip beside the empty one');
});

// The other half of the rule, at both surfaces: a body that does not begin with imagery gets its own
// strip, and it gets it at the head, where the section's imagery then starts. Filling the placeholder
// is what turns the placeholder into a strip, so the check fills it the way an author does — a paste.
test('+ screenshot with no leading strip opens a strip of its own at the head, from either surface', async () => {
  const apps = [];
  for (const surface of ['toolbox', 'heading']) {
    const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Inner'));
    stubImagePipeline(app.window);
    assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
      'the body starts with a row and a child section, and no imagery at all');
    if (surface === 'toolbox') {
      sectionAction(app.section, 'add-screenshot').click();
    } else {
      app.section.querySelector(':scope > .ev-title > .ev-title-text').focus();
      endAddAction(app.document, 'add-screenshot');
    }
    const pending = app.document.querySelector('#evidence .ev-screenshot-pending');
    assert.equal(bodyOf(app.section).firstElementChild, pending,
      `the ${surface} answer put the placeholder at the very head of the body, since it begins `
      + 'with no strip to join');
    apps.push(app);
  }

  for (const app of apps) {
    const body = bodyOf(app.section);
    await pasteImage(app.window, body.firstElementChild);
    await waitFor(() => body.firstElementChild && body.firstElementChild.matches('.ev-shot-row'));

    assert.ok(body.firstElementChild.matches('.ev-shot-row'),
      'the filled placeholder opened a strip of its own, at the head of the body');
    assert.equal(body.firstElementChild.querySelectorAll(':scope > .ev-screenshot').length, 1,
      'the new strip holds the one picture the author pasted');
    assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
      'the section now starts with its imagery, ahead of the rows that were there');
  }
  assert.deepEqual(sectionBodyClasses(apps[0].section), sectionBodyClasses(apps[1].section),
    'the two surfaces left the same body here too');
});

// The one-pending-placeholder rule (SPEC §6.1) around the join. A new screenshot add removes the
// placeholder it is replacing *before* the placement is resolved, so the answer is always asked
// against the document the new placeholder lands in — and a placeholder already sitting inside the
// leading strip does not stop the next one joining that same strip ahead of its first picture.
test('a second + screenshot replaces the placeholder already inside the leading strip and joins it again', () => {
  const { section, strip } = appWithLeadingStrip();

  sectionAction(section, 'add-screenshot').click();
  const first = section.ownerDocument.querySelector('#evidence .ev-screenshot-pending');
  assert.equal(first.parentElement, strip, 'the first add joined the leading strip');

  sectionAction(section, 'add-screenshot').click();

  const placeholders = section.ownerDocument.querySelectorAll('#evidence .ev-screenshot-pending');
  assert.equal(placeholders.length, 1, 'still exactly one placeholder — the old one is gone');
  assert.notEqual(placeholders[0], first, 'and the one that stayed is the new one');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot-pending', '.ev-screenshot', '.ev-screenshot'],
    'the new placeholder takes the front of the strip again: newest image first, as in the body');
});

test('a placeholder left elsewhere in the document is cleared before the placement is resolved', () => {
  const { section, body, strip } = appWithLeadingStrip();
  const row = body.children[1];
  assert.ok(row.matches('.ev-comment'), 'the strip is followed by a comment row');

  // A placeholder from somewhere else entirely: the comment row's own toolbox, whose screenshot
  // answer is still after-the-row and opens no strip of its own.
  pressScreenshotTool(section.ownerDocument.defaultView, row, 'add-screenshot');
  assert.equal(row.nextElementSibling.className.split(' ')[0], 'ev-screenshot-pending',
    'the row toolbox put a placeholder just after the row it was opened on');

  sectionAction(section, 'add-screenshot').click();

  const placeholders = section.ownerDocument.querySelectorAll('#evidence .ev-screenshot-pending');
  assert.equal(placeholders.length, 1, 'the new add removed the existing placeholder first');
  assert.equal(placeholders[0].parentElement, strip,
    'and the placeholder it made joined the leading strip all the same');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot-pending', '.ev-screenshot', '.ev-screenshot'],
    'ahead of the strip\'s first picture, with its chrome still in front');
  assert.deepEqual(sectionBodyClasses(section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
    'nothing was left behind after the comment row');
});

// What this ticket deliberately leaves alone, inside the very body it changes: a toolbox opened on the
// leading strip, or on the caption of a picture in it, keeps its own answer and grows that strip from
// the inside, while a section-anchored add enters the same strip at its front. Reading both in one
// document is what keeps the two rules from collapsing into one.
test('the leading strip\'s own toolbox and a picture\'s caption still grow it from the inside', () => {
  const fromStrip = appWithLeadingStrip();
  pressScreenshotTool(fromStrip.window, fromStrip.strip, 'add-screenshot');
  assert.deepEqual(elementClasses(fromStrip.strip),
    [...STRIP_CHROME, '.ev-screenshot', '.ev-screenshot', '.ev-screenshot-pending'],
    'the strip\'s own toolbox grew the leading strip at its end, the answer it has always given');

  const fromCaption = appWithLeadingStrip();
  pressScreenshotTool(fromCaption.window,
    fromCaption.strip.querySelector(':scope > .ev-screenshot > .ev-caption'), 'add-screenshot');
  assert.deepEqual(elementClasses(fromCaption.strip),
    [...STRIP_CHROME, '.ev-screenshot', '.ev-screenshot-pending', '.ev-screenshot'],
    'a picture\'s toolbox put the placeholder directly after that picture, still inside the one strip');

  for (const app of [fromStrip, fromCaption]) {
    assert.equal(app.body.firstElementChild, app.strip,
      'neither opened a second strip beside the leading one');
  }
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/07: the rule under depth and repetition. A nested heading
// answers for its own section and for nothing else; an empty body takes the first add and pushes
// it down for the second; and the toolbox keeps no memory of what it made, so two adds from one
// heading come out newest-first — down the body and inside a leading strip alike. Continuing in
// reading order is done through the tools on the element that was just made, which is what the
// last check here shows.
// ---------------------------------------------------------------------------

test('the section toolbox keeps no memory down the body: an empty body takes the first add, and '
  + 'the second add from the same heading pushes it down', () => {
  const app = loadSectionWithBody('');
  const body = bodyOf(app.section);
  assert.deepEqual(sectionBodyClasses(app.section), [], 'the section owns an empty body');

  sectionAction(app.section, 'add-comment').click();
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment'],
    'the first add is the body\'s only child');
  const first = body.firstElementChild;

  // A toolbox that remembered the element it had just made — or the body as it looked when the
  // toolbox opened — would put this second row behind the first. It does not: the answer is the
  // head of the body again, asked now.
  sectionAction(app.section, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-comment'],
    'the second add starts the body too, and the first is still the only other child');
  assert.equal(body.children[1], first, 'the first add is the same element, pushed to second');
});

test('a body that holds a child section between its rows gets the new element ahead of all three', () => {
  const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Inner') + CODE_ROW);
  const body = bodyOf(app.section);
  const [heldComment, heldSection, heldCode] = [...body.children];
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-section', '.ev-code'],
    'the body is row, child section, row — the child is mid-body, not trailing');

  sectionAction(app.section, 'add-property').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-property', '.ev-comment', '.ev-section', '.ev-code'],
    '+ property landed ahead of the row and of the child section alike');
  assert.deepEqual([...body.children].slice(1), [heldComment, heldSection, heldCode],
    'what the body held is the same three elements in the same order, one slot down');
  const addedProperty = body.firstElementChild;

  sectionAction(app.section, 'add-section-sub').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-section', '.ev-property', '.ev-comment', '.ev-section', '.ev-code'],
    'a child section takes the same slot: it heads the body, ahead of the older child section');
  assert.deepEqual([...body.children].slice(1), [addedProperty, heldComment, heldSection, heldCode],
    'the row it made first and everything the body was authored with moved down together, in order');
});

test('three levels deep: the heading of 1.1 adds inside 1.1, not into 1 and not into 1.1.1', () => {
  const app = loadSectionWithBody(
    COMMENT_ROW + authoredSection('Inner', CODE_ROW + authoredSection('Deepest', PROPERTY_ROW)),
  );
  const inner = bodyOf(app.section).querySelector(':scope > .ev-section');
  const deepest = bodyOf(inner).querySelector(':scope > .ev-section');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
    '1 holds a row and its child 1.1');
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-code', '.ev-section'],
    '1.1 holds a row and its child 1.1.1');
  assert.deepEqual(sectionBodyClasses(deepest), ['.ev-property'], '1.1.1 holds a property row');

  sectionAction(inner, 'add-comment').click();

  // The three child lists read together: the only body that changed is the one the clicked
  // heading heads — neither the body around it (the ancestor answer) nor the deepest trailing
  // subsection (the fallback's answer) took the add.
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-comment', '.ev-code', '.ev-section'],
    '1.1\'s body starts with the new comment, ahead of its row and of 1.1.1');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
    '1 gained nothing of its own: the answer did not walk up to the ancestor body');
  assert.deepEqual(sectionBodyClasses(deepest), ['.ev-property'],
    '1.1.1 gained nothing either: the answer never walks down to the deepest trailing subsection');
  assert.deepEqual(nums(app.document), ['1', '1.1', '1.1.1'],
    'and the document is still numbered in the order the three headings sit in');
});

test('a parent heading and a child heading each answer for their own body', () => {
  const app = loadSectionWithBody(CODE_ROW + authoredSection('Inner', PROPERTY_ROW));
  const outerBody = bodyOf(app.section);
  const inner = outerBody.querySelector(':scope > .ev-section');
  const innerBody = bodyOf(inner);
  const heldOuterRow = outerBody.firstElementChild;
  const heldInnerRow = innerBody.firstElementChild;

  sectionAction(app.section, 'add-comment').click();

  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-code', '.ev-section'],
    'the parent heading started the parent body');
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-property'],
    'the child body gained nothing while its own heading was not the one clicked');
  assert.equal(innerBody.firstElementChild, heldInnerRow,
    'the child row is the same element in the same place — the parent add never moved it');

  const addedToParent = outerBody.firstElementChild;
  sectionAction(inner, 'add-code').click();

  assert.deepEqual(sectionBodyClasses(inner), ['.ev-code', '.ev-property'],
    'the child heading started the child body — it answers for the section it heads');
  assert.equal(innerBody.children[1], heldInnerRow,
    'the child row is still the same element, now second');
  assert.deepEqual([...outerBody.children], [addedToParent, heldOuterRow, inner],
    'and the parent body is exactly what its own add left it: the child add touched nothing in it');
});

// The shared answer's other edge, leaned on for every tool at once rather than for one verb: a
// section that owns no `:scope > .ev-body` has no answer, and an add with no answer does not
// happen. It does not fall back to a nearby body, it does not build a body to hold the content,
// it does not reach the file picker, and it does not fail on the way to doing nothing: every add
// the toolbox reports, it reports as done rather than as an error, and no error escapes to the
// window either. The list is the seven tools whose answer is the section's body — hence the name, so it
// is not confused with the section add family, whose `top` and `sib` verbs answer at the document level
// whatever the body is and are pinned by .scratch/section-add-family/03.
const SECTION_BODY_ADD_TOOLS = ['add-section-sub', 'add-comment', 'add-code', 'add-property',
  'add-screenshot', 'add-file', 'add-url'];
const CONTENT_ROW_SELECTOR = '.ev-comment, .ev-code, .ev-property, .ev-url, .ev-file, '
  + '.ev-screenshot, .ev-screenshot-pending';

test('a section that owns no body answers nothing for all seven tools: none of them fails, and '
  + 'none of them puts content anywhere', async () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(CODE_ROW, { fs });
  bodyOf(app.section).remove();
  assert.equal(bodyOf(app.section), null, 'the section owns no body at all');
  const errors = [];
  app.window.addEventListener('error', (event) => errors.push(event.message));
  const logBefore = app.window.__operationLogs.length;

  for (const action of SECTION_BODY_ADD_TOOLS) {
    const tool = sectionAction(app.section, action);
    assert.ok(tool, `the section toolbox offers ${action}`);
    assert.equal(tool.disabled, false, `${action} is available, so this clicks a live tool`);
    tool.click();
  }
  await tick();

  assert.deepEqual(errors, [], 'nothing escaped to the window as an uncaught error');
  assert.deepEqual(
    operationLines(app.window, logBefore).filter((line) => line.includes(' — error — ')),
    [],
    'and not one of the seven reported a failure on the status surface an author reads');
  assert.equal(app.document.querySelectorAll(CONTENT_ROW_SELECTOR).length, 0,
    'no row of any kind was made anywhere in the document');
  assert.equal(app.document.querySelectorAll('#evidence > .ev-section').length, 1,
    'no section was made at the document level either');
  assert.equal(app.section.querySelectorAll('.ev-section').length, 0,
    'and none inside the section the toolbox was opened on');
  assert.equal(bodyOf(app.section), null, 'and no body was manufactured to hold what was not made');
  assert.equal(fs.env.pickerCalls.length, 0,
    'the file add never even reached the folder handle: with no answer there was nothing to attach');
  assert.equal(fs.env.sourcePickerCalls.length, 0,
    'and never opened the file picker either — the add stopped before any part of the attach');
});

// The empty body under the screenshot verb as well: with no children at all the first + screenshot
// opens the section's first strip, and the second add from the same heading joins the very strip
// the first one made — as its first image. Newest-first inside a made strip, not just an authored
// one, so the stateless answer cannot keep a memory of the strip it just created either.
test('an empty body takes the first + screenshot as its only child and the second puts the newest '
  + 'picture at that strip\'s head', async () => {
  const app = loadSectionWithBody('');
  stubImagePipeline(app.window);
  const body = bodyOf(app.section);
  assert.deepEqual(sectionBodyClasses(app.section), [], 'the section owns an empty body');

  sectionAction(app.section, 'add-screenshot').click();
  await pasteImage(app.window, body.querySelector(':scope > .ev-screenshot-pending'));
  await waitFor(() => body.firstElementChild && body.firstElementChild.matches('.ev-shot-row'));
  const strip = body.firstElementChild;
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME, '.ev-screenshot'],
    'the first add opened the section\'s first strip — and it is the body\'s only child');
  const firstPicture = strip.querySelector(':scope > .ev-screenshot');

  sectionAction(app.section, 'add-screenshot').click();
  const placeholder = strip.querySelector(':scope > .ev-screenshot-pending');
  assert.ok(placeholder, 'the second add joined the strip the heading itself had just made');
  await pasteImage(app.window, placeholder);
  await waitFor(() => strip.querySelectorAll(':scope > .ev-screenshot').length === 2);

  const pictures = [...strip.querySelectorAll(':scope > .ev-screenshot')];
  assert.equal(pictures[1], firstPicture,
    'the picture made first is now the strip\'s second image — the newest one leads it');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row'],
    'the body still holds exactly one child: the imagery stayed one strip, made by the first add');
});

// The same statelessness inside a section's imagery, with real pictures in the strip rather than
// placeholders: the toolbox answers from the heading it was opened on, never from the picture it
// made a moment ago, so the newest image is the strip's first image every time.
test('the section toolbox keeps no memory inside a leading strip: its second + screenshot puts the '
  + 'newest picture first', async () => {
  const app = loadSectionWithBody(STRIP(PICTURE('one') + PICTURE('two')) + COMMENT_ROW);
  stubImagePipeline(app.window);
  const strip = bodyOf(app.section).firstElementChild;
  const pictures = () => [...strip.querySelectorAll(':scope > .ev-screenshot')];
  const [authoredFirst, authoredSecond] = pictures();
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot', '.ev-screenshot'],
    'the section opens with one strip holding its two authored pictures behind its chrome');

  sectionAction(app.section, 'add-screenshot').click();
  await pasteImage(app.window, strip.querySelector(':scope > .ev-screenshot-pending'));
  await waitFor(() => pictures().length === 3);
  const firstMade = pictures()[0];
  assert.ok(!authoredFirst.isSameNode(firstMade) && !authoredSecond.isSameNode(firstMade),
    'the first add put a new picture at the front of the strip');

  sectionAction(app.section, 'add-screenshot').click();
  const placeholder = strip.querySelector(':scope > .ev-screenshot-pending');
  assert.ok(placeholder, 'the second add joined the same strip again');
  await pasteImage(app.window, placeholder);
  await waitFor(() => pictures().length === 4);

  const [newest, second, ...rest] = pictures();
  assert.equal(second, firstMade,
    'the picture made first is now the strip\'s second image — pushed down, not left at the front');
  assert.deepEqual(rest, [authoredFirst, authoredSecond],
    'and the two authored pictures keep their order behind both adds');
  assert.deepEqual(elementClasses(strip), [...STRIP_CHROME,
    '.ev-screenshot', '.ev-screenshot', '.ev-screenshot', '.ev-screenshot'],
    'one strip throughout, its chrome still ahead of every picture in it');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row', '.ev-comment'],
    'and the body still holds that one strip at its head: the imagery never spread to a second one');
});

// The author's way of continuing downward is not a second click on the heading — it is the toolbox
// on the element that was just made. That toolbox is owned by a row, and its answer has always been
// immediately after the element it was opened on, which is what keeps the reading order running the
// other way from the heading's newest-first answer.
test('continuing down a section goes through the element its toolbox just made: that element\'s own '
  + 'toolbox adds after it', () => {
  const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const heldSection = body.querySelector(':scope > .ev-section');

  sectionAction(app.section, 'add-comment').click();
  const madeFromHeading = body.firstElementChild;
  assert.ok(madeFromHeading.matches('.ev-comment'), 'the heading add started the body');

  dispatchContextMenu(app.window, madeFromHeading.querySelector(':scope > .ev-comment-text'));
  const rowTool = app.document.querySelector('#evidence > .ev-section-palette')
    .querySelector('[data-action="add-comment"]');
  assert.ok(rowTool, 'the element the heading made has its own toolbox, and it offers + comment');
  rowTool.click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-comment', '.ev-comment', '.ev-section'],
    'the second add follows the first rather than starting the body again');
  assert.equal(body.children[0], madeFromHeading,
    'the row made from the heading still heads the body');
  const madeFromRow = body.children[1];
  assert.ok(madeFromRow.matches('.ev-comment') && !madeFromRow.isSameNode(madeFromHeading),
    'the row sitting behind it is the one that row\'s toolbox made');
  assert.equal(body.children[3], heldSection,
    'and the child section is still the body\'s last child, untouched by either add');
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/08: the surfaces this feature deliberately did not move, pinned
// by checks that say so. A toolbox owned by a text row, by a strip of images, or by a single picture
// in a strip still answers "immediately after the element you clicked"; a body-level add opened on a
// strip anchors on the whole strip and only the screenshot add grows it; `+ section after` still makes
// a sibling section at the current level; and the add toolbox at the foot of the document still places
// by focus, with its document-end fallback walking into the deepest trailing subsection. Each check
// here is a guard: it pins an answer that 03–07 left alone, so a change that sweeps one of those
// surfaces over into the section answer trips here instead of becoming the new behaviour unnoticed.
// ---------------------------------------------------------------------------

test('a text row\'s own toolbox still adds immediately after that row', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const [heldRow, heldCode, heldSection] = [...body.children];
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-code', '.ev-section'],
    'the body starts as two rows and a child section');

  toolboxTool(app.window, heldRow.querySelector(':scope > .ev-comment-text'), 'add-code', 'row')
    .click();

  const madeFromRow = body.children[1];
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-code', '.ev-code', '.ev-section'],
    'the new row sits immediately after the clicked row, exactly where it sat before 03–07');
  assert.equal(body.firstElementChild, heldRow,
    'the clicked row still heads the body: a row\'s toolbox does not start the section');
  assert.ok(madeFromRow.matches('.ev-code') && !madeFromRow.isSameNode(heldCode),
    'the row sitting behind the clicked one is the new code row, not the code row already there');
  assert.deepEqual([...body.children].slice(2), [heldCode, heldSection],
    'the row and the child section the body was authored with are the same elements, one slot down');
});

// The same guard read across every verb rather than one: 03–06 moved a *section* toolbox's seven adds
// over to the section answer one verb at a time, and the list of verbs a *row* toolbox offers never
// moved with them. `+ file` is in the sweep because it is the one row add whose insert happens after a
// round trip, and its answer travels with the clicked row rather than with a slot.
const ROW_ADD_VERBS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-url',
  'add-file'];
const ROW_ADD_ROW = {
  'add-comment': '.ev-comment', 'add-code': '.ev-code', 'add-property': '.ev-property',
  'add-screenshot': '.ev-screenshot-pending', 'add-url': '.ev-url', 'add-file': '.ev-file',
};

test('every add a row\'s own toolbox offers lands immediately after that row, and none of them '+
  'starts the section', async () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(CODE_ROW + COMMENT_ROW + NESTED_SECTION('Inner'), { fs });
  fs.env.sourceFile = new app.window.File(['evidence'], 'run.log');
  const body = bodyOf(app.section);
  const anchored = body.firstElementChild;
  const [heldComment, heldSection] = [...body.children].slice(1);
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-code', '.ev-comment', '.ev-section'],
    'the anchored row is the body\'s first child, so an add that started the section would be a '
    + 'change of head, not a change of order');

  const anchorSurface = anchored.querySelector(':scope > .ev-code-text');
  let madeBefore = null;
  let verbBefore = null;
  for (const action of ROW_ADD_VERBS) {
    const tool = toolboxTool(app.window, anchorSurface, action, 'row');
    assert.equal(tool.disabled, false, `${action} is offered and live on a row toolbox`);
    tool.click();
    if (action === 'add-file') {
      await waitFor(() => body.children[1] && body.children[1].matches('.ev-file'));
    }
    const made = body.children[1];
    assert.equal(body.firstElementChild, anchored,
      `${action} did not move the head of the body — a row toolbox never starts the section`);
    assert.ok(made.matches(ROW_ADD_ROW[action]),
      `and ${action} put its row in the slot directly after the row the toolbox was opened on`);
    if (madeBefore) {
      assert.notEqual(made, madeBefore,
        `and it is a row this ${action} made, not the one ${verbBefore} left in that slot`);
    }
    [madeBefore, verbBefore] = [made, action];
  }

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-code', '.ev-file', '.ev-url', '.ev-screenshot-pending', '.ev-property', '.ev-code',
      '.ev-comment', '.ev-comment', '.ev-section'],
    'six answers, each immediately after the clicked row and in front of the element added before it '
    + '— the screenshot placeholder still sitting where that add put it, since only a later '
    + 'screenshot add replaces a placeholder');
  assert.equal(body.lastElementChild, heldSection,
    'the child section was never touched by the six adds');
  assert.equal(body.children[7], heldComment,
    'and the row the body was authored with is the same element, still behind every add');
});

// A strip of images is an owner in its own right, and what it anchors on is the whole strip. Read
// across the verbs rather than one of them: every add a strip toolbox offers that names a row goes
// after the strip as a body-level sibling, and none of them cuts the strip open. The only verb that
// reaches inside is its own `+ screenshot`, and even that grows the strip it was opened on rather than
// starting a second one beside it.
const STRIP_BODY_ADD_VERBS = ROW_ADD_VERBS.filter((verb) => verb !== 'add-screenshot');

test('a strip\'s own toolbox puts every add but its + screenshot after the whole strip, and only that '
  + 'one grows the strip', async () => {
  const fs = createFileSystemEnv();
  const app = appWithLeadingStrip({ fs });
  fs.env.sourceFile = new app.window.File(['evidence'], 'run.log');
  const pictures = () => [...app.strip.querySelectorAll(':scope > .ev-screenshot')];
  const [authoredFirst, authoredSecond] = pictures();
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
    'the body starts with the strip the toolbox is about to be opened on');

  for (const action of STRIP_BODY_ADD_VERBS) {
    toolboxTool(app.window, app.strip, action, 'strip').click();
    if (action === 'add-file') {
      await waitFor(() => app.body.children[1] && app.body.children[1].matches('.ev-file'));
    }
    assert.equal(app.body.firstElementChild, app.strip,
      `${action} did not move the strip it was opened on — a strip-owned add does not start the `
      + 'section either');
    assert.ok(app.body.children[1].matches(ROW_ADD_ROW[action]),
      `${action} joined the body immediately after the whole strip, as a body-level sibling`);
    assert.deepEqual(elementClasses(app.strip),
      [...STRIP_CHROME, '.ev-screenshot', '.ev-screenshot'],
      `and ${action} never cut the strip open: it still holds exactly the two pictures it was `
      + 'authored with');
  }
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-shot-row', '.ev-file', '.ev-url', '.ev-property', '.ev-code', '.ev-comment', '.ev-comment',
      '.ev-section'],
    'the five adds stacked up behind the strip, the last clicked closest to it, with the authored '
    + 'comment and child section pushed along the body');
  assert.deepEqual(pictures(), [authoredFirst, authoredSecond],
    'the strip\'s two pictures are the same two elements after all five adds');

  toolboxTool(app.window, app.strip, 'add-screenshot', 'strip').click();

  assert.deepEqual(elementClasses(app.strip),
    [...STRIP_CHROME, '.ev-screenshot', '.ev-screenshot', '.ev-screenshot-pending'],
    'the one verb that does grow the strip joins it at its end — the answer a strip has always given');
  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-shot-row', '.ev-file', '.ev-url', '.ev-property', '.ev-code', '.ev-comment', '.ev-comment',
      '.ev-section'],
    'and it grows that strip rather than opening a second one at the body level');
  assert.equal(app.body.querySelectorAll(':scope > .ev-shot-row').length, 1,
    'the body still holds exactly one strip');
});

// The third owner kind: a single picture inside a strip. Its toolbox is the strip's neighbourhood read
// at one picture, and its `+` tool puts the placeholder directly after that picture — inside the strip,
// not after it.
test('a single picture\'s own toolbox still puts its + screenshot immediately after that picture, '
  + 'inside the strip', () => {
  const app = appWithLeadingStrip();
  const [authoredFirst, authoredSecond] = [...app.strip.querySelectorAll(':scope > .ev-screenshot')];

  // The toolbox opens over the picture's image (.scratch/image-add-tools/02,
  // spec D7: the picture element itself now answers with its row's toolbox).
  toolboxTool(app.window, authoredFirst.querySelector(':scope > .ev-img'), 'add-screenshot', 'picture').click();

  assert.deepEqual(elementClasses(app.strip),
    [...STRIP_CHROME, '.ev-screenshot', '.ev-screenshot-pending', '.ev-screenshot'],
    'the placeholder sits between the two authored pictures: after the one the pointer was pressed on');
  const [first, placeholder, second] = [...app.strip.children].slice(STRIP_CHROME.length);
  assert.equal(first, authoredFirst, 'the pressed picture stayed where it was');
  assert.ok(placeholder.matches('.ev-screenshot-pending'),
    'the element between them is the new placeholder, inside the strip');
  assert.equal(second, authoredSecond,
    'and the next picture is the same element, pushed one slot along rather than displaced');
  assert.equal(app.body.querySelector(':scope > .ev-screenshot-pending'), null,
    'nothing was placed at the body level, where a section- or strip-owned answer would put it');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-shot-row', '.ev-comment', '.ev-section'],
    'the body is exactly as authored, its one strip still at the head');
});

// `+ section after` is the tool of a section toolbox that adds no content at all, and it stays out of
// the shared section answer: it makes a sibling section where the clicked one sits, at the clicked
// section's own depth, and touches no body.
test('+ section after from a section toolbox still makes a sibling section after the one it was '
  + 'opened on, and puts nothing inside it', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW);
  assert.deepEqual(nums(app.document), ['1'], 'the document starts as one top-level section');

  sectionAction(app.section, 'add-section-sib').click();

  const topLevel = [...app.document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(topLevel.length, 2, 'a second top-level section exists');
  const [clicked, made] = topLevel;
  assert.equal(clicked, app.section, 'the clicked section keeps its place');
  assert.equal(app.section.nextElementSibling, made,
    'the new section sits immediately after the one the toolbox was opened on');
  assert.equal(made.parentElement, app.document.querySelector('#evidence'),
    'as its sibling at the top level — not inside it, and not ahead of it');
  assert.deepEqual(nums(app.document), ['1', '2'], 'and the document is numbered in that order');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-code'],
    'the section the toolbox was opened on gained no content of its own');
  assert.deepEqual(sectionBodyClasses(made), [], 'the new section is empty');
});

test('a subsection\'s + section after stays a sibling of that subsection, at the subsection\'s depth', () => {
  const app = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION('Inner') + CODE_ROW);
  const outerBody = bodyOf(app.section);
  const [heldRow, inner, heldTailRow] = [...outerBody.children];
  const innerBody = bodyOf(inner);
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section', '.ev-code'],
    'one child section sits mid-body, so \'immediately after it\' is a slot with something behind it');
  assert.deepEqual(nums(app.document), ['1', '1.1'], 'the document is two deep');

  sectionAction(inner, 'add-section-sib').click();

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-section', '.ev-section', '.ev-code'],
    'the new section is the subsection\'s sibling: after it, before the row that followed it');
  const madeSibling = outerBody.children[2];
  assert.ok(madeSibling.matches('.ev-section'),
    'the body\'s third child is a section, not a row pushed down the list');
  assert.deepEqual([outerBody.children[0], outerBody.children[1], outerBody.children[3]],
    [heldRow, inner, heldTailRow],
    'the row, the subsection and the trailing row are the same three elements, in the same order');
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-comment'],
    'the subsection gained no content, and the new section is not inside it');
  assert.deepEqual(nums(app.document), ['1', '1.1', '1.2'],
    'numbering re-read at that depth: the new section is 1.2, a sibling of 1.1');
  assert.equal(app.document.querySelectorAll('#evidence > .ev-section').length, 1,
    'and nothing was added at the top level: the answer stays at the depth of the heading clicked');
});

// The two right-click toolboxes side by side in one document, because that is where a drift between
// them would show: the heading answers at the head of the section, the row answers after the row, and
// neither answer is the other\'s.
test('a section toolbox and a row toolbox in the same document answer different places on purpose', () => {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'));
  const body = bodyOf(app.section);
  const [authoredComment, authoredCode, child] = [...body.children];

  sectionAction(app.section, 'add-comment').click();
  const fromHeading = body.firstElementChild;
  assert.ok(fromHeading.matches('.ev-comment') && !fromHeading.isSameNode(authoredComment),
    'the heading add started the body');

  toolboxTool(app.window, authoredCode.querySelector(':scope > .ev-code-text'), 'add-comment', 'row')
    .click();
  const fromRow = body.children[3];

  assert.deepEqual(sectionBodyClasses(app.section),
    ['.ev-comment', '.ev-comment', '.ev-code', '.ev-comment', '.ev-section'],
    'the heading add heads the body while the row add follows the row it was opened on');
  assert.equal(body.children[1], authoredComment, 'the authored rows stayed where they were');
  assert.equal(body.children[2], authoredCode, 'the clicked row is the same row, not a copy');
  assert.ok(fromRow.matches('.ev-comment') && !fromRow.isSameNode(fromHeading),
    'and the two adds are two different elements in two different places');
  assert.equal(body.lastElementChild, child, 'the child section is untouched by either answer');
});

// The last surface the spec keeps out of this feature: the add toolbox at the foot of the document.
// With the document title focused the focus anchor names no place, so the add takes the ending-section
// fallback — the deepest trailing subsection, appended at the end of its body. That is the opposite of
// what a right-clicked heading answers, and it is unchanged by 03–07.
test('the add toolbox with the document title focused still falls back to the ending section, '
  + 'walking into the deepest trailing subsection', () => {
  const app = loadSectionWithBody(
    COMMENT_ROW + authoredSection('Inner', CODE_ROW + authoredSection('Deepest', PROPERTY_ROW)),
  );
  const inner = bodyOf(app.section).querySelector(':scope > .ev-section');
  const deepest = bodyOf(inner).querySelector(':scope > .ev-section');
  const deepestBody = bodyOf(deepest);
  const heldDeepestRow = deepestBody.firstElementChild;
  assert.deepEqual(nums(app.document), ['1', '1.1', '1.1.1'], 'the document is three sections deep');

  app.document.querySelector('.ev-doc-title > .ev-doc-title-text').focus();
  endAddAction(app.document, 'add-comment');

  assert.deepEqual(sectionBodyClasses(deepest), ['.ev-property', '.ev-comment'],
    'the add went to the ending section — the deepest trailing subsection — at the end of its body');
  assert.equal(deepestBody.firstElementChild, heldDeepestRow,
    'the row authored there is the same element: the fallback appends, it does not start the section');
  assert.deepEqual(sectionBodyClasses(inner), ['.ev-code', '.ev-section'],
    'the section around it gained nothing');
  assert.deepEqual(sectionBodyClasses(app.section), ['.ev-comment', '.ev-section'],
    'nor did the top-level section the fallback walked through to get there');
  assert.deepEqual(nums(app.document), ['1', '1.1', '1.1.1'], 'and the numbering is unchanged');
});

// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/09: every `+` tool of the toolbox an author *summons* says where
// its content lands, in one sentence. The sentence names the landing spot and nothing else — the
// button's own label already names what is being added — and it is one sentence for every owner kind,
// because "after the current element" is literally true of a row, of a whole strip of images, and of a
// single picture inside a strip. The three tools of the section add family grow the structure rather
// than the content, so each names the section it grows. The sentence is plain `title` text: labels, icons and
// accessible names are untouched, the always-visible toolboxes mounted on rows are left out, and none
// of it reaches the saved file.
//
// The two sentences, verbatim from the spec ("Tooltips").
const ADD_AFTER_CURRENT = 'Add after the current element';
// .scratch/section-add-family/03 (spec D5) replaces the one exception sentence with three: each of
// the three section-add tools says its own rule, in these words, on every summoned toolbox that
// offers it.
const ADD_TOP_LEVEL_SECTION = 'Add a top-level section after the section holding the current element';
const ADD_IN_SECTION = 'Add a section inside the section holding the current element';
const ADD_BESIDE_SECTION = 'Add a section after the section holding the current element, at its own level';

// The section toolbox's `+` tools in the order it offers them (.scratch/section-add-family/03, spec
// D4): the section add family as one group in the order top, sub, sib, then the six content adds.
const SECTION_TOOLBOX_ADD_VERBS = ['add-section-top', 'add-section-sub', 'add-section-sib',
  'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];

// Ticket 10's half of the same surface, and the two strings it borrows: the reason a `+ file` or
// `+ screenshot` tool is greyed out, word for word, spelled out beside the sentences so a check can hold
// both the summoned toolbox and the add toolbox at the foot of the document to the same words. One
// greyed tool's whole tooltip is `reasonThen(reason, sentence)` — the reason, then that toolbox's own
// sentence.
const FILE_ACCESS_REASONS = {
  'add-file': 'File attachments require File System Access',
  'add-screenshot': 'Adding screenshots requires File System Access',
};
const reasonThen = (reason, sentence) => `${reason}. ${sentence}`;

// The three sentences the section add family carries, one per verb, keyed by the verb's action so the
// tables below can read them the way the app does.
const SECTION_ADD_SENTENCES = {
  'add-section-top': ADD_TOP_LEVEL_SECTION,
  'add-section-sub': ADD_IN_SECTION,
  'add-section-sib': ADD_BESIDE_SECTION,
};

// What a toolbox of each owner kind says, tool by tool, spelled out rather than derived.
const SECTION_SENTENCES = Object.fromEntries(
  SECTION_TOOLBOX_ADD_VERBS.map((action) => [action, SECTION_ADD_SENTENCES[action] || ADD_AFTER_CURRENT]),
);
const ROW_SENTENCES = Object.fromEntries(
  ROW_ADD_VERBS.map((action) => [action, ADD_AFTER_CURRENT]),
);
// .scratch/section-add-family/07 (spec D4): the toolbox of a comment, code, property, file or URL row
// holds the section add family too, so its nine + tools are spelled out here. What each says is the same
// nine sentences a section toolbox says — the family is one family across the surfaces, and only the
// element it reads is different. The strip of images keeps the six content adds it has always had.
const ROW_TOOLBOX_SENTENCES = {
  'add-comment': ADD_AFTER_CURRENT, 'add-code': ADD_AFTER_CURRENT,
  'add-property': ADD_AFTER_CURRENT, 'add-screenshot': ADD_AFTER_CURRENT,
  'add-file': ADD_AFTER_CURRENT, 'add-url': ADD_AFTER_CURRENT,
  ...SECTION_ADD_SENTENCES,
};

/**
 * The tooltip of one named tool of a toolbox, read the way an author reads it: the `title` text that
 * appears on hover. A tool with no tooltip reads as the empty string.
 */
function tip(palette, action) {
  const tool = palette.querySelector(`:scope > button[data-action="${action}"]`);
  assert.ok(tool, `the toolbox offers a ${action} tool`);
  return tool.title;
}

/**
 * The `+` tools of a toolbox, in the order it offers them. A check names the verbs it expects, so
 * "every `+` tool" stays a claim about the whole surface rather than about a list a check invented.
 */
const addToolsOf = (palette) =>
  [...palette.querySelectorAll(':scope > button')]
    .filter((tool) => tool.dataset.action.startsWith('add-'));

/** Every tool of a toolbox that is not an add, likewise read back to make the exclusion visible. */
const otherToolsOf = (palette) =>
  [...palette.querySelectorAll(':scope > button')]
    .filter((tool) => !tool.dataset.action.startsWith('add-'));

test('every + tool of a section toolbox says it lands after the element that owns its toolbox', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'), { fs });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  assert.deepEqual(addToolsOf(palette).map((tool) => tool.dataset.action),
    SECTION_TOOLBOX_ADD_VERBS,
    'the section toolbox offers exactly these nine + tools — the section add family at the head and '
    + 'the six content adds behind it — and every one of them is read below');
  assert.equal(addToolsOf(palette).filter((tool) => tool.disabled).length, 0,
    'with file access available every one of them is a live tool, so this reads the sentence a tool '
    + 'offers rather than the reason a tool is greyed out');

  for (const action of SECTION_TOOLBOX_ADD_VERBS) {
    assert.equal(tip(palette, action), SECTION_SENTENCES[action],
      `${action} says its own sentence`);
  }
  for (const action of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
    assert.notEqual(tip(palette, action), ADD_AFTER_CURRENT,
      `${action} carries a sentence of its own, not the content one`);
  }
  assert.equal(new Set(SECTION_TOOLBOX_ADD_VERBS.map((action) => tip(palette, action))).size, 4,
    'and the nine tools say exactly four different things: the shared content sentence and one per '
    + 'verb of the section add family');
});

// The sentence is owner-agnostic on purpose. Every kind of content row that can own a toolbox is swept
// here — comment, code, property, file and URL — because its six content `+` tools are the same six, "the
// current element" is the row the author pointed at whichever kind of row it is, its three section tools
// say what they say from a heading, and the tools that are not adds (soft-wrap on a code row, rename and
// edit on a file row) still say nothing of their own.
test('every kind of content row gives its content adds the shared sentence, its section tools theirs, '
  + 'and its other tools none', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + PROPERTY_ROW + FILE_ROW, { fs });
  const body = bodyOf(app.section);
  const [commentRow, codeRow, propertyRow, fileRow] = [...body.children].slice(0, 4);
  toolboxTool(app.window, commentRow.querySelector(':scope > .ev-comment-text'), 'add-url', 'row').click();
  const urlRow = body.querySelector(':scope > .ev-url');
  assert.ok(urlRow, 'the URL row a row toolbox just made is the fifth owner this check sweeps');
  // A fresh URL row is still in its editor, which is not content a pointer is pressed on. Committing it
  // is what makes the row an owner, the same as any other row.
  const urlInput = urlRow.querySelector('.ev-url-input');
  urlInput.value = 'https://evidence.example/owner';
  urlInput.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  urlInput.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const urlLink = urlRow.querySelector(':scope > .ev-url-link');
  assert.ok(urlLink, 'the committed URL row shows a link, and that is what this check points at');
  // The row the app just made carries an always-visible toolbox mounted on it, exactly as an authored
  // row does, and that toolbox is not the one this ticket gives a sentence to.
  const mountedUrlToolbox = urlRow.querySelector(':scope > .ev-controls');
  assert.ok(mountedUrlToolbox, 'the committed URL row arrives with a toolbox mounted on it');
  assert.equal(mountedUrlToolbox.hasAttribute('data-section-palette'), false,
    'and it is the always-visible kind, not the toolbox an author summons');
  assert.deepEqual(
    [...mountedUrlToolbox.querySelectorAll(':scope > button')].filter((tool) => tool.title !== ''),
    [], 'and none of its tools says where its content would land');

  const owners = [
    ['comment row', commentRow.querySelector(':scope > .ev-comment-text')],
    ['code row', codeRow.querySelector(':scope > .ev-code-text')],
    ['property row', propertyRow.querySelector(':scope > .ev-prop-key')],
    ['file row', fileRow.querySelector(':scope > a')],
    ['URL row', urlLink],
  ];
  for (const [kind, pressed] of owners) {
    const toolbox = toolboxOver(app.window, pressed, kind);
    assert.deepEqual(addToolsOf(toolbox).map((tool) => tool.dataset.action).sort(),
      Object.keys(ROW_TOOLBOX_SENTENCES).sort(),
      `a ${kind}'s toolbox offers these nine + tools — the six content adds and the three of the `
      + 'section add family — and nothing else (the order they are offered in is not what this check reads)');
    assert.equal(addToolsOf(toolbox).filter((tool) => tool.disabled).length, 0,
      `with file access available every + tool of a ${kind}'s toolbox is a live tool, so the sentences `
      + 'read below are not the reason a greyed tool says instead');
    for (const tool of addToolsOf(toolbox)) {
      assert.equal(tool.title, ROW_TOOLBOX_SENTENCES[tool.dataset.action],
        `${kind}'s ${tool.dataset.action} says the same thing it says from a section heading`);
    }
    for (const tool of addToolsOf(toolbox).filter((candidate) => candidate.dataset.action.startsWith('add-section-'))) {
      assert.notEqual(tool.title, ADD_AFTER_CURRENT,
        `${kind}'s ${tool.dataset.action} carries a sentence of its own, not the content one`);
    }
    for (const tool of otherToolsOf(toolbox)) {
      assert.equal(tool.title, '', `${kind}'s ${tool.dataset.action} keeps the tooltip it had — none`);
    }
  }
});

test('the toolbox over a strip of images gives its + tools the same sentence', () => {
  const fs = createFileSystemEnv();
  const app = appWithLeadingStrip({ fs });
  const palette = toolboxOver(app.window, app.strip, 'strip');

  assert.deepEqual(addToolsOf(palette).map((tool) => tool.dataset.action).sort(),
    [...ROW_ADD_VERBS].sort(),
    'a strip toolbox offers the same six + tools a row toolbox does');
  for (const action of ROW_ADD_VERBS) {
    assert.equal(tip(palette, action), ADD_AFTER_CURRENT,
      `${action} says "the current element" of a whole strip, which is what it lands after`);
  }
});

test('the toolbox over a single picture gives its + tools the same sentence', () => {
  const fs = createFileSystemEnv();
  const app = appWithLeadingStrip({ fs });
  const [picture] = [...app.strip.querySelectorAll(':scope > .ev-screenshot')];
  // .scratch/image-add-tools/02 (spec D7): the picture's own toolbox opens over its image.
  const palette = toolboxOver(app.window, picture.querySelector(':scope > .ev-img'), 'picture');

  assert.deepEqual(addToolsOf(palette).map((tool) => tool.dataset.action),
    ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'],
    'a picture toolbox offers the six + tools every other content row offers, in the same order, with '
    + '`.scratch/image-add-tools/05` and `06` filling its left column out of the one shared list');
  for (const action of ROW_ADD_VERBS) {
    assert.equal(tip(palette, action), ADD_AFTER_CURRENT,
      `${action} says "the current element" of one picture inside a strip, which is what it lands after — `
      + 'a content add says the shared sentence on this surface too');
  }
});

// Nothing else about the toolbox changes: the tools that are not adds keep the tooltip they had, which
// outside fallback mode is none at all.
test('the sentence stays off the tools of a summoned toolbox that are not adds', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + NESTED_SECTION('Inner'), { fs });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  assert.deepEqual(otherToolsOf(palette).map((tool) => tool.dataset.action),
    ['copy', 'copy-element', 'paste-after', 'paste-here', 'delete'],
    'the section toolbox holds these five tools besides its + tools');
  for (const tool of otherToolsOf(palette)) {
    assert.equal(tool.title, '', `${tool.dataset.action} keeps the tooltip it had — none`);
  }
});

test('a picture toolbox keeps its size, alignment and file tools free of the sentence', () => {
  const fs = createFileSystemEnv();
  const app = appWithLeadingStrip({ fs });
  const [picture] = [...app.strip.querySelectorAll(':scope > .ev-screenshot')];
  // .scratch/image-add-tools/02 (spec D7): the picture's own toolbox opens over its image.
  const palette = toolboxOver(app.window, picture.querySelector(':scope > .ev-img'), 'picture');

  assert.deepEqual(otherToolsOf(palette).map((tool) => tool.dataset.action),
    ['size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
      'size-original', 'standalone', 'open-image', 'rename-file', 'paste-after', 'delete'],
    'a picture toolbox carries these twelve tools beside its one + tool');
  for (const tool of otherToolsOf(palette)) {
    assert.equal(tool.title, '', `${tool.dataset.action} keeps the tooltip it had — none`);
  }
});

// The sentence rides the toolbox, not the element it happens to be pointing at: re-owning the toolbox
// either keeps its buttons (the tool list is the same) or rebuilds them (a different owner kind offers
// different tools), and the `+` tools carry it either way.
test('the sentence survives the toolbox being re-owned and having its tools rebuilt', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + authoredSection('Inner', CODE_ROW), { fs });
  const inner = bodyOf(app.section).querySelector(':scope > .ev-section');
  const heading = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');
  const said = (toolbox) => Object.fromEntries(
    addToolsOf(toolbox).map((tool) => [tool.dataset.action, tool.title]),
  );

  const onOuter = toolboxOver(app.window, heading(app.section), 'section heading');
  assert.deepEqual(said(onOuter), SECTION_SENTENCES,
    'the outer heading\'s toolbox carries a sentence on each of its nine + tools');
  const commentTool = onOuter.querySelector(':scope > button[data-action="add-comment"]');

  // A second section heading: the same tool list, so the toolbox is re-owned without being rebuilt —
  // and its unchanged buttons are the ones that have to keep what they were given.
  const onInner = toolboxOver(app.window, heading(inner), 'subsection heading');
  assert.equal(onInner.querySelector(':scope > button[data-action="add-comment"]'), commentTool,
    'the very same + comment tool — the toolbox was re-owned, not rebuilt');
  assert.deepEqual(said(onInner), SECTION_SENTENCES,
    'every + tool still says the same thing it said under the first heading');

  // A row owner: a different tool list, so the tools really are replaced.
  const row = bodyOf(app.section).firstElementChild;
  const onRow = toolboxOver(app.window, row.querySelector(':scope > .ev-comment-text'), 'row');
  assert.notEqual(onRow.querySelector(':scope > button[data-action="add-comment"]'), commentTool,
    'the row\'s toolbox rebuilt its tools for the new owner kind');
  assert.deepEqual(said(onRow), ROW_TOOLBOX_SENTENCES,
    'and each of the nine rebuilt + tools — the six content adds and the section add family a row '
    + 'toolbox offers too — carries its sentence');

  // Back to a heading, where the section add family is offered again.
  const again = toolboxOver(app.window, heading(app.section), 'section heading');
  assert.deepEqual(said(again), SECTION_SENTENCES,
    'and re-owning it back to a heading leaves all nine sentences exactly as they were');
});

// The other half of the scoping: the toolboxes the app mounts on authored rows hold the same tools as the
// summoned toolbox of those rows, on the same rows, and they say nothing, because they sit on top of the
// row they already extend.
test('the toolboxes mounted on authored rows carry no sentence at all', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + PROPERTY_ROW + FILE_ROW, { fs });
  // Every toolbox mounted on a row, whatever kind of row it is: the selector asks the document
  // rather than naming row kinds, so a mounted toolbox cannot slip past this check by being of a
  // kind the check never thought of. The summoned toolbox and the foot add toolbox hang off
  // `#evidence` itself, so they are outside it by construction.
  const mounted = [...app.document.querySelectorAll('#evidence .ev-body .ev-controls')];
  assert.equal(mounted.length, 4, 'each authored row arrives with its own toolbox mounted on it');
  assert.equal(mounted.filter((controls) => controls.hasAttribute('data-section-palette')).length, 0,
    'and not one of them is the toolbox this ticket gives a sentence to');
  for (const controls of mounted) {
    const tools = [...controls.querySelectorAll(':scope > button')];
    assert.deepEqual(tools.filter((tool) => tool.dataset.action.startsWith('add-'))
      .map((tool) => tool.dataset.action).sort(), Object.keys(ROW_TOOLBOX_SENTENCES).sort(),
    `and each offers the nine + tools the summoned toolbox of a row offers, beside the row's own tools`);
    for (const tool of tools) {
      assert.equal(tool.title, '',
        `${tool.dataset.action} on the row it extends says nothing of its own`);
    }
  }
});

// .scratch/section-palette-head-adds/10 rewrote this check and the one below it: what a greyed tool of a
// summoned toolbox says is no longer the reason alone but the reason *then* the sentence, which is what
// the spec's Tooltips and Testing Decisions ask for. 09 pinned the reason alone because composing them
// here would have moved the gating checks early; the composition is this ticket, so these two now pin it.
test('a + tool that is unavailable keeps its reason, and gains the sentence behind it', () => {
  const app = loadSectionWithBody(COMMENT_ROW, { fileSystemAccess: false });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  for (const [action, reason] of Object.entries(FILE_ACCESS_REASONS)) {
    const tool = palette.querySelector(`:scope > button[data-action="${action}"]`);
    assert.ok(tool, `the section toolbox still offers ${action}`);
    assert.equal(tool.disabled, true, `${action} is greyed out without file access`);
    assert.equal(tool.title, reasonThen(reason, ADD_AFTER_CURRENT),
      `${action} says the reason it said before, and the sentence now follows it`);
  }
  assert.equal(tip(palette, 'add-comment'), ADD_AFTER_CURRENT,
    'while a tool of the same toolbox that is available carries the sentence alone');
});

// The same rule read the other way round, on a toolbox that outlives the change: losing file access
// while a toolbox is open rewrites the hover text of the tool that went grey — reason, then sentence —
// and leaves the sentence on the tool that stayed live. Nothing here rebuilds the toolbox: the app
// refreshed the availability of a button that was already in the DOM, and that refresh is what wrote the
// new tooltip.
test('a toolbox that outlives the loss of file access rewrites only the tool that went grey', async () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW, { fs });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  assert.equal(tip(palette, 'add-file'), ADD_AFTER_CURRENT,
    'the + file tool starts out live, and carrying the sentence');
  assert.equal(tip(palette, 'add-screenshot'), ADD_AFTER_CURRENT,
    'and so does the + screenshot tool');

  // Declining the folder picker is how the app falls back to download-only saving, and the fallback is
  // what takes the file add away from an author.
  fs.env.declineNextPicker = true;
  app.document.getElementById('save-btn').click();
  await waitFor(() => palette.querySelector(':scope > button[data-action="add-file"]').disabled);

  assert.equal(tip(palette, 'add-file'),
    reasonThen(FILE_ACCESS_REASONS['add-file'], ADD_AFTER_CURRENT),
    'the tool that went grey says why, and says where its content would have gone');
  assert.equal(tip(palette, 'add-screenshot'), ADD_AFTER_CURRENT,
    'while the tool that stayed live kept its sentence through the refresh');
});

// The add toolbox at the foot of the document keeps its own copy, which has to describe a landing spot
// that depends on the focus. test/add-content.test.js pins those strings verbatim; this guard says only
// that 09 did not reach them.
test('the add toolbox at the foot of the document keeps its own longer tooltips', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW, { fs });
  for (const action of SECTION_BODY_ADD_TOOLS) {
    const sentence = endAddButton(app.document, action).title;
    assert.match(sentence, /focused|document/,
      `${action} in the foot toolbox still describes a focus-dependent landing spot`);
    assert.notEqual(sentence, ADD_AFTER_CURRENT,
      `and it is not the summoned toolbox\'s sentence for ${action}`);
  }
});

test('none of the sentences reaches the saved document', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW, { fs });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  assert.equal(tip(palette, 'add-comment'), ADD_AFTER_CURRENT,
    'the live toolbox does carry the sentence, so the save below has something to leave out');

  const saved = app.window.__evidence.serialize();
  const savedEvidence = new JSDOM(saved).window.document.querySelector('#evidence');

  assert.ok(savedEvidence.innerHTML.includes('ev-comment'),
    'the saved evidence root is the document, not an empty shell');
  assert.ok([ADD_AFTER_CURRENT, ADD_TOP_LEVEL_SECTION, ADD_IN_SECTION, ADD_BESIDE_SECTION]
    .every((sentence) => !savedEvidence.innerHTML.includes(sentence)),
    'and not one of the toolbox\'s sentences — the content one or any of the three section ones — '
    + 'appears anywhere in the saved evidence root');
  assert.equal(savedEvidence.querySelector('[data-section-palette]'), null,
    'and the toolbox that carries them is chrome, stripped with every other toolbox');
});

// The sentence is `title` text and nothing else: the label span, the icon and the absence of an
// aria-label are what name these buttons, and a title on a button whose own text names it does not
// change that name.
test('the sentence is hover text only: labels, icons and accessible names are untouched', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW, { fs });
  const palette = toolboxOver(
    app.window,
    app.section.querySelector(':scope > .ev-title > .ev-title-text'),
    'section heading',
  );
  const LABELS = {
    'add-comment': '+ comment', 'add-code': '+ code',
    'add-property': '+ property', 'add-screenshot': '+ screenshot', 'add-file': '+ file',
    'add-url': '+ url',
    // .scratch/section-add-family/03: the three verbs of the section add family, by their labels.
    'add-section-top': '+ section: top', 'add-section-sub': '+ section: sub',
    'add-section-sib': '+ section: sib',
  };
  for (const tool of addToolsOf(palette)) {
    assert.equal(tool.getAttribute('aria-label'), null,
      `${tool.dataset.action} is still named by its own label, not by a name this ticket wrote`);
    assert.equal(tool.querySelector(':scope > .ev-action-label').textContent, LABELS[tool.dataset.action],
      'and that label reads as it always did');
    assert.ok(tool.querySelector(':scope > .ev-action-icon'), 'with its icon still drawn beside it');
  }
});



// ---------------------------------------------------------------------------
// .scratch/section-palette-head-adds/10: where a browser cannot attach a file or save a screenshot, the
// `+ file` and `+ screenshot` tools of a summoned toolbox are greyed out, and their hover text now says
// both things, in this order: the reason the tool is unavailable, then the sentence saying where its
// content would have gone. The reason is the app's existing one, word for word — the same two strings the
// add toolbox at the foot of the document already puts ahead of its own, longer sentence — so the only
// thing that changes at this surface is what follows it. The tooltip is written by the same code that
// enables and disables the button, so it is recomputed on every availability change, in every toolbox
// that holds one. Gating itself is untouched: which browser greys which tool, and the button's disabled
// state, are exactly as they were. The two reason strings and `reasonThen` sit beside the two sentences
// above, where ticket 09's rewritten checks read them too.

/** The heading of a section — the element whose toolbox this feature summons. */
const headingOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

test('a greyed + file or + screenshot of a section toolbox says why first, then where its content '
  + 'would have gone', () => {
  const app = loadSectionWithBody(COMMENT_ROW, { fileSystemAccess: false });
  const palette = toolboxOver(app.window, headingOf(app.section), 'section heading');
  for (const action of ['add-file', 'add-screenshot']) {
    const tool = palette.querySelector(`:scope > button[data-action="${action}"]`);
    assert.ok(tool, `the section toolbox still offers a ${action} tool`);
    assert.equal(tool.disabled, true,
      `${action} is greyed out where the browser cannot reach the file system — the state its wording `
      + 'is read in, and unchanged by the sentence now sitting behind it');
    assert.equal(tool.title, reasonThen(FILE_ACCESS_REASONS[action], ADD_AFTER_CURRENT),
      `${action} says its reason whole, then the sentence, in that order — the reason leads and is `
      + 'carried exactly once, and the new sentence never pushes the warning off the button');
  }
  assert.equal(tip(palette, 'add-comment'), ADD_AFTER_CURRENT,
    'a tool of the same toolbox that the browser can offer says the sentence alone, with no reason ahead '
    + 'of it');
});

// The same two tools in a browser that can reach the file system: the reason is nowhere in their hover
// text, because a reason is only ever said by the code that greys the tool out. Read as the pair the box
// asks for — the composition appears and disappears with availability, and never with anything else.
test('a + file or + screenshot the browser can offer carries the sentence alone, with no reason in '
  + 'front of it', () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW, { fs });
  const palette = toolboxOver(app.window, headingOf(app.section), 'section heading');
  for (const action of ['add-file', 'add-screenshot']) {
    const tool = palette.querySelector(`:scope > button[data-action="${action}"]`);
    assert.equal(tool.disabled, false,
      `${action} is a live tool in a browser with File System Access`);
    assert.equal(tip(palette, action), ADD_AFTER_CURRENT,
      `${action} says the sentence and nothing before it`);
    for (const reason of Object.values(FILE_ACCESS_REASONS)) {
      assert.ok(!tool.title.includes(reason),
        `and ${action} says no reason it has no need of — not even "${reason}"`);
    }
  }
});

/**
 * The `+` tools of a toolbox as `action → hover text`, the read ticket 09's tables are written in.
 */
const said = (toolbox) => Object.fromEntries(
  addToolsOf(toolbox).map((tool) => [tool.dataset.action, tool.title]),
);

/**
 * What ticket 09's table for an owner kind becomes in a browser that cannot reach the file system: the
 * two tools that need it lead with their reason, every other tool says the sentence it said before.
 * Derived once from 09's own table, so this can only disagree with 09 about the two greyed tools.
 */
const greyedSentences = (sentences) => Object.fromEntries(Object.entries(sentences).map(
  ([action, sentence]) => [action, FILE_ACCESS_REASONS[action]
    ? reasonThen(FILE_ACCESS_REASONS[action], sentence)
    : sentence],
));

// .scratch/image-add-tools/05 and 06: a picture's toolbox holds the whole content-add list now. Only
// `+ screenshot` and `+ file` need a file system, so only those two lead with a reason in a browser that
// cannot reach one; the other four stay sayable and say the plain sentence.
const PICTURE_SENTENCES = { ...ROW_SENTENCES };

// The composition is not specific to a heading. Every owner kind's toolbox holds the six content adds, the
// sentence behind the reason is the one sentence this surface has for all of them, and the tools the
// browser can still offer say exactly what they said before this ticket.
test('every owner kind puts the reason ahead of the sentence on the tools this browser cannot offer', () => {
  const app = appWithLeadingStrip({ fileSystemAccess: false });
  // .scratch/image-add-tools/02 (spec D7): the picture's own toolbox opens over its image.
  const pictureImage = app.strip.querySelector(':scope > .ev-screenshot > .ev-img');
  const commentText = app.body.querySelector(':scope > .ev-comment > .ev-comment-text');

  const expected = [
    ['section heading', headingOf(app.section), greyedSentences(SECTION_SENTENCES)],
    ['strip', app.strip, greyedSentences(ROW_SENTENCES)],
    ['comment row', commentText, greyedSentences(ROW_TOOLBOX_SENTENCES)],
    ['picture', pictureImage, greyedSentences(PICTURE_SENTENCES)],
  ];
  for (const [kind, pressed, sentences] of expected) {
    const toolbox = toolboxOver(app.window, pressed, kind);
    assert.deepEqual(said(toolbox), sentences,
      `a ${kind}'s toolbox leads each greyed + tool with its reason, and says the plain sentence on `
      + 'every + tool it can still offer');
    assert.ok(addToolsOf(toolbox).some((tool) => tool.disabled),
      `and a ${kind}'s toolbox really does hold a greyed tool in this browser, so the read above is not `
      + 'vacuous');
  }
});

// The box this ticket is really about, read across the whole document at once: the hover text is written
// by the code that greys the tools out, so the one refresh that falls the document back to download-only
// saving recomputes it everywhere a greyed tool sits — the toolbox the author summoned, the toolboxes
// mounted on authored rows, and the add toolbox at the foot of the document — without a single toolbox
// being rebuilt. Each surface keeps its own wording: reason-then-sentence at the summoned toolbox, the
// reason alone where a toolbox has never said anything else, and the foot toolbox's own longer sentence
// behind its reason. The foot toolbox's live sentence is the one add-content.test.js pins verbatim.
test('the refresh that greys these tools out recomputes their hover text in every toolbox that holds '
  + 'one', async () => {
  const fs = createFileSystemEnv();
  const app = loadSectionWithBody(COMMENT_ROW + FILE_ROW, { fs });
  const palette = toolboxOver(app.window, headingOf(app.section), 'section heading');
  const mountedToolboxes = [...bodyOf(app.section).querySelectorAll(':scope > .ev-comment > .ev-controls, '
    + ':scope > .ev-file > .ev-controls')];
  assert.equal(mountedToolboxes.length, 2,
    'both authored rows arrive with a toolbox mounted on them');

  const liveFootSentences = {};
  for (const action of ['add-file', 'add-screenshot']) {
    assert.equal(tip(palette, action), ADD_AFTER_CURRENT,
      `the summoned toolbox starts out offering ${action}, sentence and nothing before it`);
    for (const mounted of mountedToolboxes) {
      assert.equal(tip(mounted, action), '',
        `and the toolbox mounted on the row beside it says nothing about ${action}`);
    }
    liveFootSentences[action] = endAddButton(app.document, action).title;
    assert.match(liveFootSentences[action], /focused|document/,
      `the foot toolbox's live ${action} sentence describes a focus-dependent landing spot`);
  }

  fs.env.declineNextPicker = true;
  app.document.getElementById('save-btn').click();
  // Wait on the state, not the wording: every `+ file` in the document going grey at once is the refresh
  // this check is about, and the wording is what it reads afterwards.
  await waitFor(() => [...app.document.querySelectorAll('[data-action="add-file"]')]
    .every((tool) => tool.disabled));

  for (const [action, reason] of Object.entries(FILE_ACCESS_REASONS)) {
    const tools = [...app.document.querySelectorAll(`[data-action="${action}"]`)];
    assert.equal(tools.length, 2 + mountedToolboxes.length,
      'the foot toolbox, the summoned toolbox and the toolbox mounted on each authored row hold one of '
      + 'these tools, and every one of them is read below — not just the one in the toolbox that changed');
    const greyedOut = action === 'add-file';
    for (const tool of tools) {
      assert.equal(tool.disabled, greyedOut,
        greyedOut
          ? `every ${action} in the document went grey together, because falling back to downloads is `
            + 'what took the file add away'
          : `and falling back to downloads leaves ${action} live: the browser can still take a screenshot, `
            + 'so no reason belongs on it');
    }
    const recomputed = greyedOut ? reasonThen(reason, ADD_AFTER_CURRENT) : ADD_AFTER_CURRENT;
    const how = greyedOut
      ? 'to reason-then-sentence'
      : 'the sentence alone, with no reason written over a tool it can still offer';
    assert.equal(tip(palette, action), recomputed,
      `the summoned toolbox recomputed its ${action} to ${how}`);
    for (const mounted of mountedToolboxes) {
      assert.equal(tip(mounted, action), greyedOut ? reason : '',
        `while the toolbox mounted on a row still says only ${greyedOut ? 'why its ' + action
          + ' is unavailable' : 'nothing at all about it'}`);
    }
    assert.equal(endAddButton(app.document, action).title, greyedOut
      ? reasonThen(reason, liveFootSentences[action])
      : liveFootSentences[action],
      `and the foot toolbox put the same reason ahead of the sentence it already carried for ${action}`);
  }
});

// Gating, pinned at the same seam so the new wording cannot be mistaken for it and cannot have moved it.
// In a browser that can reach the file system nothing of a toolbox is greyed; in one that cannot, exactly
// the two tools that need it are — at the summoned toolbox, at a row's toolbox and at the foot add
// toolbox. That is the split the app had before this ticket, read back as a set.
test('the greyed set is still exactly the two file-access tools, in the browsers that always greyed them', () => {
  const fs = createFileSystemEnv();
  const capable = loadSectionWithBody(COMMENT_ROW + FILE_ROW, { fs });
  const incapable = loadSectionWithBody(COMMENT_ROW + FILE_ROW, { fileSystemAccess: false });

  // The `+` tools only: a file row's toolbox greys its rename and delete tools in fallback mode too, and
  // that gating is pinned by test/rename-file.test.js and test/file-attachment-controls.test.js, untouched
  // by this ticket.
  const greyedIn = (app, kind, pressed) => {
    const toolbox = toolboxOver(app.window, pressed, kind);
    return [...toolbox.querySelectorAll(':scope > button')]
      .filter((tool) => tool.dataset.action.startsWith('add-') && tool.disabled)
      .map((tool) => tool.dataset.action);
  };

  assert.deepEqual(greyedIn(capable, 'section heading', headingOf(capable.section)), [],
    'a browser with File System Access greys nothing of a section toolbox');
  assert.deepEqual(greyedIn(capable, 'file row',
    bodyOf(capable.section).querySelector(':scope > .ev-file > a')), [],
    'and nothing of a file row\'s toolbox');
  assert.deepEqual([...capable.document.querySelectorAll('.ev-end-add-toolbox > button')]
    .filter((tool) => tool.disabled).map((tool) => tool.dataset.action), [],
    'and nothing of the add toolbox at the foot of the document');

  const needsFileAccess = ['add-screenshot', 'add-file'];
  assert.deepEqual(greyedIn(incapable, 'section heading', headingOf(incapable.section)), needsFileAccess,
    'without File System Access a section toolbox greys exactly its + screenshot and + file, in the order '
    + 'it offers them');
  assert.deepEqual(greyedIn(incapable, 'file row',
    bodyOf(incapable.section).querySelector(':scope > .ev-file > a')), needsFileAccess,
    'and so does a file row\'s toolbox');
  assert.deepEqual([...incapable.document.querySelectorAll('.ev-end-add-toolbox > button')]
    .filter((tool) => tool.disabled).map((tool) => tool.dataset.action), needsFileAccess,
    'and the add toolbox at the foot of the document, whose two tools carry the same reasons');
});

// The two surfaces, side by side in one check: each greyed tool leads with the app's one reason for it —
// the same words, because it is the same string — and then says its own sentence. The foot toolbox's
// sentences are pinned verbatim in test/add-content.test.js; read here they are the live sentence of a
// browser that can reach the file system, so what this check says is that both surfaces put the reason
// ahead of whatever they say, in the same shape.
test('both surfaces compose the same reason ahead of their own sentence', () => {
  const fs = createFileSystemEnv();
  const capable = loadSectionWithBody(COMMENT_ROW, { fs });
  const liveFootSentences = Object.fromEntries(Object.keys(FILE_ACCESS_REASONS)
    .map((action) => [action, endAddButton(capable.document, action).title]));

  const incapable = loadSectionWithBody(COMMENT_ROW, { fileSystemAccess: false });
  const palette = toolboxOver(incapable.window, headingOf(incapable.section), 'section heading');
  for (const [action, reason] of Object.entries(FILE_ACCESS_REASONS)) {
    assert.equal(endAddButton(incapable.document, action).title, reasonThen(reason, liveFootSentences[action]),
      `the foot toolbox's greyed ${action} is its reason, then the sentence it says when the tool is live`);
    assert.equal(tip(palette, action), reasonThen(reason, ADD_AFTER_CURRENT),
      `and the summoned toolbox's greyed ${action} is that same reason, then its own sentence`);
  }
});
