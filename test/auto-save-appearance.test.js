// .scratch/auto-save/13 — the Auto-save control as toolbar furniture (spec D13, D14).
//
// What this file pins is how the control looks, in the seam the repo already uses for the facts
// jsdom cannot render: the embedded stylesheet's rule text, read next to the computed style the same
// sheet gives a live page. The rules say what the app promises about appearance; the computed
// readings say the promise actually lands — the grey the toolbar draws its controls with in each
// appearance, the step the unavailable state takes, the treatment the control never acquires. Where
// a fact needs real geometry — the box on the Save button's line at a real width, what a real
// Chromium paints — it belongs to the Chromium suite (ticket 15), and nothing here pretends to
// measure it.
//
// The claims are the ticket's, in order: the control has explicit styling in both appearances on the
// toolbar's own muted tone and scale; the action group seats it, with no rule of its own that could
// put it on a line; an unavailable control is visibly greyed, in both appearances, and a greyed one
// is never ticked; it adds no colour token and wears none of the three colours this palette has
// already spent — red for unsaved changes, amber for a refusal, the accent blue for keyboard focus
// and drag targeting; it never wears or quotes the Save button's unsaved-changes treatment; it is
// absent from paper; a focused control keeps the same focus indication the toolbar's other controls
// get; nothing about it moves; and none of its styling reaches the saved bytes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  addFirstSection,
  createFileSystemEnv,
  loadApp,
  screenStyles,
  stylesheetRule,
  tick,
} from './helpers.js';

const CONTROL = '#auto-save-toggle';
const D1_SENTENCE = 'Saves about 15 seconds after you stop typing, into the folder you chose for '
  + 'Save. Turning this on asks you for that folder. Auto-save turns itself off when the page reloads.';

/** The screen sheet: everything before the print block, comments stripped. */
function screenCss() {
  return screenStyles().split('@media print')[0];
}

/** The inside of the @media print block, brace-walked the way test/print.test.js reads it. */
function printCss() {
  const source = screenStyles();
  const start = source.indexOf('@media print');
  assert.notEqual(start, -1, 'the app has a print-only media rule');
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(open + 1, i);
  }
  assert.fail('the print media rule is closed');
}

/** Every rule in a chunk of CSS, as { selector, declarations }. */
function allRules(css) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim().replace(/\s+/g, ' '),
    declarations: match[2].replace(/\s+/g, ' ').trim(),
  }));
}

/** The rules that name the control: the four screen rules and the print rule that hides it. */
function controlRules() {
  const named = [...allRules(screenCss()), ...allRules(printCss())]
    .filter((rule) => rule.selector.includes('auto-save-toggle'));
  assert.ok(named.length, 'the sheet styles the Auto-save control explicitly');
  return named;
}

/** The contents of every `@media` block whose header matches, brace-walked. */
function mediaBlocks(header) {
  const css = screenStyles();
  const blocks = [];
  for (let at = css.indexOf(header); at !== -1; at = css.indexOf(header, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      if (css[i] === '}') depth--;
      if (depth === 0) { end = i; break; }
    }
    assert.notEqual(end, -1, `${header} is closed`);
    blocks.push(css.slice(open + 1, end));
  }
  assert.ok(blocks.length, `the sheet has a ${header} block`);
  return blocks;
}

/** The colour *values* a declaration block paints with — never one of its property names. */
function colors(block) {
  const found = [];
  for (const declaration of block.split(';')) {
    const value = declaration.slice(declaration.indexOf(':') + 1);
    for (const match of value.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)) found.push(match[0]);
  }
  return found;
}

/**
 * True when a colour carries no hue. The 12 is only a statement about what counts as hueless — it says
 * nothing about this palette, and no check treats it as a colour the app uses.
 */
