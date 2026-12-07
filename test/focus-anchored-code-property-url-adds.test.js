import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, appSource, addFirstSection, sectionAction, endAddAction, assertCaretAtEnd,
  pressScreenshotTool, stubImagePipeline, pasteImage, waitFor,
  subsectionAfterContent,
} from './helpers.js';

// .scratch/focus-anchored-adds/03 (spec A1, A2): the code, property and URL adds from the
// persistent add toolbox follow the same focus rule the comment add got in ticket 02. The
// author is typing in a code snippet, editing a property key or value, or sitting in a URL
// row, presses the matching add — button or shortcut — and the new row appears immediately
// after the row they were in. With nothing focused each add still appends where it does today.
//
// Seam (the one the add-content, add-section-buttons and the row-after-add suites use):
// focus a content field, click the toolbox button or press its shortcut, and read a section
// body's children as a class-name list. Placement, focus and the caret are all read off the
// live DOM; nothing here reaches for the remembered anchor or any other bookkeeping.
//
// A jsdom click never moves focus, so every check focuses its anchor field explicitly and
// never assumes where the click left focus. What a real click does to focus — onto the
// `+ property` and `+ URL` buttons, off the `+ code` button whose mouse-down is prevented —
// is pinned in real Chromium by test/focus-anchored-body-adds.chromium.js.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const rowsIn = (body, rowClass) => [...body.querySelectorAll(`:scope > .${rowClass}`)];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

/** Press an add toolbox shortcut (Ctrl+key) where the focus is. */
const pressShortcut = (window, target, key) =>
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  }));

/**
 * Two top-level sections, four rows in the first and one in the last, so an anchored add
 * and the ending-section fallback are provably different places: section 1 ends with a URL
 * row that is not at the end of the document, and section 2's body ends with a comment.
 */
function buildDocument(document) {
  const first = addFirstSection(document);
  sectionAction(first, 'add-comment').click();
  // Every row after the first comes from the toolbox of the row that should sit above it —
  // that surface adds after the row it was opened on. A section toolbox's `+ code`,
  // `+ property` and `+ url` now start the body they are made in
  // (.scratch/section-palette-head-adds/04), and this shape reads top to bottom as
  // comment, code, property, URL.
  const firstBody = bodyOf(first);
  sectionAction(rowsIn(firstBody, 'ev-comment')[0], 'add-code').click();
  sectionAction(rowsIn(firstBody, 'ev-code')[0], 'add-property').click();
  sectionAction(rowsIn(firstBody, 'ev-property')[0], 'add-url').click();
  endAddAction(document, 'add-section-top');
  const second = [...document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  return { first, second };
}

/** The three adds this ticket widens, and the row each one creates. */
const ADDS = [
  { action: 'add-code', label: '+ code', key: 'd', rowClass: 'ev-code' },
  { action: 'add-property', label: '+ property', key: 'y', rowClass: 'ev-property' },
  // A URL row is editable only while it is open in edit mode, and the anchor is the
  // row, not the temporary input inside it.
  { action: 'add-url', label: '+ URL', key: 'r', rowClass: 'ev-url' },
];

/** The fixture's first section body: as built, and with `rowClass` after its code row. */
const fixtureBody = (rowClass) => ({
  built: ['ev-comment', 'ev-code', 'ev-property', 'ev-url'],
  withRowAfterCode: ['ev-comment', 'ev-code', rowClass, 'ev-property', 'ev-url'],
});

// ---------------------------------------------------------------------------
// A focused row of its own kind anchors each add.
// ---------------------------------------------------------------------------

test('a focused code row anchors the add toolbox + code immediately after it', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-code')[0];
  const following = anchored.nextElementSibling;
  assert.deepEqual(classList(firstBody), fixtureBody('ev-code').built, 'section 1 holds four rows');

  fieldOf(anchored, '.ev-code-text').focus();
  endAddAction(document, 'add-code');

  assert.deepEqual(classList(firstBody), fixtureBody('ev-code').withRowAfterCode,
    'the new snippet sits directly below the focused one, not at the end of the document');
  const added = anchored.nextElementSibling;
  assert.equal(added.previousElementSibling, anchored, 'the new snippet follows the focused row');
  assert.equal(added.nextElementSibling, following, 'the row that followed the focused one still follows');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
  const field = fieldOf(added, '.ev-code-text');
  assert.equal(document.activeElement, field, 'the new code field takes focus');
  assertCaretAtEnd(field);
});

