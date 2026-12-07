// Test seam: the section add family leaned on until its rules cannot be satisfied by accident — read
// deep in the tree, at the two places where two verbs give the same answer, and twice in a row from
// one toolbox.
//
//   .scratch/section-add-family/spec.md, Decision 2, "Accepted overlaps", Testing Decisions
//   .scratch/section-add-family/issues/08-depth-coincidence-statelessness.md
//
// Tickets 03, 04 and 07 pin each verb at each surface, and 06 pins that one answer sits behind all
// three. What is at risk after those is subtler: that the answers hold only for the shallow, easy case.
// So every check here works in one document four levels deep, in which every body that gets inserted
// into already holds both a row and a child section — so "inside", "after" and "beside" are three
// different slots, and none of them is an empty body whose head is also its end. On top of that sit
// the two accepted coincidences (content directly inside a top-level section, where `top` and `sib`
// answer one slot; and the anchorless foot toolbox, where they answer one slot too), the fallback the
// section verbs must never take (the walk down to the document's ending section), and the run of adds
// from one toolbox, where the second answer has to come from the element the author invoked from and
// not from the section the first add just made.
//
// Seam: summon a toolbox by right-clicking a heading or a row, press the add toolbox's own tool with a
// focus anchor, or press the chrome mounted on a row; then read the document back — the numbering it
// displays, the body the new section landed in, that body's children in order, and the bodies the verb
// must not have touched. Placement is asserted as document shape, never as the return value of a
// helper, and no starting document is built with the tools this file checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, appSource, toolboxOver, endAddAction } from './helpers.js';

/** The app, with `html` authored straight into its evidence root. */
function mainWith(html) {
  return appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    `<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>${html}</main>`,
  );
}

/** One authored section: `title` for its heading, `inner` for its body. */
const authored = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;

const commentRow = (text) => '<div class="ev-comment"><span class="ev-text ev-comment-text">'
  + `${text}</span></div>`;
const codeRow = (text) => '<div class="ev-code"><span class="ev-text ev-code-text">'
  + `${text}</span></div>`;
