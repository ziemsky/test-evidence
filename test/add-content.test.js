import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, createFileSystemEnv, downloadText, addFirstSection, loadSectionWithBody, sectionAction, sectionPalette, endAddAction, endAddButton, screenStyles, stylesheetRule, assertCaretAtEnd, subsectionAfterContent } from './helpers.js';

// 0115: the persistent add toolbox replaces the standalone + section button.
// 0040: bare boot has no sections, so the toolbox sits below the title row
// until the first section is added, then content adds target the trailing
// subsection when present, or the last top-level section otherwise.
// focus-anchored adds (02, 03, 05, 07, 09) put the add toolbox under the focus rule, and
// the end-toolbox clicks below still land where 0115 put them: each fallback check holds
// focus on the document title, which names no place in the section tree and leaves no
// anchor, so its adds take the document-end fallback — the append-at-end 0115 pinned. A
// focused *section title* is an anchor too — it starts its section (07) — so no check here
// leans on one, and a focused *row* is an anchor whose adds land after it, pinned in
// test/focus-anchored-comment-add.test.js and
// test/focus-anchored-code-property-url-adds.test.js rather than here. The section body
// each fallback check measures is authored markup, never content assembled with the + tools
// whose placement those other suites are testing. The tooltip wording pinned below is the
// sentence spec A4 approved for the focus rule (ticket 10); the placement checks further down
// still sit at the document end because of the fallback they exercise, not because of the tooltip.

// Spec A4's approved sentences for the six content adds (../.scratch/focus-anchored-adds/spec.md),
// transcribed from the spec rather than read back out of the app, so the two sides cannot agree with
// each other while both drift from the spec. A4 writes an ASCII apostrophe in "ending section's" where
// the app's help prose uses U+2019; the tooltip follows A4, so that apostrophe is escaped below. The
// three section-add sentences come from the same kind of source —
// ../.scratch/section-add-family/spec.md, Decision 5, this toolbox's focus-worded column — and they
// sit in this one table because one table pins every add tool of this toolbox
// (.scratch/section-add-family/04).
const APPROVED_TOOLTIPS = {
  'add-section-top': 'Add a top-level section after the section holding the focus. With nothing focused, after the last top-level section.',
  'add-section-sub': 'Add a section inside the section holding the focus — at the start of a focused section, or immediately after a focused row. With nothing focused, at the end of the last top-level section.',
  'add-section-sib': 'Add a section beside the section holding the focus, at its own level. With nothing focused, after the last top-level section.',
  'add-comment': 'Append a comment after the focused element, or at the end of the document with nothing focused. Creates a top-level section first if needed.',
  'add-code': 'Append a code snippet after the focused element, or at the end of the document with nothing focused. Creates a top-level section first if needed.',
  'add-property': 'Append a key/value property after the focused element, or at the end of the document with nothing focused. Creates a top-level section first if needed.',
  'add-screenshot': 'Prepare a screenshot paste inside the focused screenshot row, just after its focused image, or immediately after any other focused element. With nothing focused, at the end of the ending section\'s last screenshot row — the ending section being the deepest trailing subsection, or the last top-level section. Creates a top-level section first if needed.',
  'add-file': 'Append a chosen file after the focused element, or at the end of the document with nothing focused. Creates a top-level section first if needed.',
  'add-url': 'Append a URL after the focused element, or at the end of the document with nothing focused. Creates a top-level section first if needed.',
};

test('each add toolbox tooltip states the placement rule in the words spec A4 approved', () => {
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });
  for (const [action, sentence] of Object.entries(APPROVED_TOOLTIPS)) {
    assert.equal(
      endAddButton(document, action).title,
      sentence,
      `${action}'s tooltip is A4's sentence, character for character`,
    );
  }
});

test('+ screenshot names the ending section and defines it in the same sentence', () => {
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const tooltip = endAddButton(document, 'add-screenshot').title;
  assert.equal(
    tooltip.split('ending section').length - 1,
    2,
    'the fallback is named as a term, then defined, in one tooltip',
  );
  assert.match(
    tooltip,
    /the ending section being the deepest trailing subsection, or the last top-level section/,
    'the definition says what the ending section is instead of leaving it implied',
  );
});

