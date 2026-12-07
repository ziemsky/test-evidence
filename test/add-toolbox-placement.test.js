import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource, loadApp, addToolbox, endAddButton, endAddAction, sectionAction, sectionPalette,
  downloadText, screenStyles, stylesheetRule, endAddShortcut, ADD_SHORTCUT_KEYS,
  createFileSystemEnv, stubImagePipeline, waitFor, addFirstSection,
} from './helpers.js';

// .scratch/sticky-add-toolbox/02 (spec D10, D11, D19): the add toolbox carries its
// placement — `bottom`, `right`, `left` or `hidden` — as a `data-place` attribute, and the
// toolbox builder stamps it as the element is constructed. Nothing can change the value
// yet, so every check here pins the default plus the guarantee that matters: a toolbox
// built fresh — on boot, after a chrome refresh, after an add, after a delete, after a
// save and re-render — is stamped at all. That is what stops "the toolbox snapped back to
// the bottom after I added a section" once placement can move.
//
// Seams: the live rendered document, driven through the shared add-toolbox helpers of
// ticket 01, and the saved file's parsed DOM. Where the band actually sits is layout, and
// jsdom evaluates none, so that belongs to add-toolbox-placement.chromium.js (ticket 03)
// and never here. D1 — the toolbox is never re-parented, wrapped, or moved — is pinned
// below only as far as a stamped toolbox is the toolbox in the right place; the full
// sibling-order family stays where it lives, in test/add-section-buttons.test.js.
//
// What no check here can pin yet: nothing can change the placement, so a bug that reset it
// on every rebuild still reads `bottom`. Ticket 03 is where that becomes observable — the
// same checks, with a placement the author moved off the default first.
//
// .scratch/sticky-add-toolbox/03 (spec D1, D2, D4, D5): the stylesheet checks at the bottom
// of this file pin the bottom band — sticky to the bottom of the document scroll, keyed off
// the placement marker, opaque page-surface fill, content-column width, and the stacking
// level it claims between the sticky document toolbar and the two panels. They pin the rule
// text only: where the band actually sits, and what scrolls under it, is layout, and
// add-toolbox-placement.chromium.js is the only place that can be measured.

/** The four placements the spec names; the marker's value is always exactly one of them. */
const PLACEMENTS = ['bottom', 'right', 'left', 'hidden'];

/** Print, named once so a check can say what it excludes. Paper takes the editing affordances away
 *  wholesale (D16), and it may key that taking-away off a placement — a phone-width rule may not. So the
 *  checks about *what a window can do to the toolbox* read the stylesheet with this block cut out. */
const PRINT_BLOCK = '@media print';

/** The page surfaces the spec's stacking chain is made of, in the order that chain runs: the sticky
 *  document toolbar, then the add toolbox (BAND below), then the right-click toolbox (PALETTE
 *  further down), then these three panels. */
const TOOLBAR = '#toolbar';
const TOC_PANEL = '#toc-panel';
const HELP_PANEL = '#help-panel';
const HELP_TOGGLE = '#help-toggle';

const topSections = (document) =>
  [...document.querySelectorAll('#evidence > .ev-section')];

/**
 * Re-run the app script inside an already-booted window. The script is idempotent and its
 * second run goes straight to refreshChrome() — the same seam test/idempotency.test.js and
 * test/doc-title.test.js reach — which removes the toolbox and builds a new one. Note what
 * that seam cannot do: re-running the script re-initialises the placement value too, so it
 * proves the rebuild stamps, never that a *chosen* placement survived the rebuild. Only the
 * in-session rebuilds below (an add, a delete) keep script state standing, and once ticket
 * 03 can move the value, those are the checks that will pin survival.
 */
function runAppScriptAgain(window) {
  window.eval(window.document.querySelector('body > script').textContent);
}

/**
 * One toolbox's placement marker: it carries the attribute, and its value names one of the
 * four placements. Every marker read in this suite goes through here, so no check can pass
 * vacuously on a toolbox that carries no marker at all.
 */
function placement(toolbox) {
  assert.ok(
    toolbox.hasAttribute('data-place'),
    'the built add toolbox carries a placement marker',
  );
  const value = toolbox.getAttribute('data-place');
  assert.ok(PLACEMENTS.includes(value), `the placement marker names a placement, not ${value}`);
  return value;
}

/** The live toolbox's placement marker. */
const livePlacement = (document) => placement(addToolbox(document));

/**
 * The one question every rebuild check asks. Holding the previous element and requiring a
 * different one is what stops the check passing vacuously when nothing was rebuilt; the
 * second half is the point of the ticket — a rebuilt toolbox is still stamped.
 */
function assertStampedRebuild(before, after, what) {
  assert.notEqual(after, before, `the ${what} really rebuilt the toolbox`);
  assert.equal(placement(after), 'bottom', `the toolbox rebuilt by the ${what} carries the placement`);
}

/** Parse a saved file the way the next load would, so the attribute is asked of elements. */
const savedDocument = (text) => new JSDOM(text).window.document;

// ---------------------------------------------------------------------------
// The bottom band, in the embedded stylesheet (ticket 03, spec D1/D2/D4/D5)
// ---------------------------------------------------------------------------

/** The screen rule that draws the toolbox in `bottom` placement: the bottom band. */
const BAND = '#evidence > .ev-end-add-toolbox[data-place="bottom"]';
/** The screen rule every placement shares. */
const TOOLBOX = '#evidence > .ev-end-add-toolbox';

/** The declarations one rule body holds, split and trimmed, in the order written. */
const declarationList = (body) => body.split(';').map((declaration) => declaration.trim()).filter(Boolean);

/**
 * The declaration values one rule gives for a property. `background` matches the shorthand
 * and its longhand, since either one paints a fill.
 */
function declarations(rule, property) {
  const name = property === 'background' ? 'background(?:-color)?' : property;
  return declarationList(rule)
    .filter((declaration) => new RegExp(`^${name}\\s*:`).test(declaration))
    .map((declaration) => declaration.replace(/^[a-z-]+\s*:\s*/, '').trim());
}

/** The stacking level a rule claims; 0 when it names none. */
const zIndex = (rule) => Number(declarations(rule, 'z-index')[0] ?? 0);

test('a bare document boots with the add toolbox stamped at the default placement', () => {
  const { document } = loadApp();
  const toolbox = addToolbox(document);

  assert.equal(
    placement(toolbox),
    'bottom',
    'a fresh load builds the toolbox in the default placement',
  );
  // D1: the marker changes how the toolbox is drawn and nothing else — still a direct child
  // of the evidence root (never wrapped), right below the document title.
  assert.equal(
    toolbox.parentElement,
    document.getElementById('evidence'),
    'the stamped toolbox is a direct child of the evidence root',
  );
  assert.equal(
    document.querySelector('#evidence > h1.ev-doc-title').nextElementSibling,
    toolbox,
    'the stamped toolbox follows the document title on a bare document',
  );
});

test('exactly one add toolbox is rendered and no toolbox exists unstamped', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-comment');

  const toolboxes = document.querySelectorAll('[data-add-toolbox]');
  assert.equal(toolboxes.length, 1, 'the document holds one add toolbox');
  // The builder stamps every element it returns, so each toolbox's marker is asserted, not
  // assumed: mapping through the reader fails on the first toolbox missing one.
  assert.deepEqual(
    [...toolboxes].map(placement),
    ['bottom'],
    'every add toolbox in the document is stamped, at the placement every load starts at',
  );
  assert.equal(
    document.querySelectorAll('[data-place]').length,
    1,
    'the add toolbox is the only element carrying a placement marker',
  );
});

test('a document with sections stamps the toolbox that follows the last top-level section', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-section-top');
  const s1 = topSections(document)[0];
  sectionAction(s1, 'add-section-sub').click(); // a nested section, not a top-level one
  endAddAction(document, 'add-section-top');

  const tops = topSections(document);
  assert.equal(tops.length, 3, 'three top-level sections, one of them with a subsection');
  const toolbox = addToolbox(document);
  assert.equal(tops.at(-1).nextElementSibling, toolbox, 'the stamped toolbox is after the last top-level section');
  assert.equal(
    toolbox.parentElement,
    document.getElementById('evidence'),
    'and it is still a direct child of the evidence root',
  );
  assert.equal(livePlacement(document), 'bottom', 'stamped with the placement every load starts at');
});

test('running the app script again rebuilds the add toolbox stamped with the placement', () => {
  const { window, document } = loadApp();
  endAddAction(document, 'add-section-top');
  const before = addToolbox(document);

  runAppScriptAgain(window);

  const after = addToolbox(document);
  assertStampedRebuild(before, after, 'second script run');
  assert.equal(
    topSections(document).at(-1).nextElementSibling,
    after,
    'the rebuilt toolbox sits where the old one sat, after the last top-level section',
  );
});

test('an add from the toolbox rebuilds it stamped with the placement', () => {
  const { document } = loadApp();
  const before = addToolbox(document);

  endAddAction(document, 'add-section-top');

  assertStampedRebuild(before, addToolbox(document), 'add');
  assert.equal(
    topSections(document).at(-1).nextElementSibling,
    addToolbox(document),
    'the new toolbox follows the section the add created',
  );
});

test('a section delete rebuilds the add toolbox stamped with the placement', () => {
  const { window, document } = loadApp();
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-section-top');
  const before = addToolbox(document);

  window.confirm = () => true;
  sectionAction(topSections(document)[1], 'delete').click();

  const after = addToolbox(document);
  assertStampedRebuild(before, after, 'delete');
  assert.equal(
    topSections(document).at(-1).nextElementSibling,
    after,
    'the rebuilt toolbox follows the section that is left last',
  );

  // Deleting down to an empty document re-renders the toolbox where a bare document keeps it.
  topSections(document).forEach((section) => sectionAction(section, 'delete').click());
  const emptied = addToolbox(document);
  assertStampedRebuild(after, emptied, 'last delete');
  assert.equal(
    document.querySelector('#evidence > h1.ev-doc-title').nextElementSibling,
    emptied,
    'the stamped toolbox follows the document title once no section is left',
  );
});

// D11/D19: placement never reaches the file. A saved page necessarily *mentions*
// `data-place` — its own script is the thing that stamps it — so these checks parse the
// file and ask whether any element carries the attribute, rather than grepping bytes.
test('saving an unchanged document writes no placement marker', async () => {
  const { document, downloads } = loadApp();
  assert.equal(livePlacement(document), 'bottom', 'the live toolbox is stamped before the save');

  document.getElementById('save-btn').click();
  const saved = savedDocument(await downloadText(downloads.find((d) => d.name)));

  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'no element carries a placement marker');
  assert.equal(saved.querySelectorAll('[data-add-toolbox]').length, 0, 'no add toolbox in the file');
});

test('saving after an add writes no placement marker', async () => {
  const { document, downloads } = loadApp();
  endAddAction(document, 'add-section-top');
  assert.equal(livePlacement(document), 'bottom', 'the toolbox rebuilt by the add is stamped');

  document.getElementById('save-btn').click();
  const saved = savedDocument(await downloadText(downloads.find((d) => d.name)));

  assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 1, 'the added section was saved');
  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'no element carries a placement marker');
});

// --- the band, in the stylesheet -------------------------------------------------
//
// What follows is the established rule-text seam: jsdom evaluates no layout, so the
// question here is what the stylesheet *says*, never where the band turns up. Where the
// band actually sits, with content scrolling under it, is measured in the one place that
// has layout: add-toolbox-placement.chromium.js.

test('bottom placement is a band sticky to the bottom of the page, keyed off the marker', () => {
  const css = screenStyles();
  const band = stylesheetRule(css, BAND);
  assert.match(band, /position:\s*sticky/, 'the band sticks; it is not lifted out of the flow');
  assert.match(band, /bottom:\s*0/, 'and it sticks to the bottom edge of the page');

  // D2: `bottom` is a placement, so it is keyed off the marker and not off the toolbox.
  // The placement-free rule carries the shape every placement shares; if it carried the
  // sticky positioning too, an edge placement could not escape the bottom of the page.
  assert.doesNotMatch(
    stylesheetRule(css, TOOLBOX),
    /position:/,
    'only the placement rule positions the toolbox — the marker picks the placement',
  );
});

test('the band keeps the document as the thing that scrolls', () => {
  const css = screenStyles();
  // D2: the band rides the document scroll instead of being pinned to the viewport, and no
  // rule gives the page a scroll box of its own — the current-section mark, the jump pulse,
  // drag auto-scroll and the restored reading position all read the document's scroll, and
  // each keeps working untouched. An edge placement may one day name `fixed` for itself in
  // its own rule; the bottom placement and the shape every placement shares may not.
  for (const selector of [TOOLBOX, BAND]) {
    assert.doesNotMatch(
      stylesheetRule(css, selector),
      /position:\s*(fixed|absolute)/,
      `${selector} is not lifted out of the document scroll`,
    );
  }
  for (const selector of ['html', 'body', '#evidence']) {
    const rule = stylesheetRule(css, selector);
    assert.doesNotMatch(
      rule,
      /overflow(-[xy])?:\s*(auto|scroll|hidden)/,
      `${selector} gains no scroll box of its own`,
    );
    assert.doesNotMatch(rule, /height:\s*\d+v[hd]/, `${selector} is not clamped to the viewport`);
  }
  // D1 asks that the band be drawn on the toolbox where the document keeps it — never on an
  // element moved to the page root or wrapped in one. That is a fact about the document, and
  // the sibling-order family in add-section-buttons.test.js already stands guard over it.
});

test('the band fills the opaque page surface the sticky toolbar already uses', () => {
  const css = screenStyles();
  const fills = declarations(stylesheetRule(css, TOOLBOX), 'background');
  assert.equal(fills.length, 1, 'the toolbox rule names one fill');
  assert.match(
    fills[0],
    /var\(--ev-page-surface\)/,
    'D4: the surface token, so content under the band is covered rather than ghosted through it',
  );
  assert.equal(
    fills[0],
    declarations(stylesheetRule(css, TOOLBAR), 'background')[0],
    'and it is the same surface the sticky document toolbar paints with',
  );
});

test('the band is the content column wide, not the viewport', () => {
  const css = screenStyles();
  const band = stylesheetRule(css, BAND);
  assert.match(
    band,
    /width:\s*var\(--ev-content-column-width\)/,
    'D4: the band names the page\'s content-column measure',
  );
  // The gutter part of D4 comes free from where the element lives: #evidence is that same
  // column, inset by the page gutter and centred in it, and a sticky box never leaves its
  // containing block. Both halves are pinned so a later edit cannot quietly widen the band.
  assert.match(
    stylesheetRule(css, '#evidence'),
    /width:\s*var\(--ev-content-column-width\)/,
    'the band\'s containing block is the content column',
  );
  assert.match(
    stylesheetRule(css, 'body'),
    /padding-left:\s*calc\(var\(--ev-toc-width\)\s*\+\s*var\(--ev-page-gutter\)\)/,
    'and that column sits inside the page gutter',
  );
});

test('the band stacks above the sticky toolbar and below both panels', () => {
  const css = screenStyles();
  const band = zIndex(stylesheetRule(css, BAND));
  const toolbar = zIndex(stylesheetRule(css, TOOLBAR));
  const toc = zIndex(stylesheetRule(css, TOC_PANEL));
  const help = zIndex(stylesheetRule(css, HELP_PANEL));
  // D5, in words the next ticket can read rather than infer: the band owns a level of its
  // own, with room on either side of it.
  assert.ok(band > toolbar, `the band (${band}) paints over the sticky document toolbar (${toolbar})`);
  assert.ok(band < toc, `the band (${band}) stays under the table-of-contents panel (${toc})`);
  assert.ok(band < help, `the band (${band}) stays under the help panel (${help})`);
  assert.ok(band - toolbar >= 5, 'there is room between the toolbar and the band for a later level');
  assert.ok(toc - band >= 5, 'there is room between the band and the panels for a later level');
});

test('a saved document reloaded at boot re-renders the toolbox stamped with the default placement', async () => {
  const first = loadApp();
  endAddAction(first.document, 'add-section-top');
  first.document.getElementById('save-btn').click();
  const savedText = await downloadText(first.downloads.find((d) => d.name));

  const second = loadApp(savedText);
  assert.equal(
    topSections(second.document).at(-1).nextElementSibling,
    addToolbox(second.document),
    'the re-rendered toolbox follows the adopted last top-level section',
  );
  assert.equal(
    livePlacement(second.document),
    'bottom',
    'the toolbox built by the re-render is stamped at the default placement',
  );
});

// ---------------------------------------------------------------------------
// Clearance: what the band reserves at the end of the document scroll
// (ticket 04, spec D3)
// ---------------------------------------------------------------------------
//
// Clearance is ONE property on the root scroller — `scroll-padding-block-end` —
// and the browser spends it, not the app: the table-of-contents jump, the reveal
// of the row a focus-anchored add just created, find-in-page and Tab all already
// ask for a reveal, and none of them may learn that a band exists. So the portable
// questions are the stylesheet's (does the rule exist, is it sized from the band
// rather than copied from the page's fixed bottom padding, is it screen media only)
// plus the one thing the script does — measure the band and stamp what it measured.
//
// Where the reservation actually bites is layout and lives in the one Chromium
// check: a TOC jump that lands with its heading clear of the band, and a comment
// row created from the band mid-document and revealed above it. Nothing here can
// see either — jsdom evaluates no layout and the band has no box.

/**
 * Every at-rule block in the sheet, in source order, as { at, body, start, end }:
 * the header text with its inner whitespace collapsed, everything inside the block,
 * and the offsets of its opening header and closing brace. `stylesheetRule` stops at
 * the first unmatched brace, so anything about a declaration written inside an @media
 * block needs the block read whole with brace counting — and a check about *where* a
 * rule stands (inside a width block, or outside every block) needs the blocks one at a
 * time and needs their positions. More than one block with the same header is legal CSS
 * and later placement tickets will add one, so every reader below takes the list and
 * reads across it rather than pinning how many there are.
 * (test/toc-jump-pulse.test.js has a smaller shape under the name `atRule`; it stays
 * where it is, because that ticket requires its checks to pass unmodified.)
 */
function atBlocks(source) {
  const blocks = [];
  for (const header of source.matchAll(/@[a-z-]+[^{}]*\{/g)) {
    const open = header.index + header[0].length;
    let i = open;
    let depth = 1;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth -= 1;
      i += 1;
    }
    assert.ok(depth === 0, `${header[0]} closes again`);
    blocks.push({
      at: header[0].slice(0, -1).trim().replace(/\s+/g, ' '),
      body: source.slice(open, i - 1),
      start: header.index,
      end: i - 1,
    });
  }
  assert.ok(blocks.length, 'the embedded stylesheet has at-rule blocks');
  return blocks;
}

/** The at-rule blocks whose header starts with `at` — a header prefix, so
 *  `@media (max-width` names every width block the page has at once. */
const atBlocksMatching = (source, at) => atBlocks(source).filter((block) => block.at.startsWith(at));

/** The inside of every at-rule block whose header starts with `at`, concatenated. */
function atRuleBody(source, at) {
  return ` ${atBlocksMatching(source, at).map((block) => block.body).join(' ')}`;
}

/** The sheet with every at-rule block whose header starts with `at` cut out, so a check can
 *  ask what the page says about something outside a given media condition. Cutting by offset
 *  from the end keeps the earlier blocks' offsets usable. */
function withoutBlocks(source, at) {
  let out = source;
  for (const block of [...atBlocksMatching(source, at)].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, block.start)}${out.slice(block.end + 1)}`;
  }
  return out;
}

/** The band's measured height, in the custom property the clearance rule reads. */
const CLEARANCE_VARIABLE = '--ev-add-toolbox-band-height';

/**
 * The clearance as the browser sees it: the declaration on the root scroller and
 * the value it gives. Everything the ticket pins about the rule reads it here, so
 * no check can pass on a clearance declared somewhere else.
 */
function clearance(css) {
  const screen = atRuleBody(css, '@media screen');
  const rule = stylesheetRule(screen, ':root');
  const declaration = /\bscroll-padding-block-end\s*:\s*([^;]+)/.exec(rule);
  assert.ok(
    declaration,
    'the clearance is a scroll-padding-block-end declaration on the root scroller',
  );
  return { screen, rule, value: declaration[1].trim() };
}

test('the clearance is one property on the root scroller, for screen media only', () => {
  const css = screenStyles();
  const { rule } = clearance(css);
  // D3: one property, on the root scroller, for the whole document scroll. There is
  // no per-call-site offset to pin because there are none — the jump handler, the
  // post-add reveal and the drag's drop line are untouched, which is what the
  // unchanged jump-landing and current-section suites say as much as anything does.
  assert.ok(rule.includes('scroll-padding-block-end'), 'the root scroller reserves the space');
  // Exactly one clearance declaration in the whole screen stylesheet, and it names
  // the end edge only: written as the `scroll-padding` shorthand instead, the top
  // edge would be reserved too and every jump would land a band-height late.
  assert.equal(
    (css.match(/\bscroll-padding\b/g) || []).length,
    1,
    'no second clearance rule, and no shorthand that would reserve the top edge as well',
  );
  // D16/print: the band is chrome and absent on paper, so the reservation is
  // screen-only rather than a value print has to undo with !important.
  assert.doesNotMatch(
    atRuleBody(css, '@media print'),
    /scroll-padding/,
    'print carries no clearance of its own',
  );
});

test('the clearance is sized from the band, never copied from the page bottom padding', () => {
  const css = screenStyles();
  const { rule, value } = clearance(css);
  // D3, first half: the number comes from the band. A bare var() of the measurement
  // the script stamps — no literal length in the value, so the rule cannot hold a
  // hand-tuned constant that drifts from the chrome it is supposed to clear. The
  // `0px` fallback only reserves nothing before the first measurement lands.
  assert.match(
    value,
    new RegExp(`^var\\(${CLEARANCE_VARIABLE.replace(/-/g, '\\-')},\\s*0px\\)$`),
    `the reservation is the band's own measurement, with a fallback that reserves nothing`,
  );
  // D3, second half: the page already has a fixed bottom padding. It is neither the
  // clearance nor a source for it, and this ticket leaves it alone — the only reason
  // two such numbers would ever match is coincidence.
  assert.match(
    stylesheetRule(css, 'body'),
    /padding:\s*0 20px 80px 240px/,
    'the page keeps its own fixed bottom padding, unchanged',
  );
  assert.doesNotMatch(rule, /\b\d+px\b(?!\))/, 'the clearance rule states no length of its own');
});

test('the band is measured, and a band that has grown reserves more next time', () => {
  // jsdom cannot give the band a box, so the app's measurement is taken through the
  // established injectable-measurer seam (0036/0069 precedent) and asked what it
  // measured. What this pins is the wiring the stylesheet cannot: that the value on
  // the root scroller is a fresh measurement OF THE BAND, taken again whenever the
  // band is rebuilt — so wrapping or re-wrapping its tools moves the reservation with
  // it instead of leaving a second constant behind.
  const measured = [];
  const { window, document } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = {
        measureAddToolboxBandHeight: (band) => {
          measured.push(band);
          return 154;
        },
      };
    },
  });

  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'the boot render measures the band and stamps the reservation',
  );
  assert.equal(measured[0], addToolbox(document), 'what was measured is the live toolbox itself');

  // The band wraps its tools as the content column narrows, with no window resize at
  // all when a panel is dragged. Every rebuild re-measures, and a rebuild happens on
  // every add and delete; the reservation follows the number, not the other way round.
  window.__evidence.measureAddToolboxBandHeight = (band) => {
    measured.push(band);
    return 202;
  };
  endAddAction(document, 'add-section-top');
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '202px',
    'the toolbox the add rebuilt is measured again, and the taller band reserves more',
  );
  assert.equal(measured.at(-1), addToolbox(document), 'the rebuilt toolbox is what got measured');
});

