import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadApp, appSource, downloadText, screenStyles, sectionAction } from './helpers.js';

// Current-section highlight (spec: .scratch/toc-current-section/spec.md), ticket 02:
// scrolling marks exactly one TOC entry — the section the reader is inside,
// meaning the deepest section TITLE at or above the reference line. The rule
// is derived from the resulting scroll position, never from the input that
// caused it, and the mark hangs off aria-current="true" on the entry.
// Seams (pre-agreed in the spec's Testing Decisions):
//   1. the position rule as pure arithmetic — window.__evidence.currentSection(
//      sections, titleTops, referenceLine) → section | null. It takes
//      positions, not layout, because jsdom has no layout engine.
//   2. the live DOM through the app harness (+ the per-element rect stubs the
//      sibling suites use, the 0055 pattern) for the wiring: what a scroll
//      marks, and what the panel does when it is not rendered at all.
//   3. the stylesheet rule text — jsdom cannot evaluate rendered layout.
//   4. the saved bytes.
//   5. real Chromium (test/toc-current-section.chromium.js) — real scrolling,
//      real layout, the reference line against the sticky toolbar.

const TEMPLATE_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>';

/** The app source with the evidence root replaced by `inner`. */
function appWith(inner) {
  const source = appSource();
  assert.ok(source.includes(TEMPLATE_MAIN), 'the template main is the expected seam');
  return source.replace(TEMPLATE_MAIN, `<main id="evidence">${inner}</main>`);
}

const SECTION = (title) =>
  `<section class="ev-section">
    <h2 class="ev-title"><span class="ev-text ev-title-text">${title}</span></h2>
    <div class="ev-body"></div>
  </section>`;

const withBody = (section, bodyInner) =>
  section.replace('<div class="ev-body"></div>', `<div class="ev-body">${bodyInner}</div>`);

// 1 (A) / 1.1 (A1) / 1.1.1 (A11) / 2 (B) / 3 (C) — nesting, and a tail of
// top-level sections long enough that the mark has somewhere to travel.
function deepMain() {
  const a = withBody(SECTION('A'), withBody(SECTION('A1'), SECTION('A11')));
  return appWith(a + SECTION('B') + SECTION('C'));
}

const sectionsOf = (document) => [...document.querySelectorAll('#evidence .ev-section')];
const tocEntries = (document) => [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
const entryTexts = (document) => tocEntries(document).map((e) => e.textContent);
const markedEntries = (document) =>
  tocEntries(document).filter((e) => e.hasAttribute('aria-current'));
const markedTexts = (document) => markedEntries(document).map((e) => e.textContent.trim());
const titleText = (document) => document.querySelector('#evidence .ev-title > .ev-title-text');

/** One second-level section with a paragraph body, for wiring tests. */
const BODY =
  '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">B1</span></h2>' +
  '<div class="ev-body"><p>body</p></div></section>';

/**
 * jsdom has no layout: every element reports a zero box, exactly what a
 * browser reports for a panel that is not rendered. Give the tree boxes so
 * the wiring runs, and stamp each section's TITLE top (and, where a test
 * needs it, its SECTION BOX top).
 */
function renderTree(document) {
  const tree = document.getElementById('toc-tree');
  tree.getClientRects = () => [{ top: 0, bottom: 800, toJSON: () => ({}) }];
  return tree;
}

/** Stamp title tops (index-aligned with the live section list). */
function stubTitleTops(document, tops) {
  sectionsOf(document).forEach((section, i) => {
    const title = section.querySelector(':scope > h2.ev-title');
    title.getBoundingClientRect = () => ({ top: tops[i], toJSON: () => ({}) });
  });
}

/** Stamp section-box tops too, so a test can tell titles from boxes apart. */
function stubSectionTops(document, tops) {
  sectionsOf(document).forEach((section, i) => {
    section.getBoundingClientRect = () => ({ top: tops[i], toJSON: () => ({}) });
  });
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 40));

/** A scroll, as the reader caused it: the window scroll event the app listens to. */
async function scroll(document, window) {
  window.dispatchEvent(new window.Event('scroll'));
  await frame();
}

// ---------------------------------------------------------------------
// 1. The rule, as pure arithmetic (the new seam)
// ---------------------------------------------------------------------

/** The app's resolver, over named marker sections it is handed. */
function resolver() {
  const { window, document } = loadApp(deepMain());
  const fn = window.__evidence.currentSection;
  assert.equal(typeof fn, 'function', 'the position rule is exposed on the evidence test namespace');
  const named = (names) =>
    names.map((name) => {
      const section = document.createElement('section');
      section.className = 'ev-section';
      section.dataset.name = name;
      return section;
    });
  return {
    /** resolve({ 'A': top, ... }, referenceLine) → name | null */
    at(positions, referenceLine) {
      const sections = named(Object.keys(positions));
      const tops = Object.values(positions);
      const current = fn(sections, tops, referenceLine);
      return current ? current.dataset.name : null;
    },
    /** resolve([{ top, title, body }, ...], referenceLine) → index | null.
     *  Sections built from the app's own markup — empty title spans and empty
     *  bodies included — with the answer identified by WHICH section element
     *  comes back. A name stamped on a marker section is not evidence about an
     *  unnamed section, because the resolver never reads title text. */
    atReal(specs, referenceLine) {
      const sections = specs.map((spec) => {
        const holder = document.createElement('div');
        holder.innerHTML = withBody(SECTION(spec.title ?? ''), spec.body ?? '');
        return holder.firstElementChild;
      });
      const current = fn(sections, specs.map((spec) => spec.top), referenceLine);
      return current ? sections.indexOf(current) : null;
    },
  };
}

test('rule: the deepest title at or above the reference line is current', () => {
  const { at } = resolver();
  // 1 A, then 1.1 A1, then 1.1.1 A11 (document order = depth-first, so each
  // title sits below the one above it): the reader has passed all three, so
  // the deepest is current — no ancestor.
  assert.equal(at({ A: 10, A1: 60, A11: 90 }, 100), 'A11', 'the deepest passed title wins');
  assert.equal(at({ A: 10, A1: 60, A11: 300 }, 100), 'A1', 'A11 is still below the line');
  assert.equal(at({ A: 10, A1: 400, A11: 500 }, 100), 'A', 'only the top-level title has been passed');
});

// Ticket 04: the hand-over between a parent and its child is a boundary of the
// same table — the child takes the mark at its OWN title, one pixel either
// side of the line decides which of the two entries carries it, and with three
// levels of nesting the hand-over happens one title at a time, deepest last.
// (The two entries' boxes are not in this table on purpose: the resolver sees
// positions only, and `measure:` below pins that the positions come from titles.)
test('rule: nesting — a child title takes the mark from its parent exactly at the line', () => {
  const { at } = resolver();
  const LINE = 56;
  assert.equal(at({ A: -120, A1: LINE + 2 }, LINE), 'A', 'the parent keeps the mark while the child title is still below the line');
  assert.equal(at({ A: -120, A1: LINE + 1 }, LINE), 'A1', 'the child takes it on the line, epsilon included');
  assert.equal(at({ A: -120, A1: LINE }, LINE), 'A1', 'and exactly on the line');
  assert.equal(at({ A: -120, A1: -20 }, LINE), 'A1', 'and keeps it as its own title scrolls further up');
  // Three deep: the mark walks down one title at a time, and the deepest passed
  // title holds it — never the ancestor above.
  assert.equal(at({ A: -400, A1: -300, A11: LINE + 2 }, LINE), 'A1', 'A11 has not arrived');
  assert.equal(at({ A: -400, A1: -300, A11: LINE }, LINE), 'A11', 'A11 arrives at the line');
  assert.equal(at({ A: -400, A1: -300, A11: -5 }, LINE), 'A11', 'and it is A11 all the way to the next hand-over');
});

test('rule: the boundary — a heading exactly on the line resolves to itself', () => {
  const { at } = resolver();
  const LINE = 56;
  assert.equal(at({ A: 10, B: LINE }, LINE), 'B', 'exactly on the line: at or above');
  assert.equal(at({ A: 10, B: LINE + 1 }, LINE), 'B', 'the one-pixel epsilon covers a heading sitting on the line');
  assert.equal(at({ A: 10, B: LINE + 2 }, LINE), 'A', 'one pixel further down and it is not the line yet');
  assert.equal(at({ A: 10, B: LINE - 1 }, LINE), 'B', 'a pixel above the line');
});

// Ticket 03: an entry click smooth-scrolls the section to the landing offset,
// and in a real layout the heading stops a fraction of a pixel SHORT of that
// offset (the measurement is written once, on CURRENT_SECTION_EPSILON_PX in the
// app). The epsilon is what stops that sliver from leaving the mark on the
// section above — block C1 of the Chromium harness shows it with real layout.
test('rule: a subpixel landing error keeps the heading on the line resolving to itself', () => {
  const { at } = resolver();
  const LINE = 56;
  assert.equal(at({ A: 10, B: LINE + 0.4 }, LINE), 'B', '0.4px below the line is the line, rounded');
  assert.equal(at({ A: 10, B: LINE + 0.9 }, LINE), 'B', 'and so is 0.9px below it');
  // The control: a heading above the line resolves to itself with or without the
  // epsilon. It is here so the three assertions above are seen as the boundary,
  // not the whole rule.
  assert.equal(at({ A: 10, B: LINE - 0.6 }, LINE), 'B', 'a heading a hair above the line — no epsilon needed');
  assert.equal(at({ A: 10, B: LINE + 1.5 }, LINE), 'A', 'one and a half pixels down is genuinely below — the section above keeps it');
});

test('rule: above the first section title there is no current section', () => {
  const { at } = resolver();
  assert.equal(at({ A: 200, B: 300 }, 56), null, 'the line sits above every title — nothing is current');
  assert.equal(at({ A: 58 }, 56), null, 'two pixels below the line is not yet passed');
});

test('rule: below the last heading — the final section stays current', () => {
  const { at } = resolver();
  // a short final section: the reader is at the document bottom, its title
  // long scrolled away above the line
  assert.equal(at({ A: 10, B: 50 }, 4000), 'B', 'the tail of the document is not a blind spot');
  assert.equal(at({ A: 10, B: 50, B1: 60 }, 4000), 'B1', 'and its deepest title at that');
});

test('rule: two titles at the same position — the last in document order wins', () => {
  const { at } = resolver();
  assert.equal(at({ A: 100, A1: 100 }, 100), 'A1', 'ties resolve to the deeper/later section');
  assert.equal(at({ A1: 100, A: 100 }, 100), 'A', '…and the tie-break is document order, not depth');
  // the rule compares positions; document order only breaks a tie
  assert.equal(at({ A: 60, A1: 40 }, 100), 'A', 'the greatest position wins, wherever it sits in the list');
});