test('every tooltip states the rule and never names a place in the document it sits in', () => {
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const titles = ['Checkout', 'Rollback', 'Postmortem'];
  for (const title of titles) {
    endAddAction(document, 'add-section-top');
    const last = [...document.querySelectorAll('#evidence > .ev-section')].at(-1);
    last.querySelector(':scope > .ev-title > .ev-title-text').textContent = title;
  }
  assert.deepEqual(
    [...document.querySelectorAll('#evidence > .ev-section > .ev-title > .ev-num')].map((n) => n.textContent),
    ['1', '2', '3'],
    'the document grew into numbered sections a tooltip could leak',
  );
  // The doc has grown to three named sections with numbered titles, the file and
  // screenshot controls are live here, and every control still reads exactly the
  // approved sentence: no access prefix, no digit, and no title quoted from the
  // document the control sits in. A check that only read the disabled pair would
  // never notice wording that starts naming the ending section once there is one.
  for (const [action, sentence] of Object.entries(APPROVED_TOOLTIPS)) {
    const tooltip = endAddButton(document, action).title;
    assert.equal(tooltip, sentence, `${action}'s wording stays the same as the document grows`);
    assert.doesNotMatch(tooltip, /\d/, `${action}'s tooltip quotes no section number`);
    for (const title of titles) {
      assert.ok(!tooltip.includes(title), `${action}'s tooltip names no section of this document`);
    }
  }
});

test('disabled global file and screenshot buttons keep their access prefix before the rule', () => {
  const { document } = loadApp(undefined, { fileSystemAccess: false });
  for (const [action, reason] of [
    ['add-file', 'File attachments require File System Access. '],
    ['add-screenshot', 'Adding screenshots requires File System Access. '],
  ]) {
    assert.ok(
      endAddButton(document, action).disabled,
      `${action} is disabled without File System Access, the state its wording is read in`,
    );
    assert.equal(
      endAddButton(document, action).title,
      reason + APPROVED_TOOLTIPS[action],
      `${action}'s disabled tooltip is the access guidance followed by the unchanged rule`,
    );
  }
});

// All nine of this toolbox's add tools answer a key of their own: the key each one answers is the table in
// test/helpers.js (ADD_SHORTCUT_KEYS), and the third verb of the section family joined it in
// .scratch/section-add-family/05.
const SHORTCUT_TOOLS = Object.keys(APPROVED_TOOLTIPS);

test('every add toolbox button that answers a key still renders its shortcut hint inside it', () => {
  const { document } = loadApp(undefined, { fileSystemAccess: false });
  // Which key each control answers is ticket 11's to pin. This check only holds that
  // writing a tooltip left the chip alone, and that a disabled button still shows one.
  const tools = [...document.querySelector('#evidence > [data-add-toolbox]')
    .querySelectorAll(':scope > button')].map((button) => button.dataset.action);
  assert.equal(tools.length, 9, 'this toolbox holds nine add tools, all of them keyed');
  assert.deepEqual(tools.filter((action) => !SHORTCUT_TOOLS.includes(action)), [],
    'and no tool of it answers no key — the section family carries three chips, not two');
  for (const action of SHORTCUT_TOOLS) {
    const chips = [...endAddButton(document, action).querySelectorAll('span.ev-action-shortcut')];
    assert.equal(chips.length, 1, `${action}'s button carries exactly one shortcut chip`);
    assert.match(
      chips[0].textContent,
      /^Ctrl\+.$/,
      `${action}'s shortcut chip still reads as a shortcut`,
    );
  }
  assert.equal(endAddButton(document, 'add-section-sib').querySelector(':scope > span.ev-action-shortcut')
    .textContent, 'Ctrl+g',
    'and the chip on `+ section: sib` names the key it answers, spelled like the chips beside it');
});