const propertyRow = (key, value) => '<div class="ev-property"><span class="ev-text ev-prop-key">'
  + `${key}</span><span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

// 1 ("One"), holding 1.1 ("One one"), holding 1.1.1 ("One one one"), holding 1.1.1.1 ("Deepest"); and 2
// ("Two"), holding 2.1 ("Two one"). Every body on the deep branch holds a row *and*, except at the
// bottom, a child section, so each of the three verbs has a slot of its own: `sub` from a heading goes
// ahead of a row and a section, `sub` from a row goes between a row, a code row and a child section,
// and `sib` goes between a child section and a trailing row. The `Two` branch is the document's ending
// section — the deepest trailing subsection the content adds fall back to — and sits away from every
// anchor here, so an answer that took that walk lands somewhere a reader can see is wrong.
const DEPTH_STATELESSNESS_IN = authored('One', commentRow('Rows in 1')
  + authored('One one', commentRow('Rows in 1.1')
    + authored('One one one', commentRow('Deep row')
      + codeRow('Code beside the deep section')
      + authored('Deepest', propertyRow('Key', 'Value')
        + propertyRow('A longer key', 'Second value')))
    + commentRow('Trailing row of 1.1')))
  + authored('Two', commentRow('Rows in 2') + authored('Two one', commentRow('Rows in 2.1')));

/** The app with the deep document, before anything is pressed. */
function deepApp() {
  return loadApp(mainWith(DEPTH_STATELESSNESS_IN));
}

/** Every section number the document displays, in document order. */
const nums = (document) => [...document.querySelectorAll('.ev-section')]
  .map((section) => section.querySelector(':scope > .ev-title > .ev-num').textContent).join(' ');

/** The section the document holds under the title `title` — stable while everything renumbers. */
const sectionByTitle = (document, title) => {
  const section = [...document.querySelectorAll('.ev-section')]
    .find((candidate) => (candidate.querySelector(':scope > .ev-title > .ev-title-text')
      .textContent || '(untitled)') === title);
  assert.ok(section, `the document holds a section titled "${title}"`);
  return section;
};

/** The body a section owns. */
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/** The evidence root itself: the body a top-level section belongs to. */
const root = (document) => document.querySelector('#evidence');

/**
 * One body's child as a reader names it: a section by its title, a row by its class. Read after the
 * press, this says at once where the new section went and what kept its place.
 */
const labelOf = (child) => (child.matches('.ev-section')
  ? `section "${child.querySelector(':scope > .ev-title > .ev-title-text').textContent || ''}"`
  : child.className.split(' ')[0]);

/** One body's children, in order. */
const childLabels = (body) => [...body.children].map(labelOf);

/** The document's own top-level sections, in order — the top level read the same way, chrome aside. */
const topLabels = (document) => [...root(document).querySelectorAll(':scope > .ev-section')]
  .map(labelOf);

/** The whole document as authored: every body and the top level, before any press. */
const AUTHORED = {
  top: ['section "One"', 'section "Two"'],
  One: ['ev-comment', 'section "One one"'],
  'One one': ['ev-comment', 'section "One one one"', 'ev-comment'],
  'One one one': ['ev-comment', 'ev-code', 'section "Deepest"'],
  Deepest: ['ev-property', 'ev-property'],
  Two: ['ev-comment', 'section "Two one"'],
  'Two one': ['ev-comment'],
};

/** The one section with no title text yet: the section a press just made. */
const madeSection = (document) => {
  const empty = [...document.querySelectorAll('.ev-section')]
    .filter((section) => !section.querySelector(':scope > .ev-title > .ev-title-text').textContent.trim());
  assert.equal(empty.length, 1, 'exactly one section of the document is still untitled — the one made');
  return empty[0];
};

/**
 * The section holding the caret after a press — the section that add made, which is how a check names
 * the second one of two adds when both of them are still untitled.
 */
const focusedSection = (document) => {
  const section = document.activeElement.closest('.ev-section');
  assert.ok(section, 'after an add the caret sits inside a section — in the title it just made');
  assert.ok(!section.querySelector(':scope > .ev-title > .ev-title-text').textContent.trim(),
    'and that section is the untitled one the press made');
  return section;
};

/** The title text a check right-clicks to summon a section's toolbox. */
const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

/** The comment row titled `text` anywhere in the document, and the field a press or a focus lands on. */
const commentRowSaying = (document, text) => {
  const row = [...document.querySelectorAll('.ev-comment')]
    .find((candidate) => candidate.querySelector(':scope > .ev-comment-text').textContent === text);
  assert.ok(row, `the document holds a comment row saying "${text}"`);
  return row;
};

/**
 * Where one verb put the section it made, read out of the live document and nothing else: the whole
 * numbering, the body that owns the new section, that body's children in order, and every other body
 * still holding exactly what it was authored with. `at` names the surface, so a failure says which of
 * the nine answers went wrong.
 */
const assertAnswer = (document, answer, at) => {
  const made = madeSection(document);
  const parent = answer.owner === 'top' ? root(document) : bodyOf(sectionByTitle(document, answer.owner));
  assert.equal(made.parentElement, parent,
    `${at}: ${answer.what}`);
  assert.deepEqual(answer.owner === 'top' ? topLabels(document) : childLabels(parent), answer.labels,
    `${at}: the body that took the new section holds its children in exactly this order`);
  assert.equal(nums(document), answer.numbers,
    `${at}: and the document is numbered as that shape says`);
  for (const [name, labels] of Object.entries(AUTHORED)) {
    if (name === answer.owner) continue;
    const seen = name === 'top' ? topLabels(document)
      : childLabels(bodyOf(sectionByTitle(document, name)));
    assert.deepEqual(seen, labels,
      `${at}: and the ${name === 'top' ? 'top level' : `body of "${name}"`} gained nothing — the verb `
      + 'answers one body, not the one nearest it');
  }
};

/** Press one of the family's tools in the toolbox summoned over a heading or a row. */
const pressSummoned = (window, target, action, ownerKind) => {
  const tool = toolboxOver(window, target, ownerKind)
    .querySelector(`:scope > button[data-action="${action}"]`);
  assert.ok(tool, `the ${ownerKind}'s toolbox offers a ${action} tool`);
  tool.click();
};

/** Press the same tool in the toolbox mounted on that row as inline chrome. */
const pressMounted = (row, action) => {
  const tool = row.querySelector(`:scope > .ev-controls > button[data-action="${action}"]`);
  assert.ok(tool, `the row carries a mounted ${action} tool`);
  tool.click();
};

/** Put the caret in the comment row saying `text`, so that row is the add toolbox's focus anchor. */
const anchorIn = (document, text) => {
  const field = commentRowSaying(document, text).querySelector(':scope > .ev-comment-text');
  field.focus();
  assert.equal(document.activeElement, field, `the focus anchor is the row saying "${text}"`);
  return field;
};