test('rule: an empty or unnamed section is a section like any other', () => {
  const { at, atReal } = resolver();
  // the resolver never looks at the title text — an unnamed section, and a
  // section with no evidence rows, are position entries like every other
  assert.equal(at({ '': 10, Untitled: 50 }, 100), 'Untitled');
  // Ticket 04: that row alone cannot show it — a dataset name is not title text,
  // so the row passes for any rule that picks the greatest position. Hand the
  // resolver the app's own markup: an EMPTY title span, an empty .ev-body, and a
  // body with prose but no evidence rows, and identify the answer by element.
  assert.equal(
    atReal([{ top: 10, title: '' }, { top: 50, title: '', body: '<p>prose, no rows</p>' }], 100),
    1,
    'the unnamed, row-less section wins on its own position',
  );
  assert.equal(
    atReal([{ top: 10, title: '' }, { top: 300, title: '', body: '<p>prose, no rows</p>' }], 100),
    0,
    'and the blank-titled section is current when it is the only one passed',
  );
  assert.equal(atReal([{ top: 500, title: '' }], 100), null, 'still nothing above the first title, blank or not');
});

test('rule: a section with no box is not current', () => {
  const { at } = resolver();
  assert.equal(at({ A: 10, B: NaN }, 100), 'A', 'a position that is not a number is skipped');
  assert.equal(at({ A: NaN, B: NaN }, 100), null, 'and if nothing has a position, nothing is current');
});

// ---------------------------------------------------------------------
// 2. The mark: one entry, the deepest section that has been passed
// ---------------------------------------------------------------------

test('mark: a scroll marks exactly one entry — the deepest section whose title has passed the reference line', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  // The reader is inside 1.1.1: its three ancestors' titles have scrolled up
  // past the reference line, 2 B and 3 C have not arrived yet.
  stubTitleTops(document, [-300, -200, -50, 120, 400]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'one entry, the deepest passed — no ancestor trail');
  assert.equal(markedEntries(document)[0].getAttribute('aria-current'), 'true', 'announced as current (a position marker, not a page)');

  // The reader scrolls on into 2 B.
  stubTitleTops(document, [-900, -800, -650, -20, 60]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['2 B'], 'the mark follows the content');
});

test('mark: above the first section title nothing is marked — no ancestor of anything', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  // The document title and empty space are showing: every section title is
  // still below the reference line.
  stubTitleTops(document, [400, 500, 600, 900, 1200]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), [], 'nothing is marked, deliberately');

  // …and it stays cleared when the reader scrolls on and back up again
  stubTitleTops(document, [-300, -200, -50, 120, 400]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'a section is marked once one has been passed');
  stubTitleTops(document, [400, 500, 600, 900, 1200]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), [], 'scrolling back above the first title clears the mark');
});

test('mark: the mark reads the position, not the input — a TOC click is just a scroll', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  const calls = [];
  window.HTMLElement.prototype.scrollIntoView = function () { calls.push(this); };
  // The content says the reader is inside 3 C.
  stubTitleTops(document, [-900, -800, -650, -400, -100]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['3 C'], 'the mark follows the content');

  // Clicking an entry is not a second source of truth: the click resolves a
  // scroll (stubbed here — jsdom never moves), and the mark is recomputed
  // from the resulting position, not pinned to the entry that was clicked.
  tocEntries(document)[0].click();
  assert.equal(calls.length, 1, 'the click asked for a scroll');
  assert.deepEqual(markedTexts(document), ['3 C'], 'the click marks nothing itself');
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['3 C'], 'the mark is where the content is, not where the click was');

  // A scroll with no input at all — programmatic, keyboard, drag-driven,
  // whatever — moves the mark exactly the same way.
  stubTitleTops(document, [-900, -800, -50, 400, 900]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'the position alone decides');
});

test('mark: a click is not sticky — the next scroll takes the mark off the entry that was clicked', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  const calls = [];
  window.HTMLElement.prototype.scrollIntoView = function () { calls.push(this); };
  // The reader clicks into 1.1.1 A11; the content lands inside it, so its entry
  // is current — by position, because its heading crossed the line.
  stubTitleTops(document, [-900, -800, -20, 400, 900]);
  await scroll(document, window);
  tocEntries(document)[2].click(); // 1.1.1 A11
  assert.equal(calls.length, 1, 'the click asked for one scroll and marked nothing itself');
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'and the clicked entry is the marked one');
  // A couple of lines back: the clicked heading drops below the line again, and
  // the mark leaves it. Nothing remembers the click, so nothing holds the mark.
  stubTitleTops(document, [-900, -800, 120, 400, 900]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1 A1'], 'the mark moved with the content, off the entry that was clicked');
  // And forward again, with no further click.
  stubTitleTops(document, [-900, -800, -20, 400, 900]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'the same scroll that marked it before marks it again');
});

test('join: entry index is section index, for the click and for the mark alike', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  const calls = [];
  window.HTMLElement.prototype.scrollIntoView = function () { calls.push(this); };
  // Only 1 A has been passed: its title is above the line, every other one
  // below it.
  stubTitleTops(document, [-10, 300, 400, 500, 600]);

  tocEntries(document)[2].click();
  const sections = sectionsOf(document);
  assert.equal(calls.length, 1, 'the click resolves one section');
  assert.equal(calls[0], sections[2], 'the click takes entry index → live section index');

  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1 A'], 'the mark takes the same index');
  assert.ok(
    sections.every((s) => !s.hasAttribute('id')),
    'no section carries an identifier of its own — the join stays positional',
  );

  // Restructure the document: A (with its children) moves to the end. The
  // entry for the same section is now a different index and carries a
  // different number — and the mark lands on it, because both consumers
  // re-derive the index from the live list.
  const root = document.getElementById('evidence');
  assert.ok(window.__evidence.moveElement(sections[0], root, null), 'the move lands');
  renderTree(document);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['3 A'], 'the marked entry is the one the reader is inside, at its new index');
  assert.deepEqual(entryTexts(document), ['1 B', '2 C', '3 A', '3.1 A1', '3.1.1 A11'], 'the tree is the new order');
});

test('measure: positions come from section titles, not section boxes', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  // A box that starts above the line while its title does not — exactly the
  // depth divergence the rule refuses to follow: measuring the box would
  // light the deeper section early.
  stubSectionTops(document, [500, 20, 400, 500, 600]);
  stubTitleTops(document, [500, 300, 400, 500, 600]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), [], 'the title of 1.1 is below the line, so it is not current — even though its box is above');

  stubTitleTops(document, [500, 40, 400, 500, 600]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1 A1'], 'and the same entry becomes current when its title passes');
});

// Ticket 04: the parent → child hand-over, at the seam where the positions are
// actually chosen. A nested section's BOX top sits above the reference line
// while its own TITLE is still below it — the margin collapse real nesting
// produces — so the box is not the hand-over point: the title is. The two
// boxes here are deliberately on opposite sides of the line for both scrolls.
test('mark: a nested entry takes the mark from its parent at its own title, not its box', async () => {
  const { document, window } = loadApp(deepMain());
  renderTree(document);
  // The reader has passed 1 A (title -400). 1.1 A1's box starts at -300, above
  // the 56px line, but its title sits at 120 — below it. A box-based rule would
  // already be marking 1.1 A1 here.
  stubSectionTops(document, [-400, -300, -250, 400, 700]);
  stubTitleTops(document, [-400, 120, 200, 400, 700]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1 A'], 'the parent holds the mark while the child title is below the line, whatever its box does');

  // The hand-over: 1.1 A1's title reaches the line (+1px, the epsilon).
  stubTitleTops(document, [-400, 57, 200, 400, 700]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1 A1'], 'the child takes the mark at the moment its own title is at the line');

  // And down through the next level, the same hand-over one title later.
  stubTitleTops(document, [-400, -60, 57, 400, 700]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1.1.1 A11'], 'and the deepest passed title carries it, not the parent it just took it from');
});

// Ticket 04: the sparse and the unnamed. Neither is special to the mark: an
// entry labelled "Untitled" and a section whose body holds no evidence rows at
// all are entries in the tree, and they take the mark like any other.
test('mark: an Untitled section and a section with no evidence rows are markable like any other', async () => {
  const { document, window } = loadApp(appWith(SECTION('A') + SECTION('') + withBody(SECTION('C'), '<p>line</p>')));
  renderTree(document);
  assert.deepEqual(entryTexts(document), ['1 A', '2 Untitled', '3 C'], 'the unnamed section is in the tree under its muted label');

  // The unnamed section is current: its title is the last one above the line.
  stubTitleTops(document, [-120, -40, 400]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['2 Untitled'], 'an empty title is markable');
  assert.ok(markedEntries(document)[0].querySelector('.toc-untitled'), 'and it is the muted Untitled entry that carries the mark');

  // The section with an empty .ev-body — no comment, property, code, screenshot
  // or file row — is current one scroll earlier in the document.
  stubTitleTops(document, [-10, 300, 500]);
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['1 A'], 'a section with no evidence rows is markable');
  assert.equal(sectionsOf(document)[0].querySelectorAll('.ev-body > *').length, 0, 'and it really has no rows');
});

// ---------------------------------------------------------------------
// 3. Presentation: the mark is painted from the attribute
// ---------------------------------------------------------------------

/** Parse the embedded <style> block into [{ selectors, declarations }]. */
function styleRules() {
  const css = screenStyles();
  const rules = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
      declarations: m[2].split(';').map((d) => d.trim()).filter(Boolean),
    });
  }
  return rules;
}

function ruleFor(rules, selector) {
  const rule = rules.find((r) => r.selectors.includes(selector));
  assert.ok(rule, `a ${selector} rule exists`);
  return rule;
}

const MARK = '#toc-tree button[aria-current="true"]';
const MARK_HOVER = '#toc-tree button[aria-current="true"]:hover';
const HOVER_WASH = 'rgba(128, 128, 128, 0.14)';
const MARK_SURFACE = '--ev-toc-current-surface';
const MARK_EDGE = '--ev-toc-current-edge';

/** The gray channel and alpha of a `rgba(g, g, g, a)` wash, or null. */
function grayWash(declaration) {
  const match = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\s*\)$/.exec(declaration ?? '');
  if (!match) return null;
  const level = Number(match[1]);
  return Number(match[2]) === level && Number(match[3]) === level
    ? { level, alpha: Number(match[4]) }
    : null;
}

/** The alpha of a `rgba(128, 128, 128, α)` neutral gray wash, or null. */
function grayAlpha(declaration) {
  const wash = grayWash(declaration);
  return wash ? wash.alpha : null;
}

/** The value a token is declared with in `selector`'s rule, or null. */
function tokenValue(rules, selector, token) {
  const declaration = ruleFor(rules, selector).declarations.find((d) => d.startsWith(`${token}:`));
  return declaration ? declaration.slice(token.length + 1).trim() : null;
}

/** The neutral-gray wash a token is declared as in `selector`'s rule, or null. */
function tokenWash(rules, selector, token) {
  const value = tokenValue(rules, selector, token);
  if (value === null) return null;
  assert.ok(!value.includes('var('), `${token} resolves to a plain value in ${selector}`);
  return grayWash(value);
}

test('CSS: the mark hangs off aria-current="true" — heavier weight, neutral inset left edge', () => {
  const rule = ruleFor(styleRules(), MARK);
  assert.ok(rule.declarations.includes('font-weight: 600'), 'heavier than a quiet entry');
  assert.ok(
    rule.declarations.includes(`box-shadow: inset 2px 0 0 var(${MARK_EDGE})`),
    'a neutral inset edge on the inside, its own token (legible in both appearances)',
  );
  // the aria-current value is a position marker, not a page: the Help panel's
  // [aria-current="page"] selector must not match a TOC entry
  assert.ok(
    !styleRules().some((r) => r.selectors.includes('#toc-tree button[aria-current="page"]')),
    'the Help panel value is not reused',
  );
});

