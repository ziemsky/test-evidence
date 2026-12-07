import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, appSource, addFirstSection, sectionAction, endAddAction, createFileSystemEnv,
  pressScreenshotTool, screenshotRowAfterContent, stubImagePipeline, pasteImage, waitFor,
} from './helpers.js';

// .scratch/focus-anchored-adds/05 (spec A2): a screenshot add grows the row strip the
// author is working on instead of starting a new one somewhere else. Focused on one
// picture, `+ screenshot` opens the paste placeholder right after that picture, inside
// the same strip; focused on a picture's caption, at the end of that strip; focused on
// any other row, immediately after that row — or joining the strip that follows it, the
// same neighbour rule the row-toolbox table already gives, so the two placement systems
// agree. A row strip is never cut in half: every body-level add still lands outside the
// strip, after the whole of it, anchored on any part of the strip or on nothing at all.
//
// Seam (the one the add-content, add-section-buttons and the row-after-add suites use):
// focus a content field, click the toolbox button, and read a section body's children —
// and the strip's children — as class-name lists. Placement is read off the live DOM;
// nothing here reaches for the remembered anchor or any other bookkeeping.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly.
// What a real click does to focus — `+ screenshot` leaves focus resting on its own
// button — belongs to test/focus-anchored-screenshot-add.chromium.js, the one check that
// can drive a real click at all.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (element) => [...element.children].map((child) => child.className);

const rowsIn = (parent, rowClass) => [...parent.querySelectorAll(`:scope > .${rowClass}`)];

const stripIn = (body) => rowsIn(body, 'ev-shot-row')[0];

const picturesIn = (strip) => [...strip.querySelectorAll(':scope > .ev-screenshot')];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

const pendingIn = (document) => [...document.querySelectorAll('#evidence .ev-screenshot-pending')];

/** Press the `+ screenshot` shortcut (Ctrl+O) where the focus is. */
const pressShortcut = (window, target, key) =>
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  }));

/**
 * Make the picture itself the focus target.
 *
 * No harness can do this by moving focus: a bare picture has no tabindex, so `focus()`
 * on it does nothing in jsdom and a real click on one in Chromium leaves focus on BODY
 * (measured in the Chromium check, and the reason the placeholder a caption anchors on
 * goes to the end of the strip). Spec A1 still names the target — "the screenshot image
 * itself when it is the focus target" — so the check drives the app's own
 * document-level focus-in seam with that target and moves no focus of its own. What is
 * under test is the placement the app gives that focus, not whether a browser can put
 * focus on an image.
 */
const focusPicture = (window, picture) =>
  picture.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));

/**
 * Two top-level sections. Section 1 holds a comment, a two-picture row strip, another
 * comment and a code row, so "immediately after this row", "at the end of the strip",
 * "into the strip that follows" and "at the end of the body" are four provably
 * different places. Section 2 ends the document with a single comment, which is where
 * an unanchored add appends instead.
 */