// The three surfaces the family is reached from, each stated once as the press an author makes, and
// each with the answer its reference element gives. Surfaces B and C are read off the same comment row
// three levels down ("Deep row", inside 1.1.1): one by the pointer, one by the remembered focus, and
// the pair is what makes "the reference element is the pointer at a summoned toolbox and the focus at
// the foot" a table rather than a sentence.
const SURFACES = {
  'the section toolbox, over 1.1\'s heading': {
    press: (window, document, action) => pressSummoned(
      window, titleOf(sectionByTitle(document, 'One one')), action, 'section heading',
    ),
    answers: {
      'add-section-top': {
        what: 'a top-level section after 1, whatever depth the heading was clicked at',
        owner: 'top', numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1',
        labels: ['section "One"', 'section ""', 'section "Two"'],
      },
      'add-section-sub': {
        what: 'the first child of 1.1, ahead of the row and the child section it already holds',
        owner: 'One one', numbers: '1 1.1 1.1.1 1.1.2 1.1.2.1 2 2.1',
        labels: ['section ""', 'ev-comment', 'section "One one one"', 'ev-comment'],
      },
      'add-section-sib': {
        what: 'a section beside 1.1, in 1\'s body, at 1.1\'s own depth',
        owner: 'One', numbers: '1 1.1 1.1.1 1.1.1.1 1.2 2 2.1',
        labels: ['ev-comment', 'section "One one"', 'section ""'],
      },
    },
  },
  'the toolbox summoned on a row inside 1.1.1': {
    press: (window, document, action) => pressSummoned(
      window, commentRowSaying(document, 'Deep row')
        .querySelector(':scope > .ev-comment-text'), action, 'comment row',
    ),
    answers: {
      'add-section-top': {
        what: 'a top-level section after 1 — the top-level ancestor of a row three levels down',
        owner: 'top', numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1',
        labels: ['section "One"', 'section ""', 'section "Two"'],
      },
      'add-section-sub': {
        what: 'a section inside 1.1.1, immediately after that row and ahead of its code row and '
          + 'child section',
        owner: 'One one one', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.1.2 2 2.1',
        labels: ['ev-comment', 'section ""', 'ev-code', 'section "Deepest"'],
      },
      'add-section-sib': {
        what: 'a section beside 1.1.1 — the section that owns the row — in 1.1\'s body',
        owner: 'One one', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.2 2 2.1',
        labels: ['ev-comment', 'section "One one one"', 'section ""', 'ev-comment'],
      },
    },
  },
  'the add toolbox at the foot, anchored on a row inside 1.1.1': {
    press: (window, document, action) => {
      anchorIn(document, 'Deep row');
      endAddAction(document, action);
    },
    answers: {
      'add-section-top': {
        what: 'a top-level section after 1 — the anchor\'s top-level ancestor, not the end of the '
          + 'document',
        owner: 'top', numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1',
        labels: ['section "One"', 'section ""', 'section "Two"'],
      },
      'add-section-sub': {
        what: 'a section inside 1.1.1, immediately after the anchored row',
        owner: 'One one one', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.1.2 2 2.1',
        labels: ['ev-comment', 'section ""', 'ev-code', 'section "Deepest"'],
      },
      'add-section-sib': {
        what: 'a section beside 1.1.1, the innermost section holding the anchor, at its own depth',
        owner: 'One one', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.2 2 2.1',
        labels: ['ev-comment', 'section "One one one"', 'section ""', 'ev-comment'],
      },
    },
  },
};

// The whole table, in one check: three verbs × three surfaces on one four-level document. Every answer
// is written down as the rule says it, and every one of the nine lands in a slot that at least one
// other answer cannot produce — so a verb that read the wrong element, or a surface that grew a rule of
// its own, shows up here as a difference in the document rather than as a name that stopped matching.
test('every verb of the family, at every surface, answers the same deep document as its shape says', () => {
  for (const [surface, { press, answers }] of Object.entries(SURFACES)) {
    for (const [action, answer] of Object.entries(answers)) {
      const { window, document } = deepApp();
      press(window, document, action);
      assertAnswer(document, answer, `${action} at ${surface}`);
    }
  }
});

// The fallback the family must never take. The content adds of the foot toolbox fall back to the
// document's ending section — the deepest trailing subsection — when nothing is anchored. Here
// something is anchored, and deep: the caret is in the only row of 1.1.1.1 ("Deepest"), the trailing
// subsection of section 1. An answer that walked to the ending section instead would put all three
// verbs in 2.1 or after 2, on the other side of the document, so the three answers below are each a
// slot the fallback cannot produce — and 2's and 2.1's bodies are asserted to hold exactly what they
// were authored with.
test('an anchor deep inside a trailing subsection answers the section that owns it, never the ending '
  + 'section the content adds walk to', () => {
  const ANSWERS = {
    'add-section-top': {
      what: 'a top-level section after 1 — the top-level ancestor of the anchored row, not after the '
        + 'document\'s last top-level section',
      owner: 'top', numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1',
      labels: ['section "One"', 'section ""', 'section "Two"'],
    },
    'add-section-sub': {
      what: 'a section immediately after the anchored row, inside the anchored section 1.1.1.1 — not '
        + 'appended to that body\'s end and not appended to the ending section 2.1',
      owner: 'Deepest', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.1.1.1 2 2.1',
      labels: ['ev-property', 'section ""', 'ev-property'],
    },
    'add-section-sib': {
      what: 'a section beside 1.1.1.1, in 1.1.1\'s body — not beside the ending section, and not at '
        + 'the top level',
      owner: 'One one one', numbers: '1 1.1 1.1.1 1.1.1.1 1.1.1.2 2 2.1',
      labels: ['ev-comment', 'ev-code', 'section "Deepest"', 'section ""'],
    },
  };
  for (const [action, answer] of Object.entries(ANSWERS)) {
    const { window, document } = deepApp();
    // The first of two property rows in the deepest trailing subsection of the first top-level
    // section: the anchor says "here, four levels down", a long walk from the document's ending
    // section — and with a second row behind it, "immediately after the anchored row" is a different
    // slot from "appended to this body's end", which is the shape the fallback would give.
    const field = sectionByTitle(document, 'Deepest')
      .querySelector(':scope > .ev-body > .ev-property > .ev-prop-key');
    field.focus();
    assert.equal(document.activeElement, field,
      'the caret is in the property row of 1.1.1.1, the deepest trailing subsection of section 1');

    endAddAction(document, action);

    assertAnswer(document, answer, `${action} in the foot toolbox, anchored in 1.1.1.1`);
  }
});

