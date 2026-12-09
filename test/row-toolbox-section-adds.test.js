// Test seam: the toolbox of a comment, code, property, file or URL row, as the author meets it — the
// tools it holds, the section each of the three section tools makes from that row, and what each one
// says about itself.
//
//   .scratch/section-add-family/spec.md, Decisions 1-6
//   .scratch/section-add-family/issues/07-row-toolboxes-three-section-tools.md
//
// This is the surface the feature exists for: five toolboxes that could only add content can now add
// structure. The three verbs of the section add family join the six content adds of a row's toolbox,
// and every one of them reads *the row the author invoked from* — the row the toolbox was summoned on,
// or the row the mounted copy of that toolbox sits on — never the focus anchor, which belongs to the
// add toolbox at the foot of the document.
//
// Seam: right-click a row to summon its toolbox, or reach for the chrome mounted on that same row,
// press a tool, and read the document back — the sections it holds, the body each section owns, the
// children of that body in order, and the numbers on show. Nothing here reaches into the app's
// placement code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  dispatchContextMenu,
  loadApp,
  operationLines,
  assertCaretAtEnd,
} from './helpers.js';

const BOOT_MAIN = '<main id="evidence"><h1 class="ev-doc-title">'
  + '<span class="ev-text ev-doc-title-text"></span></h1></main>';

/** The app booted over a document whose top-level sections are `sections`. */
const bootOver = (sections) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, '<main id="evidence"><h1 class="ev-doc-title">'
    + '<span class="ev-text ev-doc-title-text"></span></h1>' + sections + '</main>');
};

/** One authored section: `title` for its heading, `inner` for its body. */
const authored = (title, inner = '') => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;

const commentRow = (text = '') => '<div class="ev-comment">'
  + `<span class="ev-text ev-comment-text">${text}</span></div>`;
const codeRow = (text = '') => '<div class="ev-code">'
  + `<span class="ev-text ev-code-text">${text}</span></div>`;
const propertyRow = (key = '', value = '') => '<div class="ev-property">'
  + `<span class="ev-text ev-prop-key">${key}</span><span class="ev-sep">:</span>`
  + `<span class="ev-text ev-prop-value">${value}</span></div>`;
const fileRow = (name = 'notes.pdf') => '<div class="ev-file">'
  + `<a href="assets/${name}" target="_blank" rel="noopener">${name}</a></div>`;

// One row of each of the five kinds, authored in the body three levels down. Every one of them is a
// row this feature's family joins; the URL row is the exception and is made by the app instead, below,
// because boot stamps an authored URL row its display but no toolbox of its own — only `makeUrlRow`
// does — and a check of the mounted toolbox needs the chrome to be there.
const DEEP_ROWS = commentRow('Deep comment') + codeRow('Deep code')
  + propertyRow('Deep key', 'Deep value') + fileRow();

// 1 ("Alpha"), 2 ("Beta") holding 2.1 ("Beta 1") holding 2.1.1 ("Beta 1 1") holding the five kinds of
// row, and 3 ("Gamma"). Three depths and three top-level sections, so "after the top-level section",
// "inside the section that owns this row", and "beside that section at its own level" are three slots a
// reader — and a check — can tell apart.
const DEEP = authored('Alpha', commentRow('Body of 1'))
  + authored('Beta', commentRow('Body of 2')
    + authored('Beta 1', commentRow('Body of 2.1')
      + authored('Beta 1 1', DEEP_ROWS)))
  + authored('Gamma', commentRow('Body of 3'));

/** The document's own top-level sections, in order. */
const topLevel = (document) => [...document.querySelectorAll('#evidence > .ev-section')];

/** The body a section owns. */
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/** The sections a section owns, in order. */
const childSections = (section) => [...bodyOf(section).querySelectorAll(':scope > .ev-section')];

/** The number every section of the document displays, in document order. */
const nums = (document) => [...document.querySelectorAll('.ev-section > .ev-title > .ev-num')]
  .map((number) => number.textContent);

/** The one section with no title text yet: the section a press just made. */
const madeSection = (document) => {
  const empty = [...document.querySelectorAll('.ev-section')]
    .filter((section) => !section.querySelector(':scope > .ev-title > .ev-title-text').textContent.trim());
  assert.equal(empty.length, 1, 'exactly one section of the document is still untitled — the one made');
  return empty[0];
};