// The weight and the inset edge alone read too faint at a glance, so the mark
// carries a medium-bright gray band as part of the highlight. Three things hold
// it apart from the panel's other states: the band is one token (each appearance
// sets its own value on its own panel surface), it is a neutral gray and clearly
// stronger than the hover wash it shares a hue with, and it is never the accent.
test('CSS: the mark paints a medium-bright neutral gray band, from one token per appearance', () => {
  const rules = styleRules();
  const mark = ruleFor(rules, MARK);
  assert.ok(
    mark.declarations.includes(`background: var(${MARK_SURFACE})`),
    'the band is a token, so the light and dark panels can each carry their own',
  );

  for (const appearance of [':root', ':root[data-theme="dark"]']) {
    const wash = tokenWash(rules, appearance, MARK_SURFACE);
    assert.ok(wash, `${appearance} declares the band as a neutral gray wash, not a hue`);
    const alpha = wash.alpha;
    assert.ok(
      alpha > grayAlpha(HOVER_WASH),
      `${appearance}: clearly stronger than the hover wash, so "where I am" is not a second "what I am pointing at"`,
    );
    // The band is a wash the panel shows through, not a filled block: the list has to keep
    // reading as one surface, with the entry's own edge and text sitting on top of it.
    assert.ok(alpha < 0.6, `${appearance}: still a wash the panel shows through, not an opaque block`);
  }
});

// The band paints the row's own surface, and an edge declared with the shared
// divider token lands on exactly the light panel's band colour — the declaration
// survives, the edge disappears into the band it sits on. So the mark's edge is a
// token of its own, one value per appearance, and each value moves the OTHER way
// from that appearance's band: darker than a light band, lighter than a dark one.
// (That the step is actually visible is pinned where real surfaces exist — block S
// of test/toc-current-section.chromium.js composites the painted edge against the
// painted band in both appearances.)
test('CSS: the mark\u2019s edge is a token of its own, so the band cannot swallow it', () => {
  const rules = styleRules();
  const mark = ruleFor(rules, MARK);
  assert.ok(
    mark.declarations.includes(`box-shadow: inset 2px 0 0 var(${MARK_EDGE})`),
    `the edge reads from ${MARK_EDGE}, not from the divider shared with the rest of the page`,
  );
  assert.ok(
    !mark.declarations.join(' ').includes('--ev-divider'),
    'the shared divider is not the mark\u2019s edge any more',
  );

  for (const appearance of [':root', ':root[data-theme="dark"]']) {
    const edge = tokenWash(rules, appearance, MARK_EDGE);
    const surface = tokenWash(rules, appearance, MARK_SURFACE);
    assert.ok(edge, `${appearance} declares the edge as a neutral gray, not a hue`);
    assert.notEqual(
      `${edge.level}/${edge.alpha}`,
      `${surface.level}/${surface.alpha}`,
      `${appearance}: the edge is not the band\u2019s own colour — identical paint is no edge at all`,
    );
  }

  // Direction, off the declared values alone: the light band is a gray darker than the
  // panel, so the edge has to be darker (or denser) still; the dark band is a gray
  // lighter than the panel, so the edge has to go the other way and be lighter.
  const light = tokenWash(rules, ':root', MARK_EDGE);
  const lightSurface = tokenWash(rules, ':root', MARK_SURFACE);
  assert.ok(
    light.level < lightSurface.level && light.alpha >= lightSurface.alpha,
    `the light edge (${light.level} at ${light.alpha}) sits darker and no weaker than the light band (${lightSurface.level} at ${lightSurface.alpha})`,
  );
  const dark = tokenWash(rules, ':root[data-theme="dark"]', MARK_EDGE);
  const darkSurface = tokenWash(rules, ':root[data-theme="dark"]', MARK_SURFACE);
  assert.ok(
    dark.level > darkSurface.level && dark.alpha >= darkSurface.alpha,
    `the dark edge (${dark.level} at ${dark.alpha}) sits lighter and no weaker than the dark band (${darkSurface.level} at ${darkSurface.alpha})`,
  );

  // and it is still not the accent
  const text = mark.declarations.join(' ');
  assert.ok(!text.includes('--ev-focus-edge'), 'not the accent reserved for drag targeting and keyboard focus');
});

test('CSS: hover composes over the band — a hovered current entry is still marked', () => {
  // The mark rule and the hover rule have equal specificity, so a plain
  // background on the mark would silence hover on exactly the row the reader is
  // most likely to click. The hovered current entry restates its background as
  // the hover wash painted ON TOP of the band.
  const hovered = ruleFor(styleRules(), MARK_HOVER);
  const background = hovered.declarations.find((d) => d.startsWith('background'));
  assert.ok(background, 'the hovered current entry restates its background');
  assert.ok(background.includes(HOVER_WASH), 'with the hover wash itself');
  assert.ok(background.includes(`var(${MARK_SURFACE})`), 'over the band, not instead of it');
});

test('CSS: the mark is not the hover wash and not the focus accent — hover composes over it', () => {
  const rules = styleRules();
  const mark = ruleFor(rules, MARK);
  const background = mark.declarations.find((d) => d.startsWith('background'));
  assert.ok(background, 'the mark does paint a band — the weight and edge alone read too faint');
  assert.notEqual(
    tokenWash(rules, ':root', MARK_SURFACE)?.alpha,
    grayAlpha(HOVER_WASH),
    `the band is not the hover wash value, whatever it is — ${background}`,
  );
  const text = mark.declarations.join(' ');
  assert.ok(!text.includes('--ev-focus-edge'), 'not the accent reserved for drag targeting and keyboard focus');
  assert.ok(!text.includes('--ev-focus-surface'), '…and not that treatment\u2019s surface either');

  // the two other treatments, unchanged and distinguishable
  assert.ok(
    ruleFor(rules, '#toc-tree button:hover').declarations.includes(`background: ${HOVER_WASH}`),
    'the hover wash is still the hover treatment — on an entry that is not current',
  );
  assert.ok(
    ruleFor(rules, '#toc-tree button.toc-drop-wash::after').declarations.includes(
      'box-shadow: inset 2px 0 0 var(--ev-focus-edge)',
    ),
    'the drag target keeps the accent edge',
  );
});

// Ticket 05: the panel keeps the marked entry in view by moving its own scroll
// position, and two stylesheet facts are what that movement depends on — facts
// jsdom can read off the rule text even though it cannot see a single pixel
// (the panel reports no overflow at all there: `scrollHeight - clientHeight`
// is 0, so the app's reveal bails out before moving anything, and a jsdom "the
// panel scrolled" test would pass whether the movement exists or not. Block L
// of test/toc-current-section.chromium.js is where the movement is pinned.)
// That the panel is a scrollport at all (`overflow-y: auto`) is pinned by the
// sibling suite's panel-rule test (test/toc.test.js:137); these two guards
// cover what the reveal adds on top of it.
const PANEL = '#toc-panel';

test('CSS: the panel reveals without animation — nothing easing behind the content', () => {
  const rules = styleRules();
  // The reveal is a plain assignment to scrollTop; a `scroll-behavior: smooth`
  // on the panel would turn every reveal into an animation trailing behind held
  // page-downs, which is exactly what the spec rules out.
  for (const rule of rules.filter((r) => r.selectors.some((s) => s.includes(PANEL)))) {
    for (const declaration of rule.declarations) {
      assert.ok(
        !declaration.startsWith('scroll-behavior'),
        `${rule.selectors.join(', ')} declares ${declaration} — the panel must not animate its own scroll`,
      );
    }
  }
  assert.ok(
    !/scroll-behavior:\s*smooth/.test(screenStyles()),
    'no smooth scrolling anywhere in the screen stylesheet — the only smooth scroll is the document jump an entry click asks for',
  );
  assert.deepEqual(
    ruleFor(rules, PANEL).declarations.filter((d) => d.startsWith('transition')),
    ['transition: width 120ms ease'],
    'the panel\u2019s one transition eases width — no animated geometry around a reveal',
  );
});

test('CSS: the reveal\u2019s near edge is a pinned header — a row inside the panel box can still be hidden', () => {
  const header = ruleFor(styleRules(), '.toc-header');
  assert.ok(header.declarations.includes('position: sticky'), 'the header stays at the top of the panel while the tree scrolls under it');
  assert.ok(header.declarations.includes('top: 0'), 'pinned to the top edge of the scrollport, so its bottom edge is a fixed line to reveal against');
  assert.ok(header.declarations.includes('z-index: 1'), 'and stacked above the tree — the rows under it are behind it, not merely offset');
});

test('CSS: nothing is painted outside the tree — the collapsed rail stays as it is', () => {
  // every mark selector hangs under #toc-tree, which body.toc-collapsed hides
  for (const rule of styleRules()) {
    for (const selector of rule.selectors) {
      if (selector.includes('aria-current="true"')) {
        assert.ok(selector.startsWith('#toc-tree'), `${selector} is inside the tree, not the rail`);
      }
    }
  }
  assert.ok(
    ruleFor(styleRules(), 'body.toc-collapsed #toc-tree').declarations.includes('display: none'),
    'the rail hides the tree — and with it every entry state',
  );
});


// ---------------------------------------------------------------------
// 4. Where the panel is not painted, nothing happens
// ---------------------------------------------------------------------

test('not rendered: with no boxes for the tree there is no work and nothing marked', async () => {
  // jsdom reports a zero box for every element — the same signal a browser
  // gives for #toc-panel under the narrow-viewport and print rules, and for
  // #toc-tree in the collapsed rail. Titles that WOULD be current if the tree
  // were painted mark nothing, because there is nothing to measure and
  // nothing to paint.
  const { document, window } = loadApp(deepMain());
  stubTitleTops(document, [-300, -200, -50, 120, 400]);
  await scroll(document, window);
  assert.deepEqual(entryTexts(document), ['1 A', '1.1 A1', '1.1.1 A11', '2 B', '3 C'], 'the tree is intact');
  assert.deepEqual(markedTexts(document), [], 'no mark where the panel is not rendered');
});

test('no sections: the empty tree is unchanged — hint, no entries, no mark', async () => {
  const { document, window } = loadApp(appWith(''));
  const tree = document.getElementById('toc-tree');
  const before = tree.innerHTML;
  assert.equal(tree.querySelector('.toc-hint').textContent, 'No sections yet');
  renderTree(document); // even a painted tree with no sections in the document
  await scroll(document, window);
  assert.equal(tree.innerHTML, before, 'the empty state is exactly as it was');
  assert.equal(document.querySelector('#toc-tree [aria-current]'), null, 'and nothing is marked');
});

// ---------------------------------------------------------------------
// 5. Saved bytes: the mark is panel chrome
// ---------------------------------------------------------------------

async function saveText(r) {
  r.document.getElementById('save-btn').click();
  return downloadText(r.downloads.find((d) => d.name));
}