// The coincidence the spec accepts on purpose. A row or a heading that sits directly inside a top-level
// section has one and the same section above it as both "the top-level section around it" and "the
// section holding it", so `top` and `sib` answer one slot. Both tools are shown anyway — a toolbox whose
// tools change with the shape of the document is worse than a redundant tool — and this check pins that
// the overlap is the rule working twice, not one verb aimed at the other's target: the two answers are
// the same document shape, at both summoned surfaces, while `sub`, which climbs nothing, answers the
// body the other two leave alone.
test('the accepted coincidence: content directly inside a top-level section gives top and sib one and '
  + 'the same insertion point, at a row toolbox and at a section toolbox', () => {
  const ROW = {
    'add-section-top': {
      numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1', top: ['section "One"', 'section ""', 'section "Two"'],
      one: ['ev-comment', 'section "One one"'],
    },
    'add-section-sib': {
      numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1', top: ['section "One"', 'section ""', 'section "Two"'],
      one: ['ev-comment', 'section "One one"'],
    },
    'add-section-sub': {
      numbers: '1 1.1 1.2 1.2.1 1.2.1.1 2 2.1', top: ['section "One"', 'section "Two"'],
      one: ['ev-comment', 'section ""', 'section "One one"'],
    },
  };
  const HEADING = {
    'add-section-top': {
      numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1', top: ['section "One"', 'section ""', 'section "Two"'],
      one: ['ev-comment', 'section "One one"'],
    },
    'add-section-sib': {
      numbers: '1 1.1 1.1.1 1.1.1.1 2 3 3.1', top: ['section "One"', 'section ""', 'section "Two"'],
      one: ['ev-comment', 'section "One one"'],
    },
    'add-section-sub': {
      numbers: '1 1.1 1.2 1.2.1 1.2.1.1 2 2.1', top: ['section "One"', 'section "Two"'],
      one: ['section ""', 'ev-comment', 'section "One one"'],
    },
  };

  for (const [surface, expected, press] of [
    ['the toolbox summoned on a row of the top-level section 1', ROW,
      (window, document, action) => pressSummoned(window, commentRowSaying(document, 'Rows in 1')
        .querySelector(':scope > .ev-comment-text'), action, 'comment row')],
    ['the toolbox summoned over the heading of the top-level section 1', HEADING,
      (window, document, action) => pressSummoned(window, titleOf(sectionByTitle(document, 'One')),
        action, 'section heading')],
  ]) {
    const seen = {};
    for (const [action, shape] of Object.entries(expected)) {
      const { window, document } = deepApp();
      press(window, document, action);
      const made = madeSection(document);

      seen[action] = {
        numbers: nums(document), top: topLabels(document),
        one: childLabels(bodyOf(sectionByTitle(document, 'One'))),
      };
      assert.deepEqual(seen[action], shape,
        `${action}, read off content directly inside the top-level section 1, at ${surface}`);
      if (action !== 'add-section-sub') {
        assert.equal(made.parentElement, root(document),
          `${action} at ${surface}: the section it made is a top-level one`);
      }
    }

    assert.deepEqual(seen['add-section-top'], seen['add-section-sib'],
      `top and sib put the section in one and the same slot at ${surface}, and that is the accepted `
      + 'overlap: for content directly inside a top-level section, its top-level ancestor and its owning '
      + 'section are the same section');
    assert.notDeepEqual(seen['add-section-sub'], seen['add-section-top'],
      `while sub, which climbs nothing, answers section 1's body instead — so the two tools that overlap `
      + 'at this surface are not three tools that answer one slot');
  }
});