// The fallback checks' starting bodies are authored markup: the same content the section
// toolbox's clicks used to assemble — a comment and a nested subsection, in the order each
// check wants them, at the same depths — so the exact child list each one asserts names the
// document the check wrote, not the accident of where a section toolbox appended. The two
// global-add checks that used to grow their fixture by clicking a section toolbox's
// `+ subsection` boot from NESTED_SECTION through the same seam: each one reads the slot that
// fixture child sits in after the add it measures, so the nesting it reads has to belong to the
// document rather than to where a moved tool happened to place it. What keeps its clicks is the
// add a check is about: `+ subsection` nesting and depth, the body-order checks, and the
// save/reload round trip.
const COMMENT_ROW = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';
const NESTED_SECTION = '<section class="ev-section"><h2 class="ev-title">' +
  '<span class="ev-text ev-title-text"></span></h2><div class="ev-body"></div></section>';

// This is the ending-section fallback, not the focus rule: the document title is
// focused, which names no place in the section tree and leaves no anchor, so every
// add below takes the fallback — which is the append-at-end 0115 pinned.
// With a *row* focused, the comment add grows after that row (ticket 02,
// test/focus-anchored-comment-add.test.js) and so do the code, property and URL adds
// (ticket 03, test/focus-anchored-code-property-url-adds.test.js); the screenshot add
// gets its strip answer in ticket 05, and a focused *section title* starts that
// section with every content add in ticket 07,
// test/focus-anchored-section-adds.test.js).
test('persistent add actions fall back to the latest subsection when it ends the document', () => {
  const { document, section: first } = loadSectionWithBody(COMMENT_ROW + NESTED_SECTION);
  const firstBody = first.querySelector(':scope > .ev-body');
  const nested = firstBody.querySelector(':scope > .ev-section');
  const nestedBody = nested.querySelector(':scope > .ev-body');
  document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text').focus();
  assert.equal(document.activeElement,
    document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text'),
    'the document title holds the focus, so nothing in the section tree is anchored');

  endAddAction(document, 'add-comment');
  endAddAction(document, 'add-code');
  endAddAction(document, 'add-property');
  endAddAction(document, 'add-url');
  endAddAction(document, 'add-screenshot');

  assert.deepEqual(
    [...firstBody.children].map((child) => child.className),
    ['ev-comment', 'ev-section'],
    'the top-level section keeps its existing children',
  );
  assert.deepEqual(
    [...nestedBody.children].map((child) => child.className),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-url', 'ev-screenshot-pending'],
    'new content appends in click order to the latest subsection',
  );
});

// The ending-section fallback again, and the only one that pins it for `+ subsection`:
// the document title holds the focus, so no element is anchored and the add appends to
// the last top-level section — even though a subsection ends that section. With the
// nested subsection's own title focused the same click starts *that* subsection instead,
// and with any row focused it lands after that row: the anchored rule, with a section
// among rows as their ordinary sibling, is pinned in
// test/focus-anchored-subsection-adds.test.js (ticket 08).
test('global + subsection falls back to the last top-level section when nothing is anchored', () => {
  // The starting document — one top-level section whose body holds a single untitled child
  // section, the exact shape a section toolbox's `+ subsection` used to assemble — is authored
  // markup. That tool is one of the three the section-add family moves
  // (.scratch/section-add-family/03), and what this check reads is the body order the *global*
  // add lands in, so the fixture's nesting must not be that tool's answer.
  const { document, section: first } = loadSectionWithBody(NESTED_SECTION);
  const firstBody = first.querySelector(':scope > .ev-body');
  const nested = firstBody.querySelector(':scope > .ev-section');
  assert.ok(nested, 'the authored body starts as the one child section it claims');

  document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text').focus();
  endAddAction(document, 'add-section-sub');

  assert.deepEqual(
    [...firstBody.children].map((child) => child.className),
    ['ev-section', 'ev-section'],
    'the new subsection is the last child of the top-level section',
  );
  assert.equal(nested.querySelector(':scope > .ev-body').children.length, 0, 'the trailing subsection is not selected as its parent');
  assert.equal(firstBody.lastElementChild.parentElement, firstBody, 'the new subsection is a top-level section child');
});

