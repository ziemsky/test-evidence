// Test seam: the add toolbox at the foot of the document, and the three section tools it now leads
// with — the section add family as the author who is working at the bottom of the page meets it.
//
//   .scratch/section-add-family/spec.md, Decisions 1, 3, 4, 5, 6, 10
//   .scratch/section-add-family/issues/04-add-toolbox-three-section-tools.md
//
// The same three verbs live in a section's toolbox (test/section-toolbox-section-adds.test.js) and, from
// ticket 07, in the toolboxes of content rows. This file is the foot surface of the family: the add
// toolbox already carried `+ section` and `+ subsection`, and it now carries the third verb too, under
// the family's labels, in the family's order, with the family's sentences and glyphs. What is particular
// to this surface is *what the tools read* — the remembered focus anchor, exactly as the six content
// adds beside them do, and the document itself with nothing anchored. `+ section: sib` is new here, and
// the answer it must not take is the one the content adds fall back to: the walk down to the deepest
// trailing subsection.
//
// Seam: focus a field, press this toolbox's own button through the shared add-toolbox helpers, and read
// the document back — its top-level sections in order, the sections a section owns, the body a new
// section landed in, and the numbers the document displays. Nothing reaches into the app's placement
// code, and every starting document is authored markup, never one assembled with the tools this file
// checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  loadApp, addToolbox, endAddButton, endAddAction, endAddShortcut, createFileSystemEnv, appSource,
  sectionAction, operationLines, assertCaretAtEnd,
} from './helpers.js';

/** The app, with `html` authored straight into its evidence root. */
function mainWith(html) {
  return appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    `<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>${html}</main>`,
  );
}

/** One authored content row: a comment saying `text`. */
const row = (text) => '<div class="ev-comment"><span class="ev-text ev-comment-text">'
  + `${text}</span></div>`;

/** One authored property row, for the check that re-aligns property columns. */
const property = (key, value) => '<div class="ev-property"><span class="ev-text ev-prop-key">'
  + `${key}</span><span class="ev-text ev-prop-value">${value}</span></div>`;

/** One authored section: `title` for its heading, `inner` for its body. */
const authored = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;

// Three top-level sections — 1, 2 and 3 — with 2 three levels deep in places (2.1; 2.2, which holds
// 2.2.1; and 2.3), and with 3 ending in a subsection. That last one, 3.1, is the document's *ending
// section*: the deepest trailing subsection the content adds fall back to, and the one place no verb of
// this family may ever land.
const DOCUMENT = authored('Alpha', row('In 1'))
  + authored('Beta', row('In 2')
    + authored('Beta one', row('In 2.1'))
    + authored('Beta two', row('In 2.2')
      + authored('Beta two one', row('In 2.2.1')))
    + authored('Beta three', row('In 2.3')))
  + authored('Gamma', row('In 3')
    + authored('Gamma one', row('In 3.1')));

const START_NUMS = '1 2 2.1 2.2 2.2.1 2.3 3 3.1';

/** The three verbs of the section add family, in the order the family is spelled. */
const FAMILY = ['add-section-top', 'add-section-sub', 'add-section-sib'];

/** The document's own top-level sections, in order. */
const topLevel = (document) => [...document.querySelectorAll('#evidence > .ev-section')];

/** A body's children, named by class: what a check reads to say a body gained nothing. */
const classListOf = (body) => [...body.children].map((child) => child.className);

/** The body a section owns. */
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/** Every section number the document displays, in document order. */
const nums = (document) => [...document.querySelectorAll('.ev-section > .ev-title > .ev-num')]
  .map((number) => number.textContent);

/**
 * Where the section a press made went, stated so a key press and a button click can be compared
 * on it and so an absolute expectation can be written down next to that: the whole numbering,
 * the section whose body holds the new one (`#evidence` at the top level), and the section or row
 * it sits immediately after. Numbers are read after the press, which is what says at which depth
 * the new section came out.
 */