/**
 * The section the document numbers `number` — '2.1.1' is the section shown as 2.1.1. Sections are read
 * by the number the document displays for them, because a number is what a reader of the page sees, and
 * a check that names its section by one still says which section it means after the tool under test has
 * renumbered everything.
 */
const sectionByNumber = (document, number) => {
  const section = [...document.querySelectorAll('.ev-section')].find(
    (candidate) => candidate.querySelector(':scope > .ev-title > .ev-num')?.textContent === number,
  );
  assert.ok(section, `the document holds a section numbered ${number}`);
  return section;
};

const CONTENT_ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];
const FAMILY = ['add-section-top', 'add-section-sub', 'add-section-sib'];

// The five row kinds whose toolbox this ticket changes, each with the part of it the pointer is pressed
// on to summon the toolbox, the tools that kind already had of its own, and the whole shape the summoned
// toolbox is expected to hold — the family as one unbroken run at the head, one separator, the six
// content adds, one separator, then the
// kind's own tools with the separators their groups already drew before this feature. `deepApp` gets the
// URL row into the document: boot stamps an authored URL row with its display but no toolbox of its own
// — only `makeUrlRow` does — and a check of the mounted toolbox needs the chrome to be there.
const ROW_KINDS = [
  { kind: 'comment', selector: '.ev-comment', surface: '.ev-comment-text',
    own: ['copy', 'copy-element', 'paste-after', 'delete'],
    summoned: [...FAMILY, '-', ...CONTENT_ADDS, '-', 'copy', 'copy-element', 'paste-after', '-', 'delete'] },
  { kind: 'code', selector: '.ev-code', surface: '.ev-code-text',
    own: ['soft-wrap', 'copy', 'copy-element', 'paste-after', 'delete'],
    summoned: [...FAMILY, '-', ...CONTENT_ADDS, '-', 'soft-wrap', '-', 'copy', 'copy-element',
      'paste-after', '-', 'delete'] },
  { kind: 'property', selector: '.ev-property', surface: '.ev-prop-key',
    own: ['copy', 'copy-element', 'paste-after', 'delete'],
    summoned: [...FAMILY, '-', ...CONTENT_ADDS, '-', 'copy', 'copy-element', 'paste-after', '-', 'delete'] },
  { kind: 'file', selector: '.ev-file', surface: 'a',
    own: ['rename-file', 'copy', 'paste-after', 'delete'],
    summoned: [...FAMILY, '-', ...CONTENT_ADDS, '-', 'rename-file', '-', 'copy', 'paste-after',
      '-', 'delete'] },
  { kind: 'url', selector: '.ev-url', surface: '.ev-url-link, .ev-url-empty',
    // A URL row's own tools are exactly the ones it has always had, in kind and in relative order: the
    // kind has never offered paste after, and this ticket adds the section family rather than a tool of
    // the kind's own (spec D4's rule is that these tools stay unchanged in kind and order).
    own: ['edit', 'copy', 'copy-element', 'delete'],
    summoned: [...FAMILY, '-', ...CONTENT_ADDS, '-', 'edit', '-', 'copy', 'copy-element', '-', 'delete'] },
];

/** The deep body every placement check reads: 2.1.1's own body. */
const deepBody = (document) => bodyOf(sectionByNumber(document, '2.1.1'));

/** The row of `selector` in that deep body. */
const deepRow = (document, selector) => deepBody(document).querySelector(`:scope > ${selector}`);

/**
 * Summon the toolbox over an element by right-clicking it, and hand back the toolbox the app draws at
 * the evidence root.
 */
const toolboxOn = (window, element) => {
  dispatchContextMenu(window, element);
  const toolbox = window.document.querySelector('#evidence > .ev-section-palette');
  assert.ok(toolbox, 'right-clicking the element summons its toolbox');
  return toolbox;
};

/**
 * Summon the toolbox over a row by right-clicking the part of it the pointer was pressed on, and hand
 * back the toolbox the app draws at the evidence root.
 */
const toolboxOverRow = (window, row, surface) => toolboxOn(window, row.querySelector(surface) || row);

/**
 * A toolbox's tools and separators in the order it holds them, each tool by its action and each
 * separator as '-'. The summoned toolbox also carries its heading and its placeholders for tools this
 * browser cannot offer, and those say nothing about grouping, so they are not slots.
 */
