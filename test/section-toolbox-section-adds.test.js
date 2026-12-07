// Test seam: a section toolbox's three section tools, as the author meets them — the group they form
// in the toolbox, the section each of them makes, and what each one says about itself.
//
//   .scratch/section-add-family/spec.md, Decisions 1-6
//   .scratch/section-add-family/issues/03-section-toolbox-three-section-tools.md
//
// The three verbs of the section add family are one feature told across three surfaces, and this seam
// is where they are told together: `+ section: top`, `+ section: sub` and `+ section: sib` sit next to
// each other in the toolbox a section heading summons, and a reader who has that section open should
// be able to tell which tool makes what. Ticket 02 fixed the names and the three placement answers;
// this file is where they get proven, alongside the labels, the separator, the tooltips, the icons and
// the operation status that make the three readable as a family rather than as three unrelated rules.
//
// Seam: right-click a section heading to summon its toolbox, press the tool, and read the document back
// — its top-level sections in order, the sections a section owns, and the numbers the document displays.
// Nothing here reaches into the app's placement code or its focus anchor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadApp, toolboxOver, appSource, operationLines, assertCaretAtEnd } from './helpers.js';

function mainWith(html) {
  return appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    `<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>${html}</main>`,
  );
}

/** One authored content row: a comment saying `text`. */
const row = (text) => '<div class="ev-comment"><span class="ev-text ev-comment-text">'
  + `${text}</span></div>`;

/** One authored section: `title` for its heading, `inner` for its body. */
const authored = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;

// 1 ("Alpha") holding 1.1 ("Alpha 1") holding 1.1.1 ("Alpha 1 1"), one comment row in each body: three
// depths, so "at the top level", "inside the section it was read off" and "beside it at its own depth"
// are three answers a reader can tell apart.
const DEEP = authored('Alpha', row('Body of 1')
  + authored('Alpha 1', row('Body of 1.1')
    + authored('Alpha 1 1', row('Body of 1.1.1'))));

/** The document's own top-level sections, in order. */
const topLevel = (document) => [...document.querySelectorAll('#evidence > .ev-section')];

/** The sections a section owns, in order. */
const childSections = (section) => [...section.querySelectorAll(':scope > .ev-body > .ev-section')];

/** The number every section of the document displays, in document order. */
const nums = (document) => [...document.querySelectorAll('.ev-section > .ev-title > .ev-num')]
  .map((number) => number.textContent);

// A toolbox's tools and separators in the order it holds them, each tool by its action and each
// separator as '-'. The toolbox element also carries its header and its placeholders for tools this
// browser cannot offer, and those say nothing about grouping, so they are not slots.
const toolboxSlots = (toolbox) => [...toolbox.children]
  .filter((slot) => slot.matches('hr, button[data-action]'))
  .map((slot) => (slot.matches('hr') ? '-' : slot.dataset.action));

/** Read a section's toolbox open by right-clicking its heading, and hand the toolbox back. */
const toolboxOverHeading = (window, section) => toolboxOver(
  window,
  section.querySelector(':scope > .ev-title > .ev-title-text'),
  'section heading',
);

/** The body a section owns. */
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/** The number one section displays. */
const numOf = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;

/**
 * Press one section tool over the heading of the section the document numbers `number`, and hand back
 * the app's window — the press is what a reader does, and every claim after it is read out of the
 * document, not out of the app.
 */
const pressSectionTool = (window, document, number, action) => {
  toolboxOverHeading(window, sectionByNumber(document, number))
    .querySelector(`:scope > button[data-action="${action}"]`).click();
};

/** The one section with no title text yet: the section a press just made. */
const madeSection = (document) => {
  const empty = [...document.querySelectorAll('.ev-section')]
    .filter((section) => !section.querySelector(':scope > .ev-title > .ev-title-text').textContent.trim());
  assert.equal(empty.length, 1, 'exactly one section of the document is still untitled — the one made');
  return empty[0];
};