test('save: a scrolled, marked document saves byte-identical to an unmarked one', async () => {
  const scrolled = loadApp(deepMain());
  renderTree(scrolled.document);
  stubTitleTops(scrolled.document, [-300, -200, -50, 120, 400]);
  await scroll(scrolled.document, scrolled.window);
  assert.deepEqual(markedTexts(scrolled.document), ['1.1.1 A11'], 'the mark is live before the save');

  const text = await saveText(scrolled);
  const saved = new JSDOM(text).window.document;
  assert.equal(saved.querySelectorAll('[aria-current]').length, 0, 'no current-entry marker in the bytes');
  assert.equal(saved.getElementById('toc-panel'), null, 'and no panel for it to live on');

  const unscrolled = loadApp(deepMain());
  assert.equal(await saveText(unscrolled), text, 'scrolling and marking leave the file byte-identical');
});

// ---------------------------------------------------------------------
// 6. One value: the mark's reference line IS the entry-click landing offset
//    (ticket 03 — the jump and the mark cannot hold two notions of top)
// ---------------------------------------------------------------------

/**
 * The app source with the entry-click landing offset restated to `px`. The 56px
 * value is written once in the stylesheet (.ev-section scroll-margin-top; the
 * print block's `scroll-margin-top: 0` is a different media type, where the
 * panel is not rendered), and the mark reads it back off that same rule — so
 * this is the one edit that moves both, and one way a second, hardcoded line in
 * the script could show itself: the mark would stay put while the jump moved.
 */
function appWithLandingOffset(inner, px) {
  const source = appWith(inner);
  const offset = 'scroll-margin-top: 56px;';
  assert.equal(source.split(offset).length - 1, 1, 'the 56px landing offset is written in exactly one stylesheet rule');
  return source.replace(offset, `scroll-margin-top: ${px}px;`);
}

/** Marked entries for two sections whose title tops are `tops`. */
async function markedAtOffset(px, tops) {
  const { document, window } = loadApp(appWithLandingOffset(SECTION('A') + SECTION('B'), px));
  renderTree(document);
  stubTitleTops(document, tops);
  await scroll(document, window);
  return markedTexts(document);
}

test('line: the mark\'s reference line is the landing offset in the stylesheet — move the rule and the threshold moves with it', async () => {
  // Where the mark draws its line follows the stylesheet: with the shipped 56px
  // rule, a title at 56.4 — inside the epsilon of THAT line — is current.
  assert.deepEqual(await markedAtOffset(56, [56.4, 400]), ['1 A'], 'the shipped offset: A is on the line, B is not');
  // Restate the rule to 100 and the line moves with it: a title at 99.6 now sits
  // just above the line — 43px above where the old line was — and is still the
  // current section, because the mark reads the offset the jump lands on rather
  // than holding its own number.
  assert.deepEqual(
    await markedAtOffset(100, [99.6, 400]),
    ['1 A'],
    'raise the landing offset to 100 and the mark threshold raises with it',
  );
  // The other direction: a heading 16px below a 24px offset is below the line,
  // even though the shipped 56 would have called it passed.
  assert.deepEqual(await markedAtOffset(56, [40, 300]), ['1 A'], 'the shipped offset leaves a title at 40 current');
  assert.deepEqual(
    await markedAtOffset(24, [40, 300]),
    [],
    'shrink the offset to 24 and nothing has been passed — the line moved up, not the rule',
  );
});

// ---------------------------------------------------------------------
// 7. Re-render survival (ticket 06): the tree is rebuilt on every renumber
//    and every title keystroke — the panel element is destroyed and rebuilt,
//    so both the mark and the panel's own scroll offset have to be re-applied
//    by the rebuild itself, and in a defined order: destroy → build → mark.
//    This is the seam the spec's "Re-render survival" decision names, plus
//    the ordering the spec's Further Notes call out as the one risk.
// ---------------------------------------------------------------------

const SECTIONS = 12;

/** Twelve top-level sections — long enough that the panel scrolls. */
const flatMain = () => appWith(Array.from({ length: SECTIONS }, (_, i) => SECTION(`S${i + 1}`)).join(''));

/**
 * Title tops for that fixture, as literals: 100px apart, 6 S6's title the last
 * one at or above the reference line (44px) and 7 S7's the first below it
 * (144px). The tops are not the app's output — but they are chosen against the
 * shipped 56px line that the `line:` test pins out of the stylesheet, 12px
 * above the marked title and 88px below the next one. Restate that CSS rule and
 * this fixture's expected mark moves with it; nothing here pretends otherwise.
 */
const flatTops = () => Array.from({ length: SECTIONS }, (_, i) => 100 * i - 456);

/**
 * A tree rebuild re-creates the panel and the tree, so a box stub stamped on
 * the outgoing tree is gone with it (the app marks during the rebuild, before
 * any test could re-stamp it). Paint at the prototype level instead: every
 * element reports boxes, so the app's "is the panel painted at all" gate is
 * open for every tree it creates. A section TITLE no test has positioned
 * reports a top far below the reference line — which is what keeps a section
 * the app itself creates mid-test (an added subsection) from becoming the
 * current one on a position of 0 the harness never gave it.
 *
 * The panel still reports no overflow of its own (`scrollHeight - clientHeight`
 * is 0 with no layout engine), so the app's nearest-edge reveal bails out here
 * exactly as it does in the rest of this file: the 120px below is the offset the
 * rebuild carried, untouched by a reveal — which Chromium block M is for.
 */
function paintPanel(window) {
  window.HTMLElement.prototype.getClientRects = () => [
    { top: 0, bottom: 800, left: 0, right: 240, toJSON: () => ({}) },
  ];
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const top = this.classList && this.classList.contains('ev-title') ? 1000000 : 0;
    return {
      top, bottom: top + 20, left: 0, right: 240, width: 240, height: 20,
      toJSON: () => ({}),
    };
  };
}

const topLevel = (document) => [...document.querySelectorAll('#evidence > .ev-section')];
const sectionTitleField = (section) => section.querySelector(':scope > .ev-title > .ev-title-text');
const markedIndex = (document) => tocEntries(document).findIndex((e) => e.hasAttribute('aria-current'));

/** Edit a section title through the input event the app listens for. */
function editTitle(document, titleEl, text) {
  titleEl.textContent = text;
  titleEl.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
}

/**
 * Run `run()` with a MutationObserver over the whole document and a rAF frame
 * counter, and return the tree events it produced in order: the panel element
 * removed, the panel element inserted, and every `aria-current` write — each
 * tagged with the frame it landed in. The counter advances once per frame, at
 * the head of that frame's callback list, while a rebuild lands as one task
 * between two frames — so a mark written by the rebuild shares the build's
 * frame number, and a mark left to a queued position update lands later. One
 * clean rebuild reads: destroy -> build -> mark.
 */
async function treeEvents(document, window, run) {
  const events = [];
  const isPanel = (node) => node.nodeType === 1 && node.id === 'toc-panel';
  const push = (records, frame) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        events.push({ event: 'mark', target: record.target, frame });
      } else {
        for (const node of record.removedNodes) if (isPanel(node)) events.push({ event: 'destroy', target: node, frame });
        for (const node of record.addedNodes) if (isPanel(node)) events.push({ event: 'build', target: node, frame });
      }
    }
  };
  let frames = 0;
  let stop = false;
  const count = () => {
    if (stop) return;
    frames += 1;
    window.requestAnimationFrame(count);
  };
  const observer = new window.MutationObserver((records) => push(records, frames));
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  window.requestAnimationFrame(count);
  await run();
  // takeRecords() inside the same task: the mutations of the rebuild itself,
  // with no frame boundary inside them (an observer only delivers as microtasks).
  push(observer.takeRecords(), frames);
  stop = true;
  observer.disconnect();
  return { events, frames };
}

/**
 * The panel a rebuild leaves behind: a different element (the offset is not
 * kept by luck) showing the same part of the list. Returns it, so a caller can
 * chain the check across several rebuilds.
 */
function assertOffsetRestored(document, previous, expected, note) {
  const rebuilt = document.getElementById('toc-panel');
  assert.notEqual(rebuilt, previous, `${note}: the rebuild really re-created the panel — the offset is not kept by luck`);
  assert.equal(rebuilt.scrollTop, expected, `${note}: the panel still shows the same part of the list`);
  return rebuilt;
}

/** Put the mark on 6 S6 and hold the panel 120px down its own list. */
async function readerInsideSix() {
  const app = loadApp(flatMain());
  paintPanel(app.window);
  stubTitleTops(app.document, flatTops());
  await scroll(app.document, app.window);
  assert.deepEqual(markedTexts(app.document), ['6 S6'], 'before any edit: one mark, on entry 5');
  assert.equal(markedIndex(app.document), 5, '…at entry index 5 of twelve');
  app.document.getElementById('toc-panel').scrollTop = 120;
  return app;
}

test('rebuild: typing in a section title leaves the mark on the entry the rebuild re-created, and the panel where it was', async () => {
  const { document } = await readerInsideSix();
  const title = sectionTitleField(topLevel(document)[5]); // the section being read
  let previous = document.getElementById('toc-panel');
  let entry = markedEntries(document)[0];

  for (const [typed, label] of [['S6 x', '6 S6 x'], ['S6 xy', '6 S6 xy'], ['S6 xyz', '6 S6 xyz']]) {
    editTitle(document, title, typed);
    assert.deepEqual(markedTexts(document), [label], `${label}: the mark survived the rebuild`);
    const marked = markedEntries(document)[0];
    assert.notEqual(marked, entry, `${label}: on an entry the rebuild re-created, not the one it destroyed`);
    entry = marked;
    previous = assertOffsetRestored(document, previous, 120, `${label} keystroke`);
  }
  assert.deepEqual(
    entryTexts(document),
    ['1 S1', '2 S2', '3 S3', '4 S4', '5 S5', '6 S6 xyz', '7 S7', '8 S8', '9 S9', '10 S10', '11 S11', '12 S12'],
    'and the tree is the edited one — 12 entries, the label refreshed in place',
  );
});

test('rebuild: adding a subsection leaves the mark once the numbering pass has settled — index 6, labelled 6 S6', async () => {
  const { document } = await readerInsideSix();
  const panel = document.getElementById('toc-panel');
  const entry = markedEntries(document)[0];

  sectionAction(topLevel(document)[1], 'add-section-sub').click(); // a child under 2 S2

  assert.deepEqual(
    entryTexts(document).slice(0, 8),
    ['1 S1', '2 S2', '2.1 Untitled', '3 S3', '4 S4', '5 S5', '6 S6', '7 S7'],
    'the tree carries the numbers the numbering pass settled',
  );
  assert.deepEqual(markedTexts(document), ['6 S6'], 'one mark, on the section the reader is inside');
  assert.equal(markedIndex(document), 6, '…the entry the insert moved from index 5 to index 6');
  assert.notEqual(
    markedEntries(document)[0],
    entry,
    'and it is an entry the rebuild re-created, not the one it destroyed',
  );
  assertOffsetRestored(document, panel, 120, 'add-section-sub');
});