test('persistent add actions fall back to the last top-level section after a later leaf row', () => {
  const { document, section: first } = loadSectionWithBody(NESTED_SECTION + COMMENT_ROW);
  const firstBody = first.querySelector(':scope > .ev-body');
  const nested = firstBody.querySelector(':scope > .ev-section');
  document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text').focus();
  assert.equal(document.activeElement,
    document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text'),
    'the document title holds the focus, so nothing in the section tree is anchored');

  endAddAction(document, 'add-code');

  assert.equal(nested.querySelector(':scope > .ev-body').children.length, 0, 'the nested section is not selected');
  assert.deepEqual(
    [...firstBody.children].map((child) => child.className),
    ['ev-section', 'ev-comment', 'ev-code'],
    'the new row follows the later leaf in the last top-level section',
  );
});

test('the global + section action always adds a new top-level section', () => {
  // The same authored fixture as the check above: this one reads that child section's slot —
  // that it is still nested — after the global add, so it boots with the nesting rather than
  // asking a section toolbox's `+ subsection` for it.
  const { document, section: first } = loadSectionWithBody(NESTED_SECTION);

  endAddAction(document, 'add-section-top');

  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 2, 'a new top-level section was added');
  assert.equal(first.querySelectorAll(':scope > .ev-body > .ev-section').length, 1, 'the existing subsection remains nested');
});

test('an empty document creates a section before adding content or a subsection', () => {
  const commentDoc = loadApp().document;
  endAddAction(commentDoc, 'add-comment');
  const [commentSection] = [...commentDoc.querySelectorAll('#evidence > .ev-section')];
  assert.ok(commentSection, 'a top-level section is created');
  assert.equal(commentSection.querySelectorAll(':scope > .ev-body > .ev-comment').length, 1);

  const subsectionDoc = loadApp().document;
  endAddAction(subsectionDoc, 'add-section-sub');
  const [parent] = [...subsectionDoc.querySelectorAll('#evidence > .ev-section')];
  assert.ok(parent, 'a top-level parent section is created');
  assert.equal(parent.querySelectorAll(':scope > .ev-body > .ev-section').length, 1, 'the requested subsection is nested in it');

  const screenshotDoc = loadApp().document;
  endAddAction(screenshotDoc, 'add-screenshot');
  const [screenshotSection] = [...screenshotDoc.querySelectorAll('#evidence > .ev-section')];
  assert.ok(screenshotSection, 'screenshot add creates a top-level section first');
  assert.equal(screenshotSection.querySelectorAll(':scope > .ev-body > .ev-screenshot-pending').length, 1);
});

// .scratch/sticky-add-toolbox/03 rewrites this check in place rather than leaving it beside a
// new one: it still reads the toolbox's own stylesheet block, and still pins the row of tools
// inside it, but what it pins about the toolbox's shape is now the bottom band's — stuck to
// the bottom edge of the page on an opaque page surface, as wide as the content column.
// add-toolbox-placement.test.js holds the rest of the band contract.
test('the pinned add toolbox is an opaque, content-column-wide band of wrapping tools', () => {
  const css = screenStyles();
  const toolbox = stylesheetRule(css, '#evidence > .ev-end-add-toolbox');
  const band = stylesheetRule(css, '#evidence > .ev-end-add-toolbox[data-place="bottom"]');
  assert.match(band, /position:\s*sticky/, 'stuck to the document scroll');
  assert.match(band, /bottom:\s*0/, 'at the bottom edge of the page');
  assert.match(toolbox, /background:\s*var\(--ev-page-surface\)/, 'on an opaque page surface');
  assert.match(band, /width:\s*var\(--ev-content-column-width\)/, 'as wide as the content column');
  assert.match(toolbox, /display:\s*flex/, 'with its tools still a row');
  assert.match(toolbox, /flex-wrap:\s*wrap/, 'that wraps when the column narrows');
  assert.match(toolbox, /padding:/, 'and keeps its padded hit area');
});

