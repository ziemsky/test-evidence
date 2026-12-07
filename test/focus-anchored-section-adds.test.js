import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, addFirstSection, sectionAction, endAddAction, createFileSystemEnv, pasteImage,
  stubImagePipeline, waitFor, subsectionAfterContent,
} from './helpers.js';

// .scratch/focus-anchored-adds/07 (spec A2, section row of the rule table): a focused
// section title anchors an add on the *section*, and every content add starts that
// section instead of ending it. The author clicks a section's own heading because they
// are working on the section as a whole, and writing it top-to-bottom then puts each new
// comment, snippet, property, file, URL or pending screenshot at the head of its body —
// before the rows that are already there, before any child section, and never down the
// deepest trailing subsection. A nested subsection's title says the same thing about
// that subsection, an empty body takes the add as its only child, and a focused *row*
// stays a row anchor exactly as the earlier tickets have it.
//
// Seam (the one the add-content, add-section-buttons and the row-after-add suites use):
// focus a content field, click the toolbox button, and read a section body's children as
// a class-name list. Placement is read off the live DOM; nothing here reaches for the
// remembered anchor or any other bookkeeping.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly and
// never assumes where the click left focus. What a real click does to a section title —
// the caret really lands in the title text — is pinned in real Chromium by
// test/focus-anchored-section-adds.chromium.js.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const rowsIn = (body, rowClass) => [...body.querySelectorAll(`:scope > .${rowClass}`)];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

const pendingIn = (document) => [...document.querySelectorAll('#evidence .ev-screenshot-pending')];

/** The document title: focusing it is how the app holds no anchor at all. */
const docTitle = (document) => document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');

/**
 * A document with sections at two levels, so "the body of the section whose title is
 * focused", "the body around it" and "the end of the document" are three provably
 * different places:
 *
 *   Outer (title focused in the anchored checks) — comment, code, and a subsection
 *   Inner   — comment, code
 *   Ending — comment, and a subsection Trailing that ends the document, so the
 *            ending-section fallback lands there and nowhere else.
 */