const toolboxSlots = (toolbox) => [...toolbox.children]
  .filter((slot) => slot.matches('hr, button[data-action]'))
  .map((slot) => (slot.matches('hr') ? '-' : slot.dataset.action));

/** The tools mounted on a row as inline chrome, in order — the same toolbox, drawn on the row. */
const mountedSlots = (row) => {
  const chrome = row.querySelector(':scope > .ev-controls');
  assert.ok(chrome, 'the row carries its own mounted toolbox');
  return [...chrome.children].map((button) => button.dataset.action);
};

/**
 * The app booted over DEEP, with a URL row added to 2.1.1's body through the file row's toolbox — an
 * after-the-invoked-row add this ticket leaves alone — so that all five kinds are present, each with
 * the mounted chrome the checks below read.
 */
function deepApp() {
  const app = loadApp(bootOver(DEEP));
  const file = deepRow(app.document, '.ev-file');
  toolboxOverRow(app.window, file, 'a').querySelector('[data-action="add-url"]').click();
  const url = deepBody(app.document).querySelector(':scope > .ev-url');
  assert.ok(url && url.querySelector(':scope > .ev-controls'),
    'the created URL row carries its mounted toolbox — boot gives an authored one only its display');
  return app;
}

/** The comment text a section owns directly, for parking the caret in an unrelated section. */
const commentIn = (document, number) => {
  const field = sectionByNumber(document, number)
    .querySelector(':scope > .ev-body > .ev-comment > .ev-comment-text');
  assert.ok(field, `section ${number} holds a comment row of its own`);
  return field;
};

/**
 * Where the section a press made went, in the only terms a reader of the page has: the whole numbering,
 * the section whose body holds the new one (the document itself at the top level), and the number of the
 * section or the row it sits immediately after. Read after the press, which is what says at what depth
 * the new section came out.
 */
const answerShape = (document) => {
  const made = madeSection(document);
  const number = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;
  const owner = made.parentElement.matches('.ev-body')
    ? made.parentElement.closest('.ev-section') : null;
  const before = made.previousElementSibling;
  return {
    numbers: nums(document).join(' '),
    inBodyOf: owner ? number(owner) : '#evidence',
    after: !before ? null : (before.matches('.ev-section') ? number(before) : `row (${before.className})`),
    topLevels: document.querySelectorAll('#evidence > .ev-section').length,
    sections: document.querySelectorAll('.ev-section').length,
  };
};

/** The class list of one section's body children, in order. */
const bodyShape = (section) => [...bodyOf(section).children].map((child) => child.className);

/** Press one of the family's tools in the toolbox summoned over a row. */
const pressSummoned = (window, row, surface, action) => {
  const tool = toolboxOverRow(window, row, surface)
    .querySelector(`:scope > button[data-action="${action}"]`);
  assert.ok(tool, `the summoned toolbox offers a ${action} tool`);
  tool.click();
};

/** Press the same tool in the toolbox mounted on that very row as inline chrome. */
const pressMounted = (row, action) => {
  const tool = row.querySelector(`:scope > .ev-controls > button[data-action="${action}"]`);
  assert.ok(tool, `the row's own chrome carries a ${action} tool`);
  tool.click();
};

// What each verb answers when it is read off the comment row of 2.1.1 — the row three levels down,
// inside the document's second top-level section. `top` leaves the row's own branch of the tree and
// grows a new top-level section after 2; `sub` stays in the row's body, right after the row; `sib`
// climbs exactly one level, beside 2.1.1. These are the three slots the shape of each verb names, and
// no other reading of "the row the author invoked from" gives all three.
const ANSWERS = {
  'add-section-top': {
    numbers: '1 2 2.1 2.1.1 3 4', inBodyOf: '#evidence', after: '2',
    topLevels: 4, sections: 6,
  },
  'add-section-sub': {
    numbers: '1 2 2.1 2.1.1 2.1.1.1 3', inBodyOf: '2.1.1', after: 'row (ev-comment)',
    topLevels: 3, sections: 6,
  },
  'add-section-sib': {
    numbers: '1 2 2.1 2.1.1 2.1.2 3', inBodyOf: '2.1', after: '2.1.1',
    topLevels: 3, sections: 6,
  },
};