// The family keeps no memory. A toolbox asked twice answers the element the author invoked from both
// times — not the section its own first add created, and not the slot its own first add filled. Each
// surface is run over every pair of the family's verbs, so the second answer is shown to be the same
// one whatever the first add produced: `top` after the same top-level section, `sub` after the same
// row or at the head of the same body, `sib` beside the same owning section. The slot is asserted by
// element identity — the body that owns the new section and the element it sits immediately after,
// both captured before the first press — because numbers move with every insert while the elements the
// rule names do not. And the section the first add made is asserted to be left in the body it went
// into, so a second add that pushed it aside or aimed at it would show up. At the foot toolbox the
// author moves the caret back to the row between presses, as the surface's own press does; two presses
// that leave the caret where the first add put it are the next check's business.
test('two section adds from one toolbox answer the element the author invoked from, and answer it '
  + 'identically whatever the first add made', () => {
  const RUNS = [
    {
      at: 'the toolbox summoned over 1.1\'s heading',
      press: (window, document, action) => SURFACES['the section toolbox, over 1.1\'s heading']
        .press(window, document, action),
      // Read off 1.1's own heading: `top` after the top-level section around 1.1, `sub` at the head of
      // 1.1's body, `sib` beside 1.1 in 1's body.
      slots: (refs) => ({
        'add-section-top': { parent: refs.evidence, after: refs.one },
        'add-section-sub': { parent: refs.oneOneBody, after: null },
        'add-section-sib': { parent: refs.oneBody, after: refs.oneOne },
      }),
    },
    {
      at: 'the toolbox summoned on a row inside 1.1.1',
      press: (window, document, action) => SURFACES['the toolbox summoned on a row inside 1.1.1']
        .press(window, document, action),
      slots: (refs) => ({
        'add-section-top': { parent: refs.evidence, after: refs.one },
        'add-section-sub': { parent: refs.deepBody, after: refs.row },
        'add-section-sib': { parent: refs.oneOneBody, after: refs.deep },
      }),
    },
    {
      at: 'the add toolbox at the foot, anchored on a row inside 1.1.1',
      press: (window, document, action) => SURFACES['the add toolbox at the foot, anchored on a row '
        + 'inside 1.1.1'].press(window, document, action),
      slots: (refs) => ({
        'add-section-top': { parent: refs.evidence, after: refs.one },
        'add-section-sub': { parent: refs.deepBody, after: refs.row },
        'add-section-sib': { parent: refs.oneOneBody, after: refs.deep },
      }),
    },
  ];

  for (const { at, press, slots } of RUNS) {
    for (const first of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
      for (const second of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
        const { window, document } = deepApp();
        const refs = {
          evidence: root(document),
          one: sectionByTitle(document, 'One'),
          oneOne: sectionByTitle(document, 'One one'),
          deep: sectionByTitle(document, 'One one one'),
          row: commentRowSaying(document, 'Deep row'),
        };
        refs.oneBody = bodyOf(refs.one);
        refs.oneOneBody = bodyOf(refs.oneOne);
        refs.deepBody = bodyOf(refs.deep);

        press(window, document, first);
        const firstMade = focusedSection(document);
        const firstSatIn = firstMade.parentElement;

        press(window, document, second);
        const made = focusedSection(document);
        const { parent, after } = slots(refs)[second];

        assert.notEqual(made, firstMade,
          `${first} then ${second} at ${at}: the second press made its own section`);
        assert.equal(made.parentElement, parent,
          `${first} then ${second} at ${at}: the second add answered the element the author invoked `
          + 'from, wherever the first add had put its own section');
        if (after === null) {
          assert.equal(parent.firstElementChild, made,
            `and it took the head of that body, ahead of everything already in it`);
        } else {
          assert.equal(after.nextElementSibling, made,
            'and sat immediately after the same element the single-add table names');
        }
        assert.equal(firstMade.parentElement, firstSatIn,
          `${first} then ${second} at ${at}: and the section the first add made was left in the body it `
          + 'went into');
        assert.notEqual(made.previousElementSibling, firstMade,
          `${first} then ${second} at ${at}: and the second add did not sit after the section the first `
          + 'one made — the element it answers is the one the author invoked from, not the app\'s own '
          + 'output, even where the two happen to be neighbours');
      }
    }
  }
});

/** The number one section displays. */
const numOf = (section) => section.querySelector(':scope > .ev-title > .ev-num').textContent;