test('+ section adds a new top-level section with an empty title', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const sections = document.querySelectorAll('#evidence > .ev-section');
  assert.equal(sections.length, 1, 'the first top-level section was added');
  assert.equal(sections[0].querySelector('.ev-title-text').textContent, '', 'new title is empty');
});

test('+ section focuses the new section\'s title', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const newTitle = document.querySelectorAll('#evidence > .ev-section')[0].querySelector('.ev-title-text');
  assert.equal(document.activeElement, newTitle, 'focus moved to the new title');
  assertCaretAtEnd(newTitle);
});

test('the new section matches the locked §3 shape', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const section = document.querySelectorAll('#evidence > .ev-section')[0];

  const h2 = section.querySelector(':scope > h2.ev-title');
  assert.ok(h2, 'header is an h2.ev-title');
  const children = [...h2.children];
  assert.deepEqual(
    children.map((el) => el.className),
    ['ev-drag-handle', 'ev-num', 'ev-text ev-title-text'],
    'exactly: drag handle, numbering span, and title span; actions live in the shared palette',
  );
  assert.ok(children[0].hasAttribute('data-chrome'), 'drag handle is chrome');
  assert.ok(children[1].hasAttribute('data-chrome'), 'numbering span is chrome');
  assert.equal(children[2].getAttribute('contenteditable'), 'true', 'title is editable');
  const palette = sectionPalette(section);
  assert.equal(palette.parentElement, document.getElementById('evidence'), 'palette is external chrome');
  assert.deepEqual(
    [...palette.querySelectorAll('button')].map((b) => b.dataset.action),
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'copy', 'copy-element', 'paste-after', 'paste-here', 'delete'],
    'section control row actions in spec order (+ code immediately follows + comment, and the '
    + 'section add family leads the list as one group, with the content adds behind it)',
  );
  const body = section.querySelector(':scope > .ev-body');
  assert.ok(body, 'section has an .ev-body');
  assert.equal(body.children.length, 0, 'new section body is empty');
});

test('+ subsection nests a section inside the clicked section\'s body', () => {
  const { document } = loadApp();
  const first = addFirstSection(document);
  sectionAction(first, 'add-section-sub').click();
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'still one top-level section');
  const nested = first.querySelector(':scope > .ev-body > .ev-section');
  assert.ok(nested, 'a section was nested in the body');
  assert.equal(nested.querySelector('.ev-title-text').textContent, '', 'new title is empty');
});

test('subsections nest to any depth, each appended to its own body', () => {
  const { document } = loadApp();
  const level1 = addFirstSection(document);
  sectionAction(level1, 'add-section-sub').click();
  const level2 = level1.querySelector(':scope > .ev-body > .ev-section');
  assert.ok(level2, 'depth 2 exists');
  sectionAction(level2, 'add-section-sub').click();
  const level3 = level2.querySelector(':scope > .ev-body > .ev-section');
  assert.ok(level3, 'depth 3 exists');
  assert.ok(level3.querySelector(':scope > .ev-title'), 'deepest section has the full locked shape');
  assert.equal(level3.querySelector('.ev-title-text').textContent, '', 'deepest title is empty and focused');
  assert.equal(document.activeElement, level3.querySelector('.ev-title-text'), 'focus follows the newest section');
  assertCaretAtEnd(level3.querySelector('.ev-title-text'));
});

test('+ subsection starts the items in the body it adds to', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  const body = section.querySelector(':scope > .ev-body');
  // the body starts empty (0040: no boot content); the subsection lands in it
  sectionAction(section, 'add-section-sub').click();
  assert.deepEqual([...body.children].map((el) => el.className), ['ev-section'],
    'the empty body takes the subsection as its only child');
  // .scratch/section-palette-head-adds/05: the same toolbox click answered by the body end
  // before, and by the body head now. Two child sections carry the same class name, so which
  // one heads the body is read by identity: the subsection added first ends up last.
  const firstSub = body.children[0];
  sectionAction(section, 'add-section-sub').click();
  assert.deepEqual([...body.children].map((el) => el.className), ['ev-section', 'ev-section']);
  assert.equal(body.lastElementChild, firstSub,
    'the new subsection comes in front of the one already in the body');
});