function buildDocument(document) {
  const outer = addFirstSection(document);
  sectionAction(outer, 'add-comment').click();
  // The code row comes from the comment's own toolbox, which adds after the row it was opened
  // on. A section toolbox's `+ code` now starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this shape wants it below the comment.
  sectionAction(rowsIn(bodyOf(outer), 'ev-comment')[0], 'add-code').click();
  const inner = subsectionAfterContent(outer);
  sectionAction(inner, 'add-comment').click();
  sectionAction(rowsIn(bodyOf(inner), 'ev-comment')[0], 'add-code').click();
  endAddAction(document, 'add-section-top');
  const ending = [...document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(ending, 'add-comment').click();
  const trailing = subsectionAfterContent(ending);
  sectionAction(trailing, 'add-comment').click();
  return { outer, inner, ending, trailing };
}

const OUTER = ['ev-comment', 'ev-code', 'ev-section'];
const INNER = ['ev-comment', 'ev-code'];
const ENDING = ['ev-comment', 'ev-section'];
const TRAILING = ['ev-comment'];

/** The five body-level adds this ticket anchors on a section, and what each creates. */
const ADDS = [
  { action: 'add-comment', label: '+ comment', rowClass: 'ev-comment' },
  { action: 'add-code', label: '+ code', rowClass: 'ev-code' },
  { action: 'add-property', label: '+ property', rowClass: 'ev-property' },
  { action: 'add-url', label: '+ URL', rowClass: 'ev-url' },
  { action: 'add-file', label: '+ file', rowClass: 'ev-file', file: true },
];

/** Plus `+ screenshot`, whose answer a section anchor changed too: a pending shot. */
const ALL_ADDS = ADDS.concat([
  { action: 'add-screenshot', label: '+ screenshot', rowClass: 'ev-screenshot-pending' },
]);

// ---------------------------------------------------------------------------
// A focused section title starts its section.
// ---------------------------------------------------------------------------

for (const { action, label, rowClass, file } of ADDS) {
  test(`a focused section title puts ${label} first in that section body`, async () => {
    const fs = file ? createFileSystemEnv() : null;
    const { window, document } = loadApp(undefined, fs ? { fs } : {});
    const { outer, inner, ending, trailing } = buildDocument(document);
    const outerBody = bodyOf(outer);
    assert.deepEqual(classList(outerBody), OUTER, 'Outer holds two rows and a child section');

    titleOf(outer).focus();
    if (fs) fs.env.sourceFile = new window.File(['section bytes'], 'at-the-start.json');
    endAddAction(document, action);
    if (file) await waitFor(() => rowsIn(outerBody, 'ev-file').length === 1);

    assert.deepEqual(classList(outerBody), [rowClass, ...OUTER],
      `${label} became the body's first child, ahead of its rows and its child section`);
    assert.equal(outerBody.firstElementChild.className, rowClass,
      `${label} is the first thing under the focused heading`);
    assert.deepEqual(classList(bodyOf(inner)), INNER, `${label} did not go into the child section`);
    assert.deepEqual(classList(bodyOf(ending)), ENDING, `${label} left the rest of the document alone`);
    assert.deepEqual(classList(bodyOf(trailing)), TRAILING,
      `${label} did not go down the trailing subsection the fallback would have picked`);
  });
}

// A nested subsection's title says the same thing about that subsection: the body it
// opens is the one it owns, not the body its heading sits in.
for (const { action, label, rowClass, file } of ALL_ADDS) {
  test(`a focused subsection title puts ${label} first in its own body`, async () => {
    const fs = file ? createFileSystemEnv() : null;
    const { window, document } = loadApp(undefined, fs ? { fs } : {});
    const { outer, inner, ending, trailing } = buildDocument(document);
    assert.deepEqual(classList(bodyOf(outer)), OUTER, 'Inner sits inside Outer');

    titleOf(inner).focus();
    if (fs) fs.env.sourceFile = new window.File(['subsection bytes'], 'subsection.json');
    endAddAction(document, action);
    if (file) await waitFor(() => rowsIn(bodyOf(inner), 'ev-file').length === 1);

    assert.deepEqual(classList(bodyOf(inner)), [rowClass, ...INNER],
      `${label} opened the subsection the author was working in`);
    assert.equal(bodyOf(inner).firstElementChild.className, rowClass,
      `${label} is the subsection's first child`);
    assert.deepEqual(classList(bodyOf(outer)), OUTER, `${label} did not land in the section around it`);
    assert.deepEqual(classList(bodyOf(ending)), ENDING, `${label} did not land at the document end`);
    assert.deepEqual(classList(bodyOf(trailing)), TRAILING,
      `${label} did not land in the trailing subsection`);
  });
}

test('a focused section title puts a pending screenshot first in that section body', () => {
  const { document } = loadApp();
  const { outer, inner, ending, trailing } = buildDocument(document);
  const outerBody = bodyOf(outer);

  titleOf(outer).focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(outerBody), ['ev-screenshot-pending', ...OUTER],
    'the paste placeholder starts the section the author is in, not its end');
  assert.equal(pendingIn(document).length, 1, 'exactly one placeholder');
  assert.deepEqual(classList(bodyOf(inner)), INNER, 'the placeholder is not inside the child section');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'nor at the document end');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING, 'nor in the trailing subsection');
});

// ---------------------------------------------------------------------------
// An empty body, and a run of adds under one heading.
// ---------------------------------------------------------------------------

test('an empty section body takes a section-anchored add as its only child', () => {
  const { document } = loadApp();
  buildDocument(document);
  endAddAction(document, 'add-section-top');
  const fresh = [...document.querySelectorAll('#evidence > .ev-section')].pop();
  assert.equal(bodyOf(fresh).children.length, 0, 'the new section body is empty');

  titleOf(fresh).focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(classList(bodyOf(fresh)), ['ev-comment'],
    'the comment is the body\'s only child — there was no first child to insert before');
});

