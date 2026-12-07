import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, addFirstSection, sectionAction, sectionPalette, endAddAction,
  downloadText, latestOperationResult, pendingScreenshotAfterContent, stubImagePipeline, pasteImage,
  waitFor, assertCaretAtEnd,
} from './helpers.js';

// .scratch/focus-anchored-adds/02 (spec A1, A2): an add from the persistent add
// toolbox lands next to the element the author is working on, not at the bottom
// of the document. Seam (the one the add-content and row-after-add suites use):
// focus a content field, click the toolbox button, read a section body's
// children as a class-name list.
//
// A jsdom click never moves focus, so every check here focuses its anchor field
// explicitly and never assumes where the click left focus. What a *real* click
// does to focus is the subject of test/focus-anchored-comment-add.chromium.js —
// jsdom cannot model it and a check that pretended to would be fiction.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const classList = (body) => [...body.children].map((child) => child.className);

const commentsIn = (body) => [...body.querySelectorAll(':scope > .ev-comment')];

const commentFields = (body) =>
  [...body.querySelectorAll(':scope > .ev-comment > .ev-comment-text')];

/** Press the add toolbox's `+ comment` shortcut (Ctrl+M) where the focus is. */
const pressCommentShortcut = (window, target) =>
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'm',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  }));

/**
 * Two top-level sections with rows in both, so the anchored row sits well above
 * the end of the document: 1 has two comments and a code row, 2 has a comment.
 */
function buildDocument(document) {
  const first = addFirstSection(document);
  sectionAction(first, 'add-comment').click();
  sectionAction(first, 'add-comment').click();
  // The code row comes from the toolbox of the comment that should sit above it, which adds
  // after the row it was opened on. A section toolbox's `+ code` now starts the body it is
  // made in (.scratch/section-palette-head-adds/04), and this shape wants it below the comments.
  sectionAction(commentsIn(bodyOf(first))[1], 'add-code').click();
  endAddAction(document, 'add-section-top');
  const second = [...document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  return { first, second };
}

test('a focused comment row anchors the add toolbox + comment immediately after it', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const [anchored, following] = commentsIn(firstBody);
  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-code'],
    'section 1 starts with two comments and a code row',
  );

  anchored.querySelector(':scope > .ev-comment-text').focus();

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-code'],
    'the new comment sits directly below the focused row, not at the end of the body',
  );
  const added = firstBody.children[1];
  assert.notEqual(added, anchored, 'the body gained a row rather than reordering the anchored one');
  assert.equal(added.nextElementSibling, following, 'the row that followed the focused one still follows');
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment'],
    'nothing was appended at the end of the document',
  );

  const field = added.querySelector(':scope > .ev-comment-text');
  assert.equal(document.activeElement, field, 'the new comment text field takes focus');
  assertCaretAtEnd(field);
});

test('the new comment is the anchor for the next add, so a shortcut run grows downward', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const [, following] = commentsIn(firstBody);

  commentFields(firstBody)[0].focus();
  endAddAction(document, 'add-comment');
  const firstAdded = firstBody.children[1];
  pressCommentShortcut(window, document.activeElement);
  const secondAdded = firstBody.children[2];

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-code'],
    'the third comment lands after the second, wherever the author is',
  );
  assert.equal(firstBody.children[0], commentsIn(firstBody)[0], 'the originally focused row stayed first');
  assert.equal(firstAdded.nextElementSibling, secondAdded, 'the run grows downward from the focused row');
  assert.equal(secondAdded.nextElementSibling, following, 'the run stops before the row that was already there');
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment'],
    'the ending section is untouched while the author works mid-document',
  );
  const field = secondAdded.querySelector(':scope > .ev-comment-text');
  assert.equal(document.activeElement, field, 'the shortcut focuses the newest comment field');
  assertCaretAtEnd(field);
});