test('the clearance is a measurement of this window, so it never reaches the saved file', async () => {
  const { document, downloads } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 154 };
    },
  });
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'the live document carries the measurement before the save',
  );

  document.getElementById('save-btn').click();
  const savedText = await downloadText(downloads.find((d) => d.name));
  const saved = savedDocument(savedText);

  // D3 rules out the frozen constant: a saved copy that carried 154px would go on
  // reserving a band it has not measured. The next load measures its own.
  assert.equal(
    saved.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '',
    'the saved root scroller carries no reservation of its own',
  );

  const reopened = loadApp(savedText, {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 96 };
    },
  });
  assert.equal(
    reopened.document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '96px',
    'the reloaded document measures its own band instead',
  );
  reopened.document.getElementById('save-btn').click();
  assert.equal(
    await downloadText(reopened.downloads.find((d) => d.name)),
    savedText,
    'and save, reload, save again writes the same bytes: the measurement never enters the file',
  );
});

// ---------------------------------------------------------------------------
// The placement group and the fold (ticket 05, spec D6, D7, D8, D13, D14)
// ---------------------------------------------------------------------------
//
// The author's placement controls live in a nested group *inside* the toolbox, and this ticket
// contributes the fold: one click folds the band to a single icon — `hidden` placement (D13) —
// and one click brings it back. The group is deliberately nested rather than a direct child of
// the toolbox, and the first check below is the reason: every query in the app and in the
// suites that means "the tools" is a `:scope >` query over the toolbox's children, and it
// has to keep meaning exactly that after a ninth control joins the band.
//
// The seams are the two the spec names for this feature: the live rendered document driven
// through the shared add-toolbox helpers of ticket 01, and the embedded stylesheet's rule text.
// What a folded band *looks like* — one control, at the bottom edge, the nine tools gone from
// the tab order — is layout, and is measured in add-toolbox-placement.chromium.js and asserted
// nowhere here: jsdom evaluates no layout, so `display: none` here is only ever a fact about a
// rule.

/** D8, verbatim: the tooltip and the accessible name, one string per state. */
const FOLD_TOOLTIPS = {
  collapse: 'Hide the add toolbox to a single icon.',
  expand: 'Show the add toolbox.',
};

/** The placement group: the nested, chrome-marked controls inside the toolbox. */
function placementGroup(document) {
  const group = addToolbox(document).querySelector(':scope > .ev-add-toolbox-group');
  assert.ok(group, 'the toolbox holds a nested placement group of its own');
  return group;
}

/** The fold control, whichever way it currently faces. */
function foldControl(document) {
  const control = placementGroup(document)
    .querySelector('button[data-action="collapse"], button[data-action="expand"]');
  assert.ok(control, 'the placement group holds the fold control');
  return control;
}

/** One click on the fold control, through the toolbox's own public seam. */
const clickFold = (document) => foldControl(document).click();

/**
 * The toolbox's tools in the order it holds them: the section add family leading — top, sub, sib —
 * then the six content adds (.scratch/section-add-family/04, spec D1's foot list). Every count of
 * this toolbox's tools in this file reads that list, because ticket 04 grew the toolbox from eight
 * tools to nine and a placement suite carrying its own copy of the number is only ever wrong. The
 * chips are the same list: ticket 05 (.scratch/section-add-family/05) put a key on the last unkeyed
 * tool of the family, so all nine carry one — and the key each names comes from the one table the
 * whole suite shares, ADD_SHORTCUT_KEYS in test/helpers.js.
 */
const TOOL_ORDER = [
  'add-section-top', 'add-section-sub', 'add-section-sib', 'add-comment', 'add-code', 'add-property',
  'add-screenshot', 'add-file', 'add-url',
];

/** The tools, read exactly the way every existing suite reads them. */
const toolButtons = (toolbox) => [...toolbox.querySelectorAll(':scope > button')];

/** The fold control's whole face: action, names, reported state, and the icon it draws. */
function foldFace(document) {
  const control = foldControl(document);
  return {
    action: control.dataset.action,
    title: control.title,
    label: control.getAttribute('aria-label'),
    expanded: control.getAttribute('aria-expanded'),
    icon: control.querySelector(':scope > .ev-action-icon > path')?.getAttribute('d'),
  };
}

/** The expected face of the fold control in each state, straight from D8. */
const foldFaceFor = (state) => ({
  action: state,
  title: FOLD_TOOLTIPS[state],
  label: FOLD_TOOLTIPS[state],
  expanded: state === 'collapse' ? 'true' : 'false',
  icon: iconRegistry(appSource())[state],
});

/** Press Escape where the document's own handler receives it. */
function pressEscape(window, target = window.document.body) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
}

/** The rules written directly in this CSS — an ordinary rule list, or the inside of one
 *  at-rule block — as { selector, body }, each flattened to one line. */
function rulesIn(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((rule) => ({
      selector: rule[1].trim().replace(/\s+/g, ' '),
      body: rule[2].trim().replace(/\s+/g, ' '),
    }));
}

/** Every rule whose selector mentions `text`, as { selector, body }. `stylesheetRule` joins
 *  the bodies of rules that name one selector exactly; this reads the shape of the whole
 *  placement family instead, which is what "only this placement does X" needs. */
function rulesMentioning(css, text) {
  const rules = rulesIn(css).filter((rule) => rule.selector.includes(text));
  assert.ok(rules.length, `the stylesheet has rules whose selector mentions ${text}`);
  return rules;
}

/** The action icon registry as the app holds it: action name → path data. */
function iconRegistry(source) {
  const block = /ACTION_ICON_REGISTRY = Object\.freeze\(\{([\s\S]*?)\n\s*\}\);/.exec(source);
  assert.ok(block, 'the app keeps its action icons in one registry');
  return Object.fromEntries(
    [...block[1].matchAll(/'([a-z-]+)':\s*'([^']+)'/g)].map((entry) => [entry[1], entry[2]]),
  );
}

/**
 * Every straight segment of a path data string, as a pair of "x,y" endpoints sorted so that a
 * line drawn in either direction compares equal. The registry's absolute commands (M, L, H, V)
 * are all that is needed, and a Move's later coordinate pairs are implicit Lines, exactly as
 * SVG reads them.
 */
function pathSegments(pathData) {
  const segments = [];
  let x = 0;
  let y = 0;
  for (const token of pathData.match(/[MLHV][^MLHV]*/g) || []) {
    const command = token[0];
    const numbers = (token.slice(1).match(/-?\d*\.?\d+/g) || []).map(Number);
    for (let i = 0, pair = 0; i < numbers.length; pair += 1) {
      let nx = x;
      let ny = y;
      if (command === 'H') nx = numbers[i++];
      else if (command === 'V') ny = numbers[i++];
      else { nx = numbers[i++]; ny = numbers[i++]; }
      if (!(command === 'M' && pair === 0)) {
        segments.push([`${x},${y}`, `${nx},${ny}`].sort().join(' '));
      }
      x = nx;
      y = ny;
    }
  }
  return segments;
}

const segmentLength = (segment) => {
  const [ax, ay, bx, by] = segment.split(' ').flatMap((point) => point.split(',').map(Number));
  return Math.hypot(bx - ax, by - ay);
};

/** The long strokes of an icon — its shafts — against its short arrowheads. */
const shafts = (pathData) => pathSegments(pathData).filter((s) => segmentLength(s) > 4).sort();
const arrowheads = (pathData) => pathSegments(pathData).filter((s) => segmentLength(s) <= 4).sort();

test('the placement group is nested chrome inside the toolbox, and the nine tools stay the tools', () => {
  const { document } = loadApp();
  const toolbox = addToolbox(document);
  const group = placementGroup(document);

  assert.ok(group.hasAttribute('data-chrome'), 'the group carries the app\'s chrome marker, like every other chrome control');
  assert.notEqual(group.tagName, 'BUTTON', 'the group is a group, not a control of its own');
  // The whole point of nesting it: the queries that mean "the tools" are `:scope >` queries over the
  // toolbox's children, and the placement group's controls must never join them, however many tools
  // the toolbox itself grows.
  assert.deepEqual(
    toolButtons(toolbox).map((button) => button.dataset.action),
    TOOL_ORDER,
    'the toolbox has exactly its nine direct-child tools, in the order the family is spelled',
  );
  // Rewritten for tickets 06 and 07 rather than left beside a check that contradicts them: the group
  // now holds D6's travel arrows beside the fold, so the three controls beyond the tools are the two
  // edge arrows and the fold — and still none of them a direct-child tool.
  assert.deepEqual(
    [...toolbox.querySelectorAll(':scope > .ev-add-toolbox-group > button')]
      .map((button) => button.dataset.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'the group holds the left arrow, the right arrow and the fold, in that order',
  );
  assert.equal(
    toolbox.querySelectorAll('button').length, TOOL_ORDER.length + 3,
    'and the toolbox holds nothing beyond its nine tools and those three',
  );
  assert.equal(foldControl(document).parentElement, group, 'the fold control lives in the group');
  assert.equal(toolbox.lastElementChild, group, 'and the group sits after the nine tools, at the end of the band');
  assert.equal(
    toolbox.querySelector(':scope > button[data-action="collapse"], :scope > button[data-action="expand"]'),
    null,
    'the fold control is not a direct child of the toolbox',
  );
});

test('the fold control is icon-only and named entirely by its tooltip and accessible name', () => {
  const { document } = loadApp();
  const control = foldControl(document);

  assert.equal(control.querySelector(':scope > .ev-action-label'), null, 'it keeps no visible text label');
  assert.equal(control.textContent.trim(), '', 'and holds no text at all for a label to hide');
  assert.ok(control.querySelector(':scope > .ev-action-icon'), 'the icon is what is drawn');
  assert.equal(control.title, FOLD_TOOLTIPS.collapse, 'D8: named by its tooltip, verbatim');
  assert.equal(control.getAttribute('aria-label'), FOLD_TOOLTIPS.collapse,
    'and by the very same words as its accessible name');
  assert.equal(control.getAttribute('aria-expanded'), 'true',
    'D13: it reports the expanded state to assistive technology');
});

test('collapse and expand join the action icon registry, drawn on the existing grid and stroke', () => {
  const registry = iconRegistry(appSource());
  for (const action of ['collapse', 'expand']) {
    assert.ok(registry[action], `${action} has an entry in the action icon registry`);
    const coordinates = pathSegments(registry[action]).flatMap((segment) =>
      segment.split(' ').flatMap((point) => point.split(',').map(Number)));
    assert.ok(coordinates.length >= 8, `${action} is drawn from straight strokes`);
    assert.ok(
      coordinates.every((value) => value >= 0 && value <= 16),
      `${action} stays on the registry's 16-unit grid`,
    );
  }

  // The drawn control is compared attribute by attribute against an icon of one of the tools,
  // which is what "the same grid and stroke style as the existing entries" means in pixels.
  const { document } = loadApp();
  const drawn = foldControl(document).querySelector(':scope > .ev-action-icon');
  const tool = toolButtons(addToolbox(document))[0].querySelector(':scope > .ev-action-icon');
  for (const attribute of ['class', 'viewBox', 'width', 'height', 'fill', 'stroke',
    'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'aria-hidden', 'focusable']) {
    assert.equal(drawn.getAttribute(attribute), tool.getAttribute(attribute),
      `the fold icon matches an existing tool icon on ${attribute}`);
  }
  assert.ok(drawn.hasAttribute('data-chrome'), 'the icon is transient chrome like every other');
  assert.equal(
    drawn.querySelector(':scope > path').getAttribute('d'),
    registry.collapse,
    'open, the control draws the collapse icon from the registry',
  );
});

test('the two fold icons are one shape seen from two sides', () => {
  const registry = iconRegistry(appSource());
  assert.equal(shafts(registry.collapse).length, 4, 'collapse is four corner arrows pointing inward');
  assert.equal(shafts(registry.expand).length, 4, 'and expand is four arrows pointing outward');
  assert.deepEqual(shafts(registry.collapse), shafts(registry.expand),
    'they are drawn on the same four diagonal shafts, to the same points of the grid');
  assert.notDeepEqual(arrowheads(registry.collapse), arrowheads(registry.expand),
    'only the arrowheads move, which is what makes the fold read as one reversible action');
});

test('one click folds the band: the marker moves to hidden and the control turns to face outward', () => {
  const { document } = loadApp();
  assert.equal(livePlacement(document), 'bottom', 'every load starts with the band open at the bottom');

  clickFold(document);

  assert.equal(livePlacement(document), 'hidden', 'folding sets the placement marker to hidden');
  assert.deepEqual(foldFace(document), foldFaceFor('expand'),
    'and the action, the tooltip, the accessible name, the reported state and the icon all swap together');
});

test('one click on the folded band brings it back, and the control is the same control', () => {
  const { document } = loadApp();
  const toolbox = addToolbox(document);
  const control = foldControl(document);

  clickFold(document);
  assert.equal(livePlacement(document), 'hidden', 'folded');
  clickFold(document);

  assert.equal(livePlacement(document), 'bottom', 'expanding sets the marker back to bottom');
  assert.deepEqual(foldFace(document), foldFaceFor('collapse'), 'and the control faces inward again');
  // Neither direction rebuilt anything: the toolbox is the same element in the same place in
  // the document (D1) and the control keeps its identity, which is what lets it keep focus.
  assert.equal(addToolbox(document), toolbox, 'the toolbox is the same element');
  assert.equal(foldControl(document), control, 'and so is the fold control');
  assert.equal(
    toolbox.parentElement,
    document.getElementById('evidence'),
    'still a direct child of the evidence root, exactly where it was',
  );
});

test('the fold is one cycle, not a pile of controls: one toolbox, one group, one fold control', () => {
  const { document } = loadApp();
  clickFold(document);
  clickFold(document);

  assert.equal(livePlacement(document), 'bottom', 'two clicks are one cycle, back where they started');
  assert.equal(document.querySelectorAll('[data-add-toolbox]').length, 1, 'still one add toolbox');
  assert.equal(document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'still one placement group');
  assert.equal(
    document.querySelectorAll('button[data-action="collapse"], button[data-action="expand"]').length,
    1, 'still exactly one fold control, whichever way it faces',
  );
  assert.equal(document.querySelectorAll('[data-place]').length, 1, 'and still one placement marker in the document');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 0, 'and no content was added on the way');
});

/**
 * The failure the spec calls the most likely one, pinned at the only seam where it is
 * observable: the toolbox is rebuilt from scratch on every add, every delete and every chrome
 * refresh, and a toolbox built while the author has folded the band has to come back folded.
 * Only the in-session rebuilds can pin it — running the app script again re-initialises the
 * placement value itself, which is why the ticket-02 checks could not ask this question.
 */
function assertComesBackFolded(toolbox, what) {
  assert.equal(
    toolbox.getAttribute('data-place'),
    'hidden',
    `the toolbox rebuilt by the ${what} is still folded`,
  );
  assert.deepEqual(
    foldFace(toolbox.ownerDocument),
    foldFaceFor('expand'),
    `and the rebuilt toolbox offers expand, with the collapsed state reported`,
  );
  assert.equal(placementGroup(toolbox.ownerDocument).parentElement, toolbox,
    'the rebuilt toolbox carries its placement group again');
}

test('an add from the folded band rebuilds the toolbox folded', () => {
  const { document } = loadApp();
  clickFold(document);
  const before = addToolbox(document);

  endAddAction(document, 'add-section-top');

  const after = addToolbox(document);
  assert.notEqual(after, before, 'the add really rebuilt the toolbox');
  assertComesBackFolded(after, 'add');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'the add itself worked from the folded band');
});

test('a delete while the band is folded rebuilds the toolbox folded', () => {
  const { window, document } = loadApp();
  endAddAction(document, 'add-section-top');
  endAddAction(document, 'add-section-top');
  clickFold(document);
  const before = addToolbox(document);

  window.confirm = () => true;
  sectionAction(document.querySelectorAll('#evidence > .ev-section')[1], 'delete').click();

  const after = addToolbox(document);
  assert.notEqual(after, before, 'the delete really rebuilt the toolbox');
  assertComesBackFolded(after, 'delete');
});

// Each of the nine shortcuts, and how much one folded press of it leaves in the document
// beyond what the open press left. The exact place an add lands is the focus-anchored suites'
// business; what this pins is that folding takes nothing away — the same key, at the same
// anchor, adds the same thing it added a moment ago with the band open, and the band stays
// folded afterwards. `add-screenshot` is the one row whose count does not move: the app keeps
// exactly one pending placeholder (SPEC §6.1), so the folded press replaces the one the open
// press left. The check below says that in words, and proves the replacement happened by
// identity rather than by count.
const SHORTCUT_ADDS = [
  ['add-section-top', '#evidence > .ev-section', 1],
  ['add-section-sub', '#evidence .ev-section', 1],
  ['add-section-sib', '#evidence > .ev-section', 1],
  ['add-comment', '#evidence .ev-comment', 1],
  ['add-code', '#evidence .ev-code', 1],
  ['add-property', '#evidence .ev-property', 1],
  ['add-screenshot', '#evidence .ev-screenshot-pending', 0],
  ['add-file', '#evidence .ev-file', 1],
  ['add-url', '#evidence .ev-url', 1],
];

test('each of the nine shortcuts adds what it adds unfolded, and leaves the band folded', async () => {
  for (const [action, selector, delta] of SHORTCUT_ADDS) {
    const fs = createFileSystemEnv();
    const { window, document } = loadApp(undefined, { fs });
    stubImagePipeline(window);
    // The file and URL flows are fed from a source file (ticket 01), and the app keeps one row
    // per imported file. Each press is offered its own file so both presses — open and folded —
    // start from the same position, which is the comparison below is making.
    let feedIndex = 0;
    const feed = () => {
      feedIndex += 1;
      fs.env.sourceFile = new window.File(['evidence bytes'], `evidence-${feedIndex}.txt`);
    };
    feed();
    const section = addFirstSection(document);
    const title = section.querySelector('.ev-title-text');

    // Open: the key lands content, and changes nothing about where the band is drawn.
    title.focus();
    const open = document.querySelectorAll(selector).length;
    endAddShortcut(window, action, title);
    await waitFor(() => document.querySelectorAll(selector).length > open);
    assert.equal(
      document.querySelectorAll(selector).length, open + 1,
      `${action}: its shortcut adds through the band as it stands open`,
    );
    assert.equal(livePlacement(document), 'bottom', `${action}: an add never moves the placement`);

    // Folded: the same key, the same anchor, the same add — and no un-folding.
    clickFold(document);
    assert.equal(livePlacement(document), 'hidden', `${action}: the band is folded for this press`);
    title.focus();
    feed();
    const folded = [...document.querySelectorAll(selector)];
    endAddShortcut(window, action, title);
    if (delta) await waitFor(() => document.querySelectorAll(selector).length === folded.length + delta);
    const after = [...document.querySelectorAll(selector)];
    assert.equal(
      after.length, folded.length + delta,
      `${action}: folded, the same shortcut adds exactly what it adds open`,
    );
    if (!delta) {
      assert.equal(after.length, folded.length, `${action}: the placeholder is still the one the app keeps`);
      assert.notEqual(after[0], folded[0],
        `${action}: and it is a different element, which is the folded press having done its add`,
      );
    }
    assert.equal(livePlacement(document), 'hidden', `${action}: and the band stays folded`);
    assert.deepEqual(foldFace(document), foldFaceFor('expand'),
      `${action}: with the fold control still offering expand`);
  }
});

test('the fold belongs to the add toolbox, not to any other control that borrows its action names', () => {
  const { document } = loadApp();
  // Nothing else in the app ships a control with these names today, and "collapse" is exactly the
  // kind of name a later surface will want. The two names are the add toolbox's placement group's,
  // so a control of the same name anywhere else has to leave the band where it is.
  const stray = document.createElement('button');
  stray.dataset.action = 'collapse';
  stray.title = 'Collapse this section';
  addFirstSection(document).appendChild(stray);

  stray.click();

  assert.equal(livePlacement(document), 'bottom',
    'a collapse control outside the add toolbox changes no placement');
  assert.deepEqual(foldFace(document), foldFaceFor('collapse'),
    'and the band keeps the one inward-facing control it had');
});

test('Escape changes no placement and unfolds nothing', () => {
  const { window, document } = loadApp();
  const section = addFirstSection(document);
  const title = section.querySelector('.ev-title-text');

  title.focus();
  pressEscape(window, title);
  assert.equal(livePlacement(document), 'bottom', 'Escape leaves an open band exactly where it is');

  clickFold(document);
  title.focus();
  pressEscape(window, title);
  assert.equal(livePlacement(document), 'hidden', 'Escape does not unfold a folded band');
  assert.deepEqual(foldFace(document), foldFaceFor('expand'),
    'and does not change the state the control reports');

  pressEscape(window, window.document.body);
  assert.equal(livePlacement(document), 'hidden', 'nor does Escape from anywhere else in the page');
  assert.equal(document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'and it neither adds nor removes the group');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'and it changes no content');
});

// --- the fold, in the stylesheet -------------------------------------------------
//
// The rule-text seam again, for the same reason: whether the folded box really leaves the tab
// order and really sits at the bottom edge is measured in the Chromium check; what is pinned
// here is what the stylesheet says the four placement rules do.

const GROUP = '#evidence > .ev-end-add-toolbox .ev-add-toolbox-group';
const BOTTOM_GROUP = '#evidence > .ev-end-add-toolbox[data-place="bottom"] .ev-add-toolbox-group';
const CONTROL = `${GROUP} > button`;
const HIDDEN = '#evidence > .ev-end-add-toolbox[data-place="hidden"]';
const HIDDEN_TOOLS = '#evidence > .ev-end-add-toolbox[data-place="hidden"] > button';

test('a folded band takes the nine tools out of the layout entirely', () => {
  const css = screenStyles();
  assert.match(
    stylesheetRule(css, HIDDEN_TOOLS),
    /display:\s*none/,
    'D13: the nine tools are display: none in hidden placement',
  );
  // Not faded, not clipped, not shrunk: nothing else is asked of them, because nothing else
  // takes them out of the tab order.
  assert.doesNotMatch(
    stylesheetRule(css, HIDDEN_TOOLS),
    /opacity|visibility|overflow|transform|clip|height|width|flex|order/,
    'the tools leave by display, and not by any of the ways that keep them in the layout',
  );
  // The expand control is the only visible part of the band, so the box hugs it and stays
  // pinned to the bottom edge at the band's own stacking level (measured in the Chromium check).
  const hidden = stylesheetRule(css, HIDDEN);
  assert.match(hidden, /width:\s*fit-content/, 'the folded box shrinks to the control that is left');
  assert.match(hidden, /margin-left:\s*auto/, 'at the outer end of the content column');
  assert.match(hidden, /position:\s*sticky/, 'and it is still pinned to the document scroll');
  assert.match(hidden, /bottom:\s*0/, 'at the bottom edge of the page');
  assert.doesNotMatch(hidden, /padding-right:\s*5/, 'the band keeps no gutter for a group that is not beside its tools');
});