// The one surface that can be asked with a *changed* reference element, and the reason the family is
// called stateless rather than anchored. The foot toolbox reads the remembered focus anchor, and an
// add moves that focus by design — the author lands in the new section's empty title (spec story 18).
// So the second press answers that new section, because that is the element the author is now on: the
// toolbox keeps no slot of its own. Put the caret back on the row the author invoked from and the slot
// is the original one again, with the first add's section pushed along behind it. Both halves are the
// same rule, and the pair is what rules out a private "where the last add went" memory.
test('the foot toolbox keeps no slot of its own: its second press answers the anchor it holds — the new '
  + 'section after its own focus moved, the original row once the author moves it back', () => {
  // The chain the app's own focus creates: sib, sib, without the author touching the caret.
  const { window, document } = deepApp();
  const refs = {
    oneOneBody: bodyOf(sectionByTitle(document, 'One one')),
    deep: sectionByTitle(document, 'One one one'),
  };
  anchorIn(document, 'Deep row');
  endAddAction(document, 'add-section-sib');
  const chained = focusedSection(document);
  assert.equal(document.activeElement, titleOf(chained),
    'the press left the caret in the new section\'s title — that is the anchor now');
  endAddAction(document, 'add-section-sib');
  const madeAfterIt = focusedSection(document);

  assert.equal(madeAfterIt.parentElement, chained.parentElement,
    'the second press answered the section the author is standing in — the one the first press made');
  assert.equal(chained.nextElementSibling, madeAfterIt,
    'immediately after it, at the same depth');
  assert.equal(chained.parentElement, refs.oneOneBody,
    'both of them in 1.1\'s body, beside 1.1.1 — never in the row\'s own body and never at the top level');
  assert.equal(refs.deep.nextElementSibling, chained,
    'and 1.1.1 is still the section the rule starts from: the first made section sits right after it');
  assert.equal(nums(document), '1 1.1 1.1.1 1.1.1.1 1.1.2 1.1.3 2 2.1',
    'with the document renumbered in that order');

  // The same two presses with the anchor put back where it was: the second answer is the original slot,
  // and the first add's section moves out of it.
  const fresh = deepApp();
  anchorIn(fresh.document, 'Deep row');
  endAddAction(fresh.document, 'add-section-sib');
  const firstMade = focusedSection(fresh.document);
  anchorIn(fresh.document, 'Deep row');
  endAddAction(fresh.document, 'add-section-sib');
  const secondMade = focusedSection(fresh.document);

  const freshOneOneBody = bodyOf(sectionByTitle(fresh.document, 'One one'));
  assert.equal(secondMade.parentElement, freshOneOneBody,
    'put the caret back and the second press answered the row\'s own section again');
  assert.equal(sectionByTitle(fresh.document, 'One one one').nextElementSibling, secondMade,
    'in the slot the single-add table names: immediately after 1.1.1, at 1.1.1\'s depth');
  assert.equal(secondMade.nextElementSibling, firstMade,
    'and the section the first press made moved behind it, still in the same body');
  assert.equal(nums(fresh.document), '1 1.1 1.1.1 1.1.1.1 1.1.2 1.1.3 2 2.1',
    'with the same numbering, because the same two slots were answered');
  assert.equal(numOf(secondMade), '1.1.2', 'the second section took 1.1.2');
  assert.equal(numOf(firstMade), '1.1.3', 'and the first-made section moved to 1.1.3');
});

// The reference element follows the author's pointer, not the app's own output. Three adds in a row: a
// section from a row's toolbox, a row from the toolbox summoned over the heading of the section that add
// made, then a section from the toolbox mounted on the row *that* add made. Each answer is read off the
// element the author invoked from next, so the third one belongs to the middle of the chain — and not to
// the row the run started from, which is what a placement that remembered its own first reference would
// give. Every slot is named by element identity captured as the run goes along.
test('a run of three mixed adds answers each element the author invoked from, not the element the app '
  + 'made last', () => {
  const THIRD = {
    'add-section-top': {
      what: 'a top-level section after 1 — the top-level ancestor of the row the third press read',
      parent: (chain) => chain.evidence, after: (chain) => chain.one,
      labels: (chain) => topLabels(chain.document),
      expected: ['section "One"', 'section ""', 'section "Two"'],
    },
    'add-section-sub': {
      what: 'a section inside the middle section, immediately after the row the third press read',
      parent: (chain) => chain.middleBody, after: (chain) => chain.middleRow,
      labels: (chain) => childLabels(chain.middleBody),
      expected: ['ev-comment', 'section ""'],
    },
    'add-section-sib': {
      what: 'a section beside the middle section, in 1.1.1\'s body, at its depth',
      parent: (chain) => chain.deepBody, after: (chain) => chain.middle,
      labels: (chain) => childLabels(chain.deepBody),
      expected: ['ev-comment', 'section ""', 'section ""', 'ev-code', 'section "Deepest"'],
    },
  };

  for (const [action, answer] of Object.entries(THIRD)) {
    const { window, document } = deepApp();
    const chain = {
      document,
      evidence: root(document),
      one: sectionByTitle(document, 'One'),
      deep: sectionByTitle(document, 'One one one'),
      row: commentRowSaying(document, 'Deep row'),
    };
    chain.deepBody = bodyOf(chain.deep);

    // 1. a section, from the toolbox of a row inside 1.1.1, three levels down.
    pressSummoned(window, chain.row.querySelector(':scope > .ev-comment-text'), 'add-section-sub',
      'comment row');
    const middle = focusedSection(document);
    assert.equal(middle.parentElement, chain.deepBody,
      'the first add made a section inside 1.1.1, immediately after the row it was read off');
    assert.equal(chain.row.nextElementSibling, middle,
      'and that section is the row\'s next sibling');
    chain.middle = middle;
    chain.middleBody = bodyOf(middle);

    // 2. a row, from the toolbox of that new section's own heading — the author has moved to what the
    // first add made, and the toolbox they open is about it.
    pressSummoned(window, titleOf(middle), 'add-comment', 'section heading');
    const middleRow = chain.middleBody.firstElementChild;
    assert.ok(middleRow && middleRow.matches('.ev-comment'),
      'the second add put a comment row at the head of the new section\'s empty body');
    assert.equal(chain.middleBody.children.length, 1,
      'and it is that body\'s only child so far');
    chain.middleRow = middleRow;

    // 3. a section, from the toolbox mounted on the row the second add made.
    pressMounted(middleRow, action);
    const made = focusedSection(document);
    assert.equal(made.parentElement, answer.parent(chain),
      `the third add, read off the row the second add made: ${answer.what}`);
    assert.equal(answer.after(chain).nextElementSibling, made,
      'and immediately after the element that verb names — not after the row the run started from');
    assert.deepEqual(answer.labels(chain), answer.expected,
      `and the whole body the third add answered reads back in this order`);
    assert.equal(chain.row.nextElementSibling, middle,
      'while the row the run started with still owns the section the first add made: the run did not '
      + 'answer it a second time');
  }
});