test('each verb reads the invoked row and never the focus anchor, from the summoned toolbox and from '
  + 'the chrome mounted on the row', () => {
  for (const [action, answer] of Object.entries(ANSWERS)) {
    for (const surface of ['summoned', 'mounted']) {
      const { window, document } = deepApp();
      // The caret sits in a comment halfway up section 1 — a section three levels up and one top-level
      // section over. At a row toolbox the row the author invoked from is the reference element, and the
      // remembered focus anchor belongs to the add toolbox at the foot of the document.
      commentIn(document, '1').focus();
      const parked = sectionByNumber(document, '1');
      const parkedBody = bodyShape(parked);
      // The top-level section that follows the one holding the row: by element, because the press
      // renumbers everything after the section it makes.
      const following = topLevel(document)[2];
      const followingBody = bodyShape(following);
      const row = deepRow(document, '.ev-comment');

      if (surface === 'summoned') pressSummoned(window, row, '.ev-comment-text', action);
      else pressMounted(row, action);

      assert.deepEqual(answerShape(document), answer,
        `${action}, read off the comment row of 2.1.1 from its ${surface} toolbox while the caret sat in `
        + 'section 1');
      assert.deepEqual(bodyShape(parked), parkedBody,
        `${action} from the ${surface} toolbox: the section holding the parked caret gained nothing`);
      assert.deepEqual(bodyShape(following), followingBody,
        `${action} from the ${surface} toolbox: and the section after the row's own top-level section `
        + 'gained nothing either');
    }
  }
});

test('the five kinds of row each answer for their own row: `sub` lands immediately after the row it was '
  + 'read off', () => {
  // The row is the reference element, so which row it was shows up in the document: a child section
  // follows the comment at the head of 2.1.1's body, and follows the file or the URL row at the end of
  // it. One body, five slots, and none of them is the body end by default.
  const AFTER = {
    '.ev-comment': ['ev-comment', 'ev-section', 'ev-code', 'ev-property', 'ev-file', 'ev-url'],
    '.ev-code': ['ev-comment', 'ev-code', 'ev-section', 'ev-property', 'ev-file', 'ev-url'],
    '.ev-property': ['ev-comment', 'ev-code', 'ev-property', 'ev-section', 'ev-file', 'ev-url'],
    '.ev-file': ['ev-comment', 'ev-code', 'ev-property', 'ev-file', 'ev-section', 'ev-url'],
    '.ev-url': ['ev-comment', 'ev-code', 'ev-property', 'ev-file', 'ev-url', 'ev-section'],
  };
  for (const { kind, selector, surface } of ROW_KINDS) {
    const { window, document } = deepApp();
    const row = deepRow(document, selector);
    assert.ok(row, `2.1.1's body holds a ${kind} row`);

    pressSummoned(window, row, surface, 'add-section-sub');

    assert.deepEqual(bodyShape(sectionByNumber(document, '2.1.1')), AFTER[selector],
      `+ section: sub read off the ${kind} row put the new section among 2.1.1's rows, immediately after `
      + 'that row — and every row after it kept its place');
    assert.equal(madeSection(document).parentElement, bodyOf(sectionByNumber(document, '2.1.1')),
      `and the ${kind} row's section is a child of 2.1.1, not of anything else`);
  }
});


test('the toolbox of each of the five row kinds holds the three section tools, then the six content '
  + 'adds, then that kind\'s own tools', () => {
  const { window, document } = deepApp();
  for (const { kind, selector, surface, summoned } of ROW_KINDS) {
    const row = deepRow(document, selector);
    assert.ok(row, `2.1.1's body holds a ${kind} row`);
    assert.deepEqual(toolboxSlots(toolboxOverRow(window, row, surface)), summoned,
      `the ${kind} row's toolbox holds the family as one unbroken run at the head, in the order top, `
      + 'sub, sib, then the content adds, then the tools this kind already had — with exactly one '
      + 'separator between the family and the content adds and one between the content adds and the '
      + 'kind\'s own tools');
  }
});

test('the toolbox mounted on a row carries the identical list in the identical order, and no separator',
  () => {
    const { window, document } = deepApp();
    for (const { kind, selector, surface, own } of ROW_KINDS) {
      const row = deepRow(document, selector);
      assert.deepEqual(mountedSlots(row), [...FAMILY, ...CONTENT_ADDS, ...own],
        `the ${kind} row's own chrome holds the same tools, in the same order, as its summoned toolbox`);
      assert.equal(row.querySelectorAll(':scope > .ev-controls > hr').length, 0,
        'and the mounted toolbox draws no separator at all, as it has never done');
      // One list, both surfaces: the summoned toolbox is that same list with its group separators in it.
      assert.deepEqual(
        toolboxSlots(toolboxOverRow(window, row, surface)).filter((slot) => slot !== '-'),
        mountedSlots(row),
        `the ${kind} row's summoned toolbox and mounted toolbox are one list, not two`);
    }
  });