test('the group is pinned to the right end of the band and never wraps onto a line of its own', () => {
  const css = screenStyles();
  const group = stylesheetRule(css, GROUP);
  assert.match(group, /display:\s*flex/, 'the group is a column of its own controls');
  assert.match(group, /flex-direction:\s*column/, 'D6: fold at the outer end, arrows between it and the content');
  assert.doesNotMatch(group, /position:/, 'the placement-free group rule positions nothing');

  // D6: "never wraps onto a line of its own, whatever the tools do around it". A flex
  // item would wrap onto a row of its own the moment the tools filled the band, so in the
  // bottom placement the group leaves the flex flow entirely — the sticky band is a positioned
  // box, so it is the containing block and no wrapper is introduced (D1).
  const pinned = stylesheetRule(css, BOTTOM_GROUP);
  assert.match(pinned, /position:\s*absolute/, 'pinned to the band rather than flowed within it');
  // Rewritten for ticket 06 rather than left reading a literal that has since been named: the inset,
  // the control size and the gap are toolbox properties now, because the band has to size its own
  // height from them. Same fact, and the check follows it through the token instead of a number.
  const inset = customProperty(css, TOOLBOX, '--ev-add-toolbox-group-inset');
  assert.match(inset, /^\d+(\.\d+)?px$/, `the group sits a plain length in from the band (${inset})`);
  assert.match(pinned, /right:\s*var\(--ev-add-toolbox-group-inset\)/, 'at its right end');

  // The band keeps a gutter clear of the pinned group, so a wrapped row of tools can never slide
  // underneath the control the author aims at. Sized from the group's own measures rather than a
  // hand-tuned number: whether it is wide enough is measured in the Chromium check, which is where
  // a gutter is observable at all.
  const band = stylesheetRule(css, BAND);
  const [gutter] = declarations(band, 'padding-right');
  assert.match(gutter, /^calc\(/, 'the bottom band keeps a gutter for the group, sized from the group');
  assert.ok(gutter.includes('var(--ev-add-toolbox-group-inset)'), '…from the inset it sits at');
  assert.ok(gutter.includes('var(--ev-add-toolbox-control-size)'), '…and the control its column is one of');

  // Only the bottom placement positions the group. An edge placement flows it differently
  // (tickets 06 and 07), and `hidden` has to leave it in flow at all, or the folded box cannot
  // hug it.
  assert.deepEqual(
    rulesMentioning(css, '.ev-add-toolbox-group')
      .filter((rule) => /position:/.test(rule.body))
      .map((rule) => rule.selector),
    [BOTTOM_GROUP],
    'the bottom placement is the only rule that positions the group',
  );
});

test('the icon-only control is styled like the tools beside it, and squared off', () => {
  const css = screenStyles();
  const control = stylesheetRule(css, CONTROL);
  // Same surface, border and hover treatment as a tool; the difference is that it has no label
  // to give it a width, so it is measured in em and squared.
  for (const property of ['background', 'border', 'border-radius', 'color', 'cursor']) {
    assert.deepEqual(
      declarations(control, property),
      declarations(stylesheetRule(css, `${TOOLBOX} > button`), property),
      `the fold control keeps the tools' ${property}`,
    );
  }
  assert.match(control, /min-width:\s*var\(--ev-add-toolbox-control-size\)/,
    'square in em, like the tools\' min-height — and the size is the toolbox\'s own token, the one the '
    + 'band sizes its column from');
  assert.match(customProperty(css, TOOLBOX, '--ev-add-toolbox-control-size'), /^[\d.]+em$/,
    'stated in em, the unit the tools\' own min-height uses');
  assert.match(control, /min-height:\s*[\d.]+em/, 'and no shorter than it is wide');
  assert.match(control, /justify-content:\s*center/, 'with the icon centred in that hit area');
  const states = rulesMentioning(css, '.ev-add-toolbox-group > button').map((rule) => rule.selector);
  assert.ok(states.some((selector) => /:hover/.test(selector)), 'the hover treatment reaches it');
  assert.ok(states.some((selector) => /:disabled/.test(selector)), 'and the disabled treatment');
});

test('a folded band saves exactly the bytes an open one does', async () => {
  const open = loadApp();
  endAddAction(open.document, 'add-section-top');
  open.document.getElementById('save-btn').click();
  const openBytes = await downloadText(open.downloads.find((d) => d.name));

  const folded = loadApp();
  endAddAction(folded.document, 'add-section-top');
  clickFold(folded.document);
  assert.equal(livePlacement(folded.document), 'hidden', 'the live document is folded before the save');
  folded.document.getElementById('save-btn').click();
  const foldedBytes = await downloadText(folded.downloads.find((d) => d.name));

  // D19: the saved bytes of the same document differ by nothing at all across a fold.
  assert.equal(foldedBytes, openBytes, 'folding changes not one byte of the saved file');

  const saved = savedDocument(foldedBytes);
  assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 1, 'the added section is in the file');
  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'no element carries a placement marker');
  assert.equal(saved.querySelectorAll('.ev-add-toolbox-group').length, 0, 'no placement group');
  assert.equal(
    saved.querySelectorAll('button[data-action="collapse"], button[data-action="expand"]').length,
    0, 'no fold control',
  );
  const paths = [...saved.querySelectorAll('svg.ev-action-icon > path')]
    .map((path) => path.getAttribute('d'));
  const registry = iconRegistry(appSource());
  assert.ok(!paths.includes(registry.collapse), 'the collapse icon never reached the file');
  assert.ok(!paths.includes(registry.expand), 'nor did the expand icon');
});

test('folding re-measures the clearance, and a folded box reserves nothing', () => {
  const { document } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 154 };
    },
  });
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'open, the band reserves its own measured height at the end of the scroll',
  );

  clickFold(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '0px',
    'folded, nothing is reserved: a single icon at the page corner clears no content (D3)',
  );

  clickFold(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'and the reservation comes back with the band',
  );
});

// ---------------------------------------------------------------------------
// The right edge strip (ticket 06, spec D6, D7, D8, D9, D18)
// ---------------------------------------------------------------------------
//
// From the bottom band the author clicks a right-pointing arrow and the toolbox becomes an edge
// strip: a vertical column of the same nine labelled tools, page-fixed down the right edge of the
// page, inset by the page gutter, capped at the viewport height less two gutters, with the placement
// group lying down across the bottom of the column. A down-pointing control sends it back.
//
// Two seams, as everywhere in this file. The live document answers which controls the group holds in
// each placement, what a click changes about the marker and about the toolbox element, and what a
// rebuild re-stamps. The embedded stylesheet's rule text answers what the strip looks like, because
// jsdom evaluates no layout: where the strip really sits against the viewport, that it survives a
// real scroll, and that a short window makes it scroll internally all belong to
// add-toolbox-placement.chromium.js and are asserted nowhere here.
//
// Two things this ticket deliberately does not do, and the checks below say so rather than leaving it
// to inference: an arrow is never offered for a placement no rule draws (the left edge is ticket 07),
// and no mechanism is added against the strip covering content at the right of the page (D18).

/** D8, verbatim: the travel arrows' tooltips and accessible names. */
const ARROW_TOOLTIPS = {
  'arrow-left': 'Move the add toolbox to the left edge of the page.',
  'arrow-right': 'Move the add toolbox to the right edge of the page.',
  'arrow-down': 'Move the add toolbox back to the bottom of the document.',
};

const RIGHT = '#evidence > .ev-end-add-toolbox[data-place="right"]';
const RIGHT_GROUP = `${RIGHT} .ev-add-toolbox-group`;
// Ticket 07's two selectors, declared here because the checks below ask about both edges at once —
// the page-fixed rule set is a fact about the pair, and a check that names one edge and ignores the
// other would let a mutation through. Their own section starts at the end of this file.
const LEFT = '#evidence > .ev-end-add-toolbox[data-place="left"]';
const LEFT_GROUP = `${LEFT} .ev-add-toolbox-group`;

/** The placement group's controls, in the order the toolbox holds them, by action. */
const groupControls = (document) =>
  [...placementGroup(document).querySelectorAll(':scope > button')]
    .map((button) => button.dataset.action);

/** Move the toolbox between placements through the controls themselves: to the right edge, to the
 * left edge, and back to the bottom band. Declared together because a check about one edge has to be
 * able to arrive at it from the other. */
const toRightEdge = (document) => endAddAction(document, 'arrow-right');
const toLeftEdge = (document) => endAddAction(document, 'arrow-left');
const toBottomBand = (document) => endAddAction(document, 'arrow-down');

/** The icon one of the group's controls draws. */
const iconOf = (document, action) =>
  endAddButton(document, action).querySelector(':scope > .ev-action-icon');

/** One placement control's face: its names, the icon it draws, and whether it draws any text. */
function controlFace(document, action) {
  const control = endAddButton(document, action);
  return {
    action,
    title: control.title,
    label: control.getAttribute('aria-label'),
    text: control.textContent.trim(),
    drawn: control.querySelector(':scope > .ev-action-icon > path')?.getAttribute('d'),
    labeled: Boolean(control.querySelector(':scope > .ev-action-label')),
  };
}

/** The face every travel arrow has to present, straight from D8 and the registry. */
const arrowFaceFor = (action) => ({
  action,
  title: ARROW_TOOLTIPS[action],
  label: ARROW_TOOLTIPS[action],
  text: '',
  drawn: iconRegistry(appSource())[action],
  labeled: false,
});

/**
 * The tools as an author reads them: label text and shortcut hint, in order. Read the same way
 * in every placement, because D8 and D9 say the strip is the toolbox and not a shrunken copy of it.
 */
function toolFaces(document) {
  return toolButtons(addToolbox(document)).map((button) => ({
    action: button.dataset.action,
    label: button.querySelector(':scope > .ev-action-label')?.textContent,
    hint: button.querySelector(':scope > .ev-action-shortcut')?.textContent,
    tip: button.title,
  }));
}

/** A custom property's declared value, from the one rule that states it. */
function customProperty(css, selector, name) {
  const [value] = declarations(stylesheetRule(css, selector), name);
  assert.ok(value, `${selector} states ${name}`);
  return value.trim();
}

/**
 * An arrow as a drawing: the one point its strokes meet at (its tip) and the extremes of the box it
 * occupies. Which edge the tip touches is the direction the arrow points, so the check never has to
 * trust this file's idea of what a right arrow looks like.
 */
function arrowShape(pathData) {
  const segments = pathSegments(pathData)
    .map((segment) => segment.split(' ').map((point) => point.split(',').map(Number)));
  const meetings = new Map();
  for (const [from, to] of segments) {
    for (const point of [from, to]) {
      const key = point.join(',');
      meetings.set(key, (meetings.get(key) || 0) + 1);
    }
  }
  const tips = [...meetings.entries()]
    .filter(([, count]) => count >= 3)
    .map(([key]) => key.split(',').map(Number));
  assert.equal(tips.length, 1, 'an arrow is strokes that meet at exactly one tip');
  const points = [...meetings.keys()].map((key) => key.split(',').map(Number));
  return {
    tip: tips[0],
    left: Math.min(...points.map((point) => point[0])),
    right: Math.max(...points.map((point) => point[0])),
    top: Math.min(...points.map((point) => point[1])),
    bottom: Math.max(...points.map((point) => point[1])),
    shafts: shafts(pathData).length,
    heads: arrowheads(pathData).length,
  };
}

test('the travel arrows join the action icon registry on the existing grid and stroke', () => {
  const registry = iconRegistry(appSource());
  for (const action of ['arrow-right', 'arrow-down']) {
    assert.ok(registry[action], `${action} has an entry in the action icon registry`);
    const coordinates = pathSegments(registry[action])
      .flatMap((segment) => segment.split(' ').flatMap((point) => point.split(',').map(Number)));
    assert.ok(coordinates.length >= 6, `${action} is drawn from a shaft and a head`);
    assert.ok(
      coordinates.every((value) => value >= 0 && value <= 16),
      `${action} stays on the registry's 16-unit grid`,
    );
  }

  // The two arrows are the same arrow turned a quarter turn: same shaft, same head strokes, same
  // inset from the grid's edge — which is what "the same grid and stroke style as the existing
  // entries" means for a pair of controls that have to read as one pair in the same group.
  const right = arrowShape(registry['arrow-right']);
  const down = arrowShape(registry['arrow-down']);
  assert.deepEqual([right.shafts, right.heads, down.shafts, down.heads], [1, 2, 1, 2],
    'each arrow is one shaft with two head strokes, like every other arrow in the app');
  assert.equal(Math.round(right.right - right.left), Math.round(down.bottom - down.top),
    'the two arrows are the same length');
  assert.equal(right.right - right.tip[0], 0, 'and each tip sits at the extreme of the drawing');
  assert.equal(down.bottom - down.tip[1], 0, 'on the side it points to');

  // Drawn, an arrow's icon is indistinguishable from a tool's icon in every attribute but its path.
  // Each icon is picked up in the placement that offers its control: a strip offers no right arrow
  // and a band no return arrow, which is the next check's subject.
  const { document } = loadApp();
  const icons = [['arrow-right', iconOf(document, 'arrow-right')]];
  toRightEdge(document);
  icons.push(['arrow-down', iconOf(document, 'arrow-down')]);
  const tool = toolButtons(addToolbox(document))[0].querySelector(':scope > .ev-action-icon');
  for (const [action, icon] of icons) {
    for (const attribute of ['class', 'viewBox', 'width', 'height', 'fill', 'stroke',
      'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'aria-hidden', 'focusable']) {
      assert.equal(icon.getAttribute(attribute), tool.getAttribute(attribute),
        `the ${action} icon matches an existing tool icon on ${attribute}`);
    }
    assert.ok(icon.hasAttribute('data-chrome'),
      `the ${action} icon is transient chrome like every other`);
    assert.equal(icon.querySelector(':scope > path').getAttribute('d'), registry[action],
      `and the drawn ${action} icon is the registry's path, not a copy of it`);
  }
});

test('each travel arrow points the way its action names it', () => {
  const registry = iconRegistry(appSource());
  const right = arrowShape(registry['arrow-right']);
  assert.equal(right.tip[0], right.right, 'arrow-right points at the right edge of its box');
  assert.ok(right.tip[0] > right.left, '…and away from where it came from');

  const down = arrowShape(registry['arrow-down']);
  assert.equal(down.tip[1], down.bottom, 'arrow-down points at the bottom edge of its box');
  assert.ok(down.tip[1] > down.top, '…which is where the bottom band sits');
  assert.notEqual(right.tip.join(','), down.tip.join(','),
    'the two controls face different ways, so the group reads as travel and not as one repeated icon');
});

test('a placement offers an arrow only where it is not a no-op and only for an edge this build draws', () => {
  const { document } = loadApp();
  // Bottom placement: D6's `← → fold` at the right end of the band. No down arrow — the box is
  // already on the bottom edge. Both edge arrows are on offer now that ticket 07 draws a left strip
  // too: which edges exist is the stylesheet's answer, and the group only ever asks for drawn ones.
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    'the bottom band offers both edges and the fold');

  // In a strip there is no arrow for the edge it is already on: clicking it would be a no-op. What is
  // left is the arrow across to the other edge, the way back down, and the fold.
  toRightEdge(document);
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'the right strip offers the way across to the left edge, the way back to the bottom, and the fold');
  toLeftEdge(document);
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    'and the left strip mirrors it: the way across to the right edge, the way back down, and the fold');

  // Folded, D13 keeps the expand control the only thing the band shows: no arrow at all.
  clickFold(document);
  assert.deepEqual(groupControls(document), ['expand'],
    'a folded strip holds its one expand control and nothing else');

  // Every placement a control can reach is a placement the stylesheet draws, which is the same fact
  // stated from the other side: no click can move the marker somewhere nothing positions. Rewritten
  // for ticket 07 rather than left standing on the old gate: this check used to pass in part by
  // asserting that no `left` rule existed while no arrow offered one, and 07 is the ticket that draws
  // the left strip — so it now asks that every placement the marker can hold has rules that draw it.
  const css = screenStyles();
  for (const place of PLACEMENTS) {
    assert.ok(
      rulesMentioning(css, `[data-place="${place}"]`).length,
      `${place} placement has rules that draw it`,
    );
  }
});

test('both travel arrows are icon-only and named by D8 in tooltip and accessible name alike', () => {
  const { document } = loadApp();
  // The band offers the way out; the strip offers the way back. Each face is read in the placement
  // that offers it, because the control does not exist in the other one.
  assert.deepEqual(controlFace(document, 'arrow-right'), arrowFaceFor('arrow-right'),
    'the right arrow: title, accessible name, drawn icon and no text at all — it is named entirely by '
    + 'its two verbatim names');
  toRightEdge(document);
  assert.equal(livePlacement(document), 'right', 'and the return control lives in the strip');
  assert.deepEqual(controlFace(document, 'arrow-down'), arrowFaceFor('arrow-down'),
    'the same icon-only treatment, named by the same pair of verbatim words');
});

test('one click on the right arrow moves the toolbox to the right edge, and moves nothing else', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const toolbox = addToolbox(document);
  const fold = foldControl(document);
  const last = topSections(document).at(-1);
  const caret = document.activeElement; // the title the add left focused

  toRightEdge(document);

  assert.equal(livePlacement(document), 'right', 'the marker names the edge placement');
  // D1: an edge placement restyles the toolbox and nothing else. It is the same element, still a
  // direct child of the evidence root, still after the last top-level section — which is what keeps
  // the + section insert, the drag gap list and the sibling-order family valid untouched.
  assert.equal(addToolbox(document), toolbox, 'the strip is the very element the band was');
  assert.equal(toolbox.parentElement, document.getElementById('evidence'),
    'never re-parented to the page root to make it page-fixed');
  assert.equal(last.nextElementSibling, toolbox, 'still after the last top-level section');
  assert.equal(document.querySelectorAll('[data-add-toolbox]').length, 1, 'one add toolbox');
  assert.equal(document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'one placement group');
  assert.equal(document.querySelectorAll('[data-place]').length, 1, 'one placement marker in the document');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'and no content on the way');
  assert.equal(foldControl(document), fold, 'the fold control is not rebuilt by the move');
  assert.equal(document.activeElement, caret,
    'and the click leaves the author\'s caret exactly where it was — no new control takes the focus');
});

test('the strip keeps all nine tools with their labels and each tool\'s shortcut hint', () => {
  const { document } = loadApp();
  const onTheBand = toolFaces(document);

  toRightEdge(document);

  // D9: "the strip is the toolbox, not a shrunken copy of it". Every tool is still there, in the
  // same order, with the same label text, the same shortcut hint and the same tooltip.
  assert.deepEqual(toolFaces(document), onTheBand,
    'the nine tools are word-for-word what they were on the band');
  assert.equal(toolButtons(addToolbox(document)).length, TOOL_ORDER.length, 'nine direct-child tools, as ever');
  for (const face of toolFaces(document)) {
    assert.ok(face.label, `${face.action} still shows its label in the strip`);
    assert.ok(TOOL_ORDER.includes(face.action), `${face.action} answers a key of its own`);
    assert.equal(face.hint, `Ctrl+${ADD_SHORTCUT_KEYS[face.action]}`,
      `${face.action} still shows its shortcut hint in the strip, naming the key the app answers`);
  }
});

test('in the strip the group sits at the bottom of the column, arrows between the content and the fold', () => {
  const { document } = loadApp();
  toRightEdge(document);
  const group = placementGroup(document);

  // The order the toolbox holds its controls in is the order they are drawn in, in every placement:
  // D6 puts the fold at the outer end and the travel arrows between it and the content, and the
  // stylesheet runs the row in that direction rather than re-ordering anything.
  assert.deepEqual(
    groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'the left arrow, then the down control, then the fold closes the row',
  );
  assert.equal(addToolbox(document).lastElementChild, group,
    'the group is the last thing in the column, so it sits below the tools');
});

test('the down control gives the bottom band back, and the round trip leaves the toolbox where it was', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const toolbox = addToolbox(document);
  const fold = foldControl(document);
  const last = topSections(document).at(-1);
  const before = toolFaces(document);
  const caret = document.activeElement;

  toRightEdge(document);
  assert.equal(livePlacement(document), 'right', 'there');
  toBottomBand(document);

  assert.equal(livePlacement(document), 'bottom', 'and back: the marker is the band again');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    'with both edge arrows offered again, since neither one is a no-op from the band');
  assert.equal(addToolbox(document), toolbox, 'the same toolbox element throughout');
  assert.equal(foldControl(document), fold, 'and the same fold control — rewritten, never rebuilt');
  assert.equal(last.nextElementSibling, toolbox, 'still after the last top-level section');
  assert.equal(toolbox.parentElement, document.getElementById('evidence'),
    'still a direct child of the evidence root');
  assert.deepEqual(toolFaces(document), before, 'with the nine tools exactly as they started');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'and nothing added on the round trip');
  assert.equal(document.activeElement, caret, 'and the round trip never moved the author\'s caret');
});

test('the fold control keeps working from the strip, and a folded strip is still one control', () => {
  const { document } = loadApp();
  toRightEdge(document);
  assert.equal(livePlacement(document), 'right', 'folded from the strip, not from the band');

  clickFold(document);

  assert.equal(livePlacement(document), 'hidden', 'the fold is a placement, whichever edge it is reached from');
  assert.deepEqual(groupControls(document), ['expand'], 'and one control is all that is left of it');
  assert.deepEqual(foldFace(document), foldFaceFor('expand'),
    'facing outward, with the collapsed state reported');

  clickFold(document);
  assert.equal(livePlacement(document), 'bottom',
    'expanding brings the band back at the bottom, the placement every load starts at');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    'and the group offers both edge arrows again');
});

test('a toolbox rebuilt while the strip is out comes back on the right edge, with the strip\'s controls', () => {
  const { document } = loadApp();
  toRightEdge(document);
  const before = addToolbox(document);

  endAddAction(document, 'add-section-top');

  const after = addToolbox(document);
  assert.notEqual(after, before, 'the add really rebuilt the toolbox');
  assert.equal(placement(after), 'right', 'the rebuilt strip carries the placement the author chose');
  assert.equal(topSections(document).at(-1).nextElementSibling, after,
    'and it sits where a rebuilt toolbox always sits, after the last top-level section');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'the rebuilt group offers the strip\'s controls, not the band\'s',
  );
});

test('the travel arrows belong to the add toolbox, like its fold control', () => {
  const { document } = loadApp();
  // The arrow verbs are the placement group's. A control of the same name on any other surface is
  // not a placement control, and must leave the toolbox on the edge it is on.
  endAddAction(document, 'arrow-right');
  const stray = document.createElement('button');
  stray.dataset.action = 'arrow-down';
  stray.title = 'Scroll this section to the bottom';
  addFirstSection(document).appendChild(stray);

  stray.click();

  assert.equal(livePlacement(document), 'right', 'a travel arrow outside the add toolbox moves nothing');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'and the strip keeps the controls it had');
});

test('the strip reserves nothing at the end of the scroll, and the band\'s reservation comes back with it', () => {
  const { document } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 154 };
    },
  });
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'open at the bottom, the band reserves its own height',
  );

  toRightEdge(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '0px',
    'D3/D18: a strip down the side reserves nothing at the end of the document scroll',
  );

  toBottomBand(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'and the reservation returns with the band',
  );
});

test('moving the toolbox to the right edge changes not one byte of the saved file', async () => {
  const band = loadApp();
  endAddAction(band.document, 'add-section-top');
  band.document.getElementById('save-btn').click();
  const bandBytes = await downloadText(band.downloads.find((d) => d.name));

  const strip = loadApp();
  endAddAction(strip.document, 'add-section-top');
  toRightEdge(strip.document);
  assert.equal(livePlacement(strip.document), 'right', 'the live document is on the right edge before the save');
  strip.document.getElementById('save-btn').click();
  const stripBytes = await downloadText(strip.downloads.find((d) => d.name));

  // D19: a placement change and a save are unrelated events.
  assert.equal(stripBytes, bandBytes, 'the right edge changes not one byte of the saved file');

  const saved = savedDocument(stripBytes);
  assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 1, 'the added section is in the file');
  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'no element carries a placement marker');
  assert.equal(saved.querySelectorAll('.ev-add-toolbox-group').length, 0, 'no placement group');
  assert.equal(
    saved.querySelectorAll('button[data-action="arrow-right"], button[data-action="arrow-down"]').length,
    0, 'no travel arrow',
  );
  const paths = [...saved.querySelectorAll('svg.ev-action-icon > path')]
    .map((path) => path.getAttribute('d'));
  const registry = iconRegistry(appSource());
  assert.ok(!paths.includes(registry['arrow-right']), 'the right-arrow icon never reached the file');
  assert.ok(!paths.includes(registry['arrow-down']), 'nor did the return arrow');
});