async function buildDocument({ fs } = {}) {
  const app = loadApp(undefined, fs ? { fs } : {});
  stubImagePipeline(app.window);
  const first = addFirstSection(app.document);
  sectionAction(first, 'add-comment').click();
  // The strip goes at the end of the body, where this shape wants it, through the shared seam: a
  // section toolbox's `+ screenshot` starts the body it is made in
  // (.scratch/section-palette-head-adds/06), so the seam anchors on the body's last row instead.
  await screenshotRowAfterContent(app.window, first, { count: 2 });
  // The second comment comes from the strip's own toolbox, which adds after the whole strip.
  // A section toolbox's `+ comment` starts the body it is made in
  // (.scratch/section-palette-head-adds/03), and this shape wants the comment below the strip.
  pressScreenshotTool(app.window, bodyOf(first).querySelector(':scope > .ev-shot-row'), 'add-comment');
  // The code row comes from that second comment's own toolbox, which adds after the row it was
  // opened on. A section toolbox's `+ code` starts the body it is made in
  // (.scratch/section-palette-head-adds/03, 04), and this shape wants the code row last.
  sectionAction(bodyOf(first).querySelectorAll(':scope > .ev-comment')[1], 'add-code').click();
  endAddAction(app.document, 'add-section-top');
  const second = [...app.document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  return { ...app, first, second };
}

const BUILT = ['ev-comment', 'ev-shot-row', 'ev-comment', 'ev-code'];
const BUILT_STRIP = ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot', 'ev-screenshot'];

const docTitle = (document) => document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');

/** The five adds that sit in a body, and the row each one creates. */
const BODY_ADDS = [
  { action: 'add-comment', label: '+ comment', rowClass: 'ev-comment' },
  { action: 'add-code', label: '+ code', rowClass: 'ev-code' },
  { action: 'add-property', label: '+ property', rowClass: 'ev-property' },
  { action: 'add-url', label: '+ URL', rowClass: 'ev-url' },
  { action: 'add-file', label: '+ file', rowClass: 'ev-file', file: true },
];

// ---------------------------------------------------------------------------
// A focused part of a row strip grows that strip.
// ---------------------------------------------------------------------------

test('a picture inside a row strip anchors + screenshot immediately after that picture', async () => {
  const { window, document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);
  assert.deepEqual(classList(body), BUILT, 'section 1: comment, two-picture strip, comment, code');
  assert.deepEqual(classList(strip), BUILT_STRIP, 'the strip holds its chrome and two pictures');

  focusPicture(window, picturesIn(strip)[0]);
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(
    classList(strip),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot', 'ev-screenshot-pending', 'ev-screenshot'],
    'the placeholder joined the same strip, directly after the focused picture',
  );
  assert.equal(picturesIn(strip)[0].nextElementSibling.className, 'ev-screenshot-pending',
    'the placeholder is a child of the strip, between the two pictures');
  assert.equal(pendingIn(document).length, 1, 'still exactly one pending placeholder in the document');
  assert.deepEqual(classList(body), BUILT, 'the body gained no second row strip');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a picture reached through its caption anchors + screenshot at the end of that strip', async () => {
  const { window, document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);
  const captioned = picturesIn(strip)[0];

  // The caption is the field a real click can reach, and it names the strip rather
  // than cutting into it: the same answer the strip's own row toolbox has always
  // given (spec A2's strip row).
  fieldOf(captioned, '.ev-caption').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(
    classList(strip),
    [...BUILT_STRIP, 'ev-screenshot-pending'],
    'the placeholder opened at the end of the strip the caption belongs to',
  );
  assert.equal(strip.lastElementChild.className, 'ev-screenshot-pending');
  assert.deepEqual(classList(body), BUILT, 'the strip was not split and no new strip started');
  assert.equal(pendingIn(document).length, 1, 'still exactly one pending placeholder');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('the last picture of a strip grows the strip at its end, however it was reached', async () => {
  // Spec A2's two strip rows meet here: an answer for the picture and an answer for
  // the strip are the same slot once the picture is the strip's last one, which is
  // what keeps a strip whole whichever of the two the author reached for.
  const fromPicture = await buildDocument();
  const fromCaption = await buildDocument();
  const pictureStrip = stripIn(bodyOf(fromPicture.first));
  const captionStrip = stripIn(bodyOf(fromCaption.first));

  focusPicture(fromPicture.window, picturesIn(pictureStrip)[1]);
  endAddAction(fromPicture.document, 'add-screenshot');
  fieldOf(picturesIn(captionStrip)[1], '.ev-caption').focus();
  endAddAction(fromCaption.document, 'add-screenshot');

  assert.deepEqual(classList(pictureStrip), [...BUILT_STRIP, 'ev-screenshot-pending'],
    'the picture answer opened the strip at its end');
  assert.deepEqual(classList(captionStrip), classList(pictureStrip),
    'and the caption answer opened the same strip in the same slot');
  assert.deepEqual(classList(bodyOf(fromPicture.first)), BUILT, 'neither body was split');
});

// ---------------------------------------------------------------------------
// A focused row that is not a screenshot: after the row, or into the strip after it.
// ---------------------------------------------------------------------------

test('a row followed by a row strip sends + screenshot into the end of that strip', async () => {
  const { document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);
  const before = rowsIn(body, 'ev-comment')[0];
  assert.equal(before.nextElementSibling, strip, 'the anchored row is followed by the strip');

  fieldOf(before, '.ev-comment-text').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(strip), [...BUILT_STRIP, 'ev-screenshot-pending'],
    'the placeholder joined the strip that follows the row, rather than starting a new one');
  assert.deepEqual(classList(body), BUILT, 'no new strip was inserted after the row');
  assert.equal(pendingIn(document).length, 1, 'still exactly one pending placeholder');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a row with no strip after it takes a plain pending shot immediately after it', async () => {
  const { document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);
  const after = rowsIn(body, 'ev-comment')[1];
  assert.equal(after.nextElementSibling.className, 'ev-code', 'a row, not a strip, follows it');

  fieldOf(after, '.ev-comment-text').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(
    classList(body),
    ['ev-comment', 'ev-shot-row', 'ev-comment', 'ev-screenshot-pending', 'ev-code'],
    'the placeholder sits between the focused comment and the row that followed it',
  );
  assert.deepEqual(classList(strip), BUILT_STRIP, 'the strip above was not grown');
  assert.equal(body.children[3].parentElement, body, 'a plain pending shot sits in the body');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a focused section title takes an ordinary pending shot at the start of that section body', async () => {
  const { document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);

  first.querySelector(':scope > .ev-title > .ev-title-text').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(body), ['ev-screenshot-pending', ...BUILT],
    'the shot starts the section the author is in — not its end, and not the document end');
  assert.equal(body.firstElementChild.className, 'ev-screenshot-pending',
    'the placeholder is the body\'s first child');
  assert.equal(body.lastElementChild.className, 'ev-code', 'the rows the section already had stay last');
  assert.deepEqual(classList(strip), BUILT_STRIP, 'the section strip was not grown');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a focused nested subsection title takes an ordinary pending shot at the start of its own body', async () => {
  const { document, first, second } = await buildDocument();
  endAddAction(document, 'add-section-sub');
  const nested = second.querySelector(':scope > .ev-body > .ev-section');
  assert.ok(nested, 'the ending section now holds a subsection of its own');
  sectionAction(nested, 'add-comment').click();
  assert.deepEqual(classList(nested.querySelector(':scope > .ev-body')), ['ev-comment'],
    'the subsection already holds a row, so its first and last slots are different places');

  nested.querySelector(':scope > .ev-title > .ev-title-text').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(nested.querySelector(':scope > .ev-body')),
    ['ev-screenshot-pending', 'ev-comment'],
    'the shot opened at the head of the subsection the author is in, not in the section around it');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment', 'ev-section'],
    'the parent section gained nothing');
  assert.deepEqual(classList(stripIn(bodyOf(first))), BUILT_STRIP, 'nor did the earlier strip');
});