// The sentence, the glyph and the operation name of each verb are the family's, not this surface's:
// spelled out here exactly as .scratch/section-add-family/03 pins them at a section heading, so that a
// row toolbox growing a fourth sentence, a retuned glyph or a generic log line shows up as a difference
// from the section surface rather than as a second opinion nobody compared.
const SECTION_ADD_SENTENCES = {
  'add-section-top': 'Add a top-level section after the section holding the current element',
  'add-section-sub': 'Add a section inside the section holding the current element',
  'add-section-sib': 'Add a section after the section holding the current element, at its own level',
};
const SECTION_ADD_GLYPHS = {
  'add-section-top': 'M2.5 3.5h7M2.5 7.5h5M2.5 11.5h5M10 9v4M8 11h4',
  'add-section-sub': 'M3 3h6M3 3v6M12 7v6M9 10h6',
  'add-section-sib': 'M2.5 4h6M2.5 8h6M2.5 12h6M12.5 6v4M10.5 8h4',
};
const SECTION_ADD_OPERATIONS = {
  'add-section-top': 'Add top-level section',
  'add-section-sub': 'Add subsection',
  'add-section-sib': 'Add sibling section',
};

const glyphOf = (toolbox, action) => {
  const path = toolbox.querySelector(`:scope > button[data-action="${action}"] .ev-action-icon path`);
  assert.ok(path, `the toolbox's ${action} tool carries an icon`);
  return path.getAttribute('d');
};

test('the three tools of a row toolbox say, draw and report the family\'s own three sentences, glyphs '
  + 'and operation names', () => {
  for (const { kind, selector, surface } of ROW_KINDS) {
    const { window, document } = deepApp();
    const toolbox = toolboxOverRow(window, deepRow(document, selector), surface);
    for (const action of FAMILY) {
      const tool = toolbox.querySelector(`:scope > button[data-action="${action}"]`);
      assert.ok(tool, `the ${kind} row's toolbox offers a ${action} tool`);
      assert.equal(tool.title, SECTION_ADD_SENTENCES[action],
        `the ${kind} row's ${action} says the sentence the spec fixes for the verb — the same words the `
        + 'section toolbox says, with "the current element" standing for this row');
      assert.equal(glyphOf(toolbox, action), SECTION_ADD_GLYPHS[action],
        `and it draws the glyph the family pins for that verb, not a copy of another verb's`);
    }
    assert.equal(new Set(FAMILY.map((action) => glyphOf(toolbox, action))).size, 3,
      `the ${kind} row's three tools draw three different pictures`);
  }

  const { window, document } = deepApp();
  const row = deepRow(document, '.ev-comment');
  for (const [action, status] of Object.entries(SECTION_ADD_OPERATIONS)) {
    const before = window.__operationLogs.length;
    pressSummoned(window, row, '.ev-comment-text', action);
    assert.deepEqual(operationLines(window, before),
      [`Operation started: ${status}`,
        `Operation finished: ${status} — success — ${status} completed`],
      `${action} pressed from a row reports the same operation the section toolbox reports, so a reader `
      + 'of the log can still tell the three verbs apart');
  }
});

// The coincidence the spec calls intended. A row that sits directly in a top-level section has one and
// the same section above it as both "the top-level section around it" and "the section holding it", so
// `top` and `sib` answer the same slot — and `sub`, which climbs nothing, is the one that differs.
test('a row directly inside a top-level section gives top and sib the same insertion point, and sub the '
  + 'slot its own shape names', () => {
  const fromTopLevelRow = {
    'add-section-top': { numbers: '1 2 3 3.1 3.1.1 4', inBodyOf: '#evidence', after: '1',
      topLevels: 4, sections: 6 },
    'add-section-sib': { numbers: '1 2 3 3.1 3.1.1 4', inBodyOf: '#evidence', after: '1',
      topLevels: 4, sections: 6 },
    'add-section-sub': { numbers: '1 1.1 2 2.1 2.1.1 3', inBodyOf: '1', after: 'row (ev-comment)',
      topLevels: 3, sections: 6 },
  };
  const seen = {};
  for (const [action, answer] of Object.entries(fromTopLevelRow)) {
    const { window, document } = deepApp();
    const row = bodyOf(sectionByNumber(document, '1')).querySelector(':scope > .ev-comment');
    assert.ok(row, 'section 1 holds a comment row of its own, one level down from the document root');

    pressSummoned(window, row, '.ev-comment-text', action);

    seen[action] = answerShape(document);
    assert.deepEqual(seen[action], answer,
      `${action}, read off the only row of section 1 — a row directly inside a top-level section`);
  }
  assert.deepEqual(seen['add-section-top'], seen['add-section-sib'],
    'top and sib land in one slot for such a row, and that is intended: the top-level section around it '
    + 'and the section holding it are the same section');
});