// --- the strip, in the stylesheet ---------------------------------------------

test('the right placement is page-fixed to the page\'s right edge, inset by the gutter and centred between its insets', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, RIGHT);
  // Page-fixed, not sticky: the strip stays put while the document scrolls, and unlike the bottom
  // band it cannot inherit its inset from the content column it sits in, because a fixed box's
  // containing block is the viewport. So this rule names the gutter itself.
  assert.match(strip, /position:\s*fixed/, 'the strip is pinned to the page, not to the document scroll');
  assert.match(strip, /right:\s*var\(--ev-page-gutter\)/, 'inset from the page\'s right edge by the page gutter');
  // Ticket 15 (D9): the strip holds the page's whole height less two gutters — its **region** — and the
  // two vertical insets are what name it. Pinning both is what pins the centring decision: a strip that
  // names only a top inset hangs from the top of the page whatever else it does.
  assert.match(strip, /top:\s*var\(--ev-page-gutter\)/,
    'inset from the top by the page gutter, which is the region\'s top edge');
  assert.match(strip, /bottom:\s*var\(--ev-page-gutter\)/,
    'and from the bottom by the same gutter, which is its bottom edge: the strip is centred in the box '
    + 'between the two, and a strip too long for it fills that box instead of running off the page');

  // The fixed positioning belongs to the edge placements alone: nothing the placements share, and
  // nothing the bottom band or a folded band says, may lift the toolbox out of the document scroll.
  // Extended for ticket 07, which adds the second page-fixed placement and leaves the bottom and
  // hidden rules sticky, exactly where their own checks pin them.
  assert.deepEqual(
    rulesMentioning(css, '.ev-end-add-toolbox')
      .filter((rule) => /position:\s*fixed/.test(rule.body))
      .map((rule) => rule.selector).sort(),
    [LEFT, RIGHT].sort(),
    'the two edge placements are page-fixed, and no other toolbox rule is',
  );
});

test('the strip is capped at the one region measure it is centred in, and scrolls internally', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, RIGHT);

  // 15 (D9): the box a strip centres in and the box it is capped to are the same box — the viewport less
  // two page gutters — so they are stated once, as one of the toolbox's own measures, and read from there.
  // Two arithmetic expressions in two rules are the way a centred strip and a capped strip start to mean
  // different heights.
  const region = declarations(stylesheetRule(css, TOOLBOX), '--ev-add-toolbox-edge-region');
  assert.equal(region.length, 1,
    'the toolbox states its edge region once, on the rule every placement shares');
  assert.match(region[0], /^calc\(/,
    'the region is derived from the viewport and the gutter rather than typed as a length');
  assert.match(region[0], /100vh/, 'from the viewport height');
  assert.match(region[0], /2\s*\*\s*var\(--ev-page-gutter\)|var\(--ev-page-gutter\)\s*\*\s*2/,
    'less two page gutters — the same token both vertical insets are written with, so the insets and the '
    + 'cap cannot disagree about the box');

  const cap = declarations(strip, 'max-height');
  assert.equal(cap.length, 1, 'the strip names one height cap');
  assert.deepEqual(cap, ['var(--ev-add-toolbox-edge-region)'],
    'and it reads the region rather than restating the arithmetic');
  assert.doesNotMatch(strip, /max-height:\s*\d+(\.\d+)?px/, 'the cap is not a hand-tuned length');
  assert.match(strip, /overflow-y:\s*auto/,
    'D9: a short window scrolls the strip instead of losing its last tool');
});

test('the strip keeps the page-surface fill and the bottom band\'s stacking level', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, RIGHT);
  // The opaque page-surface fill lives in the rule every placement shares; the strip takes it and
  // does not restate it, which is what keeps content under it covered rather than ghosted (D4).
  assert.deepEqual(declarations(strip, 'background'), [],
    'the strip names no fill of its own, so it paints with the page surface every placement uses');
  assert.equal(zIndex(strip), zIndex(stylesheetRule(css, BAND)),
    'and it sits in the same stacking band as the bottom band');
  const level = zIndex(strip);
  assert.ok(level > zIndex(stylesheetRule(css, TOOLBAR)), `above the sticky toolbar (${level} over the toolbar's)`);
  assert.ok(level < zIndex(stylesheetRule(css, TOC_PANEL)), 'below the table-of-contents panel');
  assert.ok(level < zIndex(stylesheetRule(css, HELP_PANEL)), 'below the help panel');
});

test('the strip\'s tools run down the edge and the group lies across the bottom of the column', () => {
  const css = screenStyles();
  assert.match(
    stylesheetRule(css, RIGHT),
    /flex-direction:\s*column/,
    'the tools stack down the edge, so the group — the toolbox\'s last child — falls below them',
  );
  // D6: in the right placement the group is a row: `↓ fold`, with the fold at the outer end. The
  // group's own rule is a column for the band, and this placement turns it.
  const stripGroup = stylesheetRule(css, RIGHT_GROUP);
  assert.match(stripGroup, /flex-direction:\s*row/, 'the group is a row across the bottom of the strip');
  assert.doesNotMatch(stripGroup, /position:/,
    'and it is flowed to the bottom of the column, not pinned there — the column above puts it there');
  assert.match(stylesheetRule(css, GROUP), /flex-direction:\s*column/,
    'the group stays a column everywhere the placement says nothing about it');
});

test('nothing in the right placement shrinks the toolbox to icons or reflows the page around it', () => {
  const css = screenStyles();
  // Read on screen, print aside: paper is exactly where the toolbox is meant to disappear, and ticket 11
  // states that per placement (D16). "The strip takes nothing away from its own content" is a statement
  // about the placement's drawing, and the print hiding rule is pinned by the printing section below and
  // by the print suite.
  const rules = rulesMentioning(withoutBlocks(css, PRINT_BLOCK), '[data-place="right"]');
  for (const rule of rules) {
    // D9: the strip is the toolbox. Nothing about the edge placement hides a label, a shortcut hint
    // or a tool, shrinks a font, or clips what does not fit.
    assert.doesNotMatch(
      rule.body,
      /display:\s*none|visibility:|opacity:|clip|text-overflow|font-size:|overflow-x:/,
      `${rule.selector} takes nothing away from the toolbox's own content`,
    );
  }
  // D18: an edge strip may cover content, and no mechanism is added for that. Nothing narrows the
  // content column, reserves a lane for the strip, or restates the page's gutters because of it. Stated
  // by scope: every rule the placement turns out keys the toolbox and nothing else, so no other element
  // on the page can be told to move by the strip being out — and the content column's own rule still
  // names the one width variable the page lays out from.
  for (const rule of rules) {
    assert.match(rule.selector, /^#evidence > \.ev-end-add-toolbox/,
      `${rule.selector} keys the toolbox alone: nothing else on the page is told anything about the strip`);
  }
  assert.match(stylesheetRule(css, '#evidence'), /width:\s*var\(--ev-content-column-width\)/,
    'the content column is not narrowed by the strip');
  assert.deepEqual(
    rules.filter((rule) => /grid-template|margin-right|margin-left|padding-right|position:\s*(absolute|sticky)/
      .test(rule.body)),
    [],
    'and no reflow lane or new pinning is introduced against the covering',
  );
});

test('the band keeps itself tall enough to cover the group it pins, control by control', () => {
  const css = screenStyles();
  const { document } = loadApp();
  const band = stylesheetRule(css, BAND);

  // A second control in the group's column costs the band the height of a control — and the band's
  // opaque fill (D4) has to cover the control it holds, or content shows through the gap between
  // them. The pinned group contributes nothing to the band's height, so the band states what its
  // column measures and keeps itself at least that tall.
  const count = declarations(band, '--ev-add-toolbox-group-controls');
  // The live document is where that number comes from: the fold, plus one arrow per edge the
  // placement offers. A placement that gained a control the band had not counted would draw it
  // outside the band's own fill — which is exactly what ticket 07 must not forget.
  assert.equal(count.length, 1, 'the band names how many controls its placement group holds');
  assert.equal(Number(count[0]), groupControls(document).length,
    'and it counts the controls the band really holds');

  const floor = declarations(band, 'min-height');
  assert.equal(floor.length, 1, 'so the band keeps a height floor of its own');
  assert.match(floor[0], /calc\(/, 'derived in a calc(), not written out');
  assert.ok(floor[0].includes('var(--ev-add-toolbox-group-controls)'),
    'sized from that count of controls');
  for (const token of ['--ev-add-toolbox-control-size', '--ev-add-toolbox-group-gap',
    '--ev-add-toolbox-padding', '--ev-add-toolbox-border']) {
    assert.ok(floor[0].includes(`var(${token})`), `sized with ${token}`);
    assert.ok(declarations(stylesheetRule(css, TOOLBOX), token).length,
      `${token} is stated once, on the toolbox every placement shares`);
  }
  assert.doesNotMatch(floor[0], /\b\d+(\.\d+)?px\b/, 'and states no length of its own to drift');

  // The other half of the same promise: the column grows downwards, never sideways, so the band's
  // one-control-wide gutter is right whatever the group holds, and the tools beside it keep exactly the
  // lane they had. Read out of the gutter's own declaration, because the band's padding-right is the
  // only declaration that has to name one control: min-height below is free to name two.
  const [gutter] = declarations(band, 'padding-right');
  assert.match(gutter, /^calc\(/, 'the gutter is derived from the group, not a length typed by hand');
  assert.equal(gutter.split('var(--ev-add-toolbox-control-size)').length - 1, 1,
    'one control wide, whatever the count is: the group\'s controls stack downwards rather than widening '
    + 'it, so a second edge costs the band height and not gutter');
  assert.ok(gutter.includes('var(--ev-add-toolbox-group-inset)'), 'plus the inset the group is pinned by');
  assert.doesNotMatch(stylesheetRule(css, BOTTOM_GROUP), /flex-direction:\s*row/,
    'the band\'s group stays the column D6 draws it as, however many controls join it');
  assert.equal(
    declarations(stylesheetRule(css, CONTROL), 'box-sizing')[0],
    'border-box',
    'and the control size is the whole control, so the count above is the height the column takes',
  );
});

// ---------------------------------------------------------------------------
// The left edge strip (ticket 07, spec D6, D7, D8, D9, D15, D18)
// ---------------------------------------------------------------------------
//
// The choice of edge is the author's, not fixed. A left-pointing arrow joins the bottom band's
// group beside the right one; the right strip gains its own left arrow, so an author can cross from
// one edge to the other without going back through the bottom; and the strip that results is the
// same toolbox drawn down the left edge of the page — inset from the left boundary of the *content
// area*, past the table-of-contents panel's width by the page gutter, so the strip and the panel
// never fight for the same pixels and the panel's own stacking is left alone (D9). At the narrow
// breakpoint the panel's width variable is already 0px, so that same inset reduces to the plain page
// gutter with no rule of its own and no placement chosen by any width (D15).
//
// The two seams again. The live document answers which controls each placement holds, what every
// click does to the marker, and what a rebuild re-stamps; the rule text answers where the left strip
// would be drawn. That the strip's left edge really lands just past a real panel, holds that ground
// through a real scroll, and reduces to one gutter once the panel is gone is layout: it is measured
// in add-toolbox-placement.chromium.js and asserted nowhere here.

test('the left arrow joins the action icon registry as the right arrow seen from the other side', () => {
  const registry = iconRegistry(appSource());
  assert.ok(registry['arrow-left'], 'arrow-left has an entry in the action icon registry');
  const coordinates = pathSegments(registry['arrow-left'])
    .flatMap((segment) => segment.split(' ').flatMap((point) => point.split(',').map(Number)));
  assert.ok(coordinates.length >= 6, 'arrow-left is drawn from a shaft and a head');
  assert.ok(coordinates.every((value) => value >= 0 && value <= 16),
    "arrow-left stays on the registry's 16-unit grid");

  const left = arrowShape(registry['arrow-left']);
  const right = arrowShape(registry['arrow-right']);
  const down = arrowShape(registry['arrow-down']);
  assert.deepEqual([left.shafts, left.heads], [1, 2],
    'one shaft with two head strokes, like every other arrow in the app');
  assert.equal(Math.round(left.right - left.left), Math.round(right.right - right.left),
    'the two edge arrows are the same length, so the pair reads as travel to either side');
  assert.equal(left.tip[0], left.left, 'and the left arrow points at the left edge of its box');
  assert.ok(left.tip[0] < left.right, '…away from the content, which is the way the strip lies');
  assert.deepEqual([left.left, left.right, left.top, left.bottom],
    [right.left, right.right, right.top, right.bottom],
    'the pair occupies the same box — one arrow turned around, not a different drawing');
  assert.notEqual(left.tip.join(','), right.tip.join(','),
    'and they point opposite ways, which is what makes them read as an edge and its mirror');
  assert.equal(left.shafts, down.shafts, 'all three travel arrows share one drawing style');

  const { document } = loadApp();
  const icon = iconOf(document, 'arrow-left');
  const tool = toolButtons(addToolbox(document))[0].querySelector(':scope > .ev-action-icon');
  for (const attribute of ['class', 'viewBox', 'width', 'height', 'fill', 'stroke',
    'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'aria-hidden', 'focusable']) {
    assert.equal(icon.getAttribute(attribute), tool.getAttribute(attribute),
      `the arrow-left icon matches an existing tool icon on ${attribute}`);
  }
  assert.ok(icon.hasAttribute('data-chrome'), 'the arrow-left icon is transient chrome like every other');
  assert.equal(icon.querySelector(':scope > path').getAttribute('d'), registry['arrow-left'],
    "and the drawn arrow-left icon is the registry's path, not a copy of it");
});

test('the left arrow is icon-only and named by the same sentence from both surfaces', () => {
  const { document } = loadApp();
  assert.deepEqual(controlFace(document, 'arrow-left'), arrowFaceFor('arrow-left'),
    'in the bottom band: title, accessible name, drawn icon and no text at all');
  const fromTheBand = controlFace(document, 'arrow-left');

  toRightEdge(document);

  assert.deepEqual(controlFace(document, 'arrow-left'), fromTheBand,
    "and the very same face in the right strip — D8's left-edge sentence in both places, so crossing "
    + 'edges is one action whichever way the author came from');
  assert.equal(controlFace(document, 'arrow-left').drawn, iconRegistry(appSource())['arrow-left'],
    'with the left arrow drawn in the strip too, not a placeholder');
});

test('the bottom band gains a left arrow beside the right one, in D6\'s order', () => {
  const { document } = loadApp();
  const group = placementGroup(document);
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    "the band's column reads the left arrow, the right arrow, then the fold");
  assert.equal(addToolbox(document).lastElementChild, group,
    'and the group is still the last thing in the band, at its right end');
  const [leftArrow] = [...group.querySelectorAll(':scope > button')];
  assert.equal(leftArrow.dataset.action, 'arrow-left',
    'the left arrow is a control of the placement group, never one of the tools');
  assert.deepEqual(toolButtons(addToolbox(document)).map((button) => button.dataset.action), TOOL_ORDER,
    'and the nine tools are still exactly the nine tools');
});

test('the right strip gains its left arrow, so edges cross without going back through the bottom', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const toolbox = addToolbox(document);

  toRightEdge(document);
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'the right strip offers the way across to the left edge, the way back down, and the fold');

  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left', 'one click crosses to the left edge');
  assert.equal(addToolbox(document), toolbox, 'the same element, restyled (D1)');
  assert.equal(toolbox.parentElement, document.getElementById('evidence'), 'never re-parented');
  assert.equal(topSections(document).at(-1).nextElementSibling, toolbox,
    'still after the last top-level section');
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    'and there is no left arrow on the left edge: that click would be a no-op');

  endAddAction(document, 'arrow-right');
  assert.equal(livePlacement(document), 'right', 'and the other arrow takes it back across');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'with the left arrow offered again, since the toolbox is no longer on that edge');
  assert.equal(document.querySelectorAll('[data-add-toolbox]').length, 1,
    'every round trip leaves exactly one toolbox, in exactly one placement');
  assert.equal(document.querySelectorAll('[data-place]').length, 1, 'and one placement marker');
  assert.equal(document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'and one placement group');
});

test('the group holds the same controls in the same order however the author reached the edge', () => {
  const { document } = loadApp();

  toLeftEdge(document);
  const onTheLeft = groupControls(document);
  assert.deepEqual(onTheLeft, ['arrow-right', 'arrow-down', 'collapse'],
    'band to left edge: the right arrow, then the down control, then the fold');

  toRightEdge(document);
  toLeftEdge(document);
  assert.deepEqual(groupControls(document), onTheLeft,
    'and arriving at the left edge by crossing over from the right strip holds the same three in the '
    + 'same order. D6\'s rows — `← ↓ fold` and `fold ↓ →` — are drawn from the order the group holds, '
    + 'so that order has to answer the placement and not the route taken to it.');

  toRightEdge(document);
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-down', 'collapse'],
    'the right strip reads the same from either side');

  toLeftEdge(document);
  toRightEdge(document);
  assert.equal(placementGroup(document).querySelectorAll(':scope > button').length, 3,
    'and crossing back and forth never leaves a second copy of a control in the group');
});

test('a placement change keeps the controls it keeps as the same elements in the same slots', () => {
  const { document } = loadApp();

  // D14 cares about this beyond the fold: lifting an element out of the page and putting it back down
  // is enough to drop the focus from it, so a control that a placement keeps where it is must not be
  // touched on the way to the placement that keeps it.
  const asBand = placementGroup(document).querySelectorAll(':scope > button');
  const stays = [...asBand].filter((control) => control.dataset.action === 'arrow-left')[0];
  assert.ok(stays, 'the band offers a left arrow, and the right strip keeps that arrow');
  const moves = [...asBand].filter((control) => control.dataset.action === 'arrow-right')[0];
  assert.ok(moves, 'and offers a right arrow, which the right strip has no use for');

  // The focus is put on the control that stays. The one clicked is the one being taken away: a control
  // removed from the page drops its focus, and that part of the move is ticket 14's to settle.
  stays.focus();
  assert.equal(document.activeElement, stays, 'the author is on the arrow the next placement keeps');

  moves.click();
  const asStrip = placementGroup(document).querySelectorAll(':scope > button');
  assert.deepEqual([...asStrip].map((control) => control.dataset.action), ['arrow-left', 'arrow-down', 'collapse'],
    'the right strip holds the kept arrow first, then the control back to the band, then the fold');
  assert.ok([...asStrip].includes(stays), 'and the kept arrow is the same element, not a fresh copy of it');
  assert.equal(document.activeElement, stays,
    'still holding the focus: the rest of the group moved around it without taking the author off it');
});

test('one click on the left arrow moves the toolbox to the left edge, and moves nothing else', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const toolbox = addToolbox(document);
  const fold = foldControl(document);
  const last = topSections(document).at(-1);
  const caret = document.activeElement;

  toLeftEdge(document);

  assert.equal(livePlacement(document), 'left', 'the marker names the left edge placement');
  assert.equal(addToolbox(document), toolbox, 'the left strip is the very element the band was');
  assert.equal(toolbox.parentElement, document.getElementById('evidence'),
    'never re-parented to the page root to make it page-fixed');
  assert.equal(last.nextElementSibling, toolbox, 'still after the last top-level section');
  assert.equal(document.querySelectorAll('[data-add-toolbox]').length, 1, 'one add toolbox');
  assert.equal(document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'one placement group');
  assert.equal(document.querySelectorAll('[data-place]').length, 1, 'one placement marker in the document');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1, 'and no content on the way');
  assert.equal(foldControl(document), fold, 'the fold control is not rebuilt by the move');
  assert.equal(document.activeElement, caret,
    "and the click leaves the author's caret exactly where it was");
});

test('the left strip keeps all nine tools with their labels and each tool\'s shortcut hint', () => {
  const { document } = loadApp();
  const onTheBand = toolFaces(document);

  toLeftEdge(document);

  assert.deepEqual(toolFaces(document), onTheBand,
    'the nine tools are word-for-word what they were on the band — the strip is the toolbox (D9)');
  assert.equal(toolButtons(addToolbox(document)).length, TOOL_ORDER.length, 'nine direct-child tools, as ever');
  for (const face of toolFaces(document)) {
    assert.ok(face.label, `${face.action} still shows its label in the left strip`);
    assert.ok(TOOL_ORDER.includes(face.action), `${face.action} answers a key of its own`);
    assert.equal(face.hint, `Ctrl+${ADD_SHORTCUT_KEYS[face.action]}`,
      `${face.action} still shows its shortcut hint in the left strip, naming the key the app answers`);
  }
});

test('in the left strip the group sits at the bottom of the column, folded end outermost', () => {
  const { document } = loadApp();
  toLeftEdge(document);
  const group = placementGroup(document);

  // D6: `fold ↓ →` across the bottom of a left strip — the fold at the outer (left) end with the
  // travel arrows between it and the content. The toolbox keeps holding the fold last, so this is
  // the one placement whose row reads in reverse: reversing the row is a stylesheet fact, while
  // re-ordering the children would move the control out from under the author's focus (D14).
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    'the toolbox holds the right arrow, then the way down, then the fold');
  assert.equal(addToolbox(document).lastElementChild, group,
    'the group is the last thing in the column, so it sits below the tools');

  const css = screenStyles();
  assert.match(stylesheetRule(css, LEFT_GROUP), /flex-direction:\s*row-reverse/,
    'the left placement reverses the row, which puts the fold at the outer (left) end and the arrows '
    + "between it and the content without touching the toolbox's children");
  assert.doesNotMatch(stylesheetRule(css, LEFT_GROUP), /position:/,
    'and the group is flowed to the bottom of the column, not pinned there');
});

test('the down control gives the bottom band back from the left edge, and the round trip leaves nothing behind', () => {
  const { document } = loadApp();
  endAddAction(document, 'add-section-top');
  const toolbox = addToolbox(document);
  const fold = foldControl(document);
  const last = topSections(document).at(-1);
  const before = toolFaces(document);
  const caret = document.activeElement;

  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left', 'there');
  toBottomBand(document);

  assert.equal(livePlacement(document), 'bottom', 'and back: the marker is the band again');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    'with the left-edge arrow offered again, since it is no longer a no-op');
  assert.equal(addToolbox(document), toolbox, 'the same toolbox element throughout');
  assert.equal(foldControl(document), fold, 'and the same fold control — rewritten, never rebuilt');
  assert.equal(last.nextElementSibling, toolbox, 'still after the last top-level section');
  assert.equal(toolbox.parentElement, document.getElementById('evidence'),
    'still a direct child of the evidence root');
  assert.deepEqual(toolFaces(document), before, 'with the nine tools exactly as they started');
  assert.equal(document.querySelectorAll('#evidence > .ev-section').length, 1,
    'and nothing was added on the round trip');
  assert.equal(document.activeElement, caret, "and the round trip never moved the author's caret");
});

test('the fold control keeps working from the left strip, and a folded left strip is still one control', () => {
  const { document } = loadApp();
  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left', 'folded from the left strip, not from the band');

  clickFold(document);

  assert.equal(livePlacement(document), 'hidden',
    'the fold is a placement, whichever edge it is reached from');
  assert.deepEqual(groupControls(document), ['expand'], 'and one control is all that is left of it');
  assert.deepEqual(foldFace(document), foldFaceFor('expand'),
    'facing outward, with the collapsed state reported');
  assert.equal(document.querySelectorAll('[data-add-toolbox]').length, 1,
    'folding leaves exactly one toolbox, in exactly one placement');

  clickFold(document);
  assert.equal(livePlacement(document), 'bottom',
    'and expanding answers with the bottom band, the target ticket 05 pinned for expand — reached '
    + 'from the left edge here, which is the fold working from either edge, not a memory of it');
  assert.deepEqual(groupControls(document), ['arrow-left', 'arrow-right', 'collapse'],
    'with the group offering both edges again, so one more click gets the author back to the left');
  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left', 'and that click lands on the left edge once more');
});

