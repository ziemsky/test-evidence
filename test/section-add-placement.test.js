// Test seam: the one placement answer behind the section add family.
//
//   .scratch/section-add-family/spec.md, Decision 2
//   .scratch/section-add-family/issues/06-one-placement-answer.md
//
// Three verbs — `top`, `sub`, `sib` — create a section, and every surface that offers them asks the
// same question: *where does this verb go, given the element it was read against?* This feature's risk
// is the one that made three verbs three unrelated rules in the first place, so the claim this file
// holds is not only that each verb answers correctly — tickets 03, 04 and 05 pin that at each surface —
// but that there is exactly one answer behind them, that each surface supplies a reference element and
// nothing else, and that the surface cannot each grow their own copy of a rule.
//
// Two reads, then, in two checks. The first holds the one-answer claim, and reads the app's own source as
// well as driving both surfaces, because a DOM read cannot tell one shared answer from two identical
// private ones. The second holds the claim about *which element* the decision reads. Placement itself is
// read as document shape in both — summon a toolbox or press the foot's tool, and read the sections, their
// bodies and their numbers back out of the live document — never as the return value of a helper. Both
// reads drive real UI on authored markup, and nothing here builds a starting document with the tools this
// file checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, appSource, endAddAction, toolboxOver, toolboxTool, dispatchMouse,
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

/** One authored section: `title` for its heading, `inner` for its body. */
const authored = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;

// 1 (with a child), 2 (with 2.1, which holds 2.1.1, and 2.2) and 3. Three levels deep in one branch and
// a sibling branch beside it, so "after the top-level section around it", "inside the section it was
// read against", and "beside that section at its own level" are three answers a reader can tell apart —
// and so is the difference between the section the pointer is on and the section the caret left behind.
const DOCUMENT = authored('Alpha', row('In 1')
  + authored('Alpha one', row('In 1.1')))
  + authored('Beta', row('In 2')
    + authored('Beta one', row('In 2.1')
      + authored('Beta one one', row('In 2.1.1')))
    + authored('Beta two', row('In 2.2')))
  + authored('Gamma', row('In 3'));

/** Every section number the document displays, in document order. */
const nums = (document) => [...document.querySelectorAll('.ev-section > .ev-title > .ev-num')]
  .map((number) => number.textContent);

/** The section the document numbers `number` — '2.1' is the section shown as 2.1. */
const sectionByNumber = (document, number) => {
  const section = [...document.querySelectorAll('.ev-section')].find(
    (candidate) => candidate.querySelector(':scope > .ev-title > .ev-num')?.textContent === number,
  );
  assert.ok(section, `the document holds a section numbered ${number}`);
  return section;
};

/** The body a section owns. */
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

/** The title text of a section — the part of a heading a real pointer is pressed on. */
const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');

/** The comment row a section owns directly, for parking the caret in an unrelated section. */
const commentIn = (document, number) => {
  const field = sectionByNumber(document, number)
    .querySelector(':scope > .ev-body > .ev-comment > .ev-comment-text');
  assert.ok(field, `section ${number} holds a comment row of its own`);
  return field;
};

/**
 * Where the section a press made went, in the only terms a reader of the page has: the whole numbering,
 * the section whose body holds the new one (the document itself at the top level), and the number of the
 * section or row it sits immediately after. Read after the press, which is what says at what depth the
 * new section came out.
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
    topLevels: document.querySelectorAll('#evidence > .ev-section').length,
    sections: document.querySelectorAll('.ev-section').length,
  };
};

/** Every body in the document, keyed by the numbers of the sections above it, as a list of child classes. */
const bodyShape = (document) => {
  const out = {};
  const walk = (section, address) => {
    out[address] = [...bodyOf(section).children].map((child) => child.className);
    [...bodyOf(section).querySelectorAll(':scope > .ev-section')]
      .forEach((nested, i) => walk(nested, `${address}.${i + 1}`));
  };
  [...document.querySelectorAll('#evidence > .ev-section')]
    .forEach((section, i) => walk(section, `${i + 1}`));
  return out;
};