test('a focused property row anchors + property immediately after it, from its key field', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-property')[0];
  const following = anchored.nextElementSibling;
  assert.equal(following.className, 'ev-url', 'the focused row is followed by another row');

  fieldOf(anchored, '.ev-prop-key').focus();
  endAddAction(document, 'add-property');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-url'],
    'the new key/value row goes directly below the row whose key was being edited',
  );
  const added = anchored.nextElementSibling;
  assert.equal(added.nextElementSibling, following, 'the row that followed the focused one still follows');
  assert.equal(document.activeElement, fieldOf(added, '.ev-prop-key'), "the new row's key field takes focus");
  assertCaretAtEnd(document.activeElement);
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a focused property row anchors + property immediately after it, from its value field', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-property')[0];
  const following = anchored.nextElementSibling;

  fieldOf(anchored, '.ev-prop-value').focus();
  endAddAction(document, 'add-property');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-url'],
    'editing a value says the same thing as editing the key beside it',
  );
  assert.equal(anchored.nextElementSibling.nextElementSibling, following,
    'the new row sits between the focused row and the one that followed it');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('the anchored property add realigns the property columns as an appended one does', () => {
  const { window, document } = loadApp();
  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-property').click();
  sectionAction(first, 'add-property').click();
  const properties = rowsIn(firstBody, 'ev-property');
  properties[0].querySelector(':scope > .ev-prop-key').textContent = 'A';
  properties[1].querySelector(':scope > .ev-prop-key').textContent = 'Longest';
  // The pixel seam the property-alignment suite uses (SPEC §18).
  window.__evidence.measureKeyWidth = (key) => key.textContent.length * 10;
  Object.defineProperty(firstBody, 'clientWidth', { configurable: true, value: 500 });

  // The new row lands between the two aligned rows, so it takes part in the column
  // rather than joining a body that was already aligned.
  fieldOf(properties[0], '.ev-prop-value').focus();
  endAddAction(document, 'add-property');

  assert.deepEqual(classList(firstBody), ['ev-property', 'ev-property', 'ev-property']);
  const aligned = rowsIn(firstBody, 'ev-property');
  assert.equal(aligned[0], properties[0], 'the row the author was editing is still first');
  assert.equal(aligned[2], properties[1], 'the row that followed it moved down, as an inserted row does');
  assert.equal(aligned[1].querySelector(':scope > .ev-prop-key').textContent, '',
    'the middle row is the one the anchored add created');
  assert.equal(new Set(aligned.map((p) => p.getAttribute('data-key-w'))).size, 1,
    'all three property rows share one column');
  assert.equal(aligned[0].getAttribute('data-key-w'), '70',
    'the longest key still sets the shared column after an anchored add');
});

test('a URL row open for editing anchors + url after the row, not after its input', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-url')[0];

  // A URL row is normally editable only while it is open in edit mode, which is
  // what its own + edit action does: the row then holds the caret in its URL field.
  sectionAction(anchored, 'edit').click();
  assert.equal(document.activeElement, fieldOf(anchored, '.ev-url-editor > .ev-url-input'),
    'the opened URL row holds focus in its URL field');
  assert.ok(anchored.hasAttribute('data-editing'), 'the row is open in edit mode');

  endAddAction(document, 'add-url');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-url'],
    'the new URL row goes after the row the author was in',
  );
  const added = anchored.nextElementSibling;
  assert.ok(added.matches('.ev-url'), 'the new row is a URL row');
  assert.equal(document.activeElement, fieldOf(added, '.ev-url-editor > .ev-url-input'),
    'the new row opens in edit mode with its URL field focused');
  assertCaretAtEnd(document.activeElement);
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

test('a URL row anchors + url from its other editing field too, as the same row', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const anchored = rowsIn(firstBody, 'ev-url')[0];
  const textInput = fieldOf(anchored, '.ev-url-editor > .ev-text-input');

  // The remembered anchor is the row, never the temporary input inside it, so the
  // row's second editing field says the same thing as its first.
  textInput.focus();
  assert.equal(document.activeElement, textInput, "the URL row's text field really took focus");

  endAddAction(document, 'add-url');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-url'],
    'the new URL row still goes after the row, not after some input inside it',
  );
  assert.equal(anchored.nextElementSibling.className, 'ev-url');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
});

// ---------------------------------------------------------------------------
// Chaining: the element the first press created is the anchor for the next.
// ---------------------------------------------------------------------------