/**
 * The section the document numbers `number` — '1.1.1' is the section shown as 1.1.1. Sections are read
 * by the number the document displays for them, because the numbers are the part of the tree a reader
 * of the page can see, and a check that names its section by one says which section it means even after
 * the tool under test has renumbered everything.
 */
const sectionByNumber = (document, number) => {
  const section = [...document.querySelectorAll('.ev-section')].find(
    (candidate) => candidate.querySelector(':scope > .ev-title > .ev-num')?.textContent === number,
  );
  assert.ok(section, `the document holds a section numbered ${number}`);
  return section;
};

test('a section heading\'s toolbox holds the three section tools as one group, in order, labelled '
  + '+ section: top, + section: sub, + section: sib', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const FAMILY = ['add-section-top', 'add-section-sub', 'add-section-sib'];
  // The whole toolbox, separators included: the family as one unbroken run of three at the head, one
  // separator, the six content adds, one separator, then the clipboard and delete tools. The separators
  // are part of the claim — a group in this chrome is a run with a separator on each side and none
  // inside.
  const shape = toolboxSlots(toolboxOverHeading(window, sectionByNumber(document, '1.1.1')));
  assert.deepEqual(shape, [
    ...FAMILY, '-',
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url', '-',
    'copy', 'copy-element', 'paste-after', 'paste-here', '-', 'delete',
  ], 'the three section tools lead the toolbox and sit together, between exactly one separator on each '
    + 'side, in the order top, sub, sib — and no separator falls inside them');

  // The shape is the section toolbox's, at every depth: a top-level section's toolbox holds the same
  // tools in the same order, because `+ section: top` belongs there too.
  for (const number of ['1', '1.1', '1.1.1']) {
    const slots = toolboxSlots(toolboxOverHeading(window, sectionByNumber(document, number)));
    assert.deepEqual(slots, shape,
      `the toolbox of section ${number} offers the same tools, in the same order — the family belongs `
      + 'at the top level as much as three levels down');
  }

  for (const [action, label] of [['add-section-top', '+ section: top'],
    ['add-section-sub', '+ section: sub'], ['add-section-sib', '+ section: sib']]) {
    const tool = toolboxOverHeading(window, sectionByNumber(document, '1.1.1'))
      .querySelector(`:scope > button[data-action="${action}"]`);
    assert.equal(tool.querySelector(':scope > .ev-action-label').textContent, label,
      `the locked label of ${action}`);
  }
});

// Each verb says what it does, in these words, and draws its own glyph — a block of lines with the
// plus positioned by the verb — pinned to the sentence and path data the spec fixes
// (.scratch/section-add-family/spec.md, Decisions 5 and 6). `add-section-top` and `add-section-sib`
// used to share one glyph byte for byte; with the tools now beside each other, the reader could not
// tell them apart by shape alone. The save check at the end of the file reads both tables back, so
// this chrome is pinned once and the icons stay in-memory chrome — that check is what says so.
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

test('the three section tools each say their own rule in one sentence, and each draws its own icon', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const palette = toolboxOverHeading(window, sectionByNumber(document, '1.1'));

  for (const [action, sentence] of Object.entries(SECTION_ADD_SENTENCES)) {
    assert.equal(palette.querySelector(`:scope > button[data-action="${action}"]`).title, sentence,
      `${action} says its rule, in the sentence the spec fixes`);
  }

  const paths = Object.keys(SECTION_ADD_SENTENCES).map((action) => {
    const path = palette.querySelector(`:scope > button[data-action="${action}"] .ev-action-icon path`);
    assert.ok(path, `${action} carries an icon`);
    return path.getAttribute('d');
  });
  assert.deepEqual(paths, Object.values(SECTION_ADD_GLYPHS),
    'each tool draws the glyph the spec pins for it — the block of lines with the plus below-right, '
    + 'in the nested corner, and beside it');
  assert.equal(new Set(paths).size, 3,
    'and the three tools draw three different glyphs — no two of them are the same picture');
});