test('a run of adds keeps its anchor through focus in the app chrome', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const chromeStops = [
    ['the add toolbox itself', () => document.querySelector(
      '#evidence > [data-add-toolbox] > button[data-action="add-comment"]')],
    ['an opened section toolbox', () => sectionPalette(first).querySelector('[data-action="delete"]')],
    ['the table of contents', () => document.querySelector('#toc-tree .toc-entry')],
    ['the toolbar', () => document.getElementById('save-btn')],
    ['the help panel', () => document.querySelector('#help-panel .help-topic-link')],
  ];

  for (const [where, findControl] of chromeStops) {
    commentFields(firstBody)[0].focus();
    // Re-read the control each time: chrome is re-rendered after every add, so
    // a control found once would be a detached element by the second round.
    const control = findControl();
    assert.ok(control, `the check can find a control to focus in ${where}`);
    control.focus();
    assert.notEqual(document.activeElement, commentFields(firstBody)[0],
      `${where}: this focus really moved`);
    endAddAction(document, 'add-comment');
  }

  // Five chrome stops, five adds, each one landing under the row the author was
  // in — and each new comment becoming the anchor for the next, since focusing
  // a new content field is a content focus.
  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-code'],
    'chrome focus never wiped the anchor, so the run kept growing from it',
  );
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'the document end gained nothing');
});

test('focus dropped to the body — a press on non-editable content — leaves the anchor alone', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);

  commentFields(firstBody)[0].focus();
  // What Chromium does when the author presses empty space or a section number:
  // focus lands on the body. jsdom cannot get there by clicking, so the event a
  // browser fires is dispatched at the body — the app's focus handling then sees
  // exactly what it sees in a browser.
  document.body.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-code'],
    'the anchored row still owns the add',
  );
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'], 'nothing appended at the document end');
});

test('a URL row open for editing anchors the add after the row, not after its input', () => {
  // A1 counts "the URL row's input while the row is open in edit mode" among the
  // fields that set the anchor, and the anchor stored is the row itself.
  const { document } = loadApp();
  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-comment').click();
  // The URL row comes from the comment's own toolbox, which adds after that row. A section
  // toolbox's `+ url` now starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this shape wants the comment above the URL row.
  sectionAction(commentsIn(firstBody)[0], 'add-url').click();
  const urlRow = firstBody.querySelector(':scope > .ev-url');
  assert.equal(
    document.activeElement,
    urlRow.querySelector(':scope > .ev-url-editor > .ev-url-input'),
    '+ url opens the row with its URL field focused',
  );

  endAddAction(document, 'add-comment');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-url', 'ev-comment']);

  // The row's other editing field stands for the same row, so a further add still
  // lands after the row rather than after the comment that landed there a moment ago.
  urlRow.querySelector(':scope > .ev-url-editor > .ev-text-input').focus();
  endAddAction(document, 'add-comment');
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-url', 'ev-comment', 'ev-comment']);
});

test('focusing the document title clears the anchor, and the add takes the fallback', () => {
  const { document } = loadApp();
  const titleField = document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');
  assert.equal(document.activeElement, titleField,
    'a freshly opened document holds focus on the document title');
  const { first, second } = buildDocument(document);

  commentFields(bodyOf(first))[0].focus();
  titleField.focus();

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(bodyOf(first)),
    ['ev-comment', 'ev-comment', 'ev-code'],
    'the row that was focused is no longer an anchor: the title sits outside the section tree',
  );
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment', 'ev-comment'],
    'the comment went to the end of the ending section, as it does today',
  );
});

test('a freshly opened document holds the title, so its first add takes the fallback', () => {
  const { document } = loadApp();
  assert.equal(document.activeElement, document.querySelector('.ev-doc-title-text'),
    'the app opens with the caret in the document title');

  const section = addFirstSection(document);
  endAddAction(document, 'add-comment');

  assert.deepEqual(classList(bodyOf(section)), ['ev-comment'],
    'the session\'s first comment goes where today\'s rule puts it');
});

test('with nothing focused, + comment still appends to the ending section', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);

  document.activeElement.blur();
  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(bodyOf(first)),
    ['ev-comment', 'ev-comment', 'ev-code'],
    'the anchored row kept its body',
  );
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment', 'ev-comment'],
    'the fallback walk to the ending section is unchanged',
  );
});