function isGrey(colour) {
  let channels;
  const rgb = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(colour);
  if (rgb) channels = rgb.slice(1).map(Number);
  else {
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
    if (!hex) return false;
    channels = hex.slice(1).map((part) => parseInt(part, 16));
  }
  const [r, g, b] = channels;
  return Math.max(r, g, b) - Math.min(r, g, b) <= 12;
}

/** A live page, its Auto-save control, and the computed style the app's own sheet gives it. */
function appearanceOf(window, element) {
  const style = window.getComputedStyle(element);
  return {
    color: style.color,
    accent: style.accentColor,
    background: style.backgroundColor,
    border: style.borderColor,
    opacity: style.opacity,
    animationName: style.animationName,
  };
}

// ---------------------------------------------------------------------
// Which rules exist at all
// ---------------------------------------------------------------------

// Everything else in this file reads rules; this one says how many there are. A control that picks up
// a rule in the phone-width block, in a reduced-motion block, or in a focus block has picked up a
// behaviour no ticket asked for, and the shortest way to pin that is to name the rules it has.
test('the control is styled by four screen rules and one print rule, and nothing else touches it', () => {
  const screen = allRules(screenCss()).filter((rule) => rule.selector.includes('auto-save-toggle'));
  const paper = allRules(printCss()).filter((rule) => rule.selector.includes('auto-save-toggle'));

  assert.deepEqual(screen.map((rule) => rule.selector), [
    CONTROL,
    ':root[data-theme="light"] #auto-save-toggle',
    ':root[data-theme="dark"] #auto-save-toggle',
    '#auto-save-toggle:disabled',
  ], 'one rule for the control as such, one per appearance, one for unavailable');
  assert.equal(paper.length, 1, 'and exactly one print rule names it');
  assert.match(paper[0].declarations, /display:\s*none\s*!important/);

  // Naming the id is not the only way to style a checkbox: `#toolbar input` or
  // `input[type="checkbox"]` would reach this control too and never appear in the census above. Every
  // screen rule that reaches an <input> at all is scoped to a named authored surface, so none of them is
  // styling this control without saying so.
  for (const rule of allRules(screenCss())) {
    if (!/(^|[\s>+~,])input\b/.test(rule.selector)) continue;
    assert.match(rule.selector, /\.ev-|\.rich-editor/,
      `${rule.selector} styles inputs, and says which authored surface it means rather than reaching into the toolbar`);
  }

  // Where those rules sit, and where the control deliberately has none.
  for (const block of mediaBlocks('@media (max-width: 720px)')) {
    assert.ok(!block.includes('auto-save-toggle'),
      'the phone-width block re-wraps the toolbar around the control rather than restyling it');
  }
  for (const block of mediaBlocks('@media (prefers-reduced-motion: reduce)')) {
    assert.ok(!block.includes('auto-save-toggle'),
      'the reduced-motion block has nothing to calm, because the control has no motion to begin with');
  }
  assert.doesNotMatch(screenCss(), /@keyframes[^{]*auto/i, 'no animation is named for the control');
});

// ---------------------------------------------------------------------
// Muted tone, in both appearances
// ---------------------------------------------------------------------

// D13's first sentence. The toolbar's controls are drawn in the appearance's muted grey (0077 and
// 0103 set that pattern); the control is named in both appearances with the same grey, on the box and
// the tick as well as the edge — because `accent-color` is what paints a native checkbox and, in
// Chromium, what its focus ring follows.
test('the control is styled explicitly in both the dark and the light appearance, in the toolbar’s grey', async () => {
  const css = screenCss();
  const base = stylesheetRule(css, CONTROL);
  const light = stylesheetRule(css, ':root[data-theme="light"] #auto-save-toggle');
  const dark = stylesheetRule(css, ':root[data-theme="dark"] #auto-save-toggle');

  assert.match(base, /(^|;)\s*color:\s*rgba\(128,\s*128,\s*128,\s*0\.9\)/,
    'at rest it is drawn in the grey the Save, Print and theme controls are drawn in');
  assert.match(base, /accent-color:\s*rgba\(128,\s*128,\s*128,\s*0\.9\)/,
    'and a native checkbox paints its box, its tick and its focus ring with that same neutral');

  // The appearance rules are not decoration: each names the value that appearance's own muted token
  // holds, so the control moves with the toolbar it belongs to.
  const lightMuted = /--ev-muted-text-strong:\s*(#[0-9a-f]{6})/.exec(stylesheetRule(css, ':root[data-theme="light"]'));
  const darkMuted = /--ev-muted-text-strong:\s*(#[0-9a-f]{6})/.exec(stylesheetRule(css, ':root[data-theme="dark"]'));
  assert.ok(lightMuted && darkMuted, 'each appearance states its muted control grey');
  assert.match(light, new RegExp('(^|;)\\s*color:\\s*' + lightMuted[1]),
    'the light appearance draws the box’s edge in the light toolbar’s grey');
  assert.match(light, new RegExp('accent-color:\\s*' + lightMuted[1]),
    'and fills a ticked box with it — dark enough for the browser to paint the tick light');
  assert.match(dark, /(^|;)\s*color:\s*rgba\(128,\s*128,\s*128,\s*0\.9\)/,
    'the dark appearance draws the edge in the grey the dark toolbar’s buttons use');
  assert.match(dark, new RegExp('accent-color:\\s*' + darkMuted[1]),
    'and fills a ticked box with the dark appearance’s muted token — light enough for a dark tick');

  // And the rules land: the same page, the app's own appearance switch, real computed values.
  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  const lightPage = appearanceOf(window, control);
  assert.equal(lightPage.color, 'rgb(80, 86, 90)', 'the light page computes to the light toolbar grey');
  assert.equal(lightPage.accent, 'rgb(80, 86, 90)', 'box, tick and ring included');

  document.getElementById('theme-toggle').click();
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark', 'the author switched appearance');
  const darkPage = appearanceOf(window, control);
  assert.equal(darkPage.color, 'rgba(128, 128, 128, 0.9)', 'and the dark page computes to the dark toolbar grey');
  assert.equal(darkPage.accent, 'rgb(184, 184, 184)', 'with the ticked box the other way round');
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});

// "Sized to sit on the Save button's line": the control is set on the toolbar's scale rather than
// left at whatever size a browser fancies, and it brings no box or leading that could stretch the
// line it has been added to.
test('the control is sized on the toolbar controls’ scale, not on one of its own', () => {
  const css = screenCss();
  const control = stylesheetRule(css, CONTROL);
  const toolbarButtons = stylesheetRule(css, '#toolbar button');
  assert.match(toolbarButtons, /font:\s*inherit/, 'the toolbar gives its buttons the toolbar’s own font');

  assert.match(control, /font:\s*inherit/,
    'and the control takes that same font, so its em is the em its neighbours are drawn in');
  assert.match(control, /line-height:\s*1/,
    'its line box is its own em square, so it cannot make the toolbar line taller');
  assert.match(control, /box-sizing:\s*border-box/, 'the box is stated as the author sees it');
  assert.match(control, /width:\s*1em\s*;/, 'one em square, in both directions');
  assert.match(control, /height:\s*1em\s*;/, 'and not a box measured in pixels, which would stop tracking the toolbar');
  assert.match(control, /margin:\s*0\s*;/,
    'with no margin of its own — the action group’s gap spaces it from Save and from the strip');
  assert.ok(!/font-size/.test(control),
    'it sets no type size of its own: the em it is sized in is the one the toolbar hands it');
});

// ---------------------------------------------------------------------
// Where it sits
// ---------------------------------------------------------------------

// D1: the seating belongs to the action group, not to the control. It shares that group's gap and its
// vertical centring, and no rule anywhere gives it a line, a column, or a margin of its own. What the
// control's box really measures at a real width is pinned in the Chromium suite, not here.
test('the action group seats the control on the Save button’s line, and no rule gives it a line of its own', () => {
  const css = screenCss();
  assert.match(css,
    /#toolbar \.toolbar-actions,\s*#toolbar \.toolbar-utilities\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center/,
    'the group is a flex row and centres what is in it — which is what puts the control on the line');
  assert.match(stylesheetRule(css, '#toolbar .toolbar-actions'), /gap:\s*10px/,
    'and its gap is what spaces the controls along it');

  // A rule that would take the control out of that row: its own display, float, clear, order,
  // positioning, flex properties, a full-width box, or a margin that fights the group's gap.
  const offTheLine = /(^|;)\s*(display|float|clear|order|position|flex|flex-grow|flex-basis|flex-shrink|flex-wrap|min-width|max-width|margin-top|margin-bottom|margin-left|margin-right)\s*:/;
  // A width stated as a share of the row is the one kind of sizing that would pull the control off the
  // line; its own box, sized in em, is not. A property test and a value test are two questions, so the
  // second one gets its own pattern.
  const stretchedAcrossTheRow = /(^|;)\s*width:[^;]*%/;
  for (const rule of controlRules()) {
    if (rule.declarations.includes('display: none')) continue; // the print rule, which hides rather than seats
    const offenders = rule.declarations.split(';').map((decl) => decl.trim())
      .filter((decl) => decl && (offTheLine.test(`${decl};`) || stretchedAcrossTheRow.test(`${decl};`)));
    assert.deepEqual(offenders, [], `${rule.selector} leaves the control in the group’s flow`);
  }
});

// ---------------------------------------------------------------------
// The unavailable state
// ---------------------------------------------------------------------

// D13 and user story 31: a greyed control has to read as greyed without reading its tooltip. It takes
// the fade the app already uses for a disabled control, nothing in the available state fades it, and
// the one rule that does fades it in either appearance.
test('an unavailable control is visibly greyed in both appearances, and a step apart from an available one', async () => {
  const css = screenCss();
  const disabled = stylesheetRule(css, '#auto-save-toggle:disabled');
  const opacity = /opacity:\s*([0-9.]+)/.exec(disabled);
  assert.ok(opacity, 'the unavailable state fades the control');
  const value = Number(opacity[1]);
  assert.ok(value >= 0.25 && value <= 0.7, `${opacity[1]} reads as greyed without vanishing`);
  assert.match(disabled, /cursor:\s*not-allowed/, 'and the cursor says what the pointer would find');

  // The precedent, named: the app greys a disabled control one way, not once per surface.
  const toolboxDisabled = stylesheetRule(css, '#evidence > .ev-end-add-toolbox > button:disabled');
  assert.match(toolboxDisabled, new RegExp('opacity:\\s*' + opacity[1]),
    'it greys the way the app already greys a disabled control');
  assert.match(toolboxDisabled, /cursor:\s*not-allowed/, 'with the same cursor');

  // No available rule fades it, and the grey carries no appearance selector — so the step belongs to
  // the unavailable state, in either appearance.
  for (const rule of controlRules()) {
    if (rule.selector.includes(':disabled')) {
      assert.ok(!rule.selector.includes('[data-theme='),
        `${rule.selector} greys the control in either appearance, not in one of them`);
      continue;
    }
    assert.ok(!/opacity/.test(rule.declarations),
      `${rule.selector} leaves an available control at full strength`);
  }

  // The runtime half: a page this browser cannot save from, in each appearance, against the Save
  // button beside it — which stays fully lit, because it is still able to do something.
  const available = loadApp(undefined, { fs: createFileSystemEnv() });
  const availableControl = available.document.getElementById('auto-save-toggle');
  assert.equal(availableControl.disabled, false, 'a folder-capable page starts with an available control');
  assert.equal(appearanceOf(available.window, availableControl).opacity, '1');

  const unsupported = loadApp(undefined, { fileSystemAccess: false });
  const greyed = unsupported.document.getElementById('auto-save-toggle');
  assert.equal(greyed.disabled, true, 'a page that can never save into a folder greys it');
  assert.equal(greyed.checked, false, 'and a greyed control is never ticked, so its box reads as off');
  assert.match(greyed.title, /requires a Chromium-based browser/, 'naming the reason in its tooltip');
  for (const appearance of ['light', 'dark']) {
    if (unsupported.document.documentElement.dataset.theme !== appearance) {
      unsupported.document.getElementById('theme-toggle').click();
      await tick();
    }
    const faded = appearanceOf(unsupported.window, greyed);
    assert.equal(faded.opacity, opacity[1],
      `the ${appearance} appearance fades it by the amount the rule states, no more and no less`);
    assert.notEqual(faded.opacity, appearanceOf(unsupported.window, unsupported.document.getElementById('save-btn')).opacity,
      `and it is a visible step down from the Save button beside it in the ${appearance} appearance`);
  }
  await tick(); // let both pages’ queued work land before their windows go
  available.window.close();
  unsupported.window.close();
});

// ---------------------------------------------------------------------
// Colour discipline
// ---------------------------------------------------------------------

// D13's palette rule, in both directions. The control may not wear one of the three colours this app
// has already spent, and it may not mint a fourth: every colour it wears is a colour the rest of the
// sheet already wears, carries no hue, and arrives without a custom property of its own.
test('the control introduces no colour and wears none of the three the app has already reserved', () => {
  const css = screenCss();
  const reserved = [
    /rgba?\(\s*220,\s*40,\s*40/, /rgba?\(\s*190,\s*35,\s*35/, // unsaved changes
    /rgba?\(\s*255,\s*193,\s*7/, /rgba?\(\s*255,\s*176,\s*0/, /rgba?\(\s*150,\s*100,\s*0/,
    /rgba?\(\s*255,\s*196,\s*80/, // a refusal
    /rgba?\(\s*0,\s*120,\s*215/, /#0078d7/i, /#125b8e/i, // keyboard focus and drag targeting
  ];
  const reservedTokens = [/--ev-focus-edge/, /--ev-paste-status-/, /--ev-title-caret-color/, /--ev-accent/];
  const tokens = new Set([...css.matchAll(/(--ev-[a-z-]+)\s*:/g)].map((match) => match[1]));
  // The palette the rest of the sheet wears, with the control's own rules cut out of it: a colour is
  // allowed here only if the app was already drawing with it.
  const ownRules = controlRules();
  const wornElsewhere = (() => {
    const spans = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((match) => match[1].includes('auto-save-toggle'))
      .map((match) => [match.index, match.index + match[0].length]);
    let cut = css;
    for (const [start, end] of spans.reverse()) cut = `${cut.slice(0, start)} ${cut.slice(end)}`;
    return cut;
  })();

  for (const rule of ownRules) {
    // First that whatever the rule paints with is a colour the comparisons below can read at all: a
    // colour by name, an hsl(), or a mix would otherwise be invisible to every claim in this check.
    assert.ok(!/\b(red|blue|green|yellow|orange|purple|pink|brown|black|white|gray|grey|cyan|magenta|silver|gold|navy|teal|olive|lime|aqua|fuchsia|maroon)\b/i.test(rule.declarations),
      `${rule.selector} names no colour in words, which no comparison here could recognise`);
    assert.ok(!/hsla?\(|hwb\(|lab\(|lch\(|oklch\(|color-mix\(/.test(rule.declarations),
      `${rule.selector} names no colour function these checks could not compare`);
    for (const colour of colors(rule.declarations)) {
      assert.ok(!reserved.some((pattern) => pattern.test(colour)),
        `${rule.selector} does not wear ${colour}: that colour already means something else here`);
      assert.ok(isGrey(colour), `${rule.selector}: ${colour} carries no hue`);
      assert.ok(wornElsewhere.includes(colour),
        `${rule.selector} wears ${colour}, which the rest of the sheet already wears`);
    }
    for (const pattern of reservedTokens) {
      assert.ok(!pattern.test(rule.declarations),
        `${rule.selector} does not name ${pattern}, whose colour is spoken for`);
    }
    assert.ok(!/--ev-[a-z-]+\s*:/.test(rule.declarations),
      `${rule.selector} defines no custom property — the control adds no colour token`);
    for (const used of rule.declarations.matchAll(/var\((--ev-[a-z-]+)/g)) {
      assert.ok(tokens.has(used[1]), `${rule.selector} only names a token the sheet already declares`);
    }
  }

  // The palette itself gained nothing either: no token anywhere names the feature.
  for (const token of tokens) {
    assert.ok(!/auto/i.test(token), `${token} is not an Auto-save colour token`);
  }
});

// ---------------------------------------------------------------------
// What it never borrows from the Save button
// ---------------------------------------------------------------------

// D9 and D13: the Save button is the whole signal. The control never wears, imitates, or quotes its
// unsaved-changes treatment — no shared class, no red wash, no pulse, and none of its wording.
test('the control never wears or quotes the Save button’s unsaved-changes treatment', async () => {
  for (const rule of controlRules()) {
    assert.ok(!/has-unsaved-changes/.test(rule.selector),
      `${rule.selector} — the unsaved-changes treatment belongs to the Save button alone`);
    assert.ok(!/ev-save-background-pulse/.test(rule.declarations),
      `${rule.selector} does not imitate the button’s pulse`);
  }

  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  const save = document.getElementById('save-btn');
  const before = appearanceOf(window, control);

  const section = addFirstSection(document);
  section.querySelector('.ev-title-text').textContent = 'Unwritten work';
  await tick(); // the app counts the change through its own mutation observer

  assert.equal(save.classList.contains('has-unsaved-changes'), true,
    'the dirty document lights the Save button, exactly as it always did');
  assert.equal(save.textContent, 'Save!', 'in the button’s own words');
  const dirtySave = appearanceOf(window, save);
  assert.equal(dirtySave.background, 'rgba(220, 40, 40, 0.14)', 'with the red wash on it');

  assert.equal(control.className, '', 'and the control takes no class at all, dirty or clean');
  assert.deepEqual(appearanceOf(window, control), before,
    'not one of its colours, its wash or its opacity moves while the document is dirty');
  assert.equal(control.textContent, '', 'it never borrows the button’s wording');
  assert.equal(control.title, D1_SENTENCE,
    'its tooltip stays the one sentence about what turning it on does');
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});

// ---------------------------------------------------------------------
// Motion
// ---------------------------------------------------------------------

// Out of scope for the feature and stated by D13: no motion. The control never animates,
// transitions, or pulses — the red pulse beside it stays the only moving thing on the line.
test('nothing about the control moves', async () => {
  for (const rule of controlRules()) {
    for (const motion of ['animation', 'transition', 'transform', 'will-change']) {
      assert.ok(!new RegExp('(^|;)\\s*' + motion).test(rule.declarations),
        `${rule.selector} sets no ${motion}`);
    }
  }
  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  assert.equal(appearanceOf(window, control).animationName, 'none',
    'and the live page agrees: the control runs no animation');
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});

// ---------------------------------------------------------------------
// Paper and the saved file
// ---------------------------------------------------------------------

// D14: the control is chrome, so it is stripped from the saved bytes and absent from a printout — and
// the print block, following the add toolbox's precedent, says so of this control by name rather than
// leaving it to the generic rules that happen to cover it.
test('the control is absent from a print rendering and named in the print block that hides it', async () => {
  const print = printCss();
  assert.match(stylesheetRule(print, CONTROL), /display:\s*none\s*!important/,
    'the checkbox costs no paper, like the rest of the toolbar');
  assert.match(stylesheetRule(print, '#toolbar'), /display:\s*none\s*!important/,
    'named in the same rule that hides the toolbar it lives in');

  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  assert.equal(control.hasAttribute('data-chrome'), true,
    'and it carries the app’s chrome marker, so the generic chrome rule hides it as well');
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});

// D13 and D15: an ordinary focusable control whose ring stays neutral. The toolbar's controls get
// their focus indication from the browser — none of them suppresses it and none draws a custom one —
// and the control does the same, with the ring following the neutral accent above rather than the
// app's focus colour.
test('a focused control keeps the focus indication the toolbar’s other controls get', async () => {
  for (const rule of controlRules()) {
    assert.ok(!/outline/.test(rule.declarations),
      `${rule.selector} leaves the browser’s focus ring alone, as every toolbar control does`);
    assert.ok(!/box-shadow/.test(rule.declarations),
      `${rule.selector} draws no focus wash of its own`);
  }
  for (const selector of ['#save-btn', '#print-btn', '#theme-toggle']) {
    assert.ok(!/outline|box-shadow/.test(stylesheetRule(screenCss(), selector)),
      `${selector} is in the same arrangement, so the control is not singled out by a ring`);
  }
  assert.match(stylesheetRule(screenCss(), CONTROL), /accent-color:/,
    'the colour a Chromium focus ring follows is stated for the control, and stated neutral');

  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  control.focus();
  assert.equal(document.activeElement, control, 'the author can put the focus on it');
  assert.ok(control.tabIndex >= 0 && !control.hasAttribute('tabindex'),
    'and it is an ordinary stop in the tab order');
  // Where the app does take a ring away, it says from what — a census of the sheet rather than a claim
  // about one rule, so nothing can suppress this control's ring from a distance.
  const ringless = allRules(screenCss()).filter((rule) => /outline:\s*none/.test(rule.declarations));
  assert.ok(ringless.length, 'the sheet does suppress a ring somewhere, so this is a real question');
  for (const rule of ringless) {
    assert.match(rule.selector, /\.ev-text|\.rich-editor/,
      `${rule.selector} takes a focus ring away, and only from an authored text surface`);
  }
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});

// D14 from the author's side: none of this styling reaches the file. The control carries no class, no
// inline style and no state attribute, and the bytes the app writes name it nowhere.
test('the control’s styling never reaches the saved bytes', async () => {
  const fs = createFileSystemEnv();
  const { window, document } = loadApp(undefined, { fs });
  const section = addFirstSection(document);
  section.querySelector('.ev-title-text').textContent = 'Basket before applying SPRING10';

  const control = document.getElementById('auto-save-toggle');
  control.click();
  await tick();
  control.click(); // unticking stops the schedule, so no app timer outlives this check
  await tick();

  assert.equal(control.getAttribute('class'), null, 'the control carries no class');
  assert.equal(control.getAttribute('style'), null, 'no inline style');
  assert.equal(control.getAttribute('checked'), null, 'and its tick is state, not markup');

  document.getElementById('save-btn').click();
  await tick();
  const written = fs.env.files.get('index.html');
  assert.ok(written.includes('Basket before applying SPRING10'), 'the document was written');
  const authored = (() => {
    const saved = new JSDOM(written).window.document;
    // The saved file carries the app's own <style> and <script> — the program that makes it boot.
    // Everything else in it is what the author saved.
    saved.querySelectorAll('script, style').forEach((node) => node.remove());
    return saved.documentElement.outerHTML;
  })();
  assert.ok(!authored.includes('auto-save-toggle'), 'the saved document does not name the control');
  assert.ok(!/<input/i.test(authored), 'no checkbox reached the file');
  assert.ok(!/accent-color|appearance:/i.test(authored), 'and none of its styling travelled with it');
  await tick(); // let the app’s queued work land before the window goes
  window.close();
});