test('a focused code row keeps anchoring + code, so a shortcut run grows downward', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const following = rowsIn(firstBody, 'ev-property')[0];

  fieldOf(rowsIn(firstBody, 'ev-code')[0], '.ev-code-text').focus();
  endAddAction(document, 'add-code');
  const firstAdded = firstBody.children[2];
  pressShortcut(window, document.activeElement, 'd');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-code', 'ev-code', 'ev-property', 'ev-url'],
    'the third snippet lands after the second, wherever the author is',
  );
  assert.equal(firstAdded.nextElementSibling, firstBody.children[3],
    'the run grows downward from the focused row');
  assert.equal(firstBody.children[3].nextElementSibling, following,
    'the run stops before the row that was already there');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the document end gained nothing');
  const field = fieldOf(firstBody.children[3], '.ev-code-text');
  assert.equal(document.activeElement, field, 'the shortcut focuses the newest code field');
  assertCaretAtEnd(field);
});

test('a focused property row keeps anchoring + property, so a shortcut run grows downward', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const following = rowsIn(firstBody, 'ev-property')[0].nextElementSibling;

  fieldOf(rowsIn(firstBody, 'ev-property')[0], '.ev-prop-key').focus();
  endAddAction(document, 'add-property');
  const firstAdded = firstBody.children[3];
  pressShortcut(window, document.activeElement, 'y');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property', 'ev-url'],
    'the third property lands after the second, wherever the author is',
  );
  assert.equal(firstAdded.nextElementSibling, firstBody.children[4], 'the run grows downward');
  assert.equal(firstBody.children[4].nextElementSibling, following, 'the run stops at the URL row');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the document end gained nothing');
  const field = fieldOf(firstBody.children[4], '.ev-prop-key');
  assert.equal(document.activeElement, field, 'the shortcut focuses the newest property key');
  assertCaretAtEnd(field);
});

test('a focused URL row keeps anchoring + url, so a shortcut run grows downward', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);

  sectionAction(rowsIn(firstBody, 'ev-url')[0], 'edit').click();
  endAddAction(document, 'add-url');
  const firstAdded = rowsIn(firstBody, 'ev-url')[1];
  pressShortcut(window, document.activeElement, 'r');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-url', 'ev-url'],
    'the third URL row lands after the second, wherever the author is',
  );
  assert.equal(firstAdded.nextElementSibling, firstBody.children[5], 'the run grows downward');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the document end gained nothing');
  const field = fieldOf(firstBody.children[5], '.ev-url-editor > .ev-url-input');
  assert.equal(document.activeElement, field, "the shortcut focuses the newest URL row's field");
  assertCaretAtEnd(field);
});

// ---------------------------------------------------------------------------
// A screenshot row anchors all three too — after the whole strip, which an add
// never splits.
// ---------------------------------------------------------------------------

/** Paste two screenshots into one row strip through the app's own paste flow. */
async function addScreenshotRow(window, section, body) {
  // The strip is asked for through the toolbox of the row it is meant to sit after — the
  // after-the-clicked-row rule, which this feature leaves alone — because a section toolbox's
  // `+ screenshot` starts the body it is made in (.scratch/section-palette-head-adds/06) and this
  // shape wants the strip last in the body. The second picture comes from the strip's own toolbox,
  // which grows that strip rather than starting a second one.
  for (let i = 0; i < 2; i++) {
    const strip = rowsIn(body, 'ev-shot-row')[0];
    const target = strip || rowsIn(body, 'ev-url').at(-1)
      .querySelector(':scope > .ev-url-link, :scope > .ev-url-empty');
    pressScreenshotTool(window, target, 'add-screenshot');
    pasteImage(window, body.querySelector('.ev-screenshot-pending'));
    await waitFor(() => body.querySelectorAll(':scope > .ev-shot-row > .ev-screenshot').length === i + 1);
  }
}

for (const { action, label, rowClass } of ADDS) {
  test(`a focused screenshot row anchors ${label} after the whole row strip, never inside it`, async () => {
    const { window, document } = loadApp();
    stubImagePipeline(window);
    const { first, second } = buildDocument(document);
    const firstBody = bodyOf(first);
    await addScreenshotRow(window, first, firstBody);
    // A row below the strip, so "after the whole strip" and "at the end of the
    // body" are provably different places. The strip's own toolbox makes it: a strip
    // toolbox adds after the whole strip, which is the very rule this check is about,
    // while a section toolbox's + comment now starts the body
    // (.scratch/section-palette-head-adds/03).
    pressScreenshotTool(window, rowsIn(firstBody, 'ev-shot-row')[0], 'add-comment');
    const withoutRow = ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-shot-row', 'ev-comment'];
    assert.deepEqual(classList(firstBody), withoutRow,
      'the screenshots sit in one row strip, with a row below it');
    const strip = rowsIn(firstBody, 'ev-shot-row')[0];
    assert.equal(strip.querySelectorAll(':scope > .ev-screenshot').length, 2, 'the strip holds two pictures');

    // A caption is a content field, so the screenshot — and through it the row
    // strip the author is looking at — is what the add anchors on.
    strip.querySelector(':scope > .ev-screenshot > .ev-caption').focus();
    endAddAction(document, action);

    const expected = [...withoutRow];
    expected.splice(withoutRow.indexOf('ev-shot-row') + 1, 0, rowClass);
    assert.deepEqual(classList(firstBody), expected, `${label} went after the whole strip`);
    assert.equal(strip.querySelectorAll(':scope > .ev-screenshot').length, 2,
      `${label} did not join the row strip`);
    assert.ok(strip.nextElementSibling.matches('.' + rowClass), `${label} sits below the strip`);
    assert.ok(strip.nextElementSibling.nextElementSibling.matches('.ev-comment'),
      `${label} sits above the row that was already below the strip`);
    assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the ending section gained nothing');
  });
}