test('rebuild: deleting a section leaves the mark on the settled entry — index 4, labelled 5 S6', async () => {
  const { document, window } = await readerInsideSix();
  window.confirm = () => true;
  const panel = document.getElementById('toc-panel');

  // A STRUCTURAL change, reached through the app's delete path and so through
  // renumber(): the numbering pass runs first and the mark is the last thing
  // the rebuild does, exactly as on the keystroke path.
  const order = await treeEvents(document, window, async () => {
    sectionAction(topLevel(document)[1], 'delete').click(); // 2 S2 goes away
  });

  assert.deepEqual(
    entryTexts(document).slice(0, 6),
    ['1 S1', '2 S3', '3 S4', '4 S5', '5 S6', '6 S7'],
    'the numbers below the delete all moved up one',
  );
  assert.deepEqual(
    markedTexts(document),
    ['5 S6'],
    'the mark carries the number the pass settled, not the 6 S6 the old tree showed',
  );
  assert.equal(markedIndex(document), 4, '…and sits at index 4, where the delete put it');
  assert.deepEqual(
    order.events.map((e) => e.event),
    ['destroy', 'build', 'mark'],
    `the delete's rebuild marked exactly once, after the tree: ${order.events.map((e) => `${e.event}@${e.frame}`).join(' -> ')}`,
  );
  assert.equal(
    new Set(order.events.map((e) => e.frame)).size,
    1,
    `and all three landed in the delete's own tick — no frame boundary crossed: ${order.events.map((e) => `${e.event}@${e.frame}`).join(' -> ')}`,
  );
  assertOffsetRestored(document, panel, 120, 'delete');
});

test('rebuild: re-nesting a section leaves the mark on the settled entry — index 4, labelled 5 S6', async () => {
  const { document, window } = await readerInsideSix();
  const panel = document.getElementById('toc-panel');
  const root = document.getElementById('evidence');
  const sections = topLevel(document);

  assert.ok(
    window.__evidence.moveElement(sections[1], sections[5].querySelector(':scope > .ev-body'), null),
    '2 S2 drops into 6 S6\u2019s body — a re-nest, not a reorder',
  );

  assert.deepEqual(
    entryTexts(document).slice(0, 7),
    ['1 S1', '2 S3', '3 S4', '4 S5', '5 S6', '5.1 S2', '6 S7'],
    'the tree is the new order and the new depth, with the numbers the pass settled',
  );
  assert.deepEqual(markedTexts(document), ['5 S6'], 'the mark moved with the entry, and its number moved with it');
  assert.equal(markedIndex(document), 4, '…at index 4');
  assertOffsetRestored(document, panel, 120, 'moveElement re-nest');
});

test('rebuild order: destroy → build → mark in the rebuild\u2019s own tick, and the queued position update never lands on the new tree', async () => {
  const { document, window } = await readerInsideSix();

  // A position update sitting in the frame queue, and the structural change in
  // the same tick. The order is asserted, not left self-correcting: the mark
  // has to be the last thing the rebuild does — a mark applied before the tree
  // is built is a mark on an entry the same tick then throws away — and the
  // queued update must not write to the tree the rebuild replaced.
  window.dispatchEvent(new window.Event('scroll'));

  const before = document.getElementById('toc-panel');
  const order = await treeEvents(document, window, async () => {
    editTitle(document, sectionTitleField(topLevel(document)[5]), 'S6 x');
  });

  const sequence = order.events.map((e) => e.event);
  assert.deepEqual(sequence, ['destroy', 'build', 'mark'], 'the rebuild destroys the panel, builds the new one, and marks it — in that order, in one tick');
  const [destroy, build, mark] = order.events;
  assert.ok(
    document.getElementById('toc-panel').contains(mark.target),
    'and the mark lands on an entry of the tree the rebuild just created',
  );
  assert.equal(mark.target.getAttribute('aria-current'), 'true', 'the write is the current-entry marker');
  assert.equal(mark.target.textContent.trim(), '6 S6 x', 'on the entry the rebuilt tree shows for the section being read');
  assert.equal(build.target, document.getElementById('toc-panel'), 'the built panel is the live one');
  assert.notEqual(build.target, before, 'and not the panel that stood before the keystroke');
  assert.equal(destroy.target, before, 'which is the one that was destroyed');
  assert.equal(
    order.events.filter((e) => e.event === 'mark').length,
    1,
    'exactly one aria-current write in the rebuild\u2019s own tick',
  );
  assert.equal(mark.frame, build.frame, `no frame boundary between the build (frame ${build.frame}) and the mark (frame ${mark.frame})`);

  // The queued update had its frame: it never re-writes the mark the rebuild
  // already applied, and the mark stands where the rebuild left it.
  await frame();
  await frame();
  assert.deepEqual(markedTexts(document), ['6 S6 x'], 'no later update moves the mark: it stands');
  assert.equal(markedIndex(document), 5, 'on the same entry');
});

// ---------------------------------------------------------------------
// 8. Triggers (ticket 07): the mark follows reflow, not just scrolling.
//    Every way content can move under a stationary reader — a screenshot that
//    finishes loading, a window resize, a panel widened until the prose
//    re-wraps, a reload that restores a deep position — funnels into the one
//    coalesced position update. jsdom cannot reflow a line of text, so what it
//    can pin is the wiring: what the app asks the browser to watch, how many
//    updates a burst of those inputs costs, and what each input does to the
//    mark when it is the only one that fired. The reflow itself is pinned in
//    real Chromium: blocks N (panel width), O (late image, window resize) and
//    P (reload at a deep position) of test/toc-current-section.chromium.js.
// ---------------------------------------------------------------------

/**
 * Load the app with three recorders installed before its script runs, each one
 * a stand-in for a browser facility the app asks for:
 *
 *   - a counting `requestAnimationFrame`. The app asks for an animation frame
 *     in exactly one place (the coalesced position update — the guard below
 *     pins that), so a frame count is a position-update count.
 *   - a recording `ResizeObserver`. jsdom implements none, so the app's own
 *     `if (!window.ResizeObserver) return` guard would hide the whole input;
 *     the stand-in records who observes what, and `deliver()` announces a size
 *     change to that observer exactly the way the browser's callback does —
 *     one entry per observed element.
 *   - a log of the listeners the app registers on the window and on the
 *     document, with the handler's own source: which inputs it watches, which
 *     handler each one runs, and (by absence) the one it refuses to watch —
 *     `load`.
 *
 * Nothing here reaches inside the app: every record is something the app asked
 * the browser for.
 */
function instrumented(inner) {
  const record = { frames: [], frameRuns: 0, observers: [], listeners: [] };
  const app = loadApp(inner, {
    beforeParse(window) {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => {
        record.frames.push({ readyState: window.document.readyState });
        return raf((time) => {
          record.frameRuns += 1;
          callback(time);
        });
      };
      const note = (on, type, handler) => record.listeners.push({ on, type, handler: String(handler) });
      const listenWindow = window.addEventListener.bind(window);
      window.addEventListener = (type, handler, ...rest) => {
        note('window', type, handler);
        return listenWindow(type, handler, ...rest);
      };
      const listenDocument = window.document.addEventListener.bind(window.document);
      window.document.addEventListener = (type, handler, ...rest) => {
        note('document', type, handler);
        return listenDocument(type, handler, ...rest);
      };
      window.ResizeObserver = class RecordingResizeObserver {
        constructor(callback) {
          this.callback = callback;
          this.targets = [];
          record.observers.push(this);
        }
        observe(target) { this.targets.push(target); }
        unobserve(target) { this.targets = this.targets.filter((t) => t !== target); }
        disconnect() { this.targets = []; }
        deliver() {
          this.callback(
            this.targets.map((target) => ({ target, contentRect: { height: 0, width: 0 } })),
            this,
          );
        }
      };
    },
  });
  return { ...app, record };
}

/** The app asks for an animation frame in one place only — the coalesced update. */
test('triggers: one animation frame request in the whole app, so a frame count IS a position-update count', () => {
  const source = appSource();
  const requests = source.split('requestAnimationFrame(').length - 1;
  assert.equal(
    requests,
    1,
    'the only requestAnimationFrame in the app is the coalesced position update (scheduleCurrentSectionUpdate)',
  );
});

/**
 * Which of the observers the app created announce a position update? Probed,
 * not assumed: hand each one a size change and keep the ones after which a
 * frame was asked for. The boot update is drained first (a frame still queued
 * is coalesced into, so a schedule while one is pending asks for nothing), and
 * every probe is followed by a frame, so one observer's request can never mask
 * the next one's.
 */
async function positionWatchers(app) {
  const watchers = [];
  await frame();
  for (const observer of app.record.observers) {
    const before = app.record.frames.length;
    observer.deliver();
    await frame();
    if (app.record.frames.length > before) watchers.push(observer);
  }
  return watchers;
}

/** Count every aria-current write (set or removed) anywhere in the document. */
function watchMarkWrites(document, window) {
  const writes = [];
  const observer = new window.MutationObserver((records) => {
    for (const record of records) {
      writes.push({ target: record.target, text: record.target.textContent.trim() });
    }
  });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-current'],
    attributeOldValue: true,
  });
  return writes;
}

// Parked, then the same document re-wrapped: the prose above the parked title
// loses lines, so the titles above it stand some 600px higher. Nothing scrolls
// between the two arrays — only the layout changes.
const PARKED_TOPS = [-300, -200, -50, 120, 400];
const REWRAPPED_TOPS = [-900, -800, -650, -20, 60];

/**
 * Park the reader inside 1.1.1 A11 of the deep document: boxes for the tree,
 * the titles stamped where a mid-document scroll finds them, one scroll, and
 * the mark asserted where it landed. The layout tests in §8 start here and
 * then move the LAYOUT, never the scroll position — that is the ticket.
 */
async function parkedReader(app, note) {
  renderTree(app.document);
  stubTitleTops(app.document, PARKED_TOPS);
  await scroll(app.document, app.window);
  assert.deepEqual(markedTexts(app.document), ['1.1.1 A11'], note);
}

test('triggers: a scroll, a resize and an announced box change in one tick cost one update and one write of the mark', async () => {
  const app = instrumented(deepMain());
  await parkedReader(app, 'one mark before the burst');

  const writes = watchMarkWrites(app.document, app.window);
  app.record.frames.length = 0; // measure the burst only, not the boot update
  app.record.frameRuns = 0;

  // One movement of the content, and all three of the app's inputs for it fire
  // inside the same tick.
  stubTitleTops(app.document, REWRAPPED_TOPS);
  app.window.dispatchEvent(new app.window.Event('scroll'));
  app.window.dispatchEvent(new app.window.Event('resize'));
  for (const observer of app.record.observers) observer.deliver();

  assert.equal(app.record.frames.length, 1, 'three inputs, one scheduled update — the burst is coalesced');
  await frame();
  assert.equal(app.record.frameRuns, 1, 'and exactly one recomputation ran for the whole burst');
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'and the mark is where the content ended up');
  assert.deepEqual(
    writes.map((write) => write.text),
    ['1.1.1 A11', '2 B'],
    'one write of the mark: the entry that held it, then the entry that takes it — not one pass per input',
  );
});