test('the operation status names the verb each section tool performed', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const logs = window.__operationLogs;

  for (const [action, status] of [
    ['add-section-top', 'Add top-level section'],
    ['add-section-sub', 'Add subsection'],
    ['add-section-sib', 'Add sibling section'],
  ]) {
    const before = logs.length;
    toolboxOverHeading(window, sectionByNumber(document, '1.1.1'))
      .querySelector(`:scope > button[data-action="${action}"]`).click();
    assert.deepEqual(operationLines(window, before),
      [`Operation started: ${status}`,
        `Operation finished: ${status} — success — ${status} completed`],
      `${action} reports what it did by name, so a reader of the log can tell the three verbs apart`);
  }
});

test('`+ section: sib` read off a section heading makes a sibling of that section, at that depth', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const [s1] = topLevel(document);
  const [s11] = childSections(s1);

  toolboxOverHeading(window, s11)
    .querySelector(':scope > button[data-action="add-section-sib"]').click();

  assert.equal(topLevel(document).length, 1, 'no top-level section appeared');
  const sibs = childSections(s1);
  assert.equal(sibs.length, 2, '1 gained a second child section');
  assert.equal(sibs[0], s11, 'the new section follows the subsection the toolbox was opened on');
  assert.equal(s1.querySelector(':scope > .ev-body').children[2], sibs[1],
    'as its sibling in the same body — not inside it, and not ahead of it');
  assert.equal(nums(document).join(' '), '1 1.1 1.1.1 1.2',
    'and the new section is numbered at its own depth, beside the one it was read off');
  assert.equal(document.querySelectorAll('.ev-section').length, 4, 'exactly one section was created');
});

// The same verb in the other top-level branch, three sections deep and mid-run among its siblings — the
// case the ticket names: right-clicking `2.1.3` gives `2.1.4`. A one-branch document cannot show this,
// because there "at its own depth" is one climb away from looking like "at the top level": the claim here
// is that `sib` climbs nothing, stays in the body its reference lives in, and is numbered inside that
// branch.
test('`+ section: sib` read deep inside the second top-level section stays in that branch and is '
  + 'numbered within it', () => {
  const { window, document } = loadApp(mainWith(
    authored('Alpha', row('Body of 1'))
    + authored('Beta', row('Body of 2')
      + authored('Beta 1', row('Body of 2.1')
        + authored('Beta 1 1', row('First'))
        + authored('Beta 1 2', row('Second'))
        + authored('Beta 1 3', row('Third'))
        + row('Last row of 2.1')))),
  );
  assert.equal(nums(document).join(' '), '1 2 2.1 2.1.1 2.1.2 2.1.3',
    'the document is two branches, the second three sections deep with three sibling subsections');

  const [alpha, beta] = topLevel(document);
  const [beta1] = childSections(beta);
  const [beta11, beta12, beta13] = childSections(beta1);

  pressSectionTool(window, document, '2.1.3', 'add-section-sib');

  const made = madeSection(document);
  assert.equal(childSections(beta1).length, 4, 'section 2.1 gained a fourth child section');
  assert.equal(beta13.nextElementSibling, made,
    'immediately after the section its toolbox was opened on, beside its two older siblings');
  assert.equal(beta11.nextElementSibling, beta12,
    'and the run it joined is otherwise as it was — it inserted, it did not reorder');
  assert.equal(made.nextElementSibling.className, 'ev-comment',
    'ahead of the row that ended 2.1\'s body, which moves down rather than being displaced');
  assert.equal(numOf(made), '2.1.4', 'numbered as the ticket names it: 2.1.3 gives 2.1.4');
  assert.equal(nums(document).join(' '), '1 2 2.1 2.1.1 2.1.2 2.1.3 2.1.4',
    'the numbering runs on inside the second branch');
  assert.equal(topLevel(document).length, 2,
    'the top level still holds just the two authored sections — the verb climbed nothing');
  assert.deepEqual(childSections(alpha), [],
    'and the branch the tool was not read off gained no section at all');
});