// What an insert leaves behind, read back rather than assumed: the number the new section carries, the
// numbering of the whole document around it, and the two measuring passes a structural change requires —
// the number column every section title now shares (§21) and the property key column of the body that
// holds a property row (§18). The measurement passes are read through the app's own measuring seams, the
// way the family's other suites read them, so a verb that inserted its section and left the layout
// holding the numbers from before the insert goes red here.
test('every verb re-reads the numbering and re-measures the columns at every surface, rather than '
  + 'keeping what the document measured before', () => {
  const NUMBER_OF = {
    'add-section-top': '2',
    'add-section-sub': { heading: '1.1.1', row: '1.1.1.1' },
    'add-section-sib': { heading: '1.2', row: '1.1.2' },
  };
  for (const [surface, { press, answers }] of Object.entries(SURFACES)) {
    const depth = surface.startsWith('the section toolbox') ? 'heading' : 'row';
    for (const [action, answer] of Object.entries(answers)) {
      const { window, document } = deepApp();
      const measuredKeys = [];
      const measuredNumbers = [];
      window.__evidence.measureSectionNumberWidth = (number) => {
        measuredNumbers.push(number.textContent);
        return number.textContent.length * 3;
      };
      window.__evidence.measureKeyWidth = (key) => {
        measuredKeys.push(key.textContent);
        return key.textContent.length * 7;
      };

      press(window, document, action);

      const made = madeSection(document);
      const expected = typeof NUMBER_OF[action] === 'string'
        ? NUMBER_OF[action] : NUMBER_OF[action][depth];
      assert.equal(numOf(made), expected,
        `${action} at ${surface}: the new section carries the number its slot in the document says`);
      assert.equal(nums(document), answer.numbers,
        `and every section after it was renumbered — the whole document reads ${answer.numbers}`);
      const widest = answer.numbers.split(' ')
        .reduce((longest, num) => Math.max(longest, num.length), 0) * 3;
      assert.equal(root(document).style.getPropertyValue('--ev-number-width'), `${widest}px`,
        `${action} at ${surface}: the number column was measured again over every number the document`
        + ' now shows, the new section\'s included, and stamped as its widest');
      assert.ok(measuredNumbers.includes(expected),
        `${action} at ${surface}: and the new section's own number ${expected} was one of the numbers `
        + 'that pass measured — it did not keep the column from before the insert');
      const deepBodyKeys = [...bodyOf(sectionByTitle(document, 'Deepest'))
        .querySelectorAll(':scope > .ev-property > .ev-prop-key')].map((key) => key.textContent);
      assert.deepEqual(measuredKeys.filter((key) => deepBodyKeys.includes(key)), deepBodyKeys,
        `${action} at ${surface}: and every property key of the body that holds them was measured again`
        + ' after the insert, both of them, so its key column was re-padded rather than kept');
    }
  }
});