test('a toolbox rebuilt while the left strip is out comes back on the left edge, with its controls', () => {
  const { document } = loadApp();
  toLeftEdge(document);
  const before = addToolbox(document);

  endAddAction(document, 'add-section-top');

  const after = addToolbox(document);
  assert.notEqual(after, before, 'the add really rebuilt the toolbox');
  assert.equal(placement(after), 'left', 'the rebuilt strip carries the placement the author chose');
  assert.equal(topSections(document).at(-1).nextElementSibling, after,
    'and it sits where a rebuilt toolbox always sits, after the last top-level section');
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    "the rebuilt group offers the left strip's controls, not the band's");
});

test('the left arrow belongs to the add toolbox, like every other control of the group', () => {
  const { document } = loadApp();
  endAddAction(document, 'arrow-left');
  const stray = document.createElement('button');
  stray.dataset.action = 'arrow-left';
  stray.title = 'Scroll this section to its start';
  addFirstSection(document).appendChild(stray);

  stray.click();

  assert.equal(livePlacement(document), 'left', 'a travel arrow outside the add toolbox moves nothing');
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    'and the left strip keeps the controls it had');
});

test('the left strip reserves nothing at the end of the scroll, and the band\'s reservation comes back with it', () => {
  const { document } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 154 };
    },
  });
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'open at the bottom, the band reserves its own height',
  );

  toLeftEdge(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '0px',
    'D3/D18: a strip down the left reserves nothing at the end of the document scroll',
  );

  toBottomBand(document);
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '154px',
    'and the reservation returns with the band',
  );
});

test('moving the toolbox to the left edge changes not one byte of the saved file', async () => {
  const band = loadApp();
  endAddAction(band.document, 'add-section-top');
  band.document.getElementById('save-btn').click();
  const bandBytes = await downloadText(band.downloads.find((d) => d.name));

  const strip = loadApp();
  endAddAction(strip.document, 'add-section-top');
  toLeftEdge(strip.document);
  assert.equal(livePlacement(strip.document), 'left', 'the live document is on the left edge before the save');
  strip.document.getElementById('save-btn').click();
  const leftBytes = await downloadText(strip.downloads.find((d) => d.name));

  assert.equal(leftBytes, bandBytes, 'the left edge changes not one byte of the saved file');

  const saved = savedDocument(leftBytes);
  assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 1, 'the added section is in the file');
  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'no element carries a placement marker');
  assert.equal(saved.querySelectorAll('.ev-add-toolbox-group').length, 0, 'no placement group');
  assert.equal(
    saved.querySelectorAll(
      '[data-action="arrow-left"], [data-action="arrow-right"], [data-action="arrow-down"]',
    ).length,
    0, 'no travel arrow in either direction',
  );
  const paths = [...saved.querySelectorAll('svg.ev-action-icon > path')]
    .map((path) => path.getAttribute('d'));
  assert.ok(!paths.includes(iconRegistry(appSource())['arrow-left']),
    'the left-arrow icon never reached the file');
});

// --- the left strip, in the stylesheet -------------------------------------------

test('the left placement is page-fixed to the content area\'s left edge, past the panel and centred between its insets', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, LEFT);
  assert.match(strip, /position:\s*fixed/, 'the strip is pinned to the page, not to the document scroll');
  // D9: the inset is measured from the left boundary of the content area, not the viewport's left
  // edge — the panel's own width plus the page gutter, both named by the variables the page already
  // lays that boundary out from. The strip and the panel never take the same pixels, and the panel is
  // left to its own drawing and its own stacking.
  assert.match(strip, /left:\s*calc\(var\(--ev-toc-width\)\s*\+\s*var\(--ev-page-gutter\)\)/,
    "inset past the table-of-contents panel's width by the page gutter, out of the layout variables "
    + 'the page already uses for both');
  assert.doesNotMatch(strip, /left:\s*var\(--ev-page-gutter\)/,
    'the left strip is not inset from the viewport alone, which would tuck it under the panel');
  assert.match(strip, /top:\s*var\(--ev-page-gutter\)/,
    'inset from the top by the gutter, which is the region\'s top edge');
  assert.match(strip, /bottom:\s*var\(--ev-page-gutter\)/,
    'and from the bottom by the same gutter, so the left strip is centred in the same region the right one '
    + 'is, and is capped to it rather than hung from the top of the page (D9, 15)');
  assert.deepEqual(
    rulesMentioning(css, '.ev-end-add-toolbox')
      .filter((rule) => /position:\s*fixed/.test(rule.body))
      .map((rule) => rule.selector).sort(),
    [LEFT, RIGHT].sort(),
    'the two edge placements are the page-fixed ones, and neither the bottom band nor a folded band is',
  );
});

test('the left strip needs no rule of its own at the narrow breakpoint, where the panel\'s width is already zero', () => {
  const css = screenStyles();
  // The inset is a sum of two variables the page already keeps: the panel's width and the gutter. At
  // the narrow breakpoint the page takes that width to 0px and hides the panel, so the sum *is* the
  // gutter. And no width media block says a word about the toolbox, which is the same fact stated from
  // the other side, and is the only way D15's "no automatic placement change at any width" can be
  // pinned from rule text at all.
  const narrow = atRuleBody(css, '@media (max-width');
  assert.doesNotMatch(narrow, /ev-end-add-toolbox|data-place/,
    'no width media block mentions the toolbox, so no width changes its placement or its shape');
  assert.match(narrow, /--ev-toc-width:\s*0px/,
    "while the narrow block does take the panel's width to zero, which is what the inset reduces to");
  assert.match(stylesheetRule(css, LEFT), /left:\s*calc\(var\(--ev-toc-width\)/,
    "and it is the left strip's own rule that reads that variable, so it follows the panel down to 0px");
});

test('the panel keeps its own width and stacking, and the left strip is measured off the same variables', () => {
  const css = screenStyles();
  assert.match(stylesheetRule(css, TOC_PANEL), /width:\s*var\(--ev-toc-width\)/,
    "the panel's width is drawn from the variable the left strip's inset adds to the gutter");
  const [inset] = declarations(stylesheetRule(css, LEFT), 'left');
  assert.ok(inset.includes('var(--ev-toc-width)'), 'the inset names the panel-width variable');
  assert.ok(inset.includes('var(--ev-page-gutter)'), 'and the page-gutter variable');
  assert.doesNotMatch(inset, /\b\d+(\.\d+)?px\b/, 'and states no length of its own to drift from either');
  // "The panel's stacking is untouched": the panel still paints above the strip, and no rule the
  // left placement adds reaches past the toolbox to restyle it.
  assert.ok(zIndex(stylesheetRule(css, TOC_PANEL)) > zIndex(stylesheetRule(css, LEFT)),
    'the table-of-contents panel still wins against the strip');
  assert.deepEqual(
    rulesMentioning(css, '[data-place="left"]').filter((rule) => /toc|panel/.test(rule.selector)),
    [],
    'and no left-placement rule touches the panel at all',
  );
});

test('the left strip is capped at the one region measure it is centred in, and scrolls internally', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, LEFT);
  const cap = declarations(strip, 'max-height');
  assert.equal(cap.length, 1, 'the strip names one height cap');
  // 15 (D9): the cap is the region the strip is centred in, and the region is stated once for both edges —
  // so the left strip and the right one are centred in, and capped to, one and the same box.
  assert.deepEqual(cap, ['var(--ev-add-toolbox-edge-region)'],
    'and it reads that measure rather than restating the arithmetic');
  assert.deepEqual(cap, declarations(stylesheetRule(css, RIGHT), 'max-height'),
    'the same measure the right strip caps itself to');
  assert.doesNotMatch(strip, /max-height:\s*\d+(\.\d+)?px/, 'the cap is not a hand-tuned length');
  assert.match(strip, /overflow-y:\s*auto/,
    'D9: a short window scrolls the strip instead of losing its last tool');
  assert.match(strip, /width:\s*fit-content/, 'as wide as the labelled tools it carries, not the column');
});

test('the left strip keeps the page-surface fill and the bottom band\'s stacking level', () => {
  const css = screenStyles();
  const strip = stylesheetRule(css, LEFT);
  assert.deepEqual(declarations(strip, 'background'), [],
    'no fill of its own, so it paints with the opaque page surface every placement uses (D4)');
  assert.equal(zIndex(strip), zIndex(stylesheetRule(css, BAND)),
    'and it sits in the same stacking band as the bottom band');
  const level = zIndex(strip);
  assert.ok(level > zIndex(stylesheetRule(css, TOOLBAR)), `above the sticky toolbar (${level})`);
  assert.ok(level < zIndex(stylesheetRule(css, HELP_PANEL)), 'below the help panel');
});

test('the left strip runs its tools down the edge and lies its group across the bottom', () => {
  const css = screenStyles();
  assert.match(stylesheetRule(css, LEFT), /flex-direction:\s*column/,
    "the tools stack down the left edge, so the group — the toolbox's last child — falls below them");
  assert.match(stylesheetRule(css, LEFT), /flex-wrap:\s*nowrap/,
    'a wrapping column would grow a second stack of tools sideways, off the page');
  assert.match(stylesheetRule(css, LEFT_GROUP), /flex-direction:\s*row-reverse/,
    'and the group is a row across the bottom of that column, running outward from the fold');
  assert.match(stylesheetRule(css, GROUP), /flex-direction:\s*column/,
    'the placement-free group rule keeps it a column wherever the placement says nothing');
});

test('nothing in the left placement shrinks the toolbox to icons or reflows the page around it', () => {
  const css = screenStyles();
  // Screen again, print cut for ticket 11's per-placement hiding rule (D16): what this check guards is
  // that an edge *placement* on screen keeps the toolbox whole, not what paper does with it.
  const rules = rulesMentioning(withoutBlocks(css, PRINT_BLOCK), '[data-place="left"]');
  for (const rule of rules) {
    assert.doesNotMatch(
      rule.body,
      /display:\s*none|visibility:|opacity:|clip|text-overflow|font-size:|overflow-x:/,
      `${rule.selector} takes nothing away from the toolbox's own content (D9)`,
    );
    assert.match(rule.selector, /^#evidence > \.ev-end-add-toolbox/,
      `${rule.selector} keys the toolbox alone: nothing else on the page is told anything about the strip`);
  }
  assert.match(stylesheetRule(css, '#evidence'), /width:\s*var\(--ev-content-column-width\)/,
    'the content column is not narrowed for the strip (D18)');
  assert.deepEqual(
    rules.filter((rule) => /grid-template|margin-right|margin-left|padding-left|position:\s*(absolute|sticky)/
      .test(rule.body)),
    [],
    'and no reflow lane or new pinning is introduced against the covering',
  );
});

test('the bottom band counts the three controls its placement group now holds', () => {
  const css = screenStyles();
  const { document } = loadApp();
  const band = stylesheetRule(css, BAND);
  const [count] = declarations(band, '--ev-add-toolbox-group-controls');
  assert.equal(Number(count), 3, 'the band\'s column now holds the fold and both edge arrows');
  assert.equal(Number(count), groupControls(document).length,
    'and the count is the controls the band really holds: one per edge it can be sent to, plus the fold');
  const [gutter] = declarations(band, 'padding-right');
  assert.equal(gutter.split('var(--ev-add-toolbox-control-size)').length - 1, 1,
    'the gutter is still one control wide: a third control costs the band height, not gutter');
});

// ---------------------------------------------------------------------------
// The fade on a placement change (ticket 08, spec D12)
// ---------------------------------------------------------------------------
//
// Moving the toolbox may never send a column of buttons flying across the page the
// author is reading. It appears in its new place and fades up there, and under a
// reduced-motion request it does not fade at all. jsdom runs no transitions, so what
// this seam can pin is what the stylesheet says: the toolbox has one transition and it
// names opacity alone — no offset, no transform, no position, none of the properties
// that would carry it from the old edge to the new one — that transition is written for
// screen media, and the app's existing reduced-motion block turns it off. What only a
// real browser can measure, and what add-toolbox-placement.chromium.js measures, is that
// a placement change really leaves the toolbox visible and already in its new position.
//
// The one thing here that is not rule text is the hand-off. An element that never leaves
// the document has no property whose value a placement rule changes, so the script has to
// put the toolbox at the faded end of its own transition for the transition to fade from;
// that is read at the live-document seam off the element's own style attribute, which is
// also where "no fade state is left lying on the chrome" is pinned.

/** Properties that would move the toolbox between placements, so none may be transitioned (D12). */
const MOVE_IT = [
  'all', 'inset', 'top', 'bottom', 'left', 'right', 'transform', 'translate', 'transition', 'position',
  'width', 'height', 'margin', 'padding', 'gap', 'flex',
];

/** The toolbox's own fade duration, declared with the rest of its measures. */
const FADE_VARIABLE = '--ev-add-toolbox-fade';

/**
 * Every at-rule block whose header starts with this header, as { body, start, end } in
 * source order. The joined body is what "the rule exists somewhere" needs; a check that
 * has to say *which* block a rule is written in — the fade inside `@media screen`, its
 * off switch inside the block the rest of the app's motion is suppressed in — needs the
 * blocks one at a time, and needs their positions to say that a declaration is inside
 * one of them rather than merely beside one.
 */
function atRuleSpans(source, at) {
  const spans = atBlocksMatching(source, at);
  assert.ok(spans.length, `${at} appears in the stylesheet`);
  return spans;
}

const atRuleBodies = (source, at) => atRuleSpans(source, at).map((span) => span.body);

/** The screen-media rule that fades the toolbox in. */
const fadeRule = (css) => stylesheetRule(atRuleBody(css, '@media screen'), TOOLBOX);

test('a placement change transitions the toolbox\'s opacity and nothing that could move it', () => {
  const css = screenStyles();
  const fade = fadeRule(css);
  const transitions = declarations(fade, 'transition');
  assert.equal(transitions.length, 1, 'the toolbox is given exactly one transition');
  // D12: the fade, and only the fade. `all` would drag the placement's own geometry along
  // with it, and every property named below is one that would move the toolbox between the
  // old edge and the new one — the failure the ticket is about.
  assert.match(transitions[0], /^\s*opacity\b/, `the transition names opacity (${transitions[0]})`);
  // Every name below is a property that would carry the toolbox from the old edge to the new one.
  for (const property of MOVE_IT) {
    assert.doesNotMatch(transitions[0], new RegExp(`\\b${property}\\b`),
      `and the transition names no ${property} (${transitions[0]})`);
  }
  // No longhand hiding a second property behind the shorthand.
  assert.equal(declarations(fade, 'transition-property').length, 0, 'and no transition-property longhand');
  // The other way a toolbox could travel: a keyframed flight. Nothing in the placement
  // family animates anything, so the only motion a placement change can start is the fade.
  for (const rule of rulesMentioning(css, '.ev-end-add-toolbox')) {
    assert.doesNotMatch(rule.body, /\banimation/, `${rule.selector} runs no animation`);
  }
  // "Short", and sized from the toolbox's own measure rather than a number typed into the
  // rule that uses it.
  const duration = customProperty(css, TOOLBOX, FADE_VARIABLE);
  assert.match(duration, /^\d+(\.\d+)?ms$/, `the fade is one length of time (${duration})`);
  assert.ok(Number.parseInt(duration, 10) <= 400, `and it is short (${duration})`);
  assert.match(transitions[0], new RegExp(`var\\(${FADE_VARIABLE.replace(/-/g, '\\-')}\\)`),
    'the transition reads that measure, so the fade has one number to change');
});

test('the fade is written for screen media, and nowhere else', () => {
  const css = screenStyles();
  // D12 and D16: the fade belongs to the screen. The test of that is not that a screen rule exists
  // — one does — but that every opacity transition in the stylesheet sits inside a screen block, so
  // the toolbox cannot also be fading on the page's own canvas where no media query is watching.
  const fades = [...css.matchAll(/\btransition\s*:\s*opacity/g)].map((match) => match.index);
  assert.equal(fades.length, 1, 'the toolbox is given one opacity fade in the whole stylesheet');
  const screen = atRuleSpans(css, '@media screen');
  for (const at of fades) {
    assert.ok(
      screen.some((span) => at > span.start && at < span.end),
      'and it is written inside @media screen, not beside it',
    );
  }
  // Paper gets the toolbox absent, not the toolbox fading: the print rule that names it says one
  // thing and it is not a transition.
  const print = atRuleBody(css, '@media print');
  assert.match(stylesheetRule(print, '.ev-end-add-toolbox'), /display:\s*none\s*!important/,
    'the toolbox is still absent from print (D16)');
  assert.doesNotMatch(stylesheetRule(print, '.ev-end-add-toolbox'), /transition|animation|opacity/,
    'and print is asked to undo no motion it was never given');
});

test('the reduced-motion block the app already has turns the fade off', () => {
  const css = screenStyles();
  const blocks = atRuleBodies(css, '@media (prefers-reduced-motion: reduce)');
  // D12, second half, and the ticket's own restriction: the fade is suppressed inside the block the
  // app already suppresses its motion in, and not in a reduced-motion rule of the placement's own.
  const speaking = blocks.filter((body) => body.includes('ev-end-add-toolbox'));
  assert.equal(speaking.length, 1,
    `exactly one of the ${blocks.length} reduced-motion blocks speaks of the toolbox`);
  const [block] = speaking;
  assert.match(stylesheetRule(block, TOOLBOX), /transition:\s*none/,
    'and what it says is that the toolbox transitions nothing');
  assert.equal(declarations(stylesheetRule(block, TOOLBOX), 'transition').length, 1,
    'one declaration: the off switch, and nothing reintroduced beside it');
  // The same block, not a second one: the page and the help panel already lose their transitions
  // here, which is what makes this "obeying the same setting as the rest of the app" rather than a
  // separate promise the placement made on its own.
  assert.match(stylesheetRule(block, 'body'), /transition:\s*none/, 'the page loses its transitions here');
  assert.match(stylesheetRule(block, HELP_PANEL), /transition:\s*none/, 'and so does the help panel');
});

test('the fade takes nothing away from the controls it fades', () => {
  const css = screenStyles();
  // D12 with D14: mid-fade the toolbox is still on the page, in the tab order and under the pointer.
  // Opacity is the property that makes that safe; every property below would take the controls away
  // from the keyboard or the pointer for the length of the fade, and none of them appears anywhere
  // in the placement family. (The fold hides its nine tools by `display: none`, on purpose and by
  // name, in D13 — that is the placement that hides tools, not the fade that reveals the box.)
  assert.doesNotMatch(
    fadeRule(css),
    /display:|visibility:|pointer-events:|content-visibility:|\binert\b|\bopacity:\s*0\b/,
    'the fade rule itself hides nothing and disables nothing',
  );
  for (const rule of rulesMentioning(css, '.ev-end-add-toolbox')) {
    assert.doesNotMatch(
      rule.body,
      /visibility:|pointer-events:|content-visibility:|\binert\b/,
      `${rule.selector} never takes the toolbox or its controls out of the pointer's reach or the tab order`,
    );
    const foldHidesTools = rule.selector.includes('[data-place="hidden"]')
      || rule.selector.includes('.ev-end-add-toolbox,');
    if (foldHidesTools) continue;
    assert.doesNotMatch(rule.body, /display:\s*none/, `${rule.selector} keeps the toolbox drawn`);
  }
});

test('a placement change hands the toolbox a faded start and takes it back again', () => {
  // The half of D12 no rule text can pin. An element that never leaves the document has no property
  // whose value a placement rule changes — every placement draws it at full opacity — so the script
  // has to put it at the faded end of its own transition for the stylesheet to fade it up from there.
  // jsdom runs no transitions, so what this seam can see is the hand-off itself: every value the
  // toolbox's own style attribute held across the click, in order, and the one it is left holding.
  const { window, document } = loadApp();
  const toolbox = addToolbox(document);
  const observer = new window.MutationObserver(() => {});
  observer.observe(toolbox, { attributes: true, attributeOldValue: true, attributeFilter: ['style'] });

  endAddAction(document, 'arrow-right');
  const records = observer.takeRecords();
  assert.equal(livePlacement(document), 'right', 'the click moved the toolbox to the right edge');

  const states = records.map((record) => record.oldValue ?? '');
  states.push(toolbox.getAttribute('style') ?? '');
  assert.ok(
    states.some((style) => /opacity:\s*0\b/.test(style)),
    `the toolbox is written a faded start to fade up from (${states.join(' | ')})`,
  );
  assert.ok(
    states.some((style) => /transition:\s*none/.test(style)),
    `and it is written that start with the transition held off, so a placement change never starts by `
    + `fading the toolbox out of the place the author was reading it (${states.join(' | ')})`,
  );
  // Nothing lingers: the toolbox is chrome the author can look at, and it keeps no animation state,
  // no second placement and no second opacity of its own once the click has returned.
  assert.equal(states.at(-1), '', 'and once the click is over it carries no style of its own');
});

// ---------------------------------------------------------------------------
// The right-click toolbox over the band (ticket 09, spec D5)
// ---------------------------------------------------------------------------
//
// The add toolbox is always on screen, so the surface the author summons has to win where the two
// meet: a right-click over the pinned band — over an edge strip, or over content that has scrolled
// under either — opens a right-click toolbox that is fully visible and fully clickable (D5). That is
// decided by one number on each surface, and the number is a fact about the stylesheet, so it is
// pinned here; what the numbers produce at a real point over the band is measured in block 9 of
// add-toolbox-placement.chromium.js, which is the only place with layout.
//
// The chain the numbers have to make, ascending: document content, the sticky document toolbar, the
// add toolbox in whichever placement it is drawn, the right-click toolbox, the table-of-contents
// panel, the help panel, the help toggle. Raising the right-click toolbox above the add toolbox
// necessarily raises it above the toolbar too, which is the reversal D5 asks for and takes
// deliberately: the toolbar used to paint over a summoned toolbox, and it must not get it back.
// The three panels keep the levels they had before the add toolbox had one, and stay above it.

/** The right-click toolbox: the shared fixed panel the author right-clicks into. */
const PALETTE = '#evidence > .ev-section-palette';
/** The two neutral boxes that are all of that toolbox while it radiates open (0097). */
const PALETTE_MARKERS = '#evidence > .ev-section-palette > .ev-palette-placeholder';

/** Every rule that draws a placement of the add toolbox, and so claims its stacking level. A level
 *  that beat only the band would leave the right-click toolbox under an edge strip. */
const ADD_TOOLBOX_LEVELS = [BAND, RIGHT, LEFT, HIDDEN];

test('the right-click toolbox paints above the add toolbox in every placement', () => {
  const css = screenStyles();
  const levels = [
    [PALETTE, zIndex(stylesheetRule(css, PALETTE))],
    [PALETTE_MARKERS, zIndex(stylesheetRule(css, PALETTE_MARKERS))],
  ];
  // D5: both of the right-click toolbox's rules carry a level of their own. The panel is the toolbox
  // the author reads and clicks; the markers are the boxes that are all of it while it opens from its
  // horizontal seam, and they are painted by the same element in the same place — under the band, they
  // would be the part of the toolbox the author could not see.
  for (const [surface, level] of levels) {
    assert.ok(level > 0, `${surface} claims a stacking level of its own (measured: ${level})`);
    for (const rule of ADD_TOOLBOX_LEVELS) {
      const addToolbox = zIndex(stylesheetRule(css, rule));
      assert.ok(
        level > addToolbox,
        `D5: the right-click toolbox's ${surface} (${level}) paints over the add toolbox as ${rule} draws it (${addToolbox})`,
      );
    }
  }
});