test('a second add on the same section title goes in front and pushes the first down', () => {
  const { document } = loadApp();
  const { outer } = buildDocument(document);
  const outerBody = bodyOf(outer);

  titleOf(outer).focus();
  endAddAction(document, 'add-comment');
  assert.deepEqual(classList(outerBody), ['ev-comment', ...OUTER], 'the first add starts the section');

  // Re-focused on the heading, because an add puts the caret in what it created: with
  // the new comment as the anchor the next add would grow after it instead.
  titleOf(outer).focus();
  endAddAction(document, 'add-code');
  assert.deepEqual(classList(outerBody), ['ev-code', 'ev-comment', ...OUTER],
    'the second add takes the front slot and pushes the first down');

  titleOf(outer).focus();
  endAddAction(document, 'add-property');
  assert.deepEqual(classList(outerBody), ['ev-property', 'ev-code', 'ev-comment', ...OUTER],
    'a run of adds under one heading stacks newest-first, at the head of the section');
});

test('an empty body takes the run newest-first too', () => {
  const { document } = loadApp();
  buildDocument(document);
  endAddAction(document, 'add-section-top');
  const fresh = [...document.querySelectorAll('#evidence > .ev-section')].pop();

  titleOf(fresh).focus();
  endAddAction(document, 'add-comment');
  titleOf(fresh).focus();
  endAddAction(document, 'add-code');

  assert.deepEqual(classList(bodyOf(fresh)), ['ev-code', 'ev-comment'],
    'the second add becomes the only thing before the first');
});

// ---------------------------------------------------------------------------
// Two decisions this feature has to make, pinned.
// ---------------------------------------------------------------------------

test('the first add hands its anchor on, so writing a section top-to-bottom needs no re-focus', () => {
  const { document } = loadApp();
  const { outer } = buildDocument(document);
  const outerBody = bodyOf(outer);

  titleOf(outer).focus();
  endAddAction(document, 'add-comment');
  assert.deepEqual(classList(outerBody), ['ev-comment', ...OUTER], 'the comment starts the section');
  assert.ok(document.activeElement.closest('.ev-comment'),
    'the add moved the caret into the comment it created');

  // The author keeps going without touching the heading again.
  endAddAction(document, 'add-code');
  assert.deepEqual(classList(outerBody), ['ev-comment', 'ev-code', ...OUTER],
    'the next add follows the comment down: the comment is the anchor now, so the section '
    + 'answer belongs to a focused title, not to every add made while working inside the section');
});

test('a section-anchored screenshot joins the strip at the head of the body as its first image', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  addFirstSection(document);
  const section = document.querySelector('#evidence > .ev-section');
  const body = bodyOf(section);

  // A strip as the body's first child, built the way the author builds one: an add and a paste.
  // The body is empty at that moment, so its head is its end and either answer puts it there.
  sectionAction(section, 'add-screenshot').click();
  pasteImage(window, body.querySelector('.ev-screenshot-pending'));
  await waitFor(() => rowsIn(body, 'ev-shot-row').length === 1);
  const strip = body.firstElementChild;
  assert.ok(strip.classList.contains('ev-shot-row'), 'the body starts with a row strip');

  titleOf(section).focus();
  endAddAction(document, 'add-screenshot');

  assert.equal(pendingIn(document).length, 1, 'exactly one placeholder');
  assert.equal(pendingIn(document)[0].parentElement, strip,
    'the placeholder joined the strip the body begins with: rewritten for '
    + '.scratch/section-palette-head-adds/06, which supersedes the decision this check used to '
    + 'pin — that a heading-anchored screenshot add opened a strip of its own beside an existing '
    + 'one. Working from the heading is working on the section\'s imagery too, and its imagery is '
    + 'the one strip at its head.');
  assert.deepEqual(classList(strip),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot-pending', 'ev-screenshot'],
    'it joins as the strip\'s first image, behind the strip\'s own drag handle and control strip');
  assert.equal(body.firstElementChild, strip,
    'and the body still begins with the one strip it began with');

  // Filling the placeholder grows that strip. "Grow the strip, never split one" now holds at the
  // section answer as well as at a focused strip: with the heading focused, the newest picture is
  // the first one in the section\'s leading strip.
  await pasteImage(window, strip.querySelector('.ev-screenshot-pending'));
  await waitFor(() => strip.querySelectorAll(':scope > .ev-screenshot').length === 2);
  assert.equal(rowsIn(body, 'ev-shot-row').length, 1,
    'the section still holds one strip at its head — no second strip opened beside it');
  assert.equal(body.firstElementChild, strip,
    'and that strip is still the first thing under the heading');
});