test('`+ section: sub` read off a section heading makes a child of that section', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const [s1] = topLevel(document);
  const [s11] = childSections(s1);

  const alreadyInside = childSections(s11)[0]; // the authored 1.1.1

  toolboxOverHeading(window, s11)
    .querySelector(':scope > button[data-action="add-section-sub"]').click();

  const inner = childSections(s11);
  assert.equal(inner.length, 2, '1.1 holds two child sections now');
  assert.equal(inner[0].parentElement, s11.querySelector(':scope > .ev-body'),
    'the new one is in 1.1\'s own body, ahead of the rows and sections already there');
  assert.notEqual(inner[0], alreadyInside, 'and it is a section the document did not have before');
  assert.equal(inner[1], alreadyInside, 'the section that was authored inside 1.1 is still there, below it');
  assert.equal(nums(document).join(' '), '1 1.1 1.1.1 1.1.2',
    'so the new section is the first child of the section the tool was read off');
  assert.equal(childSections(s1).length, 1, 'while 1 gained no child of its own');
  assert.equal(topLevel(document).length, 1, 'and nothing appeared at the top level');
});

test('`+ section: top` read off a section heading starts a new top-level section, after the top-level '
  + 'section that holds the section it was read off', () => {
  const { window, document } = loadApp(mainWith(DEEP));
  const [s1] = topLevel(document);

  // The spec's worked example: the toolbox is opened on the heading of 1.1.1, three levels down, and
  // the new section is a sibling of the document's first section — a new 2, not a 1.1.2 and not a 1.2.
  // This is what "top" means at this surface: a placement rule, not a label change.
  toolboxOverHeading(window, sectionByNumber(document, '1.1.1'))
    .querySelector(':scope > button[data-action="add-section-top"]').click();

  assert.equal(topLevel(document).length, 2, 'the document has a second top-level section');
  const [first, made] = topLevel(document);
  assert.equal(first, s1, 'the existing top-level section keeps its place');
  assert.equal(s1.nextElementSibling, made,
    'and the new section sits immediately after it — not after 1.1.1, where the tool was read off');
  assert.equal(document.querySelectorAll('.ev-section').length, 4, 'exactly one section was created');
  assert.equal(nums(document).join(' '), '1 1.1 1.1.1 2', 'with the top level renumbered around it');
  assert.equal(childSections(s1).length, 1, 'and 1 gained no child section');
  assert.equal(childSections(sectionByNumber(document, '1.1')).length, 1, 'nor did 1.1');
  assert.deepEqual([...sectionByNumber(document, '1.1.1').querySelector(':scope > .ev-body').children]
    .map((child) => child.className), ['ev-comment'],
    'and nothing was placed inside the section the toolbox was opened on');
});

test('`+ section: top` read off a section deep inside the second top-level section lands after that '
  + 'section, not at the end of the document', () => {
    // The rule says "after the top-level ancestor", not "at the end of the document", and with several
    // top-level sections those are different slots.
    const { window, document } = loadApp(mainWith(
      authored('Alpha', row('One') + authored('Alpha 1', row('Deep')))
      + authored('Beta', row('Two')),
    ));
    const deepInSection = document.querySelector('.ev-section .ev-section');
    const wasSecond = topLevel(document)[1];

    toolboxOverHeading(window, deepInSection)
      .querySelector(':scope > button[data-action="add-section-top"]').click();

    const topNow = topLevel(document);
    assert.equal(topNow.length, 3, 'the document now holds three top-level sections');
    assert.equal(topNow[0], topLevel(document)[0], 'the first section is untouched');
    assert.notEqual(topNow[1], wasSecond, 'the new section took the slot after 1');
    assert.equal(topNow[2], wasSecond, 'and the section that used to be second is third');
    assert.equal(nums(document).join(' '), '1 1.1 2 3', 'with the document numbered in that order');
  });