const answerShape = (document) => {
  const made = madeSection(document);
  const parent = made.parentElement;
  const owner = parent.matches('.ev-body') ? parent.closest('.ev-section') : null;
  const before = made.previousElementSibling;
  const number = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;
  return {
    numbers: nums(document).join(' '),
    inBodyOf: owner ? number(owner) : '#evidence',
    after: !before ? null : (before.matches('.ev-section') ? number(before) : `row (${before.className})`),
    topLevels: topLevel(document).length,
    sections: document.querySelectorAll('.ev-section').length,
  };
};

/** The one section with no title text yet: the section a press just made. */
const madeSection = (document) => {
  const empty = [...document.querySelectorAll('.ev-section')]
    .filter((section) => !section.querySelector(':scope > .ev-title > .ev-title-text').textContent.trim());
  assert.equal(empty.length, 1, 'exactly one section of the document is still untitled — the one made');
  return empty[0];
};

/**
 * The section the document numbers `number` — '2.2.1' is the section shown as 2.2.1. Reading a section by
 * its on-screen number says which section a check means even after the tool under test has renumbered
 * everything else.
 */
const sectionByNumber = (document, number) => {
  const section = [...document.querySelectorAll('.ev-section')].find(
    (candidate) => candidate.querySelector(':scope > .ev-title > .ev-num')?.textContent === number,
  );
  assert.ok(section, `the document holds a section numbered ${number}`);
  return section;
};

/**
 * Focus the comment row inside the section numbered `number`, and hand back the row itself: the
 * element an anchored add reads, while the caret sits in the text field inside it.
 */
const focusCommentIn = (document, number) => {
  const field = sectionByNumber(document, number)
    .querySelector(':scope > .ev-body > .ev-comment > .ev-comment-text');
  assert.ok(field, `section ${number} holds a comment row to focus in`);
  field.focus();
  assert.equal(document.activeElement, field, `the row inside ${number} holds the focus`);
  return field.closest('.ev-comment');
};

/** Focus the heading of the section numbered `number`. */
const focusTitleOf = (document, number) => {
  const field = sectionByNumber(document, number)
    .querySelector(':scope > .ev-title > .ev-title-text');
  field.focus();
  assert.equal(document.activeElement, field, `the heading of ${number} holds the focus`);
};

/** Focus the document title: the one focus that says nothing in the section tree is anchored. */
const focusNothing = (document) => {
  const field = document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');
  field.focus();
  assert.equal(document.activeElement, field,
    'the document title holds the focus, so nothing in the section tree is anchored');
};

/** The add toolbox's tools in the order it holds them — its direct children only, so the placement
 *  group nested inside it stays the group and never counts as a tool. */
const toolboxTools = (document) => [...addToolbox(document).querySelectorAll(':scope > button')]
  .map((button) => button.dataset.action);

/** The same tools as an author reads them: the label text that is each button's name. */
const toolboxLabels = (document) => [...addToolbox(document).querySelectorAll(':scope > button')]
  .map((button) => button.querySelector(':scope > .ev-action-label')?.textContent);