test('the stacking levels of these surfaces are one ascending chain, with room to spare', () => {
  const css = screenStyles();
  const chain = [
    ['the sticky document toolbar', zIndex(stylesheetRule(css, TOOLBAR))],
    ['the add toolbox', zIndex(stylesheetRule(css, BAND))],
    ['the right-click toolbox', zIndex(stylesheetRule(css, PALETTE))],
    ['the table-of-contents panel', zIndex(stylesheetRule(css, TOC_PANEL))],
    ['the help panel', zIndex(stylesheetRule(css, HELP_PANEL))],
    ['the help toggle', zIndex(stylesheetRule(css, HELP_TOGGLE))],
  ];
  for (let i = 1; i < chain.length; i++) {
    const [below, low] = chain[i - 1];
    const [above, high] = chain[i];
    assert.ok(high > low, `D5: ${above} (${high}) paints over ${below} (${low})`);
  }
  // The toolbox the author summoned sits between the add toolbox and the panels, and it leaves room
  // on either side of itself for the next surface that needs a level — the same reason ticket 03 left
  // room between the toolbar and the band.
  const [, toolbar] = chain[0];
  const [, band] = chain[1];
  const [, palette] = chain[2];
  const [, toc] = chain[3];
  assert.ok(palette - band >= 5, `room between the add toolbox (${band}) and the right-click toolbox (${palette})`);
  assert.ok(toc - palette >= 5, `room between the right-click toolbox (${palette}) and the panels (${toc})`);
  // The reversal D5 takes on purpose, stated where a future reader would otherwise undo it: raising
  // the right-click toolbox above the add toolbox puts it above the sticky document toolbar as well,
  // where the toolbar used to paint over it. A toolbox the author just asked for is the topmost
  // document-level surface, and an overlap between it and a persistent toolbar resolves in favour of
  // the thing that was just asked for. This is not a level to be "restored".
  assert.ok(
    palette > toolbar,
    `and the right-click toolbox (${palette}) is above the toolbar (${toolbar}) on purpose, not by accident`,
  );
  assert.ok(band > toolbar, 'the band is above the toolbar too, which is what makes the reversal unavoidable');
});

test('the panels keep the levels they had, and the toolbox still never wins against one', () => {
  const css = screenStyles();
  // The ticket's restriction: this raise touches the right-click toolbox's two rules and nothing
  // else. The table-of-contents panel, the help panel and the help toggle keep the levels ticket 03
  // chose the band's around, which is what makes "the toolbox never wins against a panel" a fact
  // about those rules rather than a hope about this one.
  assert.deepEqual(
    [TOC_PANEL, HELP_PANEL, HELP_TOGGLE].map((rule) => zIndex(stylesheetRule(css, rule))),
    [30, 31, 32],
    'the panel levels are exactly what they were before the add toolbox had one',
  );
  const palette = zIndex(stylesheetRule(css, PALETTE));
  for (const rule of ADD_TOOLBOX_LEVELS) {
    assert.ok(
      zIndex(stylesheetRule(css, rule)) < zIndex(stylesheetRule(css, TOC_PANEL)),
      `${rule} stays under the table-of-contents panel`,
    );
  }
  assert.ok(palette < zIndex(stylesheetRule(css, HELP_PANEL)), 'and the right-click toolbox stays under the help panel');
});

test('the right-click toolbox claims a level in exactly its two rules', () => {
  const css = screenStyles();
  // Only two rules may decide where this toolbox paints. A third — a media-query override, a
  // placement-specific bump — would put the chain back in question somewhere the checks above are
  // not looking.
  const raised = rulesMentioning(css, '.ev-section-palette')
    .filter((rule) => /\bz-index\s*:/.test(rule.body))
    .map((rule) => rule.selector);
  assert.deepEqual(raised, [PALETTE, PALETTE_MARKERS],
    'the panel and its placeholder markers are the only rules that give it a level');
});

// ---------------------------------------------------------------------------
// Panels and narrow screens (ticket 10, spec D5, D9, D15)
// ---------------------------------------------------------------------------
//
// Two surfaces can lie over the add toolbox: the table-of-contents panel, and the help panel — which
// at its own breakpoint is the whole viewport. That pecking order is decided once, by the levels
// ticket 09 pinned and by the panel's own pointer-events, and no width has a hand in it (D15): the
// toolbox has no mobile layout, no automatic placement, and not one media rule that positions, folds,
// hides or resizes it. What the page's two width blocks do change are two measures the toolbox already
// reads — the panel's width and the page gutter — and that is the whole mechanism by which a left
// strip comes to sit in the plain gutter at a phone width without a rule of its own (D9).
//
// The rule text is the whole of what this seam can pin, and it pins it in both directions: the width
// blocks say nothing about the toolbox, and the toolbox's own rules say nothing about the panels. What
// those two silences produce at a real small window — a strip wholly inside the viewport and answering
// the pointer, a panel that covers it, and the strip back uncovered and unmoved when the panel closes —
// is measured in block 10 of add-toolbox-placement.chromium.js, which is the only place in the suite
// with layout.

/** The stylesheet with every at-rule block cut out, leaving only the rules that stand at the top
 *  level — which is where every rule that draws a placement has to stand. A placement rule that also
 *  appeared inside a width block would be a placement the window picks, and D15 forbids that. Every
 *  at-rule header starts with `@`, so this is `withoutBlocks` run against all of them. */
const topLevelRules = (source) => withoutBlocks(source, '@');

/** The properties one rule declares, in the order it declares them — a rule that places, folds or
 *  sizes something shows up here as the list of things it touches. */
const declaredProperties = (body) => declarationList(body)
  .map((declaration) => /^[a-z-]+(?=\s*:)/.exec(declaration)?.[0] ?? '');

/** Every block whose header carries a width condition, in source order: the blocks a narrow window
 *  could use to redraw the toolbox, if the page had such a rule. */
const widthBlocks = (css) => atBlocks(css).filter((block) => /\b(?:min|max)-width\s*:/.test(block.at));

/** Everything that would name the add toolbox to a stylesheet: the element, its nested group, its
 *  placement marker, and every measure declared in the toolbox's own scope. */
const ADD_TOOLBOX_VOCABULARY = /\.ev-end-add-toolbox|\.ev-add-toolbox|--ev-add-toolbox|data-place/;

/** The two width blocks by name, so a check can say which one it is reading. */
const HELP_BREAKPOINT = '@media (max-width: 1040px)';
const NARROW_BREAKPOINT = '@media (max-width: 720px)';

/** The rules written directly in every block with this exact header, read across them: a second
 *  `@media (max-width: 720px)` block is legal CSS, and a check about what that breakpoint does has
 *  to see what both of them say. */
const rulesAt = (css, at) => {
  const blocks = atBlocks(css).filter((block) => block.at === at);
  assert.ok(blocks.length, `the stylesheet has a ${at} block`);
  return blocks.flatMap((block) => rulesIn(block.body));
};

test('no at-rule block keys off a placement, and no width block says a word about the add toolbox', () => {
  const css = screenStyles();
  // D15's absolute statement, and the shape a "mobile layout for the band" would have to take to get
  // in: a width block. The width conditions are listed first, so the assertions after them cannot pass
  // by finding nothing to look at.
  assert.deepEqual(
    [...new Set(widthBlocks(css).map((block) => block.at))],
    [HELP_BREAKPOINT, NARROW_BREAKPOINT],
    'the help-panel breakpoint and the narrow breakpoint are the only width conditions the page writes; '
    + 'a third one has to be added here before it can be added anywhere',
  );
  // Paper is the one media condition allowed to single a placement out — D16 takes the whole family of
  // editing affordances off the page, placement included — so the scan for rules that *choose* a
  // placement is over the sheet as a browser shows it, print aside.
  const screen = withoutBlocks(css, PRINT_BLOCK);
  for (const block of atBlocks(screen)) {
    assert.doesNotMatch(
      block.body,
      /data-place/,
      `${block.at} never keys off the placement marker, so no media condition chooses a placement, `
      + 'folds the toolbox, or hides it',
    );
  }
  for (const block of widthBlocks(css)) {
    assert.doesNotMatch(
      block.body,
      ADD_TOOLBOX_VOCABULARY,
      `${block.at} names the toolbox, its group, its marker or its measures not at all: at this width `
      + 'the toolbox is drawn by the same rules that draw it anywhere (D15)',
    );
  }
  // Stated from the toolbox's side: every rule that draws one of the four placements stands at the top
  // level, so it applies at every width. A placement drawn in two places is a placement with two
  // answers, one of them width-dependent.
  const outside = topLevelRules(css);
  for (const place of PLACEMENTS) {
    const selector = `[data-place="${place}"]`;
    assert.equal(
      rulesMentioning(outside, selector).length,
      rulesMentioning(screen, selector).length,
      `every rule that draws ${place} placement on screen stands outside every at-rule block`,
    );
  }
});

test('the at-rule blocks that do mention the toolbox say one property each: the fade, its off switch, and paper', () => {
  const css = screenStyles();
  // The complete inventory of what media conditions say about the toolbox element. Screen media fades
  // it in where a placement change put it (D12); the app's one reduced-motion block turns that fade
  // off (D12); print takes it away (D16). Nothing else anywhere does, which is the difference between
  // "the toolbox obeys media like everything else on the page" and "the toolbox has media layouts".
  const mentioning = atBlocks(css).filter((block) => /\.ev-end-add-toolbox/.test(block.body));
  assert.deepEqual(
    [...new Set(mentioning.map((block) => block.at))],
    ['@media screen', '@media (prefers-reduced-motion: reduce)', '@media print'],
    'those three kinds of block mention the toolbox element at all, and no other block does',
  );
  for (const block of mentioning.filter((candidate) => candidate.at !== '@media print')) {
    for (const rule of rulesIn(block.body).filter((candidate) => /\.ev-end-add-toolbox/.test(candidate.selector))) {
      assert.deepEqual(declaredProperties(rule.body), ['transition'],
        `${block.at}: ${rule.selector} declares transition and nothing else — no offset, no position, `
        + `no transform, nothing that could place or fold it (${rule.body})`);
    }
  }
  // Print is the one media condition that does take the toolbox away, and its `display: none !important`
  // is pinned by the fade check above. What is *not* pinned here is how paper spells that taking-away:
  // D16 gives print the whole family of editing affordances, and ticket 11 named every placement in a
  // print rule of its own — pinned by the printing section at the end of this file. No width condition
  // gets that freedom, which is the check above.
});

test('the help-panel breakpoint gives the help panel the whole viewport and says nothing else', () => {
  const css = screenStyles();
  const body = atRuleBody(css, HELP_BREAKPOINT);
  // What the block is for, pinned exactly enough that a later ticket cannot quietly add a rule to it —
  // in particular not a rule about the toolbox, which is the way a "help panel wins" fix would wrongly
  // land (D15: the panel wins by being above it, ticket 09's chain, and not by touching it). The panel
  // taking the whole viewport width here is pinned by test/help-panel.test.js; the covering it produces
  // over a strip is measured in the browser (block 10).
  assert.deepEqual(rulesAt(css, HELP_BREAKPOINT).map((rule) => rule.selector), [
    'body', 'body.help-open', '#help-panel', '.help-resize-handle',
  ], 'the help-panel block touches the panel, its width variables and its resize handle, and nothing else');
  assert.match(stylesheetRule(body, 'body'), /--ev-help-shift-width:\s*0px/,
    'the page stops reserving room for the panel, because the panel is now in front of the page');
  assert.deepEqual(
    rulesAt(css, HELP_BREAKPOINT).filter((rule) => /\bz-index\s*:|\bposition\s*:/.test(rule.body)),
    [],
    'and the block re-levels and re-positions nothing to get there: the pecking order is the chain, not this block',
  );
});

test('the narrow breakpoint takes the panel width to zero and the gutter down, and says nothing about the toolbox', () => {
  const css = screenStyles();
  const body = atRuleBody(css, NARROW_BREAKPOINT);
  // The two measures a narrow window does change, and the complete inventory of the block that changes
  // them. The panel width going to zero and the panel going away are pinned by the left-strip and
  // editorial checks; what this check adds is that the gutter comes down with them — every placement of
  // the toolbox reads that one variable for its inset and its cap — and that the block touches nothing
  // else that could place the toolbox.
  assert.deepEqual(rulesAt(css, NARROW_BREAKPOINT).map((rule) => rule.selector), [
    'body', '#toc-panel', '.toc-resize-handle', '#toolbar', '#toolbar .toolbar-actions',
  ], 'the narrow block touches the page measures, the two panels\' chrome and the toolbar, and nothing else');
  assert.match(stylesheetRule(body, 'body'), /--ev-page-gutter:\s*16px/,
    'the page gutter itself narrows, which every placement of the toolbox reads for its own inset and cap');
  assert.deepEqual(
    rulesAt(css, NARROW_BREAKPOINT).filter((rule) => /\bz-index\s*:|\bposition\s*:/.test(rule.body)),
    [],
    'and no rule in it re-levels or re-pins anything, so the band and both strips are placed at this '
    + 'width by exactly the rules that place them at any other (D15)',
  );
});

test('a strip\'s cap is written off the gutter the narrow block moves, and the band caps nothing', () => {
  const css = screenStyles();
  // D9 and D15 meet at one variable. The cap checks above pin what each strip's cap is; what matters
  // for a narrow window is that it is written *out of the gutter the narrow block takes down* — then a
  // phone width shortens the cap and the inset together, off the same token, with no phone rule of the
  // toolbox's own and nothing that could drift out of step with it. Ticket 15 put that arithmetic in one
  // measure, because both strips are now centred in the same box they are capped to; following the cap
  // through to the measure is what keeps this check meaning what it meant.
  const [region] = declarations(stylesheetRule(css, TOOLBOX), '--ev-add-toolbox-edge-region');
  assert.match(region, /100vh/, 'the strip\'s region is the viewport\'s height');
  assert.match(region, /2\s*\*\s*var\(--ev-page-gutter\)/,
    `less two of the very gutters the narrow block narrows, so a phone width shortens a strip's cap and `
    + 'its insets together, off one token (D15)');
  for (const [placement, strip] of [['right', RIGHT], ['left', LEFT]]) {
    const rule = stylesheetRule(css, strip);
    const [cap] = declarations(rule, 'max-height');
    assert.equal(cap, 'var(--ev-add-toolbox-edge-region)',
      `a ${placement} strip's cap is that one region measure read, not arithmetic of its own (${cap})`);
    assert.match(rule, /overflow-y:\s*auto/,
      `so a short window scrolls the ${placement} strip inside itself instead of losing its last tool (D9)`);
    assert.deepEqual(declarations(rule, 'max-width'), [],
      `and the ${placement} strip is never squeezed to fit a narrow window: it is as wide as its labels`);
  }
  assert.deepEqual(declarations(stylesheetRule(css, BAND), 'max-height'), [],
    'while the bottom band caps nothing at any width: it is in the document flow and wraps instead');
});

test('no rule couples the add toolbox to an open panel, and a closed panel releases the pointer', () => {
  const css = screenStyles();
  // The pecking order has two halves. While the panel is open it wins because it is above the toolbox —
  // ticket 09's chain, and the help panel's own level — and nothing may change that here. While the
  // panel is closed it has to stop taking the pointer and stop being drawn where the strip is, or
  // "closing the panel brings the strip back" is a hope rather than a rule.
  for (const rule of rulesMentioning(withoutBlocks(css, PRINT_BLOCK), '.ev-end-add-toolbox')) {
    assert.doesNotMatch(rule.selector, /help-open|toc-collapsed|help-panel|toc-panel/,
      `${rule.selector} says nothing about a panel being open: no rule hides, moves or disables the `
      + 'toolbox because of one, and none of them is restored when a panel closes');
  }
  assert.deepEqual(
    rulesMentioning(css, '[data-place=').filter((rule) => /help|toc|panel/.test(rule.selector)),
    [],
    'and no placement rule reaches a panel either — the panel is left its own drawing and its own level (D9)',
  );
  const panel = stylesheetRule(css, HELP_PANEL);
  assert.match(panel, /pointer-events:\s*none/, 'a closed help panel takes no pointer at all');
  assert.match(panel, /transform:\s*translateX\(100%\)/,
    'and is drawn clear of the page, so it uncovers the strip it was lying over');
  const open = stylesheetRule(css, 'body.help-open #help-panel');
  assert.match(open, /pointer-events:\s*auto/, 'open, it takes the pointer, as the surface on top must');
  assert.match(open, /transform:\s*translateX\(0\)/, 'and slides into place over what it covers');
  assert.ok(zIndex(stylesheetRule(css, HELP_TOGGLE)) > zIndex(panel),
    'and its own toggle stays above it, which is how the author closes it from under a full-viewport panel');
  // The other half of "no rule raises the strip above the panel": the toolbox claims a level in exactly
  // its four placement rules and nowhere else. A `:hover`, `:focus-within` or `body.help-open` rule that
  // lifted it would put an edge strip over both panels, and the chain the right-click toolbox was placed
  // in (ticket 09) would no longer be the pecking order.
  assert.deepEqual(
    rulesMentioning(css, '.ev-end-add-toolbox')
      .filter((rule) => /\bz-index\s*:/.test(rule.body))
      .map((rule) => rule.selector).sort(),
    [...ADD_TOOLBOX_LEVELS].sort(),
    'the only rules that give the add toolbox a stacking level are the four placements, one level each',
  );
});

test('opening and closing either panel leaves the author\'s placement exactly where they put it', () => {
  const { document } = loadApp();
  const toolbox = addToolbox(document);
  toRightEdge(document);
  const opened = groupControls(document);

  const helpToggle = document.getElementById('help-toggle');
  const tocToggle = document.getElementById('toc-toggle');

  helpToggle.click();
  assert.ok(document.body.classList.contains('help-open'), 'the help panel is open over the document');
  assert.equal(livePlacement(document), 'right', 'and the strip is still on the right edge');
  tocToggle.click();
  assert.ok(document.body.classList.contains('toc-collapsed'), 'with the table-of-contents panel collapsed too');
  assert.equal(livePlacement(document), 'right', 'still on the right edge, with both panels in the way');
  assert.deepEqual(groupControls(document), opened,
    'and the controls the author reaches are the strip\'s own, panel or no panel');

  helpToggle.click();
  tocToggle.click();
  assert.ok(!document.body.classList.contains('help-open'), 'both panels closed again');
  assert.ok(!document.body.classList.contains('toc-collapsed'), 'and nothing was restored that had not been taken away');
  assert.equal(livePlacement(document), 'right', 'the strip never moved');
  assert.equal(addToolbox(document), toolbox,
    'and it is the same element throughout: a panel opening rebuilds nothing (D1)');
  assert.equal(document.querySelectorAll('#evidence > .ev-end-add-toolbox').length, 1,
    'with one add toolbox on the page, as ever');
});

test('a fold and an expand with a panel open leave the edge the author chose and its controls intact', () => {
  const { document } = loadApp();
  const toolbox = addToolbox(document);
  toLeftEdge(document);
  const helpToggle = document.getElementById('help-toggle');

  helpToggle.click();
  assert.ok(document.body.classList.contains('help-open'), 'the help panel is open over the document');
  clickFold(document);
  assert.equal(livePlacement(document), 'hidden', 'the strip folds, panel and all');
  assert.deepEqual(groupControls(document), ['expand'], 'to the one expand control it folds to everywhere');
  helpToggle.click();
  assert.ok(!document.body.classList.contains('help-open'), 'the panel closes over it');
  assert.equal(livePlacement(document), 'hidden', 'and the fold is untouched: Escape has never been the only way out');

  endAddAction(document, 'expand');
  assert.equal(livePlacement(document), 'bottom',
    'expanding gives the bottom band — the fold control\'s one target, at any width');
  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left',
    'and the edge the author was on is one click away, at whatever width the window is at');
  assert.deepEqual(groupControls(document), ['arrow-right', 'arrow-down', 'collapse'],
    'with the left strip\'s own controls, unchanged by the panels opened and closed on the way');
  assert.equal(addToolbox(document), toolbox, 'on the same element throughout (D1)');
});

// ---------------------------------------------------------------------------
// Printing (ticket 11, spec D16)
// ---------------------------------------------------------------------------
//
// Printing is a view of the authored document, and the add toolbox is chrome: on paper it is absent in
// whichever of the four placements the author happened to be working in. The print block already names
// the toolbox among its editing affordances, and the toolbox happens to carry the app's chrome marker —
// but neither of those is a statement about *placement*, and two of the four placements pin the box to
// the page rather than leaving it in the flow, where being dropped from paper output does not come
// automatically. So the decision is made per placement: `bottom`, `right`, `left` and `hidden` are each
// named by the print block, and the clearance the band reserves stays inside @media screen, where it
// cannot leave a band-height gap at the foot of the last page.
//
// Rule text is the whole of this seam, as it is for the rest of the feature. What a browser does with
// paper, margins, headers and page breaks stays the browser's (0056), and this ticket adds no print
// check of its own to add-toolbox-placement.chromium.js. The two print blocks that check already carries
// — the folded band and the right strip, both read through an emulated print media — are where a strip
// is measured un-drawn on paper rather than assumed to be: its group, every control and every tool come
// back with no box and no paint. What that does not read is the left strip, an unfolded band, or the box
// of the toolbox itself — where its opaque fill and border live — and those are pinned by the rules below.

/** The add toolbox as the print block names it: the bare class, without the evidence-root qualifier the
 *  screen rules use, exactly as the print block's list of editing affordances names it. */
const PRINT_TOOLBOX = '.ev-end-add-toolbox';

/** The print selector that names one placement. */
const printToolboxFor = (place) => `${PRINT_TOOLBOX}[data-place="${place}"]`;

/** Every print rule that speaks of the add toolbox, whether by class or by placement. */
const printToolboxRules = (print) =>
  rulesIn(print).filter((rule) => rule.selector.includes(PRINT_TOOLBOX));

test('the print block hides the add toolbox in every placement and names each placement it hides', () => {
  const css = screenStyles();
  const print = atRuleBody(css, PRINT_BLOCK);

  // The toolbox as a whole sits on the print block's list of named editing affordances, and each
  // placement is named as well: the author prints from wherever they were working, and `right` and
  // `left` are page-fixed boxes that paper does not lift off the page on their own.
  assert.match(
    stylesheetRule(print, PRINT_TOOLBOX),
    /display:\s*none\s*!important/,
    'the toolbox itself is named among the editing affordances',
  );
  for (const place of PLACEMENTS) {
    // `stylesheetRule` fails outright when the print block names no such selector, which is the point:
    // an unnamed placement would still be hidden today, by a rule written before placement existed.
    assert.match(
      stylesheetRule(print, printToolboxFor(place)),
      /display:\s*none\s*!important/,
      `a ${place} placement is hidden on paper by name, not inherited from an unrelated selector`,
    );
  }

  // The one place print reads the placement marker, and what it reads is the whole set. A second rule
  // keyed off a placement would be a placement print treats some other way, and a rule naming three of
  // the four values would leave the fourth to be inferred.
  const keyed = rulesIn(print).filter((rule) => rule.selector.includes('[data-place='));
  assert.equal(keyed.length, 1, 'print keys exactly one rule off the placement marker — any placement a '
    + 'print rule picked out for itself, toolbox-named or not, shows up here');
  assert.deepEqual(
    keyed[0].selector.split(',').map((selector) => selector.trim()).sort(),
    PLACEMENTS.map(printToolboxFor).sort(),
    'and that rule names all four placements and nothing besides (the order they are written in is '
    + 'not a fact paper depends on)',
  );

  // Nothing on paper draws any part of it back or leaves a box of it behind. Every print rule that names
  // the toolbox — the affordances rule and the placement rule alike — says one thing, absolutely: a print
  // rule that re-pinned, resized or padded the toolbox would be putting chrome back on the page under
  // cover of hiding it.
  const rules = printToolboxRules(print);
  assert.equal(rules.length, 2, 'the toolbox is named once as an affordance and once per placement');
  for (const rule of rules) {
    assert.deepEqual(declaredProperties(rule.body), ['display'],
      `${rule.selector} declares display and nothing else (${rule.body})`);
    assert.match(rule.body, /display:\s*none\s*!important/, `${rule.selector} leaves nothing to print`);
    assert.doesNotMatch(
      rule.body,
      /\b(?:position|top|right|bottom|left|width|height|padding|margin|z-index)\s*:/,
      `${rule.selector} reserves no room for the toolbox on paper`,
    );
  }
});