test('+ comment adds a comment matching the locked §3 shape', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  const comment = section.querySelector(':scope > .ev-body > .ev-comment');
  assert.ok(comment, 'a comment was added to the body');
  const children = [...comment.children];
  assert.deepEqual(
    children.map((el) => el.className),
    ['ev-drag-handle', 'ev-text ev-comment-text', 'ev-controls', 'ev-copy-overlay'],
    'exactly: drag handle, editable text span, control row, and copy overlay',
  );
  assert.ok(children[0].hasAttribute('data-chrome'), 'drag handle is chrome');
  assert.equal(children[1].getAttribute('contenteditable'), 'true', 'comment text is editable');
  assert.equal(children[1].textContent, '', 'new comment text is empty');
  assert.ok(children[2].hasAttribute('data-chrome'), 'control row is chrome');
  assert.ok(children[3].hasAttribute('data-chrome'), 'copy overlay is chrome');
  assert.deepEqual(
    [...children[2].querySelectorAll('button')].map((b) => b.dataset.action),
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'copy', 'copy-element', 'paste-after', 'delete'],
    'comment control row actions',
  );
});

test('add actions focus the new text field and leave the typing caret ready', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);

  for (const [action, selector] of [
    ['add-comment', '.ev-comment-text'],
    ['add-code', '.ev-code-text'],
    ['add-property', '.ev-prop-key'],
  ]) {
    const rowClass = { 'add-comment': 'ev-comment', 'add-code': 'ev-code', 'add-property': 'ev-property' }[action];
    const before = new Set([...section.querySelectorAll(':scope > .ev-body > .' + rowClass)]);
    sectionAction(section, action).click();
    // The new row is whichever one of its kind was not in the body before the click: a section
    // toolbox's `+ code` and `+ property` start the body they are made in
    // (.scratch/section-palette-head-adds/04), so the new row is not always its last child.
    const [row] = [...section.querySelectorAll(':scope > .ev-body > .' + rowClass)]
      .filter((candidate) => !before.has(candidate));
    const field = row.querySelector(selector);
    assert.equal(document.activeElement, field, action + ' focuses its new text field');
    assertCaretAtEnd(field);
  }
});

test('+ property adds a key/value property matching the locked §3 shape', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-property').click();
  const props = section.querySelectorAll(':scope > .ev-body > .ev-property');
  assert.equal(props.length, 1, 'the property was added to the (empty) body');
  const prop = props[props.length - 1];
  const children = [...prop.children];
  assert.deepEqual(
    children.map((el) => el.className),
    ['ev-drag-handle', 'ev-text ev-prop-key', 'ev-sep', 'ev-text ev-prop-value', 'ev-controls', 'ev-copy-overlay'],
    'exactly: drag handle, key span, separator, value span, control row, and copy overlay',
  );
  assert.ok(children[0].hasAttribute('data-chrome'), 'drag handle is chrome');
  assert.equal(children[1].getAttribute('contenteditable'), 'true', 'key is editable');
  assert.equal(children[2].textContent, ':', 'separator is a colon');
  assert.equal(children[3].getAttribute('contenteditable'), 'true', 'value is editable');
  assert.equal(children[3].textContent, '', 'new value is empty');
  assert.ok(children[4].hasAttribute('data-chrome'), 'control row is chrome');
  assert.ok(children[5].hasAttribute('data-chrome'), 'copy overlay is chrome');
  assert.deepEqual(
    [...children[4].querySelectorAll('button')].map((b) => b.dataset.action),
    // 0107 (SPEC §29): the legacy row chrome mirrors the shared toolbox — the section add family
    // leads, then the six in-section content adds, above the existing tools.
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'copy', 'copy-element', 'paste-after', 'delete'],
    'property control row actions',
  );
});