test('`+ section: top` read off a top-level section makes a sibling of it, not a child of anything', () => {
  // Read off a section that is already at the top level, "after the top-level section that holds it"
  // is "after the section the tool was read off" — the two readings of the rule agree here, and the
  // check pins that the tool still inserts beside its section rather than somewhere in it.
  const { window, document } = loadApp(mainWith(
    authored('Alpha', row('One') + authored('Alpha 1', row('Deep')))
    + authored('Beta', row('Two')),
  ));
  const [first, wasSecond] = topLevel(document);

  toolboxOverHeading(window, first)
    .querySelector(':scope > button[data-action="add-section-top"]').click();

  const topNow = topLevel(document);
  assert.equal(topNow.length, 3, 'a third top-level section appeared');
  assert.equal(topNow[0], first, 'the section the tool was read off keeps its place');
  assert.equal(topNow[2], wasSecond, 'the section that was second is third');
  assert.equal(topNow[1].parentElement, document.querySelector('#evidence'),
    'the new section sits directly in the document, beside the section it was read off');
  assert.equal(childSections(first).length, 1, 'and it did not become a child of that section');
  assert.equal(nums(document).join(' '), '1 1.1 2 3', 'with the document numbered in that order');
});

// The overlap the spec accepts on purpose (.scratch/section-add-family/spec.md, "Accepted overlaps"):
// content that sits directly inside a top-level section has one and the same section above it as both
// "the top-level section around it" and "the section holding it", so `top` and `sib` name one slot. The
// two tools are drawn anyway — a toolbox whose tools change with the shape of the document is worse than
// a redundant tool — and this pins that the overlap is the rule working twice rather than one verb aimed
// at the other's target: the two verbs leave the document in one and the same section-by-section shape,
// while `sub`, which climbs nothing, answers the body the other two pass by.
test('read off the heading of a top-level section, `top` and `sib` answer one and the same slot, and '
  + 'that is the overlap the family accepts', () => {
  const answers = {};
  for (const action of ['add-section-top', 'add-section-sib', 'add-section-sub']) {
    const { window, document } = loadApp(mainWith(
      authored('Alpha', row('One') + authored('Alpha 1', row('Deep')))
      + authored('Beta', row('Two')),
    ));
    const [alpha, beta] = topLevel(document);

    pressSectionTool(window, document, '1', action);

    const made = madeSection(document);
    answers[action] = {
      numbers: nums(document).join(' '),
      top: topLevel(document).map((section) => (
        section === alpha ? 'Alpha' : section === beta ? 'Beta' : '(new)'
      )),
      afterAlpha: made.previousElementSibling === alpha,
      beforeBeta: made.nextElementSibling === beta,
      insideAlpha: made.parentElement === bodyOf(alpha),
    };
  }

  assert.deepEqual(answers['add-section-top'], answers['add-section-sib'],
    'read off a top-level section\'s heading, `top` and `sib` leave the document in one and the same '
    + 'shape — its top-level ancestor and its owning section are the same section, so the two tools '
    + 'answer one slot');
  assert.deepEqual(answers['add-section-top'], {
    numbers: '1 1.1 2 3', top: ['Alpha', '(new)', 'Beta'],
    afterAlpha: true, beforeBeta: true, insideAlpha: false,
  }, 'and the slot they answer is the one between the two authored top-level sections');
  assert.deepEqual(answers['add-section-sub'], {
    numbers: '1 1.1 1.2 2', top: ['Alpha', 'Beta'],
    afterAlpha: false, beforeBeta: false, insideAlpha: true,
  }, 'while `sub` answers section 1\'s own body — so it is exactly two of the three tools that overlap '
    + 'here, not the family as a whole');
});