// The run the ticket asks for, held to one toolbox: the section toolbox over 1.1's heading, pressed
// three times with three different verbs — a subsection, a comment row, a sibling section. The middle
// press makes a row, and the last press ignores it: the toolbox answers the heading it was opened on
// every time, so the third add lands beside 1.1, not beside or inside anything the run itself made. The
// body of 1.1 after the run is written out as one literal, in order, because it is the whole record of
// the run in one line: the comment row the second press made at the head, the subsection the first press
// made behind it, and the rows and subsection the document was authored with, still in their order.
test('three mixed adds from one toolbox land where the table says, in the order the run performs them',
  () => {
    const { window, document } = deepApp();
    const one = sectionByTitle(document, 'One');
    const oneOne = sectionByTitle(document, 'One one');
    const oneBody = bodyOf(one);
    const oneOneBody = bodyOf(oneOne);

    pressSummoned(window, titleOf(oneOne), 'add-section-sub', 'section heading');
    const subsection = focusedSection(document);
    assert.equal(oneOneBody.firstElementChild, subsection,
      'the subsection went to the head of 1.1\'s body');

    pressSummoned(window, titleOf(oneOne), 'add-comment', 'section heading');
    const row = oneOneBody.firstElementChild;
    assert.ok(row.matches('.ev-comment'), 'the comment row went in front of it, also at the head');
    assert.equal(row.nextElementSibling, subsection,
      'and the row the second press made pushed the run\'s own first section back, one place');

    pressSummoned(window, titleOf(oneOne), 'add-section-sib', 'section heading');
    const sibling = focusedSection(document);
    assert.equal(sibling.parentElement, oneBody,
      'the third press answered the heading it was opened on, not the row or the subsection its own '
      + 'earlier presses made');
    assert.equal(oneOne.nextElementSibling, sibling,
      'immediately after 1.1, at 1.1\'s depth, in 1\'s body');

    assert.deepEqual(childLabels(oneOneBody),
      ['ev-comment', 'section ""', 'ev-comment', 'section "One one one"', 'ev-comment'],
      'and the body the first two presses answered reads back in that order');
    assert.deepEqual(childLabels(oneBody),
      ['ev-comment', 'section "One one"', 'section ""'],
      'while 1\'s body holds its authored comment row, 1.1, and the new section behind it');
    assert.equal(nums(document), '1 1.1 1.1.1 1.1.2 1.1.2.1 1.2 2 2.1',
      'and the numbering reads back as that run leaves it');
  });

// The second accepted coincidence, and the one place the ending-section walk is *near* the family. With
// nothing focused the foot toolbox has no reference element at all, and its document-level answer gives
// `top` and `sib` one slot — after the last top-level section — because a section can only be anchored at
// a point. It is also the only section answer that names a section the author is not working on, so at
// depth it has to be read carefully: the last top-level section is 2, while the document's *ending*
// section, the one every content add falls back to, is 2.1 one level deeper. `sub` appends to 2's body
// and nothing appears inside 2.1, which is the difference between the family's fallback and the walk the
// content adds take.
test('the anchorless foot toolbox answers top and sib with one slot at the document level, and its sub '
  + 'appends to the last top-level section rather than descending to the ending section', () => {
  const AT = {
    'add-section-top': {
      owner: 'top',
      numbers: '1 1.1 1.1.1 1.1.1.1 2 2.1 3',
      top: ['section "One"', 'section "Two"', 'section ""'],
      two: ['ev-comment', 'section "Two one"'],
    },
    'add-section-sib': {
      owner: 'top',
      numbers: '1 1.1 1.1.1 1.1.1.1 2 2.1 3',
      top: ['section "One"', 'section "Two"', 'section ""'],
      two: ['ev-comment', 'section "Two one"'],
    },
    'add-section-sub': {
      owner: 'Two',
      numbers: '1 1.1 1.1.1 1.1.1.1 2 2.1 2.2',
      top: ['section "One"', 'section "Two"'],
      two: ['ev-comment', 'section "Two one"', 'section ""'],
    },
  };
  const seen = {};
  for (const [action, answer] of Object.entries(AT)) {
    const { document } = deepApp();

    endAddAction(document, action);

    const made = madeSection(document);
    const parent = answer.owner === 'top' ? root(document)
      : bodyOf(sectionByTitle(document, answer.owner));
    assert.equal(made.parentElement, parent,
      `${action} in the foot toolbox with nothing focused: ${answer.owner === 'top'
        ? 'a top-level section' : `a section inside the last top-level section "${answer.owner}"`}`);
    seen[action] = {
      numbers: nums(document), top: topLabels(document),
      two: childLabels(bodyOf(sectionByTitle(document, 'Two'))),
      twoOne: childLabels(bodyOf(sectionByTitle(document, 'Two one'))),
    };
    assert.deepEqual(seen[action],
      { numbers: answer.numbers, top: answer.top, two: answer.two, twoOne: ['ev-comment'] },
      `${action}: the document-level answer, with the body of the ending section 2.1 left exactly as it `
      + 'was — the family\'s fallback names the last top-level section, never the deeper one the '
      + 'content adds walk down to');
  }

  assert.deepEqual(seen['add-section-top'], seen['add-section-sib'],
    'top and sib answer one slot when there is no anchor to answer — a section is anchored at a point, '
    + 'and there is no point here, so the pair is redundant at this surface too');
  assert.notDeepEqual(seen['add-section-sub'], seen['add-section-top'],
    'while sub, which does name a section, appends to the body of the last top-level section instead');
});