test('the placement group is off the paper with the toolbox that holds it and contributes nothing', () => {
  const css = screenStyles();
  const print = atRuleBody(css, PRINT_BLOCK);

  // D6 marks the group chrome precisely so that print picks it up for free, alongside every other chrome
  // surface. The free ride depends on the print block really hiding every chrome-marked element — with
  // authored section numbers, which carry the marker on purpose, as the only exception it writes.
  assert.match(
    stylesheetRule(print, '[data-chrome]:not(.ev-num)'),
    /display:\s*none\s*!important/,
    'the chrome rule the group rides on hides chrome and spares only the numbers',
  );

  // …and on print never naming the group back into existence: no print rule takes the group as its
  // selector, and no print rule anywhere in the block reads the toolbox's own measures — the gutter,
  // the group's column height and the fade all live in those custom properties, so a print rule reading
  // one would be a piece of the band drawn on paper.
  assert.deepEqual(
    rulesIn(print).filter((rule) => rule.selector.includes('.ev-add-toolbox-group'))
      .map((rule) => rule.selector),
    [],
    'the print block writes no rule whose selector names the placement group or anything under it',
  );
  assert.doesNotMatch(print, /--ev-add-toolbox/,
    'and reads none of the toolbox\'s own measures anywhere on paper: no gutter, no group column, no fade');

  // Which is enough, because every rule that styles the group at all is written inside the toolbox:
  // hiding the toolbox takes the group, its controls and their icons with it, and there is no standalone
  // group box for paper to keep.
  assert.deepEqual(
    rulesIn(css)
      .filter((rule) => rule.selector.includes('.ev-add-toolbox-group'))
      .filter((rule) => !rule.selector.includes(PRINT_TOOLBOX))
      .map((rule) => rule.selector),
    [],
    'every rule that styles the placement group hangs off the add toolbox',
  );
});

test('the clearance the band reserves is a screen rule, so paper gets no gap at the foot of the document', () => {
  const css = screenStyles();
  // D3 puts the clearance in one property on the root scroller; D16 is why it stands inside
  // @media screen. With no band on paper there is nothing to clear, and a reservation print inherited
  // would be a blank band-height gap after the last line of content — the page the ticket says the band
  // can never cost. What is pinned *here* is the band's side of that: every place the sheet reads the
  // band's measurement. That the page reserves scroll space exactly once, and that paper writes no
  // clearance of its own at all, is pinned by the clearance's own check further up this file.
  const screens = atRuleSpans(css, '@media screen');
  assert.ok(screens.length, 'the page writes @media screen blocks');
  const readings = [...css.matchAll(new RegExp(CLEARANCE_VARIABLE, 'g'))].map((match) => match.index);
  assert.ok(readings.length, 'the band measurement is read somewhere in the stylesheet');
  for (const at of readings) {
    assert.ok(
      screens.some((span) => at > span.start && at < span.end),
      'and every rule that reads it stands inside @media screen, where paper cannot reach it',
    );
  }

  // Paper is not asked to undo it either: an undo would be a second number to keep in step with a screen
  // rule that already excludes paper. The value keeps standing on the root element — placement is not
  // part of the app's print work — so what has to hold is that no print rule reads it as a reservation.
  const print = atRuleBody(css, PRINT_BLOCK);
  assert.doesNotMatch(print, new RegExp(CLEARANCE_VARIABLE),
    'the band measurement standing on the root element reserves nothing on paper');
  assert.doesNotMatch(print, /scroll-padding[^;]*var\(\s*--ev-add-toolbox/,
    'and no print reservation is measured off any measure of the toolbox');
});

test('printing leaves the author in the placement they were in, reserving what that placement reserves', () => {
  // The app's own print work is about which authored rows are eligible for paper. Placement is not part
  // of it, and nothing about printing rebuilds the chrome: a print that sent the author's strip back to
  // the bottom band would be the D10 failure arriving by another door.
  const { window, document } = loadApp(appSource(), {
    beforeParse(w) {
      w.__evidence = { measureAddToolboxBandHeight: () => 154 };
    },
  });
  const toolbox = addToolbox(document);
  toRightEdge(document);
  const controls = groupControls(document);

  // The app hooks `beforeprint` for its own print work and nothing for `afterprint`; both are dispatched
  // because the browser fires both, and what is being pinned is that neither reaches the chrome.
  window.dispatchEvent(new window.Event('beforeprint'));
  window.dispatchEvent(new window.Event('afterprint'));

  assert.equal(livePlacement(document), 'right', 'print leaves the placement where the author put it');
  assert.equal(addToolbox(document), toolbox, 'and rebuilds nothing: the strip is the same element');
  assert.deepEqual(groupControls(document), controls, 'with the strip\'s own controls still in it');
  assert.equal(
    document.documentElement.style.getPropertyValue(CLEARANCE_VARIABLE),
    '0px',
    'and the edge placement still reserves nothing at the end of the scroll',
  );
});

// ---------------------------------------------------------------------------
// 12 — placement never saves and never persists (ticket 12, spec D11, D19)
// ---------------------------------------------------------------------------
//
// The author's placement is theirs, in the moment. Saving from any placement — an edge, folded,
// the band — writes exactly the document it wrote before the placement changed; a reload starts
// again with the band at the bottom and open; and nothing about placement is kept in browser
// storage. Nothing in the app has to change for that to be true (the toolbox and its group carry
// the app's chrome marker, which the serializer already strips wholesale, and no code reads a
// placement back out of a document) — which is exactly why the checks below are written out long
// instead of leaning on the suites that already pass.
//
// Two things they are written against, both named by the ticket:
//
//   * An idempotency round trip cannot catch a leaked marker. If a `data-place` rode along into
//     the file, the next boot would strip it with the chrome that carried it and the second save
//     would write it away again: save → reload → save stays byte-identical either way. So the
//     decisive check is the direct one — the bytes saved from `right`, `left` or `hidden` are the
//     same bytes saved from the band — and the round trip is pinned separately, as what it is.
//   * "Nothing is read back" is only visible if the next load is handed a document that *does*
//     carry a placement. Nothing the app writes does; a check can, and one does.
//
// Every "absent from the file" claim parses the file and asks elements the question. A saved page
// necessarily *mentions* `data-place` and all five placement icons, because it carries the script
// that stamps the marker and draws them; one check says so in both forms so the trap is recorded
// where the next reader would fall into it.

/** The five actions the placement group's controls carry: D6's travel arrows and D13's fold. They
 *  are also the five icons D7 added to the action icon registry, one key each. */
const PLACEMENT_ACTIONS = ['arrow-left', 'arrow-right', 'arrow-down', 'collapse', 'expand'];

/** One Save click's file: a new download this app has just produced. Repeat clicks are normal here,
 *  because the whole point is taking the same document's bytes from several placements — and the
 *  count is pinned on every click, so a save that quietly wrote nothing cannot be mistaken for a
 *  byte-identical one. */
async function savedBytes(app) {
  const before = app.downloads.filter((download) => download.name).length;
  app.document.getElementById('save-btn').click();
  const named = app.downloads.filter((download) => download.name);
  assert.equal(named.length, before + 1, 'this Save click added one file to the downloads');
  return downloadText(named.at(-1));
}

/** How the author reaches each placement from the band, through the controls themselves. */
const PLACEMENT_ROUTES = [
  ['right', (document) => toRightEdge(document)],
  ['left', (document) => toLeftEdge(document)],
  ['hidden', (document) => clickFold(document)],
];

/** Those three plus the band itself, which is where every load starts and so needs no move. */
const PLACEMENT_STOPS = [...PLACEMENT_ROUTES, ['bottom', () => {}]];

test('the same document saved from every placement is one identical file, byte for byte', async () => {
  const app = loadApp();
  endAddAction(app.document, 'add-section-top');
  endAddAction(app.document, 'add-comment');
  const fromBand = await savedBytes(app);

  // Out to one edge, across to the other, folded, and back to the band — one document, one author,
  // five saves. D19: a placement change and a save are unrelated events.
  const route = [...PLACEMENT_ROUTES, ['bottom', (document) => clickFold(document)]];
  const visited = [];
  for (const [place, move] of route) {
    move(app.document);
    assert.equal(livePlacement(app.document), place, `the author is on the ${place} placement`);
    visited.push([place, await savedBytes(app)]);
  }
  for (const [place, bytes] of visited) {
    assert.equal(
      bytes,
      fromBand,
      `D19: saving from ${place} writes not one byte more or less than saving from the band`,
    );
  }

  // The same file, every time: authored content in, placement out. Without the two counts the
  // byte-for-byte comparison could be satisfied by a file that saved nothing.
  for (const [place, bytes] of [['bottom', fromBand], ...visited]) {
    const saved = savedDocument(bytes);
    assert.equal(saved.querySelectorAll('#evidence > .ev-section').length, 1, `${place}: the section is in the file`);
    assert.equal(saved.querySelectorAll('.ev-comment').length, 1, `${place}: and so is the comment`);
    assert.equal(saved.querySelectorAll('[data-place]').length, 0, `${place}: no element carries a placement marker`);
    assert.equal(saved.querySelectorAll('.ev-add-toolbox-group').length, 0, `${place}: no placement group`);
    for (const action of PLACEMENT_ACTIONS) {
      assert.equal(
        saved.querySelectorAll(`[data-action="${action}"]`).length,
        0,
        `${place}: no ${action} control reached the file`,
      );
    }
  }

  // And the live document holds every one of those things at the moment the last save was taken —
  // so the file's silence is the serializer stripping chrome, not a toolbox that never had a
  // marker, a group or a control to lose.
  assert.equal(livePlacement(app.document), 'bottom', 'the live toolbox is stamped');
  assert.equal(groupControls(app.document).length, 3, 'the live toolbox holds its placement group');
});

test('none of the five placement icons reaches a saved document, whichever placement saved it', async () => {
  const registry = iconRegistry(appSource());
  const paths = {};
  for (const action of PLACEMENT_ACTIONS) {
    assert.ok(registry[action], `the registry holds a ${action} icon`);
    paths[action] = registry[action];
  }
  // Five entries, five different paths: an assertion that no path from the set is in the file is
  // worth nothing if the set has holes in it or is one path five times.
  assert.equal(new Set(Object.values(paths)).size, 5, 'each of D7\'s five icons is its own path');

  const drawnSomewhere = new Set();
  for (const [place, move] of PLACEMENT_STOPS) {
    const app = loadApp();
    endAddAction(app.document, 'add-section-top');
    move(app.document);
    assert.equal(livePlacement(app.document), place, `the document is on the ${place} placement`);

    // Which of the five this placement draws, read off the live document. Across the four
    // placements every one of them is drawn somewhere, which is what makes the file's silence a
    // strip rather than a coincidence about one placement that happens not to use a given icon.
    for (const action of PLACEMENT_ACTIONS) {
      const control = addToolbox(app.document).querySelector(
        `.ev-add-toolbox-group button[data-action="${action}"] > .ev-action-icon > path`,
      );
      if (!control) continue;
      assert.equal(control.getAttribute('d'), paths[action], `${place} draws the ${action} icon`);
      drawnSomewhere.add(action);
    }

    const bytes = await savedBytes(app);
    // The file *mentions* every one of the five paths — in the script that draws them. This is the
    // trap: a byte-level "the icon is not in the file" assertion is false no matter what happens
    // to the toolbox, so the claim has to be asked of the parsed document's elements.
    for (const action of PLACEMENT_ACTIONS) {
      assert.ok(bytes.includes(paths[action]), `the saved text mentions the ${action} path, in its script`);
    }
    const saved = savedDocument(bytes);
    const savedPaths = [...saved.querySelectorAll('path')].map((path) => path.getAttribute('d'));
    for (const action of PLACEMENT_ACTIONS) {
      assert.ok(
        !savedPaths.includes(paths[action]),
        `the ${action} icon never reached a document saved from ${place} placement`,
      );
    }
  }

  assert.deepEqual(
    [...drawnSomewhere].sort(),
    [...PLACEMENT_ACTIONS].sort(),
    'the four placements between them draw all five of D7\'s icons, so the absence above is a strip, not an oversight',
  );
});

test('a document saved on an edge, or folded, reloads as an open bottom band', async () => {
  for (const [place, move] of PLACEMENT_ROUTES) {
    const first = loadApp();
    endAddAction(first.document, 'add-section-top');
    move(first.document);
    assert.equal(livePlacement(first.document), place, `the author saved from ${place} placement`);
    const bytes = await savedBytes(first);

    const reopened = loadApp(bytes);
    assert.equal(
      livePlacement(reopened.document),
      'bottom',
      `a document saved in ${place} placement boots with the band at the bottom (D11)`,
    );
    // Whether the toolbox is unfolded is a fact about a rule jsdom cannot evaluate — the nine
    // tools are in the document either way. What the seam does show is the fold control's face and
    // the group's set, and those are the two things a boot that had inherited `hidden` gets wrong:
    // a folded toolbox faces outward and keeps no travel arrow at all.
    assert.equal(foldFace(reopened.document).action, 'collapse', 'and it boots unfolded, facing inward');
    assert.equal(foldFace(reopened.document).expanded, 'true', 'reporting itself expanded to assistive technology');
    assert.deepEqual(
      groupControls(reopened.document),
      ['arrow-left', 'arrow-right', 'collapse'],
      `with the bottom band's whole group, not the ${place} placement's`,
    );
    assert.equal(toolButtons(addToolbox(reopened.document)).length, TOOL_ORDER.length,
      'holding its nine tools');
    assert.equal(
      savedDocument(bytes).querySelectorAll('[data-place]').length,
      0,
      'and none of that came out of the file: it holds no placement marker at all',
    );
  }
});

test('the toolbox an add rebuilds after a reload is stamped at the placement the script starts at', async () => {
  const first = loadApp();
  endAddAction(first.document, 'add-section-top');
  toRightEdge(first.document);
  clickFold(first.document);
  assert.equal(livePlacement(first.document), 'hidden', 'the author folded the strip and saved it');
  const reopened = loadApp(await savedBytes(first));

  const before = addToolbox(reopened.document);
  endAddAction(reopened.document, 'add-section-top');
  assertStampedRebuild(before, addToolbox(reopened.document), 'add taken after a reload');
  // The stamp is the script's default, not the placement in the file it just read: a rebuild that
  // asked the document (or its own storage) what the last load looked like answers `hidden` here.
  assert.deepEqual(
    groupControls(reopened.document),
    ['arrow-left', 'arrow-right', 'collapse'],
    'and the rebuilt toolbox is open, with the band\'s controls',
  );
});

test('save, reload and save again is byte-identical from every placement', async () => {
  for (const [place, move] of PLACEMENT_STOPS) {
    const first = loadApp();
    endAddAction(first.document, 'add-section-top');
    endAddAction(first.document, 'add-comment');
    move(first.document);
    const taken = await savedBytes(first);

    const reopened = loadApp(taken);
    assert.equal(
      livePlacement(reopened.document),
      'bottom',
      `the document saved from ${place} placement reloaded on the bottom band`,
    );
    assert.equal(await savedBytes(reopened), taken, `and re-saved byte for byte (${place})`);
  }
  // Stated plainly, because this file's own ticket says so: this round trip is not what proves
  // placement never reaches the file. A marker that did leak would be stripped by the reload's
  // boot and written away by the second save, and these bytes would still match. The check that
  // could tell the difference is the one above it, comparing the bytes saved *from* each placement.
});

test('a placement written into the file by hand is not a placement the next load inherits', async () => {
  const first = loadApp();
  endAddAction(first.document, 'add-section-top');
  const bytes = await savedBytes(first);
  // Nothing the app saves carries a placement marker, so the only document that can offer one to a
  // load is one somebody edited by hand. Offer it anyway: an implementation that read the
  // placement back out of the document — D10's one-way street driven the wrong way — passes every
  // check above and fails this one.
  const planted = bytes.replace(
    '<main id="evidence">',
    '<main id="evidence">'
      + '<span class="ev-controls ev-end-add-toolbox" data-add-toolbox="" data-place="right">'
      + '<button data-action="add-section-top">section</button>'
      + '<span class="ev-add-toolbox-group"><button data-action="arrow-down">bottom</button>'
      + '<button data-action="collapse">fold</button></span>'
      + '</span>',
  );
  assert.notEqual(planted, bytes, 'the hand-stamped toolbox went into the document');

  const reopened = loadApp(planted);
  assert.equal(
    reopened.document.querySelectorAll('[data-place="right"]').length,
    0,
    'nothing in the loaded document is stamped with the placement that was written by hand',
  );
  assert.equal(reopened.document.querySelectorAll('[data-add-toolbox]').length, 1, 'the boot built one add toolbox');
  assert.equal(reopened.document.querySelectorAll('.ev-add-toolbox-group').length, 1, 'with one placement group of its own');
  assert.equal(
    livePlacement(reopened.document),
    'bottom',
    'the default came from the script, and the file had no say in it',
  );
  assert.deepEqual(groupControls(reopened.document), ['arrow-left', 'arrow-right', 'collapse'],
    'with the bottom band\'s group: not the planted toolbox\'s arrow back to the bottom, and a fold facing inward');

  const again = await savedBytes(reopened);
  const saved = savedDocument(again);
  assert.equal(saved.querySelectorAll('[data-place]').length, 0, 'and the planted marker did not survive the next save');
  assert.equal(saved.querySelectorAll('.ev-add-toolbox-group').length, 0, 'nor did the planted group');
});

/**
 * A storage area a check can count. The app reads and writes `window.localStorage` for the
 * appearance the author chose, and jsdom gives a file:// window none at all, so the area is
 * installed the way the theme suite installs it — one Map the check can enumerate — with
 * `sessionStorage` along for the ride: the claim is about either key-value area, and a placement
 * parked in the less obvious one is still a placement remembered.
 */
function loadStoredApp(area = new Map(), session = new Map()) {
  const store = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  });
  const app = loadApp(appSource(), {
    url: 'https://evidence.test/session.html',
    beforeParse(window) {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: store(area) });
      Object.defineProperty(window, 'sessionStorage', { configurable: true, value: store(session) });
    },
  });
  return { ...app, area, session };
}

test('placement and folding write nothing to browser storage', () => {
  const app = loadStoredApp();
  // The app does keep something in this area, so "no new key" is a statement about placement and
  // not about an area nothing ever reaches. The theme toggle is the app's own write: clicking it
  // proves the area is live at this seam and that a stored placement would have shown up here.
  app.document.getElementById('theme-toggle').click();
  const before = [...app.area.entries()];
  assert.ok(before.length > 0, 'the area is live: the app itself has already written to it');
  assert.match(before[0][0], /theme/, 'and what it keeps there is the author\'s appearance, not the toolbox');

  // Every placement and the fold, several times over, in the order an author would walk them.
  const drive = [
    'arrow-right', 'collapse', 'expand', 'arrow-left', 'arrow-down',
    'collapse', 'expand', 'arrow-right', 'arrow-left', 'arrow-down',
  ];
  const visited = new Set();
  for (const action of drive) {
    endAddAction(app.document, action);
    visited.add(livePlacement(app.document));
  }
  assert.deepEqual(
    [...visited].sort(),
    [...PLACEMENTS].sort(),
    'the drive took in every placement, the fold included',
  );

  assert.deepEqual(
    [...app.area.keys()],
    before.map(([key]) => key),
    `not one new key in the area after ${drive.length} placement and fold changes`,
  );
  // Named rather than counted, exactly as the ticket asks: the area is allowed to hold what the app
  // already keeps there, and none of it may be about placement.
  assert.deepEqual(
    [...app.area.entries(), ...app.session.entries()]
      .filter(([key, value]) =>
        /place|placement|toolbox|band|fold|hidden|strip|bottom|left|right|arrow|collapse|expand/i
          .test(`${key} ${value}`)),
    [],
    'no key or value in either area says a word about placement, the band or the fold',
  );

  // And nothing is remembered: a second load that can read the very same areas the first one wrote
  // to still opens the band, unfolded.
  const again = loadStoredApp(app.area, app.session);
  assert.equal(
    livePlacement(again.document),
    'bottom',
    'a load that sees everything the last load stored still starts at the bottom, whatever it stored',
  );
  assert.deepEqual(
    groupControls(again.document),
    ['arrow-left', 'arrow-right', 'collapse'],
    'unfolded, with the band\'s own group in front of it',
  );
});

// ---------------------------------------------------------------------------
// Reaching placement and folding from the keyboard (ticket 14, spec D8, D13, D14)
// ---------------------------------------------------------------------------
//
// The placement controls live inside the toolbox, so the keyboard reaches them the way it reaches
// every other control in the app: they are buttons, they sit in the document, and the author tabs to
// them. Not one new key is invented, and Escape keeps meaning "cancel what I am editing".
//
// Two things are this ticket's own. The first is what happens to the author's focus when a placement
// change takes away the control they were standing on — stated plainly here because the ticket asks
// for it in the commits, and because it is the one behaviour of a placement change a keyboard author
// feels. A fold leaves focus exactly where it was: the fold control is rewritten in place, the same
// element (ticket 05), and a check below says so of a fold made from a strip, where the two travel
// arrows *are* taken away and the author's focus still is not. A travel arrow is different: a
// placement never offers the arrow for the edge it is already on, so pressing an arrow removes the
// very control that has focus, and a browser puts focus on the document when the element holding it
// goes away. The app does not leave it there. Focus moves to the one control the new placement holds
// that answers the press just made — the control that moves the toolbox back to the placement the
// author came from. The rule is the same in all four placements and for either hand, because a mouse
// click focuses the control it pressed just as Enter does: the author who tabbed to the right arrow
// and pressed it is standing on the way back the moment the strip appears, and can go on tabbing
// through the toolbox in its new position.
//
// The seams are the file's two plus the browser. The live document answers which controls are tab
// stops, in what order, what names they carry, and where focus lands. The embedded script's text
// answers what the shortcut map holds. What no jsdom check can answer is the walk itself — that a
// browser really focuses those controls in that order, that Enter and Space activate them, that the
// folded tools are gone from the order and come back into it in the same relative order. All of that
// is measured in section 13 of add-toolbox-placement.chromium.js and asserted nowhere here: jsdom runs
// no sequential focus navigation and turns no key into a button press.
//
// One part of the ticket's "the same order it is seen in" is not paid, and section 13 measures it rather
// than leaving it to be found later: on the left edge the group's row is drawn in reverse
// (`fold ↓ →`, per D6 and ticket 07) while the document, and so the tab order, holds the group's
// controls in the one order they have in every placement. Tabbing there runs the row right to left.


/** D8's sentence for every control of the placement group, the fold in both of its faces. */
const GROUP_TOOLTIPS = { ...ARROW_TOOLTIPS, ...FOLD_TOOLTIPS };

/**
 * The controls a browser stops on as it tabs through the toolbox, in the order the document holds
 * them. Sequential focus navigation follows the document, so this list *is* the tab order, and every
 * field recorded here is one of the element facts behind it: the tag, whether the control is
 * disabled, whether it carries a tabindex that would jump it out of order or sits under an inert that
 * would skip it, and what names it. That the walk really runs in this order is the browser's to
 * measure, not this seam's.
 */
function tabStops(document) {
  const toolbox = addToolbox(document);
  return [...toolbox.querySelectorAll('button')].map((control) => ({
    action: control.dataset.action,
    tag: control.tagName,
    disabled: control.disabled,
    tabindex: control.getAttribute('tabindex'),
    inert: control.hasAttribute('inert') || control.closest('[inert]') !== null,
    name: control.getAttribute('aria-label') || control.textContent.trim(),
  }));
}