test('read off the same heading three levels down, each verb of the family lands where its shape says', () => {
  // The spec's table, run against one document: 1 > 1.1 > 1.1.1, and the tool pressed over the heading
  // of 1.1.1 each time. What is read back is structure — the body the new section was placed in, that
  // body's children in order, the document's top-level sections, and the numbers on show — because that
  // is what an author sees, and the only thing a wrong placement changes.
  const AUTHORED_BODY = {
    1: ['ev-comment', 'ev-section'],
    '1.1': ['ev-comment', 'ev-section'],
    '1.1.1': ['ev-comment'],
  };
  const ANSWERS = {
    // `top`: a top-level section beside 1, whatever depth the tool was read off at.
    'add-section-top': {
      numbers: '1 1.1 1.1.1 2',
      parent: (document) => document.querySelector('#evidence'),
      depthFrom: 'the document itself — a top-level section, whatever depth it was read off at',
      beside: (document) => sectionByNumber(document, '1'),
      untouched: ['1', '1.1', '1.1.1'],
    },
    // `sub`: the first child of 1.1.1, ahead of the row its body already holds.
    'add-section-sub': {
      numbers: '1 1.1 1.1.1 1.1.1.1',
      parent: (document) => bodyOf(sectionByNumber(document, '1.1.1')),
      depthFrom: 'the body of 1.1.1, the section the tool was read off',
      beside: null,
      untouched: ['1', '1.1'],
    },
    // `sib`: beside 1.1.1, in 1.1's body, at 1.1.1's own depth.
    'add-section-sib': {
      numbers: '1 1.1 1.1.1 1.1.2',
      parent: (document) => bodyOf(sectionByNumber(document, '1.1')),
      depthFrom: "the body of 1.1, one level up from where the tool was read off",
      beside: (document) => sectionByNumber(document, '1.1.1'),
      untouched: ['1', '1.1.1'],
    },
  };

  for (const [action, answer] of Object.entries(ANSWERS)) {
    const { window, document } = loadApp(mainWith(DEEP));
    pressSectionTool(window, document, '1.1.1', action);

    const made = madeSection(document);
    assert.equal(answer.parent(document), made.parentElement,
      `${action}: the new section belongs to ${answer.depthFrom}`);
    if (answer.beside) {
      assert.equal(answer.beside(document).nextElementSibling, made,
        `${action}: and it sits immediately after the section its shape names`);
    } else {
      assert.equal(answer.parent(document).firstElementChild, made,
        `${action}: at the head of that body, ahead of the row authored there`);
    }
    assert.equal(nums(document).join(' '), answer.numbers,
      `${action}: and the document is numbered as the shape says`);

    // The bodies this verb does not answer for keep exactly what they were authored with.
    for (const number of answer.untouched) {
      assert.deepEqual([...bodyOf(sectionByNumber(document, number)).children]
        .map((child) => child.className), AUTHORED_BODY[number],
        `${action}: the body of ${number} still holds just what it was authored with — the verb placed `
        + 'nothing in a body it does not answer for');
    }
    assert.equal(topLevel(document).filter((section) => section !== made).length, 1,
      `${action}: and the one authored top-level section is still the only other one`);
  }
});