test('every add action of the toolbox reads the focus anchor, each in its own way', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  // Section 1's first comment: its row has a sibling after it, and its body is
  // not the document's last body. "After this row" and "at the document end" are
  // then provably different places, so an action that grew after the anchor
  // cannot hide behind an empty tail.
  const anchorBody = bodyOf(first);
  const secondBody = bodyOf(second);
  const anchor = commentsIn(anchorBody)[0];
  assert.ok(anchor.closest('.ev-comment').nextElementSibling, 'the anchored row has a sibling after it');
  assert.notEqual(anchorBody, secondBody, 'the anchor sits away from the document end');

  // The six adds that grow from the anchored row itself: `+ comment` (02),
  // `+ code` / `+ property` / `+ URL` (03) and `+ file` (04), each pinned by a suite of
  // its own, and `+ screenshot` (05), pinned below and in
  // test/focus-anchored-screenshot-adds.test.js, where the row-strip rules live.
  commentFields(anchorBody)[0].focus();
  endAddAction(document, 'add-comment');
  assert.deepEqual(classList(anchorBody), ['ev-comment', 'ev-comment', 'ev-comment', 'ev-code'],
    '+ comment grows immediately after the focused comment row');

  commentFields(anchorBody)[0].focus();
  const ending = classList(secondBody);
  endAddAction(document, 'add-screenshot');
  assert.ok(commentsIn(anchorBody)[0].nextElementSibling.matches('.ev-screenshot-pending'),
    '+ screenshot opens its placeholder in the anchored row body, directly after that row');
  assert.deepEqual(classList(secondBody), ending,
    '+ screenshot left the ending section alone');

  // `+ subsection` joined them in 08: a section between two rows is an ordinary sibling
  // of them, so it answers at the same slot. Its rule table is pinned in
  // test/focus-anchored-subsection-adds.test.js; this only shows the anchor is read.
  commentFields(anchorBody)[0].focus();
  const beforeSubsection = classList(anchorBody);
  endAddAction(document, 'add-section-sub');
  assert.deepEqual(classList(anchorBody),
    [beforeSubsection[0], 'ev-section', ...beforeSubsection.slice(1)],
    '+ subsection landed immediately after the focused row, as a sibling of it');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'],
    '+ subsection appended nothing to the ending section it used to reach');

  // `+ section` was the last action still on the unwidened path, and 09 widened it. It
  // stays a *top-level* section, so it grows from the top-level section holding the
  // anchor rather than from the anchored row: here that is between the two sections,
  // with the toolbox staying where it was. Its rule table is pinned in
  // test/focus-anchored-add-section.test.js; this only shows the anchor is read here too.
  commentFields(anchorBody)[0].focus();
  const beforeSection = classList(anchorBody);
  endAddAction(document, 'add-section-top');
  const tops = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(tops.length, 3, 'the document has a third top-level section');
  assert.equal(tops[1].previousElementSibling, first,
    '+ section landed after the top-level section holding the focused row');
  assert.equal(tops[1].nextElementSibling, second,
    'immediately before the following top-level section, not at the document end');
  assert.equal(tops.at(-1).nextElementSibling,
    document.querySelector('#evidence > .ev-end-add-toolbox'),
    'the add toolbox stayed after the last top-level section');
  assert.deepEqual(classList(anchorBody), beforeSection,
    '+ section grew nothing inside the body the anchored row sits in');
});

test('deleting the anchored comment drops the anchor, and the add falls back', () => {
  const { document } = loadApp();
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);

  commentFields(firstBody)[0].focus();
  sectionAction(commentsIn(firstBody)[0], 'delete').click();

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code'],
    'the anchored row is gone from the document',
  );

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(firstBody),
    ['ev-comment', 'ev-code'],
    'nothing inserted where the deleted row was',
  );
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment', 'ev-comment'],
    'with no anchor the add took today\'s ending-section path',
  );
});