/** The toolbox's tab stops, by action, in document order. */
const stopActions = (document) => tabStops(document).map((stop) => stop.action);

/** How an author gets the toolbox to each placement a travel arrow can be pressed from: the routes
 *  PLACEMENT_STOPS already records, minus the fold, which no travel arrow is pressed from. */
const ARRIVE = Object.fromEntries(
  PLACEMENT_STOPS.filter(([place]) => place !== 'hidden').map(([place, move]) => [place, move]),
);

/**
 * Every move an author can make by pressing a control the placement they arrive in does not offer,
 * and the control their focus has to land on. That control is the one which answers the press they
 * just made — the one that moves the toolbox back to the placement they came from. One rule in every
 * placement, and it holds whichever way the author crossed.
 */
const FOCUS_MOVES = [
  ['bottom', 'arrow-right', 'right', 'arrow-down'],
  ['bottom', 'arrow-left', 'left', 'arrow-down'],
  ['right', 'arrow-down', 'bottom', 'arrow-right'],
  ['right', 'arrow-left', 'left', 'arrow-right'],
  ['left', 'arrow-down', 'bottom', 'arrow-left'],
  ['left', 'arrow-right', 'right', 'arrow-left'],
];

/** A mouse click on a placement control, which is what every earlier section of this file drives. */
const clickControl = (document, action) => endAddButton(document, action).click();

/**
 * A control pressed from the keyboard, as a browser leaves it: Enter and Space each hand the focused
 * button a click event with no pointer anywhere in it — no button, no coordinates, `detail` 0. That
 * is the shape driven here, at the same public seam the mouse uses. A placement control with a
 * pointer-only branch would pass every click check in this file and fail the checks below.
 */
const pressControl = (window, document, action) => endAddButton(document, action)
  .dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));

/**
 * One move, driven either by a click or by the shape of click a keyboard press leaves behind, from an
 * author standing on the control they press. What it asserts is the whole of a placement change seen
 * from the keyboard: the marker moved, nothing else about the toolbox moved, and the author's focus
 * ended on the control that comes back the way they came.
 */
function driveMove(document, [from, pressed, to, lands], activate) {
  ARRIVE[from](document);
  assert.equal(livePlacement(document), from, `the author is working with the toolbox on the ${from} placement`);
  const toolbox = addToolbox(document);
  const tools = toolButtons(toolbox);

  const control = endAddButton(document, pressed);
  control.focus();
  assert.equal(document.activeElement, control, `the author is standing on the "${pressed}" control`);
  activate(document, pressed);

  assert.equal(livePlacement(document), to, `pressing "${pressed}" moved the toolbox to the ${to} placement`);
  assert.equal(addToolbox(document), toolbox,
    `and it is the same toolbox element in the same place in the document (${from} → ${to})`);
  assert.equal(toolbox.parentElement, document.getElementById('evidence'),
    'still a direct child of the evidence root, not re-parented by the move');
  assert.deepEqual(toolButtons(toolbox), tools, 'holding the same nine tools, unmoved');

  assertStandingOnTheWayBack(document, from, to, lands);
}

/**
 * Where the author stands after a placement change took the control they pressed out of the page: not
 * at the top of the document, where a browser leaves focus when the element holding it goes, but on
 * the control the new placement holds that answers the press they just made. The claim is one claim,
 * read once by the check that compares a press to a click and again by the check that follows the
 * author on from there, so both hold exactly the same ground.
 */
function assertStandingOnTheWayBack(document, from, to, lands) {
  const held = document.activeElement;
  assert.notEqual(held, document.body,
    `the author's focus did not fall to the top of the document (${from} → ${to})`);
  assert.ok(held.isConnected, 'it is on an element that is on the page');
  assert.ok(placementGroup(document).contains(held),
    'inside the placement group as the toolbox now holds it, which is where the author was looking');
  assert.equal(held.dataset.action, lands,
    `on the "${lands}" control — the one the ${to} placement holds that moves the toolbox back to ${from}`);
  assert.equal(held.getAttribute('aria-label'), GROUP_TOOLTIPS[lands],
    'named by its D8 sentence, so what the author is told matches what they are standing on');
}

test('every placement control is a button in the toolbox tab order, in the order the band is read', () => {
  // With a file picker in reach, because a tool the app cannot use is disabled and so is out of the
  // tab order by a rule this ticket does not own (and one the checks below would mistake for a bug).
  const { document } = loadApp(undefined, { fs: createFileSystemEnv() });

  // The ticket's order, read off the document a browser will walk: the nine tools as the toolbox
  // holds them, then the group's left arrow, right arrow and fold control.
  assert.deepEqual(
    stopActions(document),
    [...TOOL_ORDER, 'arrow-left', 'arrow-right', 'collapse'],
    'the band is tabbed through as it is read: nine tools, then the group\'s ← → fold column',
  );
  for (const stop of tabStops(document)) {
    assert.equal(stop.tag, 'BUTTON',
      `the ${stop.action} control is a button — the element that is in the tab order by being one`);
    assert.ok(!stop.disabled, `and ${stop.action} is not disabled, the other way a control leaves the order`);
    assert.equal(stop.tabindex, null,
      `no tabindex on ${stop.action}: the document order is the tab order, with nothing inserted to re-sequence it`);
    assert.ok(!stop.inert, `${stop.action} is not inert to the keyboard`);
    assert.ok(stop.name, `and ${stop.action} has an accessible name, so no stop is a silent one`);
  }

  const group = placementGroup(document);
  assert.notEqual(group.tagName, 'BUTTON', 'the placement group is a group, not a stop of its own');
  assert.equal(group.getAttribute('tabindex'), null,
    'and it takes no tabindex, so the author tabs through its controls rather than into it');
  assert.ok(!group.hasAttribute('inert'), 'nor is it inert');
});

test('the toolbox tab order answers the placement, and a fold never re-orders the tools it brings back', () => {
  const { document } = loadApp();
  assert.deepEqual(stopActions(document), [...TOOL_ORDER, 'arrow-left', 'arrow-right', 'collapse'],
    'the band: nine tools, then ← → fold');

  toRightEdge(document);
  assert.deepEqual(stopActions(document), [...TOOL_ORDER, 'arrow-left', 'arrow-down', 'collapse'],
    'the right strip: the same nine tools, then ← ↓ fold in D6\'s row order');

  toLeftEdge(document);
  assert.deepEqual(stopActions(document), [...TOOL_ORDER, 'arrow-right', 'arrow-down', 'collapse'],
    'the left strip: the same group structure in the same order — the arrow for the edge the author is not on, '
    + 'then ↓ fold — with only the stylesheet mirroring that row, which section 13 of the Chromium file measures');

  clickFold(document);
  // jsdom evaluates no layout, so the `display: none` that takes the nine tools out of the tab order
  // is invisible here — ticket 05 pins that rule, and section 13 of the Chromium file measures the
  // walk. What this seam pins is the other half of D13's promise: a fold removes no tool and
  // re-orders none, so expanding puts the nine back where the author had them.
  assert.deepEqual(toolButtons(addToolbox(document)).map((button) => button.dataset.action), TOOL_ORDER,
    'folded, the nine tools are still the toolbox\'s children in the same order');
  assert.deepEqual(groupControls(document), ['expand'], 'with one control left standing in the group');

  clickFold(document);
  assert.deepEqual(stopActions(document), [...TOOL_ORDER, 'arrow-left', 'arrow-right', 'collapse'],
    'expanded again — the fold control\'s one target is the band (ticket 05) — with the nine tools in the order they had before the fold');
});

test('every placement control names itself with the exact sentence the spec gives it, in every placement', () => {
  for (const [place, move] of PLACEMENT_STOPS) {
    const { document } = loadApp();
    move(document);
    assert.equal(livePlacement(document), place, 'the toolbox is in the placement this row is about');
    const stops = tabStops(document).filter((stop) => stop.action in GROUP_TOOLTIPS);
    assert.ok(stops.length, `${place} offers at least one placement control to the keyboard`);
    for (const stop of stops) {
      assert.equal(stop.name, GROUP_TOOLTIPS[stop.action],
        `${place}: the "${stop.action}" control's accessible name is D8's sentence, verbatim`);
      assert.equal(endAddButton(document, stop.action).title, GROUP_TOOLTIPS[stop.action],
        `${place}: and its tooltip is the same sentence, so the pointer and the keyboard are told one thing`);
      assert.ok(!endAddButton(document, stop.action).querySelector(':scope > .ev-action-label'),
        `${place}: and nothing is drawn beside its icon that could name it differently`);
    }
  }
});

test('the fold control reports expanded or collapsed, in every placement and after a rebuild', () => {
  for (const [place, move] of PLACEMENT_STOPS) {
    const { document } = loadApp();
    move(document);
    assert.equal(
      foldControl(document).getAttribute('aria-expanded'),
      place === 'hidden' ? 'false' : 'true',
      `${place}: the fold control tells assistive technology whether the tools are there`,
    );
  }

  // And it still does after the toolbox the author is on has been replaced. An add rebuilds the group;
  // a rebuilt folded group that forgot its state would report an expansion it does not have.
  const { document } = loadApp();
  addFirstSection(document);
  toRightEdge(document);
  clickFold(document);
  assert.equal(foldControl(document).getAttribute('aria-expanded'), 'false', 'folded at the right edge');
  endAddAction(document, 'add-section-top');
  assert.equal(livePlacement(document), 'hidden', 'the add rebuilt the toolbox without unfolding it');
  assert.equal(foldControl(document).getAttribute('aria-expanded'), 'false',
    'and the rebuilt control still reports itself collapsed');
  assert.equal(foldControl(document).dataset.action, 'expand', 'facing outward, as the placement says');
});

test('a control pressed from the keyboard does exactly what clicking it does, and moves nothing else', () => {
  for (const move of FOCUS_MOVES) {
    const clicked = loadApp();
    addFirstSection(clicked.document);
    driveMove(clicked.document, move, clickControl);

    const pressed = loadApp();
    addFirstSection(pressed.document);
    driveMove(pressed.document, move, (document, action) => pressControl(pressed.window, document, action));
  }

  // The fold by the same shape of press: it is a placement change like any other, and it is the one
  // the author can reach without the pointer.
  const { window, document } = loadApp();
  addFirstSection(document);
  const fold = foldControl(document);
  fold.focus();
  assert.ok(pressControl(window, document, 'collapse'),
    'nothing cancels the press on the way: the app takes a keyboard press as the click it is');
  assert.equal(livePlacement(document), 'hidden', 'the press folded the toolbox');
  assert.ok(pressControl(window, document, 'expand'),
    'and the same holds of the press on the control it turned into');
  assert.equal(livePlacement(document), 'bottom', 'expanding by the same route brought the band back');
});

test('a move that takes the pressed control away hands focus to the way back', () => {
  for (const [from, pressed, to, lands] of FOCUS_MOVES) {
    const { document } = loadApp();
    addFirstSection(document);
    ARRIVE[from](document);
    assert.equal(livePlacement(document), from, `the author is working on the ${from} placement`);

    const control = endAddButton(document, pressed);
    control.focus();
    assert.equal(document.activeElement, control, `the author is standing on the "${pressed}" control`);
    control.click();

    assert.equal(livePlacement(document), to, `"${pressed}" moved the toolbox to ${to}`);
    assert.ok(!control.isConnected,
      `and the ${from} placement's "${pressed}" control is gone: the ${to} placement does not offer it`);

    assertStandingOnTheWayBack(document, from, to, lands);
    const held = document.activeElement;

    // And the author keeps going without hunting for the toolbox again: the control focus landed on
    // works, and it puts them back where they were, in the group there too.
    held.click();
    assert.equal(livePlacement(document), from, `pressing it takes the toolbox back to ${from}`);
    assert.equal(document.activeElement.dataset.action, pressed,
      `and focus is on a "${pressed}" control of the ${from} placement's group, not on the document`);
    assert.ok(placementGroup(document).contains(document.activeElement),
      'in the group as the placement it came back to holds it');
    assert.deepEqual(stopActions(document), [...TOOL_ORDER, ...groupControls(document)],
      'with the whole toolbox still tabbable from where the author now stands');
  }
});

test('a fold leaves the author standing on the control they pressed, both ways and from a strip', () => {
  const { document } = loadApp();
  addFirstSection(document);
  const fold = foldControl(document);
  fold.focus();

  clickFold(document);
  assert.equal(livePlacement(document), 'hidden', 'folded by the author');
  assert.equal(document.activeElement, fold,
    'and the very control they pressed still has focus: it was rewritten in place, not rebuilt under them');
  assert.equal(fold.dataset.action, 'expand', 'facing outward, in the same element');
  assert.equal(fold.getAttribute('aria-expanded'), 'false', 'and reporting the tools away');

  clickFold(document);
  assert.equal(livePlacement(document), 'bottom', 'expanded again');
  assert.equal(document.activeElement, fold, 'and focus never moved at all across the cycle');
  assert.equal(fold.getAttribute('aria-expanded'), 'true', 'with the reported state back to expanded');

  // The case a fold has to be careful about: folding from a strip takes two travel arrows out of the
  // group along with the tools, and none of that is allowed to move the author.
  toRightEdge(document);
  const stripFold = foldControl(document);
  stripFold.focus();
  clickFold(document);
  assert.equal(livePlacement(document), 'hidden', 'folded from the right strip');
  assert.deepEqual(groupControls(document), ['expand'], 'the strip\'s two travel arrows went with the placement');
  assert.equal(document.activeElement, stripFold, 'and the author is still on the control they pressed');
});

test('a placement change takes focus from nothing that is still on the page', () => {
  const { document } = loadApp();
  addFirstSection(document);
  // The author is on a tool and the move comes from a control they are not on. Focus is not the
  // placement's to move: it follows only when the element holding it is removed, which keeps a
  // placement change out of whatever the author was doing. (In a browser the pointer's own click
  // focuses the control it pressed; the check above pins that case, this one pins the other.)
  const tool = toolButtons(addToolbox(document)).find((button) => button.dataset.action === 'add-comment');
  tool.focus();
  endAddAction(document, 'arrow-right');
  assert.equal(livePlacement(document), 'right', 'the toolbox moved');
  assert.equal(document.activeElement, tool, 'and the control the author was on still has focus');

  // A caret in a field is the same case with more at stake.
  const title = document.querySelector('#evidence > .ev-section .ev-title-text');
  title.focus();
  endAddAction(document, 'arrow-down');
  assert.equal(livePlacement(document), 'bottom', 'and back to the band');
  assert.equal(document.activeElement, title, 'the author\'s caret is where they left it');
});

/** The keys this check presses at a document that is not editing anything, and the modifiers an
 *  author's other hand might be holding. None of them is a key the placement family owns — the
 *  ticket's claim is that no such key exists, so the battery is every key that could plausibly have
 *  been bound to a move or a fold. */
const PLAIN_KEYS = [
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
  'Enter', ' ', 'Escape', 'Tab', 'Delete', 'Backspace', '[', ']', 'f', 'p',
];

const MODIFIERS = [
  {}, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }, { altKey: true },
  { metaKey: true }, { ctrlKey: true, altKey: true },
];

/** Every letter but the one the app keeps for Save, which is an existing shortcut and nothing this
 *  check needs to reach through. The eight add letters are in here on purpose: a key that adds is
 *  allowed to change the document, and is not allowed to move the toolbox. */
const CONTROL_LETTERS = [...'abcdefghijklmnopqrstuvwxyz'].filter((letter) => letter !== 's');

/** Press one key at one element, with whatever the other hand is holding, through the app's own
 *  delegated keydown handler. */
function pressAt(window, target, key, modifiers = {}) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true, ...modifiers,
  }));
}

/**
 * The app's whole keyboard surface, read out of the one handler that owns it: the map and the single
 * key written beside it, because the map's own shape cannot name the letter for a section.
 */
function shortcutMap(source) {
  const body = scriptFunctionBody(source, 'onDocumentKeydown');
  const table = /var shortcutActions = \{([^}]*)\};/.exec(body);
  assert.ok(table, 'the document key handler keeps its add shortcuts in one map');
  const entries = [...table[1].matchAll(/([a-z]):\s*'([a-z-]+)'/g)].map((entry) => [entry[1], entry[2]]);
  const written = [...body.matchAll(/if \(key === '([a-z])'\) action = '([a-z-]+)';/g)]
    .map((entry) => [entry[1], entry[2]]);
  return { body, entries, written, map: new Map([...entries, ...written]) };
}

/**
 * The body of one app function, straight out of the embedded script: its declaration through the
 * brace that closes it. The functions read here hold no braces inside their strings, which is what
 * makes counting them an honest read of a whole handler rather than of one line of it.
 */
function scriptFunctionBody(source, name) {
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

test('no key the app owns moves the toolbox, folds it, or unfolds it', async () => {
  for (const [place, move] of PLACEMENT_STOPS) {
    const fs = createFileSystemEnv();
    const { window, document } = loadApp(undefined, { fs });
    // jsdom has no execCommand; the app's own Enter-in-a-field path calls it.
    window.document.execCommand = () => false;
    stubImagePipeline(window);
    // The file and URL flows are fed from a source file (ticket 01), and the app keeps one row per
    // imported file, so the battery is offered one before it starts pressing.
    fs.env.sourceFile = new window.File(['evidence bytes'], 'evidence-battery.txt');
    const section = addFirstSection(document);
    move(document);
    assert.equal(livePlacement(document), place, 'the toolbox is in the placement this row is about');
    const before = {
      place: livePlacement(document), group: groupControls(document), face: foldFace(document),
    };

    const battery = [
      ...PLAIN_KEYS.flatMap((key) => MODIFIERS.map((modifiers) => [key, modifiers])),
      ...CONTROL_LETTERS.map((letter) => [letter, { ctrlKey: true }]),
    ];
    for (const target of [document.body, section.querySelector('.ev-title-text')]) {
      for (const [key, modifiers] of battery) {
        const held = Object.keys(modifiers).join('+') || 'plain';
        pressAt(window, target, key, modifiers);
        assert.equal(livePlacement(document), before.place,
          `${place}: ${held} ${key} at a ${target.tagName} changed no placement`);
        assert.deepEqual(foldFace(document), before.face,
          `${place}: ${held} ${key} neither folded the toolbox nor unfolded it`);
        assert.deepEqual(groupControls(document), before.group,
          `${place}: ${held} ${key} changed no control of the placement group`);
      }
    }

    // Nothing was swallowed on the way, either: the eight content adds still add with the toolbox out
    // on this placement, which is the only thing the keyboard was ever for here.
    // A file add lands its row a task later, once the app has read the picked file, so the sweep
    // settles before it reads the document. `add-screenshot` is left out: the app keeps exactly one
    // pending placeholder and it settles on its own, so that claim is made by identity in 05's check.
    await waitFor(() => document.querySelector('#evidence .ev-file'));
    for (const [action, selector, delta] of SHORTCUT_ADDS) {
      if (!delta) continue;
      assert.ok(
        document.querySelector(selector),
        `${place}: the Ctrl shortcut for ${action} still reached its add (${selector} is in the document)`,
      );
    }
  }
});

test('the keyboard shortcut map is still exactly the nine add tools, and holds no placement verb', () => {
  const { body, entries, written, map } = shortcutMap(appSource());
  assert.ok(
    body.includes('if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey)'),
    'the add shortcuts are still one Ctrl-only branch of the document key handler',
  );
  assert.equal(map.size, entries.length + written.length, 'no key is bound twice');
  assert.deepEqual(
    [...map.entries()].sort(),
    Object.entries(ADD_SHORTCUT_KEYS).map(([action, key]) => [key, action]).sort(),
    'the keys the handler knows are exactly the nine add shortcuts — the three of the section add '
    + 'family and the six content adds, one key apiece, and nothing else',
  );
  for (const [key, action] of map) {
    assert.match(action, /^add-/, `${key} is bound to ${action}: an add, and nothing else`);
  }
  assert.deepEqual(
    [...body.matchAll(/'(collapse|expand|arrow-left|arrow-right|arrow-down|placement)'/g)]
      .map((match) => match[1]),
    [],
    'and the key handler never names one of the placement group\'s verbs, so no key can reach a placement',
  );
});

test('Escape changes no placement and still cancels what it always cancelled', () => {
  // The four states of the toolbox, each with what Escape is for today: nothing at all, an editing
  // field, and an open right-click toolbox. D14: placement and fold are none of its business.
  for (const [place, move] of PLACEMENT_STOPS) {
    const { window, document } = loadApp();
    stubImagePipeline(window);
    const section = addFirstSection(document);
    move(document);
    const before = {
      place: livePlacement(document), group: groupControls(document), face: foldFace(document),
    };
    assert.equal(before.place, place, 'the toolbox is in the placement this row is about');

    // Nothing focused: Escape from the page itself.
    pressAt(window, document.body, 'Escape');
    assert.deepEqual(
      { place: livePlacement(document), group: groupControls(document), face: foldFace(document) },
      before,
      `${place}: Escape at the page level leaves the toolbox exactly as it was`,
    );

    // A caret in an editing field: the field's own cancel, and nothing else.
    const title = section.querySelector('.ev-title-text');
    title.focus();
    pressAt(window, title, 'Escape');
    assert.deepEqual(
      { place: livePlacement(document), group: groupControls(document), face: foldFace(document) },
      before,
      `${place}: Escape with the caret in a field leaves the toolbox exactly as it was`,
    );
    assert.equal(document.activeElement, title, 'and the caret is where the author left it');

    // An open right-click toolbox: it closes, and closing it changes nothing about where the strip is.
    const palette = sectionPalette(section);
    assert.equal(palette.hasAttribute('data-palette-visible'), true,
      `${place}: a right-click opens the section toolbox over the strip, and it is open`);
    pressAt(window, document.body, 'Escape');
    assert.equal(palette.hasAttribute('data-palette-visible'), false, 'Escape closes it');
    assert.deepEqual(
      { place: livePlacement(document), group: groupControls(document), face: foldFace(document) },
      before,
      `${place}: and closing that toolbox changed nothing about where the strip is`,
    );
  }

  // The editing field with the most to lose: a URL row mid-edit, where Escape restores the saved
  // values. That behaviour is the URL suite's to pin cell by cell; what it has to survive this
  // feature is that it still happens at all, with a strip out.
  const { window, document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-url').click();
  const row = section.querySelector('.ev-url');
  const url = row.querySelector('.ev-url-input');
  const text = row.querySelector('.ev-text-input');
  url.value = 'https://saved.example';
  url.dispatchEvent(new window.Event('input', { bubbles: true }));
  text.value = 'Saved label';
  text.dispatchEvent(new window.Event('input', { bubbles: true }));
  pressAt(window, text, 'Enter');
  assert.equal(row.hasAttribute('data-editing'), false, 'the URL row is saved and at rest');

  toLeftEdge(document);
  assert.equal(livePlacement(document), 'left', 'and the strip is out on the left edge');
  row.querySelector(':scope > .ev-url-link')
    .dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, button: 2 }));
  document.querySelector('#evidence > .ev-section-palette [data-action="edit"]').click();
  assert.equal(row.hasAttribute('data-editing'), true, 'the row is being edited again');
  url.value = 'https://changed.example';
  url.dispatchEvent(new window.Event('input', { bubbles: true }));
  pressAt(window, url, 'Escape');
  assert.equal(row.hasAttribute('data-editing'), false, 'Escape still cancels the edit');
  assert.equal(
    row.querySelector(':scope > .ev-url-link').getAttribute('href'),
    'https://saved.example',
    'and restores the value the author had saved, which is all Escape ever did there',
  );
  assert.equal(livePlacement(document), 'left', 'and it left the strip on the left edge where it was');
});