/** The one section with no title text yet: the section a press just made. */
const madeSection = (document) => {
  const empty = [...document.querySelectorAll('.ev-section')]
    .filter((section) => !titleOf(section).textContent.trim());
  assert.equal(empty.length, 1, 'exactly one section of the document is still untitled — the one made');
  return empty[0];
};

/** Press one tool of the toolbox summoned over the heading of the section numbered `number`. */
const pressOverHeading = (window, document, number, action) => {
  toolboxOver(window, titleOf(sectionByNumber(document, number)), 'section heading')
    .querySelector(`:scope > button[data-action="${action}"]`).click();
};

/** Focus the comment row a section owns directly, so the caret is parked in that section. */
const parkCaretIn = (document, number) => {
  const field = commentIn(document, number);
  field.focus();
  assert.equal(document.activeElement, field,
    `the caret sits in a row of section ${number} — a place the verb below must not read`);
  return field;
};

// What each verb answers when it is read off the heading of 2.1: written down once, as the rule says it,
// and read back out of the live document. Three of the document's sections sit around that reference
// element — the section it is inside, the section around that one, and an unrelated top-level section
// further down the page — so the three answers are three different slots, and a verb that read the wrong
// element lands somewhere else and says so. Every check below compares a press to this table: one surface
// against the other, and both of them against a pointer or a caret parked elsewhere.
const REFERENCE = '2.1';
const ANSWERS = {
  'add-section-top': {
    what: 'a top-level section after 2, wherever 2.1 itself sits',
    numbers: '1 1.1 2 2.1 2.1.1 2.2 3 4', inBodyOf: '#evidence', after: '2',
    topLevels: 4, sections: 8,
  },
  'add-section-sub': {
    what: 'the first child of 2.1, ahead of everything it already holds',
    numbers: '1 1.1 2 2.1 2.1.1 2.1.2 2.2 3', inBodyOf: '2.1', after: null,
    topLevels: 3, sections: 8,
  },
  'add-section-sib': {
    what: 'a section beside 2.1, in 2\'s body, at 2.1\'s own depth',
    numbers: '1 1.1 2 2.1 2.1.1 2.2 2.3 3', inBodyOf: '2', after: '2.1',
    topLevels: 3, sections: 8,
  },
};

/** Assert the section a press made came out where the table says, and that it is the only change. */
const assertAnswer = (document, answer, where) => {
  assert.deepEqual(answerShape(document), {
    numbers: answer.numbers, inBodyOf: answer.inBodyOf, after: answer.after,
    topLevels: answer.topLevels, sections: answer.sections,
  }, `${where}: ${answer.what}`);
};

// The same three verbs read off a different element: a comment row inside 2.2, held as the focus anchor.
// A row is a reference element like any other, so `sub` goes immediately after that row, `sib` beside the
// section holding it, and `top` after the top-level section around it — and each of those three answers
// sits nowhere near section 1, which is the section the pointer is going to be left hovering over.
const ANCHORED = {
  'add-section-top': {
    what: 'a top-level section after 2, the top-level section around the anchored row',
    numbers: '1 1.1 2 2.1 2.1.1 2.2 3 4', inBodyOf: '#evidence', after: '2',
    topLevels: 4, sections: 8,
  },
  'add-section-sub': {
    what: 'a section inside 2.2, immediately after the anchored row',
    numbers: '1 1.1 2 2.1 2.1.1 2.2 2.2.1 3', inBodyOf: '2.2', after: 'row (ev-comment)',
    topLevels: 3, sections: 8,
  },
  'add-section-sib': {
    what: 'a section beside 2.2, in 2\'s body, at 2.2\'s own depth',
    numbers: '1 1.1 2 2.1 2.1.1 2.2 2.3 3', inBodyOf: '2', after: '2.2',
    topLevels: 3, sections: 8,
  },
};

/**
 * The body of one app function, straight out of the embedded script: its declaration through the brace
 * that closes it. The functions read here hold no braces inside their strings, which is what makes
 * counting them an honest read of a whole surface rather than of one line of it.
 */