test('the add toolbox leads with the whole section add family, and nothing separates it from the rest', () => {
  const { document } = loadApp(mainWith(DOCUMENT));

  // The locked list in the locked order: the family first — top, sub, sib, adjacent and unbroken — then
  // the six content adds, this toolbox's `+ URL` last. This leading position belongs to this surface
  // alone: the add toolbox holds no copy, paste or delete for the group to sit beside.
  assert.deepEqual(toolboxTools(document), [...FAMILY,
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'],
    'the toolbox holds exactly the three section tools and the six content adds, the family leading');
  assert.deepEqual(toolboxLabels(document),
    ['+ section: top', '+ section: sub', '+ section: sib',
      '+ comment', '+ code', '+ property', '+ screenshot', '+ file', '+ URL'],
    'each tool is labelled word for word, and the family reads top, sub, sib');

  // No separators at this surface, exactly as before the family arrived: this toolbox is nothing but
  // adds, so there is no pair of groups for a line to fall between.
  assert.equal(addToolbox(document).querySelectorAll('hr').length, 0,
    'the add toolbox draws no group separator at all');

  // And the three are tools of this toolbox in the same sense as the content adds beside them: a glyph,
  // a label that is their accessible name, and — since the shortcut ticket — a shortcut chip for each of
  // the three verbs, in the order the family is spelled.
  for (const action of FAMILY) {
    const tool = endAddButton(document, action);
    assert.ok(tool.querySelector(':scope > .ev-action-icon path'), `${action} draws an icon`);
    assert.ok(tool.querySelector(':scope > .ev-action-label'),
      `${action} carries its label, which is what names the button`);
  }
  for (const [action, hint] of [
    ['add-section-top', 'Ctrl+e'], ['add-section-sub', 'Ctrl+u'], ['add-section-sib', 'Ctrl+g'],
  ]) {
    assert.equal(endAddButton(document, action).querySelector(':scope > .ev-action-shortcut')?.textContent,
      hint, `${action} shows the shortcut chip for its own key, spelled like the chips beside it`);
  }
});

// Each verb says its own rule in this toolbox's focus-worded sentences: a summoned toolbox names "the
// current element", this one names the focus and says what happens with nothing focused
// (.scratch/section-add-family/spec.md, Decision 5). The glyph table is the same one the section toolbox
// is pinned by — one verb draws one picture wherever it is offered.
const END_ADD_SENTENCES = {
  'add-section-top': 'Add a top-level section after the section holding the focus. With nothing focused, after the last top-level section.',
  'add-section-sub': 'Add a section inside the section holding the focus — at the start of a focused section, or immediately after a focused row. With nothing focused, at the end of the last top-level section.',
  'add-section-sib': 'Add a section beside the section holding the focus, at its own level. With nothing focused, after the last top-level section.',
};
const SECTION_ADD_GLYPHS = {
  'add-section-top': 'M2.5 3.5h7M2.5 7.5h5M2.5 11.5h5M10 9v4M8 11h4',
  'add-section-sub': 'M3 3h6M3 3v6M12 7v6M9 10h6',
  'add-section-sib': 'M2.5 4h6M2.5 8h6M2.5 12h6M12.5 6v4M10.5 8h4',
};

test('the three section tools say their rules in this toolbox\'s sentences and draw the family\'s glyphs', () => {
  const { document } = loadApp(mainWith(DOCUMENT));

  for (const [action, sentence] of Object.entries(END_ADD_SENTENCES)) {
    assert.equal(endAddButton(document, action).title, sentence,
      `${action} says its rule, in the focus-worded sentence this toolbox is fixed to`);
  }

  const paths = FAMILY.map((action) => {
    const path = endAddButton(document, action).querySelector(':scope > .ev-action-icon path');
    assert.ok(path, `${action} carries an icon`);
    return path.getAttribute('d');
  });
  assert.deepEqual(paths, Object.values(SECTION_ADD_GLYPHS),
    'each tool draws the glyph fixed for that verb — the block with the plus below-right, in the nested '
    + 'corner, and beside it');
  assert.equal(new Set(paths).size, 3,
    'and no two of the three tools sitting side by side draw the same picture');
});

test('a greyed + file or + screenshot keeps its reason ahead of its sentence, and no section tool goes grey', () => {
  const capable = loadApp(mainWith(DOCUMENT), { fs: createFileSystemEnv() });
  const live = Object.fromEntries(['add-file', 'add-screenshot']
    .map((action) => [action, endAddButton(capable.document, action).title]));

  const incapable = loadApp(mainWith(DOCUMENT), { fileSystemAccess: false });
  assert.deepEqual([...addToolbox(incapable.document).querySelectorAll(':scope > button')]
    .filter((button) => button.disabled).map((button) => button.dataset.action),
  ['add-screenshot', 'add-file'],
    'the greyed set of this toolbox is still exactly the two file-access tools — the family never joins it');

  for (const action of ['add-file', 'add-screenshot']) {
    const title = endAddButton(incapable.document, action).title;
    assert.ok(title.endsWith('. ' + live[action]),
      `${action} still puts its reason ahead of the very sentence it says while it is live`);
    assert.notEqual(title, live[action], 'and the reason really was written in front of it');
  }
  for (const action of FAMILY) {
    const tool = endAddButton(incapable.document, action);
    assert.equal(tool.disabled, false, `${action} is never greyed out, with file access or without`);
    assert.equal(tool.title, END_ADD_SENTENCES[action],
      `and it says its sentence with no reason glued in front of it`);
  }
});

test('the status line names the verb each section tool of this toolbox performed', () => {
  const { window, document } = loadApp(mainWith(DOCUMENT));
  const logs = window.__operationLogs;

  for (const [action, status] of [
    ['add-section-top', 'Add top-level section'],
    ['add-section-sub', 'Add subsection'],
    ['add-section-sib', 'Add sibling section'],
  ]) {
    focusCommentIn(document, '2.3');
    const before = logs.length;
    endAddAction(document, action);
    assert.deepEqual(operationLines(window, before),
      [`Operation started: ${status}`,
        `Operation finished: ${status} — success — ${status} completed`],
      `${action} reports what it did by name, so a reader of the status line can tell the three apart`);
  }
});

// The new verb at this surface. The anchor is the element the author is standing in, and `sib` answers
// for the *innermost section holding it* — not the anchor's own slot, which is what `sub` answers for,
// and never the ending-section walk the content adds fall back to.
test('`+ section: sib` with the focus in a row inside 2.3 inserts a section beside 2.3, at 2.3\'s depth', () => {
  const { document } = loadApp(mainWith(DOCUMENT));
  assert.equal(nums(document).join(' '), START_NUMS, 'the authored document is numbered as authored');
  const s2 = sectionByNumber(document, '2');
  const s23 = sectionByNumber(document, '2.3');
  const ending = sectionByNumber(document, '3.1'); // the deepest trailing subsection
  const endingBody = classListOf(bodyOf(ending));
  const bodyOf23 = classListOf(bodyOf(s23));

  focusCommentIn(document, '2.3');
  endAddAction(document, 'add-section-sib');

  const made = madeSection(document);
  assert.equal(bodyOf(s2), made.parentElement,
    'the new section belongs to the body that holds 2.3 — the same body, at the same depth');
  assert.equal(s23.nextElementSibling, made,
    'immediately after the section that holds the focused row, and nowhere else');
  assert.deepEqual(classListOf(bodyOf(s2)),
    ['ev-comment', 'ev-section', 'ev-section', 'ev-section', 'ev-section'],
    'so 2 gained one child section, beside the one the focus sits in');
  assert.equal(nums(document).join(' '), '1 2 2.1 2.2 2.2.1 2.3 2.4 3 3.1',
    'and the new section is numbered 2.4 at 2.3\'s own level');
  assert.deepEqual(classListOf(bodyOf(s23)), bodyOf23,
    'while 2.3\'s own body gained nothing — `sib` does not answer for the anchor\'s own slot');
  assert.deepEqual(classListOf(bodyOf(ending)), endingBody,
    'nor did anything land in the deepest trailing subsection the content adds\' fallback walks to');
  assert.equal(topLevel(document).length, 3, 'and the document still has three top-level sections');
  assert.equal(document.querySelectorAll('.ev-section').length, 9, 'exactly one section was created');

  const title = made.querySelector(':scope > .ev-title > .ev-title-text');
  assert.equal(document.activeElement, title,
    'and the author is left typing in its empty title');
  assertCaretAtEnd(title);
});

test('`+ section: sib` anchored three levels down grows beside that innermost section, not at the top level', () => {
  // The anchor sits in 2.2.1's row, and the innermost section holding it is 2.2.1 itself. `sib` answers
  // beside that section, at its depth; `top` read off the same focus answers the document's top level.
  // The two verbs disagree by design, and this is the check that says so.
  const CASES = {
    'add-section-sib': {
      parent: (document) => bodyOf(sectionByNumber(document, '2.2')),
      numbers: '1 2 2.1 2.2 2.2.1 2.2.2 2.3 3 3.1',
      beside: (document) => sectionByNumber(document, '2.2.1'),
      says: 'immediately after the innermost section holding the anchor, at that section\'s own depth',
    },
    'add-section-top': {
      parent: (document) => document.querySelector('#evidence'),
      numbers: '1 2 2.1 2.2 2.2.1 2.3 3 4 4.1',
      beside: (document) => sectionByNumber(document, '2'),
      says: 'immediately after the anchor\'s top-level ancestor, at the document\'s top level',
    },
  };
  for (const [action, answer] of Object.entries(CASES)) {
    const { document } = loadApp(mainWith(DOCUMENT));
    focusCommentIn(document, '2.2.1');
    endAddAction(document, action);

    const made = madeSection(document);
    assert.equal(answer.parent(document), made.parentElement,
      `${action}: anchored in 2.2.1, ${answer.says}`);
    assert.equal(answer.beside(document).nextElementSibling, made,
      `${action}: and it follows the section its shape names`);
    assert.equal(nums(document).join(' '), answer.numbers,
      `${action}: and the document is numbered the way that shape reads`);
  }
});

test('`+ section: sib` with a focused section title makes a sibling of that section', () => {
  // A focused heading anchors on the section itself, so the innermost section holding the anchor *is* the
  // focused section — and `sib` comes out beside it, the same answer the section toolbox gives over that
  // heading.
  const { document } = loadApp(mainWith(DOCUMENT));
  const s22 = sectionByNumber(document, '2.2');
  focusTitleOf(document, '2.2');

  endAddAction(document, 'add-section-sib');

  const made = madeSection(document);
  assert.equal(s22.nextElementSibling, made, 'the new section sits immediately after 2.2');
  assert.equal(made.parentElement, bodyOf(sectionByNumber(document, '2')),
    "in 2's body, at 2.2's depth");
  assert.equal(nums(document).join(' '), '1 2 2.1 2.2 2.2.1 2.3 2.4 3 3.1',
    'so 2.2.1 stays a child of 2.2 and the section that followed it moves down one');
});

// The keyboard is not a second API: `Ctrl+G` finds this toolbox's own `+ section: sib` button and clicks
// it, so the key takes exactly the answer the button takes from the same anchor, and the band's chip
// promises no key the app does not answer (.scratch/section-add-family/05, spec D7). Each shape below is
// compared between two documents — one moved by the key, one by the button — *and* pinned on its own, so
// a key and a button that both went wrong the same way would still fail.
test('`Ctrl+G` presses this toolbox\'s own `+ section: sib`, at the depth the anchor sits at', () => {
  const CASES = [
    {
      what: 'a row inside 2.2.1, three levels down',
      reach: (document) => focusCommentIn(document, '2.2.1'),
      shape: {
        numbers: '1 2 2.1 2.2 2.2.1 2.2.2 2.3 3 3.1', inBodyOf: '2.2', after: '2.2.1',
        topLevels: 3, sections: 9,
      },
    },
    {
      what: 'the heading of 2.2',
      reach: (document) => focusTitleOf(document, '2.2'),
      shape: {
        numbers: '1 2 2.1 2.2 2.2.1 2.3 2.4 3 3.1', inBodyOf: '2', after: '2.2',
        topLevels: 3, sections: 9,
      },
    },
  ];

  for (const testCase of CASES) {
    const pressed = loadApp(mainWith(DOCUMENT));
    const clicked = loadApp(mainWith(DOCUMENT));

    // What the key really does: one click, on the band's own tool, untrusted because no mouse was
    // involved. Anything else in the document and the keyboard would be a second placement path.
    const clicks = [];
    pressed.document.addEventListener('click', (event) => clicks.push({
      trusted: event.isTrusted,
      action: event.target.closest ? event.target.closest('[data-action]')?.dataset.action : null,
      inAddToolbox: Boolean(event.target.closest && event.target.closest('#evidence > [data-add-toolbox]')),
    }), true);

    testCase.reach(pressed.document);
    endAddShortcut(pressed.window, 'add-section-sib', pressed.document.activeElement);
    testCase.reach(clicked.document);
    endAddAction(clicked.document, 'add-section-sib');

    assert.deepEqual(answerShape(pressed.document), testCase.shape,
      `Ctrl+G with ${testCase.what}: the section came out where that depth says it goes`);
    assert.deepEqual(answerShape(clicked.document), testCase.shape,
      `clicking + section: sib with ${testCase.what}: the very same place`);
    assert.deepEqual(answerShape(pressed.document), answerShape(clicked.document),
      `with ${testCase.what}, the key and the button are one placement path, not two`);
    assert.deepEqual(clicks, [{ trusted: false, action: 'add-section-sib', inAddToolbox: true }],
      `with ${testCase.what}, the key pressed the band's own + section: sib button and nothing else`);

    const made = madeSection(pressed.document);
    const title = made.querySelector(':scope > .ev-title > .ev-title-text');
    assert.equal(pressed.document.activeElement, title,
      `and with ${testCase.what} the key left the author typing in the new section's empty title`);
    assertCaretAtEnd(title);
  }
});

test('`Ctrl+G` with nothing focused lands after the last top-level section, as the button does', () => {
  const ANSWER = {
    numbers: '1 2 2.1 2.2 2.2.1 2.3 3 3.1 4', inBodyOf: '#evidence', after: '3',
    topLevels: 4, sections: 9,
  };
  const pressed = loadApp(mainWith(DOCUMENT));
  const clicked = loadApp(mainWith(DOCUMENT));
  const ending = sectionByNumber(pressed.document, '3.1');
  const endingBody = classListOf(bodyOf(ending));

  focusNothing(pressed.document);
  endAddShortcut(pressed.window, 'add-section-sib', pressed.document.activeElement);
  focusNothing(clicked.document);
  endAddAction(clicked.document, 'add-section-sib');

  assert.deepEqual(answerShape(pressed.document), ANSWER,
    'with nothing anchored, Ctrl+G went to the top level after the document\'s last section');
  assert.deepEqual(answerShape(pressed.document), answerShape(clicked.document),
    'which is exactly where the band\'s own tool puts it unanchored');
  assert.deepEqual(classListOf(bodyOf(ending)), endingBody,
    'and the key took no part of the deepest-trailing-subsection fallback the content adds keep');
  assert.equal(pressed.document.querySelectorAll('.ev-section').length,
    clicked.document.querySelectorAll('.ev-section').length,
    'and one press made one section, by key exactly as by button');
});

test('`+ section: sub` and `+ section: top` answer the anchor as they did before the family arrived', () => {
  // The two verbs this toolbox already had. Their answers do not move in this ticket, so this is a guard
  // and not a new rule: anchored on a row, `sub` lands immediately after that row, inside the section
  // holding it, and `top` lands at the top level after the anchor's top-level ancestor. What this ticket
  // moves for them is the label, the sentence, the glyph and the status string.
  const { document } = loadApp(mainWith(DOCUMENT));
  const s23 = sectionByNumber(document, '2.3');
  const anchored = focusCommentIn(document, '2.3');
  endAddAction(document, 'add-section-sub');

  const sub = madeSection(document);
  assert.equal(sub.parentElement, bodyOf(s23), '`sub` grew inside the section holding the focused row');
  assert.equal(anchored.nextElementSibling, sub,
    'immediately after that row, as a sibling of it');
  assert.equal(nums(document).join(' '), '1 2 2.1 2.2 2.2.1 2.3 2.3.1 3 3.1',
    'so it is a child of 2.3, not a sibling of it');

  const fresh = loadApp(mainWith(DOCUMENT));
  focusCommentIn(fresh.document, '2.3');
  endAddAction(fresh.document, 'add-section-top');
  const made = madeSection(fresh.document);
  assert.equal(sectionByNumber(fresh.document, '2').nextElementSibling, made,
    'and `top` still lands after the top-level section holding that anchor');
  assert.equal(made.parentElement, fresh.document.querySelector('#evidence'),
    'at the top level, as a direct child of the document');
});

test('with nothing focused, top and sib both land after the last top-level section and sub appends to it', () => {
  const ANSWERS = {
    'add-section-top': { numbers: '1 2 2.1 2.2 2.2.1 2.3 3 3.1 4', atTopLevel: true },
    'add-section-sib': { numbers: '1 2 2.1 2.2 2.2.1 2.3 3 3.1 4', atTopLevel: true },
    'add-section-sub': { numbers: '1 2 2.1 2.2 2.2.1 2.3 3 3.1 3.2', atTopLevel: false },
  };
  for (const [action, answer] of Object.entries(ANSWERS)) {
    const { document } = loadApp(mainWith(DOCUMENT));
    const last = topLevel(document).at(-1);
    const ending = sectionByNumber(document, '3.1');
    const endingBody = classListOf(bodyOf(ending));

    focusNothing(document);
    endAddAction(document, action);

    const made = madeSection(document);
    if (answer.atTopLevel) {
      assert.equal(made.parentElement, document.querySelector('#evidence'),
        `${action}: with nothing anchored, the new section goes to the top level`);
      assert.equal(last.nextElementSibling, made,
        'immediately after the section that was the document\'s last one');
    } else {
      assert.equal(made.parentElement, bodyOf(last),
        `${action}: with nothing anchored, the new section is appended to the last top-level section`);
    }
    assert.equal(nums(document).join(' '), answer.numbers, `${action}: numbered where that shape reads`);
    assert.deepEqual(classListOf(bodyOf(ending)), endingBody,
      `${action}: and nothing used the deepest-trailing-subsection fallback the content adds keep`);
    assert.equal(document.querySelectorAll('.ev-section').length, 9,
      `${action}: exactly one section came out of the press`);
  }
});

test('an anchor that has been deleted takes the same document-level fallback', () => {
  const { window, document } = loadApp(mainWith(DOCUMENT));
  window.confirm = () => true;
  const anchored = focusCommentIn(document, '2.2.1');
  sectionAction(anchored, 'delete').click();

  endAddAction(document, 'add-section-sib');

  const made = madeSection(document);
  assert.equal(made.parentElement, document.querySelector('#evidence'),
    'the deleted row no longer anchors anything, so the press answered the document');
  assert.equal(topLevel(document).at(-1), made,
    'after the last top-level section — the same place `+ section: top` goes with nothing focused');
  assert.equal(nums(document).join(' '), '1 2 2.1 2.2 2.2.1 2.3 3 3.1 4',
    'with the document renumbered after the delete and the fallback insert');
});

test('the add toolbox keeps its place at the foot of the document however the family is pressed', () => {
  for (const action of FAMILY) {
    const { document } = loadApp(mainWith(DOCUMENT));
    const root = document.querySelector('#evidence');
    const last = topLevel(document).at(-1);
    focusCommentIn(document, '2.2.1');
    endAddAction(document, action);

    const band = root.querySelector(':scope > [data-add-toolbox]');
    assert.ok(band, `${action}: the add toolbox is still the document's own child`);
    assert.equal(band.previousElementSibling, last,
      `${action}: and it still sits below the last top-level section, wherever the insert happened`);
  }
});

test('on a document with no sections at all, each of the three creates the document\'s first section', () => {
  // The empty state is unchanged by this family: the toolbox makes the section it needs before it
  // answers where a new one goes, exactly as `ensureEndAddSection` has always done for the content adds
  // and for `sub`.
  for (const action of FAMILY) {
    const { document } = loadApp();
    assert.equal(topLevel(document).length, 0, `${action}: bare boot holds no sections`);

    endAddAction(document, action);

    const [first] = topLevel(document);
    assert.ok(first, `${action}: the document has a first section`);
    assert.equal(first.nextElementSibling, addToolbox(document),
      `${action}: and the add toolbox follows the section it just created`);
    // The section the press grew is the last one in reading order: for `sub` that is the subsection
    // it made inside the section the toolbox had to create first.
    const made = [...document.querySelectorAll('.ev-section')].at(-1);
    assert.equal(document.activeElement, made.querySelector(':scope > .ev-title > .ev-title-text'),
      `${action}: with the author typing in the empty title of the section the press grew`);
    assert.equal(first.querySelectorAll('.ev-section').length,
      action === 'add-section-sub' ? 1 : 0,
      action === 'add-section-sub'
        ? `${action}: the press made the top-level section first, then the subsection it answers for`
        : `${action}: and it made one section, not one on top of the one it needed`);
    assert.equal(nums(document).join(' '),
      action === 'add-section-sub' ? '1 1.1' : '1', `${action}: and the numbering starts from scratch`);
  }
});

test('each verb re-measures the document it changed, as the section toolbox\'s verbs do', () => {
  for (const action of FAMILY) {
    const { window, document } = loadApp(mainWith(
      authored('Alpha', property('Key', 'Value') + authored('Alpha one', row('Deep'))),
    ));
    const root = document.querySelector('#evidence');
    let keyMeasurements = 0;
    window.__evidence.measureKeyWidth = (key) => {
      keyMeasurements += 1;
      return key.textContent.length * 10;
    };
    window.__evidence.measureSectionNumberWidth = () => 7;
    window.__evidence.alignEvidenceColumns();
    assert.equal(root.style.getPropertyValue('--ev-number-width'), '7px',
      'the document starts out measured by the seams this check owns');

    keyMeasurements = 0;
    window.__evidence.measureSectionNumberWidth = () => 42;
    focusCommentIn(document, '1.1');
    endAddAction(document, action);

    const made = madeSection(document);
    const title = made.querySelector(':scope > .ev-title > .ev-title-text');
    assert.equal(title.textContent, '', `${action}: the section arrives with an empty title`);
    assert.equal(document.activeElement, title,
      `${action}: with the author's focus in that title, not in the toolbox that made it`);
    assertCaretAtEnd(title);
    assert.equal(root.style.getPropertyValue('--ev-number-width'), '42px',
      `${action}: the press re-measured the number column`);
    assert.ok(keyMeasurements > 0,
      `${action}: and it re-aligned the property rows against a re-measured key column`);
  }
});

// The labels, sentences, glyphs and shortcut chips are chrome: the saved page *mentions* them because it
// carries the script that stamps them, so the claim is about the evidence root — the part a save writes
// out and a reload reads in.
test('none of this surface\'s family chrome reaches the saved document, and the section it made survives', () => {
  const CHROME = [
    '+ section: top', '+ section: sub', '+ section: sib',
    ...Object.values(END_ADD_SENTENCES),
    ...Object.values(SECTION_ADD_GLYPHS),
    'Ctrl+e', 'Ctrl+u', 'Ctrl+g',
  ];

  for (const action of FAMILY) {
    const { window, document } = loadApp(mainWith(DOCUMENT));
    focusCommentIn(document, '2.3');
    endAddAction(document, action);
    const numbers = nums(document).join(' ');

    const saved = window.__evidence.serialize();
    const savedEvidence = new JSDOM(saved).window.document.querySelector('#evidence');
    for (const fragment of CHROME) {
      assert.ok(!savedEvidence.innerHTML.includes(fragment),
        `${action}: the saved evidence holds none of this surface's chrome — not "${fragment}"`);
    }
    assert.equal(savedEvidence.querySelectorAll('button[data-action]').length, 0,
      'no toolbox tool of any kind was written out');
    assert.equal(savedEvidence.querySelectorAll('hr').length, 0, 'nor a separator');
    assert.equal(savedEvidence.querySelectorAll('svg').length, 0, 'nor any of the three glyphs');

    // How many top-level sections the press left behind: `top` at the top level, `sib` beside 2.3 inside
    // 2, and `sub` inside 2.3 — so the second and third leave the top level as it was.
    const topSectionsSaved = { 'add-section-top': 4, 'add-section-sub': 3, 'add-section-sib': 3 }[action];
    assert.equal(savedEvidence.querySelectorAll(':scope > .ev-section').length, topSectionsSaved,
      `${action}: while the section the tool made is in the file, at the level it was made at`);

    const reloaded = loadApp(saved);
    assert.equal(nums(reloaded.document).join(' '), numbers,
      'reloaded, the document shows the numbers the author was looking at');
    assert.equal(reloaded.window.__evidence.serialize(), saved,
      'and a reload-then-save round trip leaves the bytes untouched');
  }
});