test('triggers: the observer that asks for a position update watches the evidence area, and no other element', async () => {
  const app = instrumented(deepMain());
  const watchers = await positionWatchers(app);
  assert.equal(
    watchers.length,
    1,
    `exactly one of the ${app.record.observers.length} observers the app created announces a position update`,
  );
  assert.deepEqual(
    watchers[0].targets.map((target) => (target.id || target.className)),
    ['evidence'],
    'and it is pointed at the evidence area itself — the box every reflow changes',
  );
  const others = app.record.observers.filter((observer) => observer !== watchers[0]);
  assert.ok(others.length > 0, 'the app does have other observers — this feature is not the only one watching');
  for (const observer of others) {
    assert.ok(
      !observer.targets.some((target) => target.id === 'evidence'),
      `no other observer (${observer.targets.map((t) => t.id || t.className).join(', ')}) is pointed at the evidence area`,
    );
  }

  // And the observer it found is the real input, not an object that happens to
  // hold the right element: announcing a size change the way the browser's
  // callback does — entries plus the observer itself — moves the mark.
  await parkedReader(app, 'the mark before the box change');
  stubTitleTops(app.document, REWRAPPED_TOPS); // the same prose, re-wrapped
  watchers[0].deliver();
  await frame();
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'the announced box change moved the mark on its own — no scroll, no resize');
});

test('triggers: an announced box change from an observer pointed at any other element moves nothing', async () => {
  const app = instrumented(deepMain());
  const watchers = await positionWatchers(app);
  const others = app.record.observers.filter((observer) => observer !== watchers[0]);
  assert.ok(others.length > 0, 'there is another observer to prove the negative about');

  await parkedReader(app, 'a mark to move');

  const writes = watchMarkWrites(app.document, app.window);
  app.record.frames.length = 0;
  app.record.frameRuns = 0;
  // The content really has moved, and only observers of other boxes announce it.
  stubTitleTops(app.document, REWRAPPED_TOPS);
  for (const observer of others) observer.deliver();
  await frame();
  assert.equal(app.record.frames.length, 0, 'none of them asked for an update');
  assert.equal(app.record.frameRuns, 0, 'and no position update ran at all');
  assert.equal(writes.length, 0, 'and nothing was written to the mark');
  assert.deepEqual(markedTexts(app.document), ['1.1.1 A11'], 'the mark stays where it was — the evidence area is the only box that moves it');
});

test('triggers: a window resize alone — no scroll, no announced box change — moves the mark', async () => {
  const app = instrumented(deepMain());
  await parkedReader(app, 'the mark before the resize');

  app.record.frames.length = 0;
  stubTitleTops(app.document, REWRAPPED_TOPS); // the same prose, re-wrapped
  app.window.dispatchEvent(new app.window.Event('resize'));
  await frame();
  assert.equal(app.record.frames.length, 1, 'the resize asked for exactly one update');
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'and the mark followed the re-wrapped content');
});

test('triggers: a scroll alone — no resize, no announced box change — moves the mark', async () => {
  const app = instrumented(deepMain());
  await parkedReader(app, 'the mark before the scroll');

  app.record.frames.length = 0;
  stubTitleTops(app.document, REWRAPPED_TOPS);
  app.window.dispatchEvent(new app.window.Event('scroll'));
  await frame();
  assert.equal(app.record.frames.length, 1, 'the scroll asked for exactly one update');
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'and the mark followed the content');
});

test('triggers: boot schedules exactly one update, while the document is still loading, and no load listener is registered', () => {
  const app = instrumented(deepMain());
  assert.deepEqual(
    app.record.frames.map((frame) => frame.readyState),
    ['loading'],
    'one update queued at boot, before the document finished loading — a slow or broken image cannot strand the mark',
  );
  const onWindow = app.record.listeners.filter((listener) => listener.on === 'window').map((listener) => listener.type);
  assert.ok(
    !onWindow.includes('load'),
    `the app watches ${[...new Set(onWindow)].join(', ')} on the window — never load`,
  );
  for (const input of ['scroll', 'resize']) {
    assert.ok(onWindow.includes(input), `document scrolling and window resizing are both wired (${input})`);
  }
});

// The other half of “no load listener”. Not just the absence of one `load`
// listener, but which handlers exist at all: every listener the app registers
// is recorded with the source of the handler it installs, so the mark's input
// set is read off the app rather than inferred from its behaviour.
test('triggers: exactly two listeners run the position update — window scroll and window resize — and no page-load event is among them', () => {
  const app = instrumented(deepMain());
  const reachesTheMark = /scheduleCurrentSectionUpdate|currentSectionFrame/;
  const moving = app.record.listeners.filter((listener) => reachesTheMark.test(listener.handler));
  assert.deepEqual(
    [...new Set(moving.map((listener) => `${listener.on}:${listener.type}`))],
    ['window:scroll', 'window:resize'],
    'the only listeners whose handler runs the position update are the window scroll and the window resize — the third input is the observer over the evidence area, the fourth is the update boot queues',
  );
  assert.deepEqual(
    moving.filter((listener) => ['load', 'DOMContentLoaded', 'pageshow', 'readystatechange'].includes(listener.type)),
    [],
    'and none of them is a page-load event: the mark has no load event to wait for',
  );
});

test('triggers: the queued boot update re-reads the layout with no input at all', async () => {
  const app = instrumented(deepMain());
  renderTree(app.document);
  stubTitleTops(app.document, [-300, -200, -50, 120, 400]);
  // No event is dispatched, to this window or to any element: the only thing
  // that happens is time passing, and the queued boot update runs on its own.
  await frame();
  assert.deepEqual(
    markedTexts(app.document),
    ['1.1.1 A11'],
    'the boot update read the layout it found and marked the section the reader is already inside',
  );
  assert.equal(app.record.frames.length, 1, 'and it was that one boot update — nothing else asked for one');
});

// The jsdom half of the late screenshot: what the app does NOT do. A page-width
// screenshot occupies ~24px while its image is pending and several hundred once
// it arrives; that shift is a layout fact, not an event, so the insertion and
// the image's own `load` event must schedule nothing — and the observer, which
// announces the box that changed size, must be the thing that corrects the mark.
// The ~24px → 200px+ shift itself is Chromium-only (no layout engine here):
// block O of test/toc-current-section.chromium.js.
test('triggers: a screenshot inserted and its image loaded schedules no update; the evidence observer is what moves the mark', async () => {
  const app = instrumented(appWith(
    withBody(SECTION('A'), '<p>first</p>') + withBody(SECTION('B'), '<p>second</p>') + SECTION('C'),
  ));
  const watchers = await positionWatchers(app);
  renderTree(app.document);
  // The reader is inside 2 B: A's title and B's title are both above the line.
  stubTitleTops(app.document, [-400, -10, 300]);
  await scroll(app.document, app.window);
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'the mark before the image arrives');

  const writes = watchMarkWrites(app.document, app.window);
  app.record.frames.length = 0;

  // Insert the screenshot with its image still pending, then let the image
  // arrive. In a browser the second step is what pushes the rest of the
  // document down; here it is a no-op, and that is the point.
  const figure = app.document.createElement('div');
  figure.className = 'ev-shot-row';
  figure.innerHTML =
    '<div class="ev-screenshot"><img class="ev-img" alt="capture"><span class="ev-text ev-caption">capture</span></div>';
  app.document.querySelector('#evidence .ev-section:nth-of-type(1) .ev-body').appendChild(figure);
  const image = figure.querySelector('img.ev-img');
  image.dispatchEvent(new app.window.Event('load'));
  await frame();

  assert.equal(app.record.frames.length, 0, 'the insertion and the image load ask for no update — no wait on the page, no per-image hook');
  assert.equal(writes.length, 0, 'and nothing is written to the mark');
  assert.deepEqual(markedTexts(app.document), ['2 B'], 'so the mark is now stale: B has been pushed below the line by the image');

  // The observable consequence of the load: B and C sit ~240px lower, and the
  // evidence area is that much taller. Announce the box change and the mark
  // corrects itself with no scrolling at all.
  stubTitleTops(app.document, [-400, 230, 540]);
  for (const observer of watchers) observer.deliver();
  assert.equal(app.record.frames.length, 1, 'the announced box change asks for one update');
  await frame();
  assert.deepEqual(markedTexts(app.document), ['1 A'], 'and the reader, who has not moved, is now inside 1 A');
  assert.equal(writes.length, 2, `one entry un-marked, one marked: ${writes.map((w) => w.text).join(', ')}`);
});

// ---------------------------------------------------------------------
// 9. Drags (ticket 08): the mark is live while a drag moves the content, and
//    it lands on the right entry the moment a drop resolves. There is no
//    drag-time mode of the panel: a drag that auto-scrolls the page is one of
//    the position-change inputs §8 already pins, and a drop that reorders or
//    re-nests goes through the numbering pass, whose rebuild re-derives the
//    mark in its own tick (§7). What this section adds is the drag itself:
//    real pointer input on the app's two drag surfaces, the auto-scroll each
//    one performs, and the tree the drop leaves behind.
//
//    jsdom has no layout, so a move cannot re-lay the document by itself. Two
//    stubs carry the browser's side of the contract, both of them the pattern
//    the sibling suites already use (the TOC drag suite stubs the tree's
//    geometry and `elementFromPoint`; the click-jump tests stub the scroll):
//      - `stubSlotTops`: every section title reports the top of the SLOT it
//        occupies in document order, so a DOM move re-lays the document the
//        way a real layout does — the moved section takes the position it was
//        dropped at and everything it jumped over shifts by a slot.
//      - `pageAutoScroll`: the browser's answer to the app's `window.scrollBy`
//        during a drag — the boxes move and a scroll event follows.
//    What those stubs cannot show is a real gesture and real layout: the
//    CDP-level pointer sequence, the page actually moving under auto-scroll, and
//    a drop that re-lays the prose. Block G of
//    test/toc-current-section.chromium.js pins those.
// ---------------------------------------------------------------------

/** A pointer event with real coordinates, as the drag machine sees them. */
function pointerEvent(window, type, x, y, button = 0) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  Object.defineProperty(ev, 'button', { value: button });
  return ev;
}

const escape = (window, document) =>
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

/**
 * Slot tops for §9. Like §7's `flatTops()`, these are a fixture's tops, not a
 * measurement of what the app renders — a real section's pitch is far larger
 * (title block plus the 2.25rem `--ev-section-gap`, and then its evidence).
 * What matters is the relation to the shipped 56px reference line: 40px apart,
 * so slot 5 sits 12px past it (44px) and slot 6 28px short of it (84px), which
 * gives one crossing of the line every 2-3 auto-scroll ticks of 12px — a walk
 * readable enough to assert tick by tick. Restate the CSS rule the line comes
 * from and every expected mark in this section moves with it.
 */
const SLOT_TOPS = Array.from({ length: SECTIONS }, (_, i) => 40 * i - 156);

/**
 * Title tops that follow document ORDER, not the element: each section's title
 * reports the top of the slot it occupies right now, minus however far the page
 * has been scrolled since. A DOM move therefore re-lays the document — the moved
 * section takes the slot it was dropped at and every section it jumped over
 * shifts by a slot — which is what a browser does and what decides which entry a
 * drop marks. `state.scrolledBy` is the page auto-scroll's running total.
 */