test('each verb leaves the author typing in an empty title, and measures the document again', () => {
  // What follows the insert belongs to the tool, and it is the same for all three verbs: the new
  // section arrives with an empty title holding the caret, its number joins the document's numbering,
  // and the two measurement passes a structural change requires run again. They are observed through
  // the app's own measuring seams — the ones §18 and §21 name — by changing what each seam returns
  // between boot and the press, and reading what the document is stamped with afterwards.
  for (const action of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
    const { window, document } = loadApp(mainWith(
      authored('Alpha', '<div class="ev-property"><span class="ev-text ev-prop-key">Key</span>'
        + '<span class="ev-text ev-prop-value">Value</span></div>'
        + authored('Alpha 1', row('Deep'))),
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

    pressSectionTool(window, document, '1.1', action);

    const made = madeSection(document);
    const title = made.querySelector(':scope > .ev-title > .ev-title-text');
    assert.equal(title.textContent, '', `${action}: the section arrives with an empty title`);
    assert.equal(document.activeElement, title,
      `${action}: with the author's focus in that title, not in the chrome that made it`);
    assertCaretAtEnd(title);
    assert.equal(title.getAttribute('contenteditable'), 'true',
      `${action}: and the title is ready to be typed into`);
    assert.equal(root.style.getPropertyValue('--ev-number-width'), '42px',
      `${action}: the press re-measured the number column, so the layout the new number changes is `
      + 'recomputed rather than left as it was');
    assert.ok(keyMeasurements > 0,
      `${action}: and it re-measured the property keys, so property rows still align to a column the `
      + 'document has grown past');
    assert.ok(made.querySelector(':scope > .ev-title > .ev-num'),
      `${action}: and the new section carries a number of its own`);
  }
});

test('the press that starts a top-level section leaves the add toolbox at the foot of the document', () => {
  // The add toolbox is a child of the document, not an overlay, so growing the top level can strand it:
  // a band left above the section just created is a band the author has to scroll past to reach. The
  // press re-places it, below the section it has just made room for.
  const { window, document } = loadApp(mainWith(DEEP));
  const root = document.querySelector('#evidence');
  assert.ok(root.querySelector(':scope > .ev-end-add-toolbox'),
    'the document starts out ending with the add toolbox');

  pressSectionTool(window, document, '1.1.1', 'add-section-top');

  const sections = topLevel(document);
  assert.equal(sections.length, 2, 'the press made a second top-level section');
  const band = root.querySelector(':scope > .ev-end-add-toolbox');
  assert.ok(band, "and the add toolbox is still the document's own child");
  assert.equal(band.previousElementSibling, sections[1],
    'sitting below the newest top-level section — at the foot of the document it just grew');
  assert.equal(sections[1].nextElementSibling, band,
    'so nothing is left below the section the author has to type in, band included');
});

// The saved page necessarily *mentions* the labels, sentences and glyphs below: it carries the script
// that stamps them. The claim is about the evidence root — the part of the file an author reads back —
// which is what a save writes out and a reload reads in.
test('none of the group reaches the saved evidence, and the section a verb makes survives it', () => {
  const CHROME = [
    '+ section: top', '+ section: sub', '+ section: sib',
    ...Object.values(SECTION_ADD_SENTENCES),
    ...Object.values(SECTION_ADD_GLYPHS),
  ];

  for (const action of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
    const { window, document } = loadApp(mainWith(DEEP));
    pressSectionTool(window, document, '1.1.1', action);
    const numbers = nums(document).join(' ');

    const saved = window.__evidence.serialize();
    const savedEvidence = new JSDOM(saved).window.document.querySelector('#evidence');
    for (const fragment of CHROME) {
      assert.ok(!savedEvidence.innerHTML.includes(fragment),
        `${action}: the saved evidence holds none of this group's chrome — not "${fragment}"`);
    }
    assert.equal(savedEvidence.querySelectorAll('button[data-action]').length, 0,
      'no toolbox tool of any kind was written out');
    assert.equal(savedEvidence.querySelectorAll('hr').length, 0, 'nor any group separator');
    assert.equal(savedEvidence.querySelectorAll('svg').length, 0, 'nor any of the three glyphs');

    assert.equal(savedEvidence.querySelectorAll(':scope > .ev-section').length,
      action === 'add-section-top' ? 2 : 1,
      `${action}: while the section the tool made is in the file, at the level it was made at`);

    const reloaded = loadApp(saved);
    assert.equal(nums(reloaded.document).join(' '), numbers,
      'reloaded, the document shows the numbers the author was looking at');
    assert.equal(reloaded.window.__evidence.serialize(), saved,
      'and a reload-then-save round trip leaves the bytes untouched');
  }
});