// A strip of images is one body child, and a section made beside a row is made at body level: the strip
// is never cut in half and the section never lands inside it. The strip's own toolbox and a single
// picture's toolbox stay as ticket 09 will pin them — the family belongs to the five kinds of content
// row, and this ticket's one list change must not leak past them.
test('a row in a body that holds a strip of images answers at body level, and the strip keeps its own '
  + 'toolbox without the family', () => {
  const STRIP = '<div class="ev-shot-row">'
    + '<div class="ev-screenshot"><img class="ev-img" src="assets/one.png" alt=""></div>'
    + '<div class="ev-screenshot"><img class="ev-img" src="assets/two.png" alt=""></div>'
    + '</div>';
  // Section 1 ("Beta") holds one subsection, 1.1, whose body is the comment row and one strip of two
  // pictures. The three verbs answer at three different levels, and at none of them inside the strip.
  const AT = {
    'add-section-top': {
      numbers: '1 1.1 2', inBodyOf: '#evidence', after: '1', topLevels: 2, sections: 3,
      stripBody: ['ev-comment', 'ev-shot-row'],
    },
    'add-section-sub': {
      numbers: '1 1.1 1.1.1', inBodyOf: '1.1', after: 'row (ev-comment)', topLevels: 1, sections: 3,
      stripBody: ['ev-comment', 'ev-section', 'ev-shot-row'],
    },
    'add-section-sib': {
      numbers: '1 1.1 1.2', inBodyOf: '1', after: '1.1', topLevels: 1, sections: 3,
      stripBody: ['ev-comment', 'ev-shot-row'],
    },
  };
  for (const [action, at] of Object.entries(AT)) {
    const { window, document } = loadApp(bootOver(
      authored('Beta', authored('Beta 1', commentRow('Beside the strip') + STRIP)),
    ));
    const body = bodyOf(sectionByNumber(document, '1.1'));
    const strip = body.querySelector(':scope > .ev-shot-row');
    assert.ok(strip && strip.querySelectorAll(':scope > .ev-screenshot').length === 2,
      'the body holds one strip of two pictures, beside the row this press reads');
    const pictures = [...strip.querySelectorAll(':scope > .ev-screenshot')];

    pressSummoned(window, body.querySelector(':scope > .ev-comment'), '.ev-comment-text', action);

    assert.deepEqual(bodyShape(sectionByNumber(document, '1.1')), at.stripBody,
      `${action} read off a row beside a strip changed 1.1's body at body level — the strip stayed one `
      + 'child of the body, whole and unsplit');
    assert.deepEqual([...strip.querySelectorAll(':scope > .ev-screenshot')], pictures,
      `${action}: and the strip holds the very same two pictures, in the same order`);
    assert.ok(!document.querySelector('.ev-shot-row .ev-section'),
      `${action}: no section came out inside the strip`);
    assert.deepEqual(answerShape(document),
      { numbers: at.numbers, inBodyOf: at.inBodyOf, after: at.after, topLevels: at.topLevels,
        sections: at.sections },
      `${action}: and the section it made sits at the level the verb names, in body terms rather than in `
      + 'the strip');

    const stripToolbox = toolboxOn(window, strip);
    assert.deepEqual(toolboxSlots(stripToolbox).filter((slot) => slot.startsWith('add-')), CONTENT_ADDS,
      'the strip\'s own toolbox still offers exactly the six content adds it has always offered — no tool '
      + 'of the section add family, which this ticket gives to the five kinds of content row');
    // .scratch/image-add-tools/02 (spec D7): the picture element itself now answers
    // with its row's toolbox — the empty band of a picture box belongs to the row —
    // so the picture's own toolbox opens over its image.
    const pictureToolbox = toolboxOn(window, pictures[0].querySelector(':scope > .ev-img'));
    assert.deepEqual(toolboxSlots(pictureToolbox).filter((slot) => slot.startsWith('add-')), CONTENT_ADDS,
      'and a single picture inside the strip offers the same six content adds as the strip it lives in — '
      + 'the list filled out across .scratch/image-add-tools/05 and 06 — and still no tool of the '
      + 'section add family');
  }
});