// ---------------------------------------------------------------------------
// What a section anchor is not.
// ---------------------------------------------------------------------------

test('a focused row inside a section stays a row anchor, not a section anchor', () => {
  const { document } = loadApp();
  const { outer, inner, ending, trailing } = buildDocument(document);
  const outerBody = bodyOf(outer);
  const anchored = rowsIn(outerBody, 'ev-comment')[0];
  assert.equal(anchored.nextElementSibling.className, 'ev-code', 'a row follows the anchored row');

  fieldOf(anchored, '.ev-comment-text').focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(classList(outerBody), ['ev-comment', 'ev-comment', 'ev-code', 'ev-section'],
    'the new comment sits directly below the focused row, not at the head of the section');
  assert.equal(outerBody.firstElementChild, anchored,
    'the new comment went below the focused row, not to the head of the body');
  assert.deepEqual(classList(bodyOf(inner)), INNER, 'the child section gained nothing');
  assert.deepEqual(classList(bodyOf(ending)), ENDING, 'the ending section gained nothing');
  assert.deepEqual(classList(bodyOf(trailing)), TRAILING, 'the trailing subsection gained nothing');
});

test('a focused subsection inside a body stays a section anchor of its own', () => {
  // The two anchors can sit side by side in one body: focusing the child section's
  // title must grow the child, and focusing the parent title must grow the parent —
  // inserting before that child section rather than into it.
  const first = loadApp().document;
  const { outer, inner } = buildDocument(first);
  titleOf(inner).focus();
  endAddAction(first, 'add-comment');

  const second = loadApp().document;
  const { outer: outer2, inner: inner2 } = buildDocument(second);
  titleOf(outer2).focus();
  endAddAction(second, 'add-comment');

  assert.deepEqual(classList(bodyOf(inner)), ['ev-comment', ...INNER],
    'the child title grew the child body');
  assert.deepEqual(classList(bodyOf(outer)), OUTER, '…and left the body around it alone');
  assert.deepEqual(classList(bodyOf(outer2)), ['ev-comment', ...OUTER],
    'the parent title grew the parent body, ahead of the child section');
  assert.deepEqual(classList(bodyOf(inner2)), INNER, '…and not into the child section');
});

// ---------------------------------------------------------------------------
// Nothing focused: today's ending-section fallback, unchanged.
// ---------------------------------------------------------------------------

for (const { action, label, rowClass, file } of ALL_ADDS) {
  test(`with nothing focused, ${label} still reaches the trailing subsection that ends the document`, async () => {
    const fs = file ? createFileSystemEnv() : null;
    const { window, document } = loadApp(undefined, fs ? { fs } : {});
    const { outer, inner, ending, trailing } = buildDocument(document);

    // The document title is how the app holds no anchor at all, and re-focusing it
    // for every add keeps each one on the fallback rather than on the last add.
    docTitle(document).focus();
    if (fs) fs.env.sourceFile = new window.File(['end bytes'], 'document-end.json');
    endAddAction(document, action);
    if (file) await waitFor(() => rowsIn(bodyOf(trailing), 'ev-file').length === 1);

    assert.deepEqual(classList(bodyOf(trailing)), [...TRAILING, rowClass],
      `${label} appended to the ending section — the deepest trailing subsection`);
    assert.deepEqual(classList(bodyOf(outer)), OUTER, `${label} grew nothing away from the end`);
    assert.deepEqual(classList(bodyOf(inner)), INNER, `${label} grew nothing in a nested body`);
    assert.deepEqual(classList(bodyOf(ending)), ENDING,
      `${label} went past the last top-level section to the subsection that ends it`);
  });
}