function stubSlotTops(document, state = { scrolledBy: 0 }) {
  const stamp = () => {
    sectionsOf(document).forEach((section) => {
      const title = section.querySelector(':scope > h2.ev-title');
      title.getBoundingClientRect = () => {
        const top = SLOT_TOPS[sectionsOf(document).indexOf(section)] - state.scrolledBy;
        return { top, bottom: top + 20, toJSON: () => ({}) };
      };
    });
  };
  stamp();
  return state;
}

/**
 * The browser's half of the drag auto-scroll (§15): the app asks
 * `window.scrollBy(0, ±12)` near the viewport edge, and the page answers by
 * moving every box and firing a scroll event. Recorded, so a test can tell the
 * app's request from the consequence.
 */
function pageAutoScroll(window, layout) {
  const requests = [];
  window.scrollBy = (dx, dy) => {
    requests.push([dx, dy]);
    layout.scrolledBy += dy;
    window.dispatchEvent(new window.Event('scroll'));
  };
  return requests;
}

/** The section title's own drag handle — the surface that drags the whole section. */
const sectionHandle = (section) => section.querySelector(':scope > h2.ev-title > .ev-drag-handle');

/**
 * Stub the tree's rendered geometry for a TOC drag (the 0055 pattern the TOC
 * drag suite uses): 240x24 rows from y=40, a panel that spans the viewport, and
 * an `elementFromPoint` that resolves to the row under the pointer. Re-stubbed
 * after every rebuild, because the drop re-creates every entry.
 */
function stubTocGeometry(window, document) {
  const entries = tocEntries(document);
  let y = 40;
  const rows = entries.map((entry) => {
    const top = y;
    const bottom = top + 24;
    entry.getBoundingClientRect = () => ({
      left: 0, top, right: 240, bottom, x: 0, y: top, width: 240, height: 24, toJSON: () => ({}) ,
    });
    y = bottom;
    return { entry, top, bottom };
  });
  document.getElementById('toc-panel').getBoundingClientRect = () => ({
    left: 0, top: 0, right: 240, bottom: 800, x: 0, y: 0, width: 240, height: 800, toJSON: () => ({}) ,
  });
  const tree = document.getElementById('toc-tree');
  window.document.elementFromPoint = (x, py) => {
    if (x < 0 || x > 240) return null;
    if (py < rows[0].top) return null; // the pinned header, above the tree
    if (py > rows[rows.length - 1].bottom) {
      return py <= rows[rows.length - 1].bottom + 8 ? tree : null;
    }
    const row = rows.find((r) => py >= r.top && py < r.bottom);
    return row ? row.entry : null;
  };
  return rows;
}

// The zone points inside a stubbed 240x24 row: the right 33% is the INSIDE band
// at any height, the left 67% splits 50/50 at the row's mid-line.
const INSIDE_X = 200;
const LEFT_X = 120;
const BEFORE_ZONE = (row) => row.top + 2;
const INSIDE_ZONE = (row) => row.top + 12;
const AFTER_ZONE = (row) => row.top + 22;

/**
 * Park the reader inside 6 S6 of the twelve-section document: the panel painted,
 * the slot tops in place, one scroll, and the mark asserted where it landed. The
 * drag tests all start here, with the mark on entry 5.
 */
async function readerInsideSixOnSlots() {
  const app = loadApp(flatMain());
  paintPanel(app.window);
  const layout = stubSlotTops(app.document);
  await scroll(app.document, app.window);
  assert.deepEqual(markedTexts(app.document), ['6 S6'], 'before any drag: one mark, on entry 5');
  assert.equal(markedIndex(app.document), 5, '…at entry index 5 of twelve');
  return { ...app, layout };
}

test('drag: a row dragged near the viewport edge auto-scrolls the page, and the mark follows it mid-drag', async () => {
  const { document, window, layout } = await readerInsideSixOnSlots();
  const requests = pageAutoScroll(window, layout);
  const panel = document.getElementById('toc-panel');

  // A drag of the SECTION, from its own title handle: the surface whose
  // auto-scroll moves the page (a TOC-entry drag moves the panel instead, and
  // the next test covers that one).
  const handle = sectionHandle(topLevel(document)[5]); // 6 S6 — the section being read
  handle.dispatchEvent(pointerEvent(window, 'pointerdown', 120, 200));
  document.dispatchEvent(pointerEvent(window, 'pointermove', 160, 240)); // >4px: the drag starts
  assert.equal(document.body.classList.contains('ev-dragging-active'), true, 'the drag is in flight');
  assert.equal(requests.length, 0, 'a pointer in the middle of the viewport scrolls nothing');

  // Near the bottom edge: the app asks the page to scroll, and the browser moves
  // the boxes. The mark has to keep up with the boxes — no suspension, no
  // drag-time mode.
  // Nine ticks inside the 40px edge (jsdom's viewport is 768px tall), each one
  // 12px of page scroll. With the 40px slot pitch the line is crossed at ticks
  // 3, 6 and 9, so the mark walks one entry at a time and holds steady in
  // between — the same walk §1 pins for an ordinary scroll, with a drag in the
  // way. The expected labels are read off the arithmetic by hand: slot i sits at
  // SLOT_TOPS[i] - 12n, and the current entry is the last slot at or above the
  // 56px line (within the 1px epsilon).
  const seen = [];
  for (let tick = 0; tick < 9; tick++) {
    document.dispatchEvent(pointerEvent(window, 'pointermove', 160, 760));
    await frame();
    seen.push({
      marked: markedTexts(document),
      index: markedIndex(document),
      scrolls: requests.length,
      dragging: document.body.classList.contains('ev-dragging-active'),
    });
  }

  assert.deepEqual(
    requests,
    Array.from({ length: 9 }, () => [0, 12]),
    'each tick near the edge asked the page to scroll by the §15 step',
  );
  assert.ok(seen.every((s) => s.dragging), 'every read below happened while the drag was still in flight');
  assert.deepEqual(
    seen.map((s) => s.marked.join('')),
    ['6 S6', '6 S6', '7 S7', '7 S7', '7 S7', '8 S8', '8 S8', '8 S8', '9 S9'],
    'the mark walked down the tree with the content, one entry at a time, all of it during the drag',
  );
  assert.deepEqual(seen.map((s) => s.index), [5, 5, 6, 6, 6, 7, 7, 7, 8], '…each time on the entry for the section now at the reference line');
  assert.deepEqual(seen.map((s) => s.scrolls), [1, 2, 3, 4, 5, 6, 7, 8, 9], 'and the app asked for exactly one scroll per tick, none missed');
  assert.equal(markedEntries(document).length, 1, 'still exactly one marked entry mid-drag');
  assert.equal(panel.scrollTop, 0, 'the page auto-scroll never moves the panel on its own');

  // Esc cancels the drag; the mark it leaves is the one the content says.
  escape(window, document);
  assert.equal(document.body.classList.contains('ev-dragging-active'), false, 'the drag is over');
  assert.deepEqual(markedTexts(document), ['9 S9'], 'and the mark stays where the content is, drag or no drag');
});

test('drag: a TOC-entry drag auto-scrolls the panel, and the drop\u2019s rebuild keeps that offset and re-marks the new tree', async () => {
  const { document, window, layout } = await readerInsideSixOnSlots();
  const pageScrolls = pageAutoScroll(window, layout);
  const rows = stubTocGeometry(window, document);
  const before = document.getElementById('toc-panel');

  // Press 10 S10’s entry and drag it up the tree. The panel is the drag
  // surface here, so the auto-scroll moves the PANEL, not the page.
  const dragged = rows[9].entry;
  dragged.dispatchEvent(pointerEvent(window, 'pointerdown', LEFT_X, rows[9].top + 12));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, rows[9].top - 20)); // >4px: dragging
  assert.equal(dragged.classList.contains('ev-dragging'), true, 'the dragged entry dims in place');
  assert.equal(document.getElementById('evidence').querySelectorAll('.ev-dragging').length, 0, 'the document section does not');

  for (let tick = 0; tick < 3; tick++) {
    document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, 790)); // inside the panel’s bottom 40px
  }
  const draggedOffset = before.scrollTop;
  assert.equal(draggedOffset, 36, 'the tree auto-scrolled 12px per tick, exactly as it does today');
  assert.deepEqual(pageScrolls, [], 'and the page was never asked to move — a tree drag is not a page drag');
  assert.deepEqual(markedTexts(document), ['6 S6'], 'mid-drag the mark is untouched: the page did not move, so nothing moved');

  // Drop it in the BEFORE zone of 2 S2. The release performs the move, the
  // numbering pass renumbers, and renderToc re-creates the panel — the one the
  // drag had scrolled, and the one the mark has to land on.
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, BEFORE_ZONE(rows[1])));
  assert.ok(document.querySelector('.ev-drop-line'), 'the drop line is shown in the tree before the release');
  document.dispatchEvent(pointerEvent(window, 'pointerup', LEFT_X, BEFORE_ZONE(rows[1])));

  // The moment the drop resolves, with no frame awaited: the tree is the new
  // one, the panel is a new element at the offset the drag reached, and exactly
  // one entry is marked — the section now at the reader’s position.
  assert.deepEqual(
    entryTexts(document),
    ['1 S1', '2 S10', '3 S2', '4 S3', '5 S4', '6 S5', '7 S6', '8 S7', '9 S8', '10 S9', '11 S11', '12 S12'],
    'the drop re-nested nothing: same depth, new order, and the numbers the pass settled',
  );
  const panel = document.getElementById('toc-panel');
  assert.notEqual(panel, before, 'the drop\u2019s rebuild re-created the panel — the offset is not kept by luck');
  assert.equal(panel.scrollTop, draggedOffset, 'and restored the offset the drag had scrolled the tree to');
  assert.deepEqual(markedTexts(document), ['6 S5'], 'the mark is on the entry for the section now at the reference line');
  assert.equal(markedIndex(document), 5, '\u2026at index 5, where the slot rule puts it');
  assert.equal(
    entryTexts(document).findIndex((text) => text === '7 S6'),
    6,
    'the section the reader was inside is now one entry further down, and is not marked',
  );
  assert.equal(document.querySelector('.ev-drop-line'), null, 'the drag left no chrome behind');
  assert.equal(document.querySelectorAll('#toc-tree .toc-drop-wash').length, 0, 'no wash either');

  await frame();
  assert.deepEqual(markedTexts(document), ['6 S5'], 'and a later frame does not move it');

  // The tree the drop built is still a working drag surface: the rebuilt entries
  // carry the new positions, so a second drag reorders the document the new tree
  // shows and the mark is re-derived from it once more.
  const again = stubTocGeometry(window, document);
  assert.equal(again[4].entry.textContent.trim(), '5 S4', 'the second drag grabs the rebuilt tree');
  again[4].entry.dispatchEvent(pointerEvent(window, 'pointerdown', LEFT_X, again[4].top + 12));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, again[4].top - 20));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, AFTER_ZONE(again[9]))); // after 10 S9
  document.dispatchEvent(pointerEvent(window, 'pointerup', LEFT_X, AFTER_ZONE(again[9])));

  assert.deepEqual(
    entryTexts(document).slice(0, 7),
    ['1 S1', '2 S10', '3 S2', '4 S3', '5 S5', '6 S6', '7 S7'],
    '4 S4 dropped further down the list, at the same depth',
  );
  assert.deepEqual(markedTexts(document), ['6 S6'], 'the mark moved to a different section — the one the second reorder left at the line');
  assert.equal(markedIndex(document), 5, 'at the slot the reference line stands on');
  assert.equal(document.getElementById('toc-panel').scrollTop, draggedOffset, 'the panel is still at the offset the drag reached, across the second rebuild too');
});