test('deleting a section that held the anchor drops the anchor too', () => {
  const { window, document } = loadApp();
  window.confirm = () => true;
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  const sectionsIn = (body) => [...body.querySelectorAll(':scope > .ev-section')];

  sectionAction(first, 'add-section-sub').click();
  const [nested] = sectionsIn(firstBody);
  sectionAction(nested, 'add-comment').click();

  nested.querySelector('.ev-comment > .ev-comment-text').focus();
  sectionAction(first, 'add-section-sub').click();
  // The second subsection is read by identity, not as the body's last child: a section toolbox's
  // `+ subsection` now *starts* the body it lands in
  // (.scratch/section-palette-head-adds/05), so it sits in front of the one the first add made.
  const nestedAgain = sectionsIn(firstBody).find((section) => section !== nested);
  sectionAction(nestedAgain, 'delete').click();

  assert.deepEqual(
    classList(firstBody),
    ['ev-section', 'ev-comment', 'ev-comment', 'ev-code'],
    'the subsection that held the focused comment is gone, with its content, and the body still '
    + 'starts with the subsection the first add made',
  );

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(bodyOf(nested)),
    ['ev-comment'],
    'the surviving subsection gained nothing',
  );
  assert.deepEqual(
    classList(bodyOf(second)),
    ['ev-comment', 'ev-comment'],
    'the add fell back to the end of the ending section',
  );
});

test('a drag that only moves the anchored row keeps the anchor and follows its new position', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  sectionAction(second, 'add-comment').click();
  const firstBody = bodyOf(first);
  const secondBody = bodyOf(second);
  const [moved] = commentsIn(firstBody);
  const [, lastOfSecond] = commentsIn(secondBody);

  moved.querySelector(':scope > .ev-comment-text').focus();
  assert.ok(window.__evidence && typeof window.__evidence.moveElement === 'function',
    'the drag move seam is available');
  // The author drags the row they were in down into the next section, into the
  // middle of its rows: still the same element, and now somewhere else.
  assert.ok(window.__evidence.moveElement(moved, secondBody, lastOfSecond), 'the row moved by drag');

  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-code'], 'the row left section 1');
  assert.deepEqual(
    classList(secondBody),
    ['ev-comment', 'ev-comment', 'ev-comment'],
    'the moved row now sits between the two comments of section 2',
  );

  endAddAction(document, 'add-comment');

  assert.deepEqual(
    classList(secondBody),
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-comment'],
    'the new comment went straight after the moved row, not at the end of the body',
  );
  assert.ok(moved.nextElementSibling.matches('.ev-comment'),
    'the row the author moved is what the new comment follows');
  assert.equal(moved.nextElementSibling.nextElementSibling, lastOfSecond,
    'the row that was there still follows the new one');
});

test('the anchor is script state: no marker on any element, and the saved bytes carry only the added comment', async () => {
  const { document, downloads } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  sectionAction(section, 'add-comment').click();
  const fields = commentFields(bodyOf(section));
  fields[0].textContent = 'first';
  fields[1].textContent = 'second';
  const anchoredRow = '<div class="ev-comment"><span class="ev-text ev-comment-text">first</span></div>';
  const addedRow = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';

  document.getElementById('save-btn').click();
  const before = await downloadText(downloads.at(-1));

  fields[0].focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(
    [...document.querySelectorAll('#evidence [data-anchor], #evidence [data-anchor-row], #evidence [data-focused], #evidence [data-focus-anchor], #evidence .ev-focused')],
    [],
    'no element in the document marks the remembered anchor',
  );

  document.getElementById('save-btn').click();
  const after = await downloadText(downloads.at(-1));

  assert.equal(after, before.replace(anchoredRow, anchoredRow + addedRow),
    'the saved bytes differ from the pre-add bytes by the added comment, and by nothing else');
});