function functionBody(source, name) {
  const declaration = new RegExp(`function ${name}\\(`).exec(source);
  assert.ok(declaration, `the app script declares ${name}`);
  const open = source.indexOf('{', declaration.index);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  assert.fail(`${name} never closes in the app script`);
}

// The one-answer claim, and the only seam that can see it. Two surfaces exist today — the toolbox
// summoned on a section heading and the add toolbox at the foot — and the row toolboxes join them next
// ticket. A DOM read cannot tell one shared answer from two identical private ones, so this check reads
// the app's source: one named answer, the three answers it reuses inside it, both surfaces routed
// through it, and no surface left with a copy of its own.
test('one answer places all three section verbs, and every surface goes through it', () => {
  const source = appSource();

  assert.equal((source.match(/function sectionAddPlacement\(/g) || []).length, 1,
    'exactly one sectionAddPlacement answers where a section verb goes');

  // The decision is keyed by the verb and by nothing but the reference element besides it.
  const answer = functionBody(source, 'sectionAddPlacement');
  for (const verb of ['top', 'sub', 'sib']) {
    assert.ok(answer.includes(`'${verb}'`),
      `the shared answer reads which of the three verbs — ${verb} — it is being asked about`);
  }

  // The three answers the app already had are reused inside it, not rewritten: the top-level answer for
  // `top`, the section-start and anchored-row answers for `sub`, the sibling answer for `sib`. Each is
  // asked of the reference element — the one thing a surface contributes — and the read allows the extra
  // arguments an answer may take today (`sub` names its own action) or take later.
  for (const reused of ['anchoredTopLevelSectionPlacement', 'anchoredSiblingSectionPlacement',
    'sectionStartPlacement', 'referenceRow']) {
    assert.ok(answer.includes(`${reused}(reference`),
      `the shared answer asks the app's existing ${reused} of the reference element it was given`);
  }

  // Both surfaces that exist today route the family through it: the add toolbox through its anchored
  // arm, the summoned toolbox through the answer derived from the element it was opened on.
  for (const surface of ['anchoredEndAddPlacement', 'clickedAddPlacement']) {
    assert.ok(functionBody(source, surface).includes('sectionAddPlacement('),
      `${surface} goes through the shared answer instead of answering for itself`);
  }

  // And neither surface keeps an older route to one of the three: the section toolbox's own list of the
  // adds that start their section holds the content adds only, so `sub` is answered with the other two
  // verbs rather than by the path the content adds take.
  const startAdds = /var SECTION_TOOLBOX_START_ADDS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(startAdds, 'the section toolbox keeps a list of the adds that start its section');
  for (const action of ['add-section-top', 'add-section-sub', 'add-section-sib']) {
    assert.ok(!startAdds[1].includes(`'${action}'`),
      `${action} is answered by the one decision at this surface too, not by the content adds' route`);
  }

  // No surface keeps a private copy: the two answers only the family asks are written once and called
  // once each, and that one call sits inside the shared answer.
  for (const reused of ['anchoredTopLevelSectionPlacement', 'anchoredSiblingSectionPlacement']) {
    assert.equal((source.match(new RegExp(`${reused}\\(`, 'g')) || []).length, 2,
      `${reused} is defined once and called once in the whole app`);
    assert.ok(answer.includes(`${reused}(`),
      `and the single call to ${reused} is the shared answer's — no surface calls it itself`);
  }

  // The one place the top-level ancestor is read. A surface that grew a top-level answer of its own —
  // the way three verbs became three unrelated rules last time — would read it here, and behaviour would
  // not notice: only the source does.
  assert.equal((source.match(/topLevelAncestor\(/g) || []).length, 2,
    'the top-level ancestor of an element is read once in the whole app');
  assert.ok(functionBody(source, 'anchoredTopLevelSectionPlacement').includes('topLevelAncestor('),
    'and that single read is the top-level answer the shared decision calls');

  // The same question reaches the fallback: the add toolbox's document-level answer — the only surface
  // that can be asked with no reference element — is written once, not once per verb, and it is the verb
  // table that decides which of the three shapes it takes.
  assert.equal((source.match(/reference: toolbox/g) || []).length, 1,
    'the anchorless document-level answer is written once, not once per verb');
  const fallback = functionBody(source, 'endAddPlacement');
  assert.ok(fallback.includes('SECTION_ADD_VERBS[action]'),
    'and that fallback asks the same verb table as the surfaces, rather than naming the verbs again');
  for (const verb of ['top', 'sib', 'sub']) {
    assert.ok(fallback.includes(`'${verb}'`),
      `the fallback answers ${verb} from the verb it was given, at the document's own level`);
  }
  const placement = functionBody(source, 'placementForAdd');
  for (const route of ['endAddPlacement(', 'clickedAddPlacement(']) {
    assert.ok(placement.includes(route),
      `and the one placement question still reaches every surface by ${route}`);
  }

  // The same decision, seen from the two surfaces that exist today: press the verb over a section's
  // heading, or press the foot's tool with that same heading focused, and the document comes out the same
  // shape. Two documents, two routes, one table of expectations between them — which is what drift in one
  // surface alone looks like: a difference here, not a name somewhere else in the suite that stopped
  // matching. This belongs to the source read above rather than standing beside it because it is the same
  // claim: the source alone cannot see that the one answer is the answer the author gets, and the document
  // alone cannot tell one answer from two identical copies of it.
  for (const [action, expected] of Object.entries(ANSWERS)) {
    const viaToolbox = loadApp(mainWith(DOCUMENT));
    const viaBand = loadApp(mainWith(DOCUMENT));

    pressOverHeading(viaToolbox.window, viaToolbox.document, REFERENCE, action);
    titleOf(sectionByNumber(viaBand.document, REFERENCE)).focus();
    endAddAction(viaBand.document, action);

    assertAnswer(viaToolbox.document, expected,
      `the section toolbox's ${action}, summoned over ${REFERENCE}'s heading`);
    assertAnswer(viaBand.document, expected,
      `the add toolbox's ${action}, with ${REFERENCE}'s heading holding the focus anchor`);
    assert.deepEqual(answerShape(viaToolbox.document), answerShape(viaBand.document),
      `${action}: the two surfaces put the new section in the same slot`);
    assert.deepEqual(bodyShape(viaToolbox.document), bodyShape(viaBand.document),
      `and ${action} leaves the whole document — every body and every child in it — the same shape ` +
      'from either surface');
  }
});

// Which element the decision reads, in both directions: a summoned toolbox answers for the element the
// pointer was on and never for the caret it left behind, and the add toolbox answers for the remembered
// anchor and never for the element the pointer is on. Each half parks the other one in a section the verb
// must not read, and asserts that section keeps the body it had — the element the surface names is the
// only one that moved anything.
test('the reference element is the pointer element at a summoned toolbox and the focus anchor at the add toolbox', () => {
  for (const [action, answer] of Object.entries(ANSWERS)) {
    const { window, document } = loadApp(mainWith(DOCUMENT));
    parkCaretIn(document, '3'); // a top-level section the verb must not read
    const parked = sectionByNumber(document, '3'); // by element, not by number: the press renumbers
    const parkedBody = [...bodyOf(parked).children].map((child) => child.className);

    pressOverHeading(window, document, REFERENCE, action);

    assertAnswer(document, answer,
      `${action}, summoned over ${REFERENCE}'s heading while the caret sat in section 3`);
    assert.deepEqual([...bodyOf(parked).children].map((child) => child.className), parkedBody,
      `${action}: the section holding the parked caret gained nothing — at a summoned toolbox the` +
      ' pointer element is the reference, and the focus anchor belongs to the add toolbox');
  }

  for (const [action, answer] of Object.entries(ANCHORED)) {
    const { window, document } = loadApp(mainWith(DOCUMENT));
    parkCaretIn(document, '2.2');

    // The pointer's element is visible in the document: a hover marks the section under it as the
    // current one. With that mark on section 1 and the anchor in a row of 2.2, the foot's three verbs
    // answer for 2.2.
    dispatchMouse(window, 'mouseover', commentIn(document, '1'));
    const hovered = document.querySelector('#evidence .ev-section[data-rail="current"]');
    assert.ok(hovered, 'the pointer sits over a section, and the document says which one');
    assert.equal(hovered, sectionByNumber(document, '1'),
      'the hovered section is section 1 — two top-level sections away from the anchor');
    const hoveredBody = [...bodyOf(hovered).children].map((child) => child.className);

    endAddAction(document, action);

    assertAnswer(document, answer,
      `the foot's ${action}, with the pointer over section 1 and the anchor in a row of 2.2`);
    assert.deepEqual([...bodyOf(hovered).children].map((child) => child.className), hoveredBody,
      `${action}: the section under the pointer gained nothing — at the add toolbox the remembered focus` +
      ' anchor is the reference, and the pointer belongs to the summoned toolbox');
  }
});

// -----------------------------------------------------------------------
// .scratch/section-add-family/10 (spec D8): the placement story has no fourth chapter.
// -----------------------------------------------------------------------

// The three verbs of the family, spelled out once so a check can hold a whole list against them, with
// the label a reader of the toolbox sees beside each id.
const FAMILY_ACTIONS = ['add-section-top', 'add-section-sub', 'add-section-sib'];
const FAMILY_VERB = {
  'add-section-top': 'top', 'add-section-sub': 'sub', 'add-section-sib': 'sib',
};
const FAMILY_LABEL = {
  'add-section-top': '+ section: top',
  'add-section-sub': '+ section: sub',
  'add-section-sib': '+ section: sib',
};

/** The markers of the toolboxes the app builds: the foot band, the summoned toolbox, the chrome mounted
 *  on a piece of content, and a screenshot strip's own row chrome. There is no fourth kind. */
const TOOLBOX_MARKERS = ['[data-add-toolbox]', '[data-section-palette]', '.ev-controls', '.ev-row-controls'];

/** One row of each kind an authored document carries with its toolbox already mounted at boot. A URL row
 *  is missing on purpose: the app builds that row's chrome itself, so an authored one has none. */
const CODE_ROW = '<div class="ev-code"><span class="ev-text ev-code-text">Code in 1.1</span></div>';
const PROPERTY_ROW = '<div class="ev-property"><span class="ev-text ev-prop-key">Key in 1.1</span>'
  + '<span class="ev-sep">:</span><span class="ev-text ev-prop-value">value</span></div>';
const FILE_ROW = '<div class="ev-file"><a href="assets/notes.pdf" target="_blank" rel="noopener">'
  + 'notes.pdf</a></div>';

// 1 ("Alpha", holding 1.1 with one row of each kind and a trailing comment), 2 ("Beta") and 3 ("Gamma").
// Two top-level sections beyond the reference and one nested section above it, a row for mounted chrome
// to sit on and a row behind it — so "after the top-level section", "first child of the section", "right
// after the row" and "beside the section at its own level" are four slots this document tells apart, and
// none of them is "immediately beside the button that was pressed".
const RICH = authored('Alpha', row('In 1')
  + authored('Alpha one', row('Deep comment') + CODE_ROW + PROPERTY_ROW + FILE_ROW + row('Trailing')))
  + authored('Beta', row('In 2'))
  + authored('Gamma', row('In 3'));

/** Every line of the app's script that is not a comment line, so a read can count occurrences of a name
 *  without counting the prose that explains it. */
function codeOnly(source) {
  return source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
}

/** The comment row of 1.1 — the element three of the five routes below are invoked from. */
const deepRowIn = (document) => {
  const row = sectionByNumber(document, '1.1').querySelector(':scope > .ev-body > .ev-comment');
  assert.ok(row, '1.1 holds a comment row of its own');
  return row;
};

/** The row an element belongs to: a row is its own, and a field inside one belongs to it. */
const rowOf = (element) => element.closest('.ev-comment, .ev-code, .ev-property, .ev-file, .ev-url');

/**
 * Where spec D2's rule says a verb goes, written out here from the rule rather than read back out of the
 * app: the element to insert into, the element to sit immediately after (null meaning "first child") and
 * the element to sit immediately before (null meaning "last child"). Computed by element identity before
 * the press, so a route that answered anywhere else — including immediately after the tool that was
 * pressed — fails the check that accuses it. The anchorless foot toolbox (D3) is the one route with no
 * reference element at all: `top` and `sib` coincide after the last top-level section, where the add
 * toolbox itself sits, and `sub` appends to that section's body.
 */
function expectedSlot(verb, reference, lastTopLevel) {
  const root = lastTopLevel.parentElement;
  if (!reference) {
    if (verb === 'sub') {
      const body = bodyOf(lastTopLevel);
      return { parent: body, after: body.lastElementChild, before: null };
    }
    return { parent: root, after: lastTopLevel, before: lastTopLevel.nextElementSibling, atFoot: true };
  }
  if (verb === 'top') {
    let section = reference.matches('.ev-section') ? reference : reference.closest('.ev-section');
    while (section.parentElement !== root) section = section.parentElement.closest('.ev-section');
    return { parent: root, after: section, before: section.nextElementSibling };
  }
  if (verb === 'sib') {
    const owning = reference.matches('.ev-section') ? reference : reference.closest('.ev-section');
    return { parent: owning.parentElement, after: owning, before: owning.nextElementSibling };
  }
  if (reference.matches('.ev-section')) {
    const body = bodyOf(reference);
    return { parent: body, after: null, before: body.firstElementChild };
  }
  const row = rowOf(reference);
  return { parent: row.parentElement, after: row, before: row.nextElementSibling };
}

/** The number a section's own slot says it carries: its parent section's number, or nothing at the top
 *  level, plus its place among the sections that share its parent. */
function numberForSlot(section) {
  const parent = section.parentElement;
  const nested = parent.closest('.ev-section');
  const index = [...parent.querySelectorAll(':scope > .ev-section')].indexOf(section) + 1;
  return nested ? `${numberForSlot(nested)}.${index}` : String(index);
}

// The five routes by which an add tool can reach the placement question, and nothing else: the foot
// toolbox with an anchor and without one, the toolbox summoned on a section heading, the toolbox
// summoned on a row, and the toolbox mounted on that row as inline chrome. Each names the element it
// reads — the section a heading is the head of, or the row, exactly as the spec's Vocabulary defines the
// reference element — and every one of them is answered by that one rule.
const ROUTES = [
  {
    name: 'the add toolbox at the foot, with the caret in the comment row of 1.1',
    reference: (document) => deepRowIn(document).querySelector('.ev-comment-text'),
    focus: (document) => deepRowIn(document).querySelector('.ev-comment-text'),
    press: ({ document }, action) => endAddAction(document, action),
  },
  {
    name: 'the add toolbox at the foot with nothing focused',
    reference: () => null,
    press: ({ document }, action) => endAddAction(document, action),
  },
  {
    name: 'the toolbox summoned on the heading of 1.1',
    reference: (document) => sectionByNumber(document, '1.1'),
    press: ({ window, document }, action) => toolboxTool(
      window, titleOf(sectionByNumber(document, '1.1')), action, 'section heading',
    ).click(),
  },
  {
    name: 'the toolbox summoned on the comment row of 1.1',
    reference: (document) => deepRowIn(document).querySelector('.ev-comment-text'),
    press: ({ window, document }, action) => toolboxTool(
      window, deepRowIn(document).querySelector('.ev-comment-text'), action, 'comment row',
    ).click(),
  },
  {
    name: 'the toolbox mounted on the comment row of 1.1 as inline chrome',
    reference: (document) => deepRowIn(document),
    press: ({ document }, action) => {
      const tool = deepRowIn(document)
        .querySelector(`:scope > .ev-controls > button[data-action="${action}"]`);
      assert.ok(tool, `the row's own chrome carries a ${action} tool`);
      tool.click();
    },
  },
];

// The whole placement story, the two ways it can be seen. From the code: the placement question asks
// which toolbox a tool sits in and nothing else — two routes, no verb named in it, no leftover route for
// a tool that sits by itself — the family's ids enter a toolbox through exactly three action lists, a
// section's own chrome stamps no buttons, and the fourth route this feature deleted leaves no trace in
// the application's ids or prose. From the live document: after boot and one real summon, every add tool
// under #evidence sits inside a toolbox, and no section carries a toolbox of its own. Both halves matter:
// the source read is what shows nothing else can answer, the document read is what shows the app never
// builds a tool outside a toolbox for that nothing else to answer.
test('the placement question has two routes, and no add tool the app builds sits outside a toolbox', () => {
  const source = appSource();
  const placement = functionBody(source, 'placementForAdd');

  // Two routes and nothing between them: the foot toolbox's answer, and the answer every other toolbox
  // derives from the element it was opened on or mounted on.
  for (const route of ['endAddPlacement(', 'clickedAddPlacement(']) {
    assert.ok(placement.includes(route),
      `the one placement question still reaches its surfaces by ${route}`);
  }
  assert.equal((placement.match(/return/g) || []).length, 2,
    'and it dispatches exactly twice — there is no third branch on the way to an answer');

  // It tests only which toolbox the tool sits in. It names no verb of the family and singles out no kind
  // of chrome: naming one verb and excluding one kind of chrome is exactly what the deleted branch did,
  // and a check has to notice if a route like it ever comes back.
  for (const singledOut of [...FAMILY_ACTIONS, '.ev-controls', 'data-section-palette', 'closest(']) {
    assert.ok(!placement.includes(singledOut),
      `the placement question never picks out ${singledOut} — a verb, or a kind of chrome, answering for `
      + 'itself is the fourth path this feature removed');
  }

  // The family is drawn by exactly three lists: the section toolbox's, the foot band's, and every row
  // kind's. Six uses of the table in code — the table itself, the id list and the verb map derived from
  // it, and those three lists — so a fourth surface cannot quietly grow the family.
  const code = codeOnly(source);
  assert.equal((code.match(/SECTION_ADD_FAMILY/g) || []).length, 6,
    'the family table is read into exactly three toolbox lists and derived twice');
  for (const [shape, where] of [
    [/var END_ADD_ACTIONS = SECTION_ADD_FAMILY\.concat\(\[/, 'the add toolbox at the foot'],
    [/var SECTION_ACTIONS = SECTION_ADD_FAMILY\.concat\(\[/, 'the toolbox summoned on a section heading'],
    [/SECTION_ADD_FAMILY\.concat\(ROW_CONTENT_ADDS, existingActions\)/, "every content row's toolbox"],
  ]) {
    assert.ok(shape.test(code), `and one of those three lists is ${where}'s own`);
  }

  // A section's own chrome carries a number, a drag handle and a title, and no tool of any kind: the
  // control the deleted branch existed for is built by nothing here.
  const sectionChrome = functionBody(source, 'ensureSectionChrome');
  for (const stamp of ['chromeButton(', 'chromeControls(', 'appendPaletteActions(']) {
    assert.ok(!sectionChrome.includes(stamp),
      `a section stamps no button of its own — ${stamp} is absent from ensureSectionChrome`);
  }

  // And the deleted path leaves nothing behind for a later reader to trust: no id, no label, no comment
  // still describing a per-section control as something the application can have.
  for (const residue of ['per-section', '+ section after', 'add-section-after', 'add-subsection']) {
    assert.ok(!source.includes(residue),
      `the application holds no reference to "${residue}" — the vocabulary and the code path went together`);
  }

  // The document, after boot and one real summon: every add tool under #evidence sits inside a toolbox,
  // the family's tools are present at the foot, in the summoned toolbox and mounted on each of the eight
  // content rows, and no section carries a toolbox — or a loose tool — of its own.
  const { window, document } = loadApp(mainWith(RICH));
  toolboxOver(window, titleOf(sectionByNumber(document, '1.1')), 'section heading');
  const family = [...document.querySelectorAll(FAMILY_ACTIONS
    .map((action) => `#evidence [data-action="${action}"]`).join(', '))];
  assert.equal(family.length, 3 + 3 + 8 * 3,
    'three tools in the foot band, three in the summoned toolbox and three mounted on each of the eight '
    + 'content rows of this document — the three surfaces that draw the family, and nobody else');
  for (const button of document.querySelectorAll('#evidence button[data-action^="add-"]')) {
    assert.ok(TOOLBOX_MARKERS.some((marker) => button.closest(marker)),
      `${button.dataset.action} sits inside a toolbox the app built it into — and that is every add tool `
      + 'on the page, not only the family. (The copy shortcut a text value shows on hover is a shortcut, '
      + 'not an add tool, and is not claimed here.)');
  }
  for (const section of document.querySelectorAll('.ev-section')) {
    assert.equal(section.querySelector(':scope > .ev-controls'), null,
      'no section carries a toolbox of its own');
    assert.equal(section.querySelector(':scope > .ev-title button, :scope > .ev-body > button'), null,
      'and no tool sits loose at its head or among its body children');
  }
});

// The same claim, pressed. Five routes, three verbs each: every route answers the rule of the verb it was
// given, of the element that route reads, and none of them lands the new section beside the tool that was
// pressed. This is the check that says removing the fourth path broke nothing — the routes that were live
// are still live, and the one that was deleted was never reachable by a tool this application builds.
test('every route the app can still reach answers its verb of the element it reads, and none of them '
  + 'lands beside the tool that was pressed', () => {
  for (const route of ROUTES) {
    for (const action of FAMILY_ACTIONS) {
      const { window, document } = loadApp(mainWith(RICH));
      const reference = route.reference(document);
      if (route.focus) {
        const field = route.focus(document);
        field.focus();
        assert.equal(document.activeElement, field,
          `${route.name}: the caret really is in the element this route reads`);
      } else {
        assert.ok(!document.activeElement.closest?.('.ev-section'),
          `${route.name}: and here nothing of the document holds the caret at all`);
      }
      const lastTopLevel = [...document.querySelectorAll('#evidence > .ev-section')].pop();
      const expected = expectedSlot(FAMILY_VERB[action], reference, lastTopLevel);
      // Every body the verb must leave alone, by element, before anything moves.
      const children = (section) => [...bodyOf(section).children].map((child) => child.className);
      const elsewhere = [...document.querySelectorAll('.ev-section')].map((s) => [s, children(s)]);

      route.press({ window, document }, action);

      const made = madeSection(document);
      assert.equal(made.parentElement, expected.parent,
        `${route.name}: ${FAMILY_LABEL[action]} put its section in the parent the rule names`);
      assert.equal(made.previousElementSibling, expected.after,
        `${route.name}: ${FAMILY_LABEL[action]} put it immediately after the element the rule names `
        + '(a null after means the first child of that parent)');
      if (expected.atFoot) {
        // The element this slot sits before is the add toolbox, which the app re-draws at the foot after
        // every add — so its identity cannot be compared, only its place.
        assert.ok(made.nextElementSibling?.matches('[data-add-toolbox]'),
          `${route.name}: and the add toolbox is still the last thing in the document, after the new `
          + 'top-level section');
      } else {
        assert.equal(made.nextElementSibling, expected.before,
          `${route.name}: and immediately before the element that was there before (a null before means `
          + 'the end of that parent)');
      }
      assert.ok(!made.closest('.ev-controls') && !made.closest('[data-add-toolbox]'),
        `${route.name}: and the new section is nowhere inside a toolbox — no tool answers immediately `
        + 'after itself');
      assert.equal(made.querySelector(':scope > .ev-title > .ev-num').textContent, numberForSlot(made),
        `${route.name}: ${FAMILY_LABEL[action]} was renumbered for the slot it landed in`);
      for (const [section, before] of elsewhere) {
        // The one body the verb was meant to grow, and the new section itself, are checked by the slot
        // assertions above; every other body of the document has to be untouched.
        if (section === made || bodyOf(section) === expected.parent) continue;
        assert.deepEqual(children(section), before,
          `${route.name}: ${FAMILY_LABEL[action]} changed no other body of the document`);
      }
    }
  }
});