test('drag re-nest: a section the reader had passed, dropped inside the section being read, takes the mark at its new number', async () => {
  const { document, window } = await readerInsideSixOnSlots();
  const rows = stubTocGeometry(window, document);

  // Drag 2 S2 — the section above the reader, already passed — into the INSIDE
  // band of 6 S6, the section being read. The move puts it straight after 6 S6
  // in document order, so on this slot layout it takes slot 5, 12px above the
  // reference line, and becomes the deepest title the reader has passed. What is
  // pinned here is the rule, not the pixels: the mark is the deepest title at or
  // above the line, whichever slot a move leaves the dragged section in. Where a
  // real browser puts a new child — under the parent's prose rather than at its
  // tail — is block G4's business, and there the mark stays with the parent.
  const dragged = rows[1].entry;
  dragged.dispatchEvent(pointerEvent(window, 'pointerdown', LEFT_X, rows[1].top + 12));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, rows[1].top - 20));
  document.dispatchEvent(pointerEvent(window, 'pointermove', INSIDE_X, INSIDE_ZONE(rows[5])));
  assert.deepEqual(
    [...document.querySelectorAll('#toc-tree .toc-drop-wash')].map((e) => e.textContent.trim()),
    ['6 S6'],
    'the inside band is showing on the section being read — that is the drop target',
  );
  document.dispatchEvent(pointerEvent(window, 'pointerup', INSIDE_X, INSIDE_ZONE(rows[5])));

  assert.deepEqual(
    entryTexts(document),
    ['1 S1', '2 S3', '3 S4', '4 S5', '5 S6', '5.1 S2', '6 S7', '7 S8', '8 S9', '9 S10', '10 S11', '11 S12'],
    'the tree is the new shape, with the numbers the pass settled',
  );
  assert.deepEqual(markedTexts(document), ['5.1 S2'], 'the moment the drop resolves, the mark is on the dragged section\u2019s entry — the one now at the line');
  assert.equal(markedIndex(document), 5, '\u2026at index 5: the position join is the new one, not the one the outgoing tree showed');
  assert.equal(
    entryTexts(document).findIndex((text) => text === '5 S6'),
    4,
    'and the section the reader was inside moved up the list without taking the mark',
  );
  assert.equal(document.querySelectorAll('#toc-tree [aria-current]').length, 1, 'still exactly one entry marked');

  await frame();
  assert.deepEqual(markedTexts(document), ['5.1 S2'], 'no later frame moves it');
});

test('drag re-nest: a section dropped inside the section being read does not take the mark — and the row can be both current and washed', async () => {
  const { document, window } = await readerInsideSixOnSlots();
  const rows = stubTocGeometry(window, document);

  // Drag 10 S10 (below the reader) into the INSIDE band of 6 S6 — the entry the
  // mark is on. The reader’s own row is the drop target, so for the length of
  // the drag one row carries the position marker AND the drag-target styling:
  // they have to stay distinguishable, which is the CSS test below.
  const dragged = rows[9].entry;
  dragged.dispatchEvent(pointerEvent(window, 'pointerdown', LEFT_X, rows[9].top + 12));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, rows[9].top - 20));
  document.dispatchEvent(pointerEvent(window, 'pointermove', INSIDE_X, INSIDE_ZONE(rows[5])));

  const marked = markedEntries(document);
  const washed = [...document.querySelectorAll('#toc-tree .toc-drop-wash')];
  assert.deepEqual(marked, [rows[5].entry], 'the mark is still where it was, mid-drag');
  assert.deepEqual(washed, [rows[5].entry], 'and the same row is the wash target');
  assert.equal(rows[5].entry.getAttribute('aria-current'), 'true', 'the drop-target wash does not remove the mark');
  assert.equal(rows[5].entry.hasAttribute('data-chrome'), true, '\u2026nor does the mark hide the wash: both hooks are on the row');
  assert.equal(
    document.querySelectorAll('#toc-tree .ev-drop-line').length,
    1,
    'the destination line is drawn at the child indent, below the row, not on the mark',
  );

  document.dispatchEvent(pointerEvent(window, 'pointerup', INSIDE_X, INSIDE_ZONE(rows[5])));
  assert.deepEqual(
    entryTexts(document),
    ['1 S1', '2 S2', '3 S3', '4 S4', '5 S5', '6 S6', '6.1 S10', '7 S7', '8 S8', '9 S9', '10 S11', '11 S12'],
    'the dragged section is the child of the section being read',
  );
  assert.deepEqual(markedTexts(document), ['6 S6'], 'the mark stays on the section the reader is inside');
  assert.equal(markedIndex(document), 5, 'at index 5 — the slot the reference line is on');
  assert.equal(
    entryTexts(document).findIndex((text) => text === '6.1 S10'),
    6,
    'the new child entry sits at index 6, one slot below the line, and is not marked',
  );
  assert.deepEqual(
    [...document.querySelectorAll('#toc-tree [aria-current]')].map((e) => e.textContent.trim()),
    ['6 S6'],
    'and it is the only marked entry in the new tree',
  );
});

test('drag: dragging the CURRENT row keeps its mark while it dims, and the drop moves the mark off it', async () => {
  const { document, window, layout } = await readerInsideSixOnSlots();
  const rows = stubTocGeometry(window, document);
  const current = rows[5].entry; // 6 S6 — the row the mark is on

  current.dispatchEvent(pointerEvent(window, 'pointerdown', LEFT_X, rows[5].top + 12));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, rows[5].top - 20));
  document.dispatchEvent(pointerEvent(window, 'pointermove', LEFT_X, AFTER_ZONE(rows[8])));

  // Mid-drag, the same row carries both signals: it is dimmed as the thing being
  // moved and it is still the reader’s position. Nothing about the drag takes
  // the mark off it, and nothing about the mark hides the drag chrome — the line
  // marking where it will land is drawn elsewhere, at the target gap.
  assert.equal(current.classList.contains('ev-dragging'), true, 'the row dims as the dragged row');
  assert.equal(current.getAttribute('aria-current'), 'true', 'and keeps the mark');
  assert.deepEqual(markedTexts(document), ['6 S6'], 'mid-drag, exactly one entry marked: the row in flight');
  const line = document.querySelector('#toc-tree .ev-drop-line');
  assert.ok(line, 'the drag line is in the tree');
  assert.notEqual(line, current, 'and it is not painted on the marked row');
  assert.equal(line.previousElementSibling, rows[8].entry, 'it sits at the target gap, below 9 S9');

  document.dispatchEvent(pointerEvent(window, 'pointerup', LEFT_X, AFTER_ZONE(rows[8])));
  assert.deepEqual(
    entryTexts(document),
    ['1 S1', '2 S2', '3 S3', '4 S4', '5 S5', '6 S7', '7 S8', '8 S9', '9 S6', '10 S10', '11 S11', '12 S12'],
    'the dragged section landed after 9 S9, at the same depth',
  );
  assert.deepEqual(markedTexts(document), ['6 S7'], 'the mark is on the section now at the line — not on the row the reader dragged');
  assert.equal(
    entryTexts(document).findIndex((text) => text === '9 S6'),
    8,
    'the dragged section\u2019s own entry moved to index 8, below the line, unmarked',
  );
  assert.equal(document.querySelectorAll('#toc-tree .ev-dragging').length, 0, 'the dim is gone after the drop');

  // And the mark in the new tree is still a position, not a remembered index:
  // every drop in this section leaves the line on entry 5, so a mark that froze
  // at "entry 5" through the rebuild would look identical right here. One more
  // scroll of the reader's moves it — in the tree the drop just built.
  layout.scrolledBy += 40;
  await scroll(document, window);
  assert.deepEqual(markedTexts(document), ['7 S8'], 'the reader scrolls on and the rebuilt tree marks the next slot down');
  assert.equal(markedIndex(document), 6, '…on a different index than the drop left it at');
  assert.equal(markedEntries(document).length, 1, 'still one mark');
});

// The other half of the same fact: what the stylesheet says the two signals look
// like, on one row. jsdom cannot paint them, so this is the seam the spec's
// "mark's appearance, as stylesheet rule text" decision uses. §3 already pins the
// mark's own tokens; what is added here is that the drag-target treatment never
// reaches the parts of the row the mark is made of, and that no rule in the
// stylesheet merges the two states.
test('CSS: the drag-target styling and the current mark are different tokens on different parts of the row', () => {
  const rules = styleRules();
  const mark = ruleFor(rules, MARK);

  // The drag target: the accent, painted as a band on a pseudo-element over the
  // row’s right 33% — a different element, different properties, different
  // tokens. It cannot overwrite the mark because it does not touch what the mark
  // touches.
  const wash = ruleFor(rules, '#toc-tree button.toc-drop-wash');
  assert.deepEqual(wash.declarations, ['position: relative'], 'the washed row only positions its own band');
  assert.ok(
    !wash.declarations.some((d) => d.startsWith('font-weight') || d.startsWith('box-shadow')),
    'the wash paints no weight and no edge of its own on the row, so a marked row stays marked under it',
  );
  const band = ruleFor(rules, '#toc-tree button.toc-drop-wash::after');
  assert.ok(band.declarations.includes('left: 67%'), 'the band starts 67% across the row — clear of the mark\u2019s left edge');
  assert.ok(band.declarations.includes('background: var(--ev-focus-surface)'), 'the band is the focus surface');
  assert.ok(band.declarations.includes('box-shadow: inset 2px 0 0 var(--ev-focus-edge)'), 'with the accent edge at the band\u2019s boundary');
  assert.ok(
    band.declarations.includes('pointer-events: none'),
    'the band is paint only — it never takes the pointer that is aiming the drop',
  );
  assert.ok(
    !mark.declarations.some((d) => /(^|\s)(left|right|width|content):/.test(d)),
    'and the mark claims none of the band\u2019s geometry — it lives on the row itself',
  );

  // And nothing in the stylesheet composes them into one state: no rule keys off
  // both hooks, so the two marks are independent, in either direction.
  assert.ok(
    !rules.some((r) => r.selectors.some((s) => s.includes('toc-drop-wash') && s.includes('aria-current'))),
    'no rule pairs the wash with the mark: a row can be both, and neither signal is rewritten',
  );
  assert.ok(
    !rules.some((r) => r.selectors.some((s) => s.includes('aria-current') && s.includes('.ev-dragging'))),
    'nor pairs the mark with the dragged row\u2019s dim',
  );

  // The dim is opacity alone — it fades the whole row, mark included, and takes
  // nothing away from it.
  const dim = ruleFor(rules, '.ev-dragging');
  assert.deepEqual(dim.declarations, ['opacity: 0.4'], 'the dragged row dims and does nothing else');
});