test('items keep insertion order across mixed types', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  const body = section.querySelector(':scope > .ev-body');
  sectionAction(section, 'add-comment').click();
  // The property row comes from the comment's own toolbox, which adds after the row it was
  // opened on. A section toolbox's `+ property` starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this check is about click order down the body.
  sectionAction(body.querySelector(':scope > .ev-comment'), 'add-property').click();
  // The subsection trails the body's rows rather than starting it: this check is about click
  // order down the body, and 05 moved the section toolbox's answer to the head.
  subsectionAfterContent(section);
  const tags = [...body.children].map((el) => el.className);
  assert.deepEqual(tags, [
    'ev-comment', 'ev-property', 'ev-section', // inserted in click order
  ]);
});

test('numbering recomputes after every add (any item type)', () => {
  const { document } = loadApp();
  const nums = () => [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);
  assert.deepEqual(nums(), [], 'bare boot: no sections, no numbers');
  endAddAction(document, 'add-section-top');
  assert.deepEqual(nums(), ['1'], 'the first section is 1');
  endAddAction(document, 'add-section-top');
  assert.deepEqual(nums(), ['1', '2'], 'top-level add renumbers');
  sectionAction(document.querySelector('#evidence > .ev-section'), 'add-comment').click();
  assert.deepEqual(nums(), ['1', '2'], 'comment add keeps numbering');
  sectionAction(document.querySelector('#evidence > .ev-section'), 'add-section-sub').click();
  assert.deepEqual(nums(), ['1', '1.1', '2'], 'nested add renumbers by position');
});

test('content added in-session survives save/reload unchanged, in order', async () => {
  const first = loadApp();
  const section = addFirstSection(first.document);
  const firstBody = section.querySelector(':scope > .ev-body');
  sectionAction(section, 'add-comment').click();
  // The property row comes from the comment's own toolbox, which adds after the row it was
  // opened on. A section toolbox's `+ property` starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this check reloads the order it wrote.
  sectionAction(firstBody.querySelector(':scope > .ev-comment'), 'add-property').click();
  const comment = section.querySelector(':scope > .ev-body > .ev-comment');
  comment.querySelector('.ev-comment-text').textContent = 'passed on retry';
  const newProp = [...section.querySelectorAll(':scope > .ev-body > .ev-property')].pop();
  newProp.querySelector('.ev-prop-key').textContent = 'Flaky?';
  newProp.querySelector('.ev-prop-value').textContent = 'yes';
  // As in the check above: the subsection goes after the rows this check wrote in order, and
  // the reloaded document is read back in the same order.
  subsectionAfterContent(section);
  first.document.getElementById('save-btn').click();
  const savedText = await downloadText(first.downloads.find((d) => d.name));

  const second = loadApp(savedText);
  const adopted = second.document.querySelector('#evidence > .ev-section');
  const body = adopted.querySelector(':scope > .ev-body');
  const tags = [...body.children].map((el) => el.className);
  assert.deepEqual(tags, [
    'ev-comment', 'ev-property', 'ev-section',
  ], 'insertion order preserved across reload');
  assert.equal(adopted.querySelector('.ev-comment-text').textContent, 'passed on retry');
  const props = [...body.querySelectorAll(':scope > .ev-property')];
  assert.equal(props[0].querySelector('.ev-prop-key').textContent, 'Flaky?');
  assert.equal(props[0].querySelector('.ev-prop-value').textContent, 'yes');
  assert.equal(adopted.querySelectorAll('.ev-section').length, 1, 'nested section adopted too');

  // the adopted document is still fully growable:
  sectionAction(adopted, 'add-comment').click();
  assert.equal(body.querySelectorAll(':scope > .ev-comment').length, 2);
});

test('+ section appends after existing top-level sections', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-section-top');
  const titles = [...document.querySelectorAll('#evidence > .ev-section .ev-title-text')].map(
    (el) => el.textContent,
  );
  assert.deepEqual(titles, ['', '', '']);
});