// ---------------------------------------------------------------------------
// One placeholder at a time, replaced in the slot its anchor picked.
// ---------------------------------------------------------------------------

test('repeated + screenshot presses keep the placeholder in the slot the anchor picked', async () => {
  const { window, document, first, second } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);
  const picture = picturesIn(strip)[0];

  focusPicture(window, picture);
  endAddAction(document, 'add-screenshot');
  const firstSlot = classList(strip);
  endAddAction(document, 'add-screenshot');
  pressShortcut(window, document.querySelector('#evidence > [data-add-toolbox]'), 'o');

  assert.deepEqual(classList(strip), firstSlot,
    'the placeholder is replaced in the same slot: a picture is not focusable, so the anchor holds');
  assert.deepEqual(
    firstSlot,
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot', 'ev-screenshot-pending', 'ev-screenshot'],
    'and that slot is still directly after the picture it was anchored on',
  );
  assert.equal(pendingIn(document).length, 1, 'still exactly one placeholder after three presses');
  assert.deepEqual(classList(body), BUILT, 'the body is unchanged apart from the one placeholder');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('the + screenshot shortcut lands where its button lands', async () => {
  const clicked = await buildDocument();
  const pressed = await buildDocument();
  const clickedStrip = stripIn(bodyOf(clicked.first));
  const pressedStrip = stripIn(bodyOf(pressed.first));

  fieldOf(picturesIn(clickedStrip)[0], '.ev-caption').focus();
  endAddAction(clicked.document, 'add-screenshot');

  fieldOf(picturesIn(pressedStrip)[0], '.ev-caption').focus();
  pressShortcut(pressed.window, pressed.document.activeElement, 'o');

  assert.deepEqual(classList(pressedStrip), classList(clickedStrip),
    'Ctrl+O grew the strip exactly as the button did');
  assert.deepEqual(classList(bodyOf(pressed.first)), classList(bodyOf(clicked.first)),
    'and left the rest of the document the same shape');
});

// ---------------------------------------------------------------------------
// The invariant: a body-level add grows a strip's neighbours, never its inside.
// ---------------------------------------------------------------------------

for (const { action, label, rowClass, file } of BODY_ADDS) {
  test(`a picture's caption anchors ${label} after the whole strip, never inside it`, async () => {
    const fs = file ? createFileSystemEnv() : null;
    const { window, document, first, second } = await buildDocument({ fs });
    const body = bodyOf(first);
    const strip = stripIn(body);

    if (fs) fs.env.sourceFile = new window.File(['receipt bytes'], 'after-the-strip.json');
    fieldOf(picturesIn(strip)[0], '.ev-caption').focus();
    endAddAction(document, action);
    if (file) await waitFor(() => rowsIn(body, 'ev-file').length === 1);

    assert.deepEqual(
      classList(body),
      ['ev-comment', 'ev-shot-row', rowClass, 'ev-comment', 'ev-code'],
      `${label} went immediately after the whole strip`,
    );
    assert.deepEqual(classList(strip), BUILT_STRIP, `${label} never landed inside the strip`);
    assert.equal(strip.nextElementSibling.className, rowClass, 'the new row follows the strip');
    assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
  });
}

test('no body-level add lands inside a strip, whichever part of the strip is anchored', async () => {
  // Two parts of a strip an author can hold focus on: a picture's caption, and a
  // picture itself (spec A1's image focus target, driven through the app's focus-in
  // seam — see focusPicture above). The strip's own chrome is not one of them: chrome
  // focus never overwrites the anchor, so a right-click on the row leaves the anchor
  // wherever the caret was.
  const anchors = [
    { what: "a picture's caption", pick: (strip) => fieldOf(picturesIn(strip)[0], '.ev-caption') },
    { what: 'a picture itself', pick: (strip) => picturesIn(strip)[1] },
  ];
  for (const anchor of anchors) {
    const fs = createFileSystemEnv();
    const { window, document, first, second } = await buildDocument({ fs });
    const body = bodyOf(first);
    const strip = stripIn(body);
    const pictures = picturesIn(strip);

    const grew = [];
    for (const { action, label, rowClass } of BODY_ADDS) {
      const before = rowsIn(body, rowClass).length;
      // Re-focused for every add: an add puts the caret in what it just inserted, so
      // without this the previous add would be the anchor instead of the strip.
      (anchor.pick(strip).matches('.ev-screenshot')
        ? focusPicture(window, anchor.pick(strip))
        : anchor.pick(strip).focus());
      fs.env.sourceFile = new window.File([action], `${rowClass}.json`);
      endAddAction(document, action);
      await waitFor(() => rowsIn(body, rowClass).length === before + 1);
      grew.push(rowClass);

      assert.equal(strip.nextElementSibling.className, rowClass,
        `${label} anchored on ${anchor.what} took the slot immediately after the whole strip`);
      assert.deepEqual(classList(body),
        [...BUILT.slice(0, 2), ...[...grew].reverse(), ...BUILT.slice(2)],
        `${label} anchored on ${anchor.what} went immediately after the whole strip, newest nearest `
        + 'the strip, leaving the strip and its neighbours alone');
      assert.deepEqual(classList(strip), BUILT_STRIP,
        `${label} anchored on ${anchor.what} stayed out of the strip`);
      assert.deepEqual(picturesIn(strip), pictures,
        `${label} anchored on ${anchor.what} left both pictures where they were`);
      assert.deepEqual(classList(bodyOf(second)), ['ev-comment'],
        `${label} anchored on ${anchor.what} took nothing at the document end`);
    }
  }
});

// ---------------------------------------------------------------------------
// Nothing focused: today's fallback, and what a plain pending shot becomes.
// ---------------------------------------------------------------------------

/** Two sections that each end with a row strip; the second one ends the document. */
async function buildTwoStrips() {
  const app = loadApp();
  stubImagePipeline(app.window);
  const first = addFirstSection(app.document);
  sectionAction(first, 'add-comment').click();
  // Each section's strip sits at the end of its body, asked for through the seam that anchors on
  // the body's last row: a section toolbox's `+ screenshot` starts the body it is made in
  // (.scratch/section-palette-head-adds/06), and these checks are about the document-end fallback,
  // which that ticket leaves alone.
  await screenshotRowAfterContent(app.window, first, { count: 1 });
  endAddAction(app.document, 'add-section-top');
  const second = [...app.document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  await screenshotRowAfterContent(app.window, second, { count: 1 });
  return { ...app, first, second };
}

test('with nothing focused, + screenshot still joins the ending section last strip', async () => {
  const { window, document, first, second } = await buildTwoStrips();
  assert.deepEqual(classList(bodyOf(first)), ['ev-comment', 'ev-shot-row'], 'section 1 ends with a strip');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment', 'ev-shot-row'], 'so does the ending section');

  // The build left the last picture's caption as the remembered anchor; the document
  // title is the shipped way to hold nothing at all.
  docTitle(document).focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(stripIn(bodyOf(second))),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot', 'ev-screenshot-pending'],
    'the placeholder joined the last strip of the ending section, as it always did');
  assert.deepEqual(classList(stripIn(bodyOf(first))),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot'],
    'the earlier strip gained nothing');
  assert.equal(pendingIn(document).length, 1, 'exactly one placeholder');
});

test('with nothing focused, no body-level add lands inside a row strip either', async () => {
  const { document, first, second } = await buildTwoStrips();
  const endingBody = bodyOf(second);
  const strip = stripIn(endingBody);
  assert.deepEqual(classList(endingBody), ['ev-comment', 'ev-shot-row'],
    'the body that ends the document ends with a row strip');

  const grew = [];
  for (const { action, label, rowClass } of BODY_ADDS.slice(0, 4)) {
    docTitle(document).focus();
    endAddAction(document, action);
    grew.push(rowClass);
    assert.deepEqual(classList(endingBody), ['ev-comment', 'ev-shot-row', ...grew],
      `${label} appended after the whole strip, at the end of the body that ends the document`);
    assert.deepEqual(classList(strip), ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot'],
      `${label} stayed out of the strip that ends that body`);
  }
});

test('an ending section with no rows takes a plain pending shot at its body end', async () => {
  const { window, document, first, second } = await buildTwoStrips();
  // Empty the ending section: the fallback then has no strip to join.
  bodyOf(second).innerHTML = '';

  docTitle(document).focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(classList(bodyOf(second)), ['ev-screenshot-pending'],
    'a plain pending shot sits at the end of the body that ends the document');
  assert.deepEqual(classList(bodyOf(first)), ['ev-comment', 'ev-shot-row'], 'section 1 is untouched');

  // And pasting into it opens the row, exactly as today: the section gets its first
  // screenshot row rather than a picture loose in the body.
  pasteImage(window, document.querySelector('#evidence .ev-screenshot-pending'));
  await waitFor(() => bodyOf(second).querySelector(':scope > .ev-shot-row'));
  assert.deepEqual(classList(bodyOf(second)), ['ev-shot-row'], 'the paste opened a screenshot row');
  assert.deepEqual(classList(bodyOf(second).querySelector(':scope > .ev-shot-row')),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot'],
    'a complete row strip, with its chrome');
  assert.equal(document.querySelector('#evidence .ev-screenshot-pending'), null,
    'and the placeholder is gone');
});

test('a screenshot sitting flat in a body anchors + screenshot immediately after it', () => {
  // A document from before screenshot row strips holds bare .ev-screenshot children;
  // the row-toolbox table reads one as an ordinary row, and so does this rule.
  const { document } = loadApp(appSource().replace(
    '<main id="evidence">',
    '<main id="evidence"><section class="ev-section"><h2 class="ev-title">'
      + '<span class="ev-title-text">Flat</span></h2><div class="ev-body">'
      + '<div class="ev-comment"><span class="ev-text ev-comment-text">note</span></div>'
      + '<div class="ev-screenshot"><img class="ev-img" src="assets/a.png">'
      + '<span class="ev-text ev-caption">flat shot</span></div>'
      + '<div class="ev-comment"><span class="ev-text ev-comment-text">below</span></div>'
      + '</div></section>',
  ));
  const body = document.querySelector('#evidence .ev-body');
  assert.deepEqual(classList(body), ['ev-comment', 'ev-screenshot', 'ev-comment'],
    'the document holds a flat screenshot between two comments');

  body.querySelector(':scope > .ev-screenshot > .ev-caption').focus();
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(
    classList(body),
    ['ev-comment', 'ev-screenshot', 'ev-screenshot-pending', 'ev-comment'],
    'the placeholder went immediately after the flat screenshot, as after any other row',
  );
});

// ---------------------------------------------------------------------------
// A placeholder is a picture on hold, not a leftover.
// ---------------------------------------------------------------------------

test('deleting the picture beside a placeholder leaves the placeholder and its strip', async () => {
  const { document, first } = await buildDocument();
  const body = bodyOf(first);
  const strip = stripIn(body);

  fieldOf(picturesIn(strip)[0], '.ev-caption').focus();
  endAddAction(document, 'add-screenshot');
  const pending = document.querySelector('#evidence .ev-screenshot-pending');
  assert.deepEqual(classList(strip), [...BUILT_STRIP, 'ev-screenshot-pending'],
    'the placeholder opened at the end of the strip the author was working on');

  picturesIn(strip)[0].querySelector('.ev-controls button[data-action="delete"]').click();

  assert.deepEqual(classList(strip),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot', 'ev-screenshot-pending'],
    'one picture left the strip; the placeholder stayed where it was waiting');
  assert.ok(document.contains(pending), 'the unfinished add survived the delete');
  assert.ok(document.contains(strip), 'and so did the strip holding it');
  assert.deepEqual(classList(body), BUILT, 'the section body is otherwise as it was');
});