for (const { action, label, rowClass } of ADDS) {
  test(`a screenshot sitting flat in a body anchors ${label} after the screenshot`, () => {
    // A document from before screenshot row strips holds bare .ev-screenshot
    // children; the row-toolbox table already reads one as an ordinary row.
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
    endAddAction(document, action);

    assert.deepEqual(
      classList(body),
      ['ev-comment', 'ev-screenshot', rowClass, 'ev-comment'],
      `${label} went immediately after the flat screenshot`,
    );
  });
}

// ---------------------------------------------------------------------------
// The keyboard is not a second API: each shortcut lands where its button lands,
// and with nothing anchored each add still takes today's ending-section fallback.
// ---------------------------------------------------------------------------

for (const { action, label, key } of ADDS) {
  test(`the ${label} shortcut places its row exactly where its button would`, () => {
    const clicked = loadApp();
    const pressed = loadApp();
    const clickedRows = buildDocument(clicked.document);
    const pressedRows = buildDocument(pressed.document);

    // The same anchor in both documents: the code row of section 1.
    fieldOf(rowsIn(bodyOf(clickedRows.first), 'ev-code')[0], '.ev-code-text').focus();
    const startedFrom = clicked.document.activeElement.className;
    endAddAction(clicked.document, action);

    fieldOf(rowsIn(bodyOf(pressedRows.first), 'ev-code')[0], '.ev-code-text').focus();
    assert.equal(pressed.document.activeElement.className, startedFrom,
      `Ctrl+${key} starts with the caret in the same field the button click started from`);
    pressShortcut(pressed.window, pressed.document.activeElement, key);

    assert.deepEqual(classList(bodyOf(pressedRows.first)), classList(bodyOf(clickedRows.first)),
      `${label} by Ctrl+${key} grew the same shape as ${label} by button`);
    assert.deepEqual(classList(bodyOf(pressedRows.second)), classList(bodyOf(clickedRows.second)),
      `${label} by Ctrl+${key} left the same shape at the document end`);
    assert.equal(pressed.document.activeElement.className, clicked.document.activeElement.className,
      `${label} by Ctrl+${key} ends with the same field focused as its button ends with`);
  });
}

// The fallback keeps its own check per action, and it has to be a real one.
// Blurring the last focused row would not be: the remembered anchor survives a
// blur, and an anchored add to that row answers the very place the fallback
// answers. So each check focuses the document title, which is the shipped way
// to clear the anchor, and the fixture grows a trailing subsection for the
// fallback to walk into — an add that only found the last top-level section
// would land in the wrong body.
for (const { action, label, rowClass } of ADDS) {
  test(`with nothing focused, ${label} still appends to the deepest trailing subsection`, () => {
    const { document } = loadApp();
    const { first, second } = buildDocument(document);
    const firstBody = bodyOf(first);
    const endingBody = bodyOf(second);

    // A subsection now ends the document, so the fallback has a deeper body to
    // walk into than the last top-level section's.
    const trailingSub = subsectionAfterContent(second);
    assert.ok(trailingSub, 'the fixture ends in a subsection');

    // The built document holds focus in the last row the last section grew, so
    // focusing the title is what reaches "nothing anchored at all".
    document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text').focus();

    endAddAction(document, action);

    assert.deepEqual(classList(bodyOf(trailingSub)), [rowClass],
      `${label} with nothing focused reached the subsection that ends the document`);
    assert.deepEqual(classList(endingBody), ['ev-comment', 'ev-section'],
      `${label} did not stop at the last top-level section`);
    assert.deepEqual(classList(firstBody), fixtureBody(rowClass).built,
      `${label} grew nothing away from the document end`);
    assert.ok(bodyOf(trailingSub).lastElementChild.matches('.' + rowClass),
      'the new row is the last row of the section that ends the document');
  });
}