test('an anchored add renumbers, re-chromes and reports exactly as an appended one does', () => {
  const { window, document } = loadApp();
  const { first, second } = buildDocument(document);
  const nums = () => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);

  document.activeElement.blur();
  endAddAction(document, 'add-comment');
  const appended = latestOperationResult(window);

  commentFields(bodyOf(first))[0].focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(nums(), ['1', '2'], 'a content add never renumbers the section tree');
  assert.deepEqual(latestOperationResult(window), appended,
    'the status line says the same thing wherever the add landed');
  assert.equal(
    second.nextElementSibling,
    document.querySelector('#evidence > .ev-end-add-toolbox'),
    'the add toolbox is still below the last top-level section',
  );
  const added = bodyOf(first).children[1];
  assert.deepEqual(
    [...added.children].map((child) => child.className),
    ['ev-drag-handle', 'ev-text ev-comment-text', 'ev-controls', 'ev-copy-overlay'],
    'the anchored comment row is built like any other, with its own chrome',
  );
  assert.ok(added.querySelector(':scope > .ev-drag-handle').hasAttribute('data-chrome'),
    'the drag handle is chrome');
  assert.ok(added.querySelector(':scope > .ev-controls').hasAttribute('data-chrome'),
    'the control row is chrome');
});

test('an anchored comment add still aligns the property columns of its section', () => {
  const { window, document } = loadApp();
  const first = addFirstSection(document);
  const firstBody = bodyOf(first);
  sectionAction(first, 'add-property').click();
  sectionAction(first, 'add-property').click();
  const properties = [...firstBody.querySelectorAll(':scope > .ev-property')];
  properties[0].querySelector(':scope > .ev-prop-key').textContent = 'A';
  properties[1].querySelector(':scope > .ev-prop-key').textContent = 'Longest';
  // The pixel seam the property-alignment suite uses (SPEC §18).
  window.__evidence.measureKeyWidth = (key) => key.textContent.length * 10;
  Object.defineProperty(firstBody, 'clientWidth', { configurable: true, value: 500 });

  properties[1].querySelector(':scope > .ev-prop-value').focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(classList(firstBody), ['ev-property', 'ev-property', 'ev-comment']);
  const aligned = [...firstBody.querySelectorAll(':scope > .ev-property')];
  assert.equal(new Set(aligned.map((p) => p.getAttribute('data-key-w'))).size, 1);
  assert.equal(aligned[0].getAttribute('data-key-w'), '70',
    'the longest key still sets the shared column after an anchored add');
});

test('a focused screenshot caption anchors + comment after the whole row strip', async () => {
  const { window, document } = loadApp();
  stubImagePipeline(window);
  const { first, second } = buildDocument(document);
  const firstBody = bodyOf(first);
  // The strip comes from the bottom add toolbox with the body's last row focused — the
  // after-the-anchored-row rule — because a section toolbox's `+ screenshot` starts the body it
  // lands in now (.scratch/section-palette-head-adds/06) and this shape wants it below the code row.
  pasteImage(window, pendingScreenshotAfterContent(first));
  await waitFor(() => firstBody.querySelector(':scope > .ev-shot-row .ev-screenshot img'));
  assert.deepEqual(classList(firstBody), ['ev-comment', 'ev-comment', 'ev-code', 'ev-shot-row'],
    'the screenshot joins section 1 as a row of its own');

  // The caption is a content field, so the screenshot — and through it the whole row
  // strip around it — is what the add anchors on. Ticket 05 brought `+ comment` into
  // that answer, which is what makes all five body-level adds agree that a strip is
  // never cut in half.
  firstBody.querySelector('.ev-caption').focus();
  endAddAction(document, 'add-comment');

  assert.deepEqual(classList(firstBody),
    ['ev-comment', 'ev-comment', 'ev-code', 'ev-shot-row', 'ev-comment'],
    'the comment went immediately after the whole strip, not at the document end');
  assert.deepEqual(classList(firstBody.querySelector(':scope > .ev-shot-row')),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot'], 'no comment joined the strip');
  assert.deepEqual(classList(bodyOf(second)), ['ev-comment'],
    'the ending section gained nothing');
});