// What follows the press belongs to the tool and is the same at either surface: the new section arrives
// with an empty title holding the caret, its number joins the document's numbering, and the two
// measurement passes a structural change requires run again — read through the app's own measuring
// seams (§18 and §21), the way ticket 03 reads them at the section surface.
test('the section a row\'s tool makes arrives empty-titled and focused at the end of its title, is '
  + 'numbered, and leaves the document measured again', () => {
  for (const action of FAMILY) {
    const { window, document } = deepApp();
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

    pressSummoned(window, deepRow(document, '.ev-comment'), '.ev-comment-text', action);

    const made = madeSection(document);
    const title = made.querySelector(':scope > .ev-title > .ev-title-text');
    assert.equal(title.textContent, '', `${action}: the section a row's tool makes arrives untitled`);
    assert.equal(document.activeElement, title,
      `${action}: with the author's focus in that title, not in the row's chrome that made it`);
    assertCaretAtEnd(title);
    assert.equal(title.getAttribute('contenteditable'), 'true',
      `${action}: and the title is ready to be typed into`);
    assert.ok(made.querySelector(':scope > .ev-title > .ev-num').textContent,
      `${action}: the new section carries a number of its own, in document order`);
    assert.equal(nums(document).join(' '), ANSWERS[action].numbers,
      `${action}: and the numbering of the whole document is the one this check expects`);
    assert.equal(root.style.getPropertyValue('--ev-number-width'), '42px',
      `${action}: the press re-measured the number column, so the layout the new number changes is `
      + 'recomputed rather than left as it was');
    assert.ok(keyMeasurements > 0,
      `${action}: and it re-measured the property keys, so the property row in the body still aligns to a `
      + 'column the document has grown past');
  }
});

// The saved page necessarily *mentions* the labels, sentences and glyphs below: it carries the script
// that stamps them. The claim is about the evidence root, which is what a save writes out and a reload
// reads back — including the toolbox the row carries mounted on it, which is where this ticket added
// nine tools to chrome that is always in the DOM.
test('none of the row toolbox\'s section tools reaches the saved evidence, and the section one of them '
  + 'makes survives a save, a reload and a re-save byte-identically', () => {
  const CHROME = [
    '+ section: top', '+ section: sub', '+ section: sib',
    ...Object.values(SECTION_ADD_SENTENCES),
    ...Object.values(SECTION_ADD_GLYPHS),
  ];

  for (const action of FAMILY) {
    const { window, document } = deepApp();
    pressSummoned(window, deepRow(document, '.ev-comment'), '.ev-comment-text', action);
    const numbers = nums(document).join(' ');

    const saved = window.__evidence.serialize();
    const savedEvidence = new JSDOM(saved).window.document.querySelector('#evidence');
    for (const fragment of CHROME) {
      assert.ok(!savedEvidence.innerHTML.includes(fragment),
        `${action} from a row: the saved evidence holds none of this family's chrome — not "${fragment}"`);
    }
    assert.equal(savedEvidence.querySelectorAll('button[data-action]').length, 0,
      'no toolbox tool of any kind was written out, from the summoned toolbox or the mounted one');
    assert.equal(savedEvidence.querySelectorAll('hr').length, 0,
      'nor any of the separators the summoned toolbox draws between the family and the adds');
    assert.equal(savedEvidence.querySelectorAll('svg').length, 0, 'nor any of the three glyphs');
    assert.equal(savedEvidence.querySelectorAll('.ev-url').length, 1,
      'and the URL row whose chrome this ticket grew is saved as the row it is, chrome-free');

    const reloaded = loadApp(saved);
    assert.equal(nums(reloaded.document).join(' '), numbers,
      'reloaded, the document shows the numbers the author was looking at');
    assert.equal(reloaded.window.__evidence.serialize(), saved,
      'and a reload-then-save round trip leaves the bytes untouched');
  }
});

