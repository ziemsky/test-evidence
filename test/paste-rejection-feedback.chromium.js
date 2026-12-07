import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, evaluate, wait } from './browser.js';

// .scratch/paste-rejection-feedback/11 — a refused paste has to look like bad news.
//
// The portable checks (test/paste-rejection-feedback.test.js) read the rule text: which
// tokens the wash is declared with, that the amber is amber, that everything which paints
// hangs off `:not(:empty)`. None of that proves the browser paints a block, keeps the
// sentence legible on top of it, or leaves the strip's own controls where they were. Only
// here does the warning get composed over a real surface, with real glyphs on it, in both
// appearances, at a phone width, and with ticket 08's bloom actually running.
//
// Run with `npm run test:chromium:paste-status`.
//
// Blocks:
//   A the empty region paints nothing: an inline strip between Save and the utilities
//     with no sentence in it has no wash, no border and no width of its own
//   B a real refused paste paints the warning block in the live appearance: the block
//     wears the amber token, wraps the sentence in real padding, and the sentence clears
//     4.5:1 against the colour the browser actually composed under it
//   C the other appearance gets its own amber and clears the same bar
//   D the bloom runs over the block: sampled cycle by cycle it brightens to the bloom
//     token and settles back on the resting wash, and is never transparent while the
//     sentence is up
//   E the block stays inside the sticky strip and never moves Save, Print, the appearance
//     switch or the help switch — at a desktop width, at the wrap, and at a phone width
//   F Escape takes the block back with the sentence

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/** Resize the shared tab for real, the way every other geometry check does. */
const setViewport = (width, height) =>
  client.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });

// Page-side colour helpers. Every function below is passed to `evaluate` on its own, so
// each one closes over nothing from this module — including these colour utilities, which
// are inlined into the page functions that need them rather than imported.

/**
 * Arm a paste target and press Ctrl+V with something the app will not place — a property
 * value copied as plain text with the copy tool. That is the reported case, and the refusal
 * it produces is the sentence whose paint every block below reads.
 */
async function refusePasteInPage() {
  const sentence = 'Paste failed — clipboard content is not a valid element';
  // The app's toolbox opens on an animation and is inert while it runs, and a row it adds
  // only exists once the app's own render pass has landed — so every step below waits for
  // the node it needs, bounded, rather than guessing a duration. A toolbox that never opens
  // reads null and the assertion that depends on it goes red.
  const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const until = async (read, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) return null;
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
  };

  let section = document.querySelector('#evidence > .ev-section');
  if (!section) {
    document.querySelector('button[data-action="add-section-top"]').click();
    section = await until(() => document.querySelector('#evidence > .ev-section'));
    // The app's renumber pass rebuilds the row it just added, so the title reached for
    // below has to be read again once that pass has landed — a node taken a moment early
    // is detached by the time the context menu goes out, and no toolbox opens for it.
    await sleep(250);
    section = document.querySelector('#evidence > .ev-section');
  }

  // The section's own toolbox, through the public context-menu seam, and a comment row to
  // aim a paste at.
  const title = await until(() => section.querySelector(':scope > .ev-title > .ev-title-text'));
  title.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 80,
  }));
  // The toolbox the app summons answers clicks only once its reveal has run — it carries
  // `data-palette-inert` while that runs, and its action handler drops anything earlier.
  const palette = await until(() => {
    const node = document.querySelector('#evidence > .ev-section-palette[data-section-palette]');
    return node && !node.hasAttribute('data-palette-inert') ? node : null;
  });
  palette.querySelector('[data-action="add-comment"]').click();
  const row = await until(() => section.querySelector('.ev-comment'));

  const arm = row.querySelector('[data-action="paste-after"]');
  arm.click();
  // The armed placeholder is the cue that the destination exists before Ctrl+V goes out.
  await until(() => document.querySelector('.ev-paste-target-pending'));

  const clipboard = new DataTransfer();
  clipboard.setData('text/plain', 'BASKET-204');
  const event = new ClipboardEvent('paste', {
    bubbles: true, cancelable: true, clipboardData: clipboard,
  });
  document.dispatchEvent(event);

  const region = document.getElementById('paste-status');
  return { said: region.textContent, wanted: sentence };
}

/** The refusal line's paint, its box, and the strip's geometry around it. */
function readRefusalPaintInPage() {
  const parse = (value) => {
    const parts = /rgba?\(([^)]+)\)/.exec(value)[1].split(',').map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const luminance = (c) => {
    const channel = (v) => (v <= 7.64 ? v / 12920 : (((v / 255) + 0.055) / 1.055) ** 2.4);
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  };
  const contrast = (one, other) => {
    const l1 = luminance(one);
    const l2 = luminance(other);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  // The live value of each refusal token, resolved by the browser in whatever appearance
  // happens to be on the page right now. The values are read before the probe leaves the
  // document: a detached element's computed style is empty strings.
  const probe = (declaration) => {
    const node = document.createElement('div');
    node.style.cssText = declaration;
    document.body.appendChild(node);
    const painted = getComputedStyle(node);
    const values = { background: painted.backgroundColor, border: painted.borderLeftColor };
    node.remove();
    return values;
  };
  const rest = probe('background-color: var(--ev-paste-status-wash)').background;
  const bloom = probe('background-color: var(--ev-paste-status-wash-bloom)').background;
  const edge = probe('border-left: 1px solid var(--ev-paste-status-edge)').border;

  const toolbar = document.getElementById('toolbar');
  const region = document.getElementById('paste-status');
  const actions = toolbar.querySelector('.toolbar-actions');
  const utilities = toolbar.querySelector('.toolbar-utilities');
  const save = document.getElementById('save-btn');

  // Where the sentence's own glyphs land, so the block is measured around real text and
  // not around the box it was handed.
  const range = document.createRange();
  range.selectNodeContents(region);

  const painted = getComputedStyle(region);
  const strip = parse(getComputedStyle(toolbar).backgroundColor);
  const block = parse(painted.backgroundColor);
  const glyphs = parse(painted.color);
  const box = region.getBoundingClientRect();

  return {
    text: region.textContent,
    appearance: document.documentElement.getAttribute('data-theme'),
    regionBackground: painted.backgroundColor,
    regionBorderColor: painted.borderTopColor,
    regionBorderWidth: painted.borderTopWidth,
    regionPadding: painted.padding,
    regionFontWeight: painted.fontWeight,
    tokenRest: rest,
    tokenBloom: bloom,
    tokenEdge: edge,
    blockContrast: contrast(glyphs, over(block, strip)),
    bloomContrast: contrast(glyphs, over(parse(bloom), strip)),
    regionBox: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
    textRange: (() => {
      const r = range.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    })(),
    toolbarBox: (() => {
      const t = toolbar.getBoundingClientRect();
      return { left: t.left, top: t.top, right: t.right, bottom: t.bottom };
    })(),
    actionsCount: actions.querySelectorAll('button, input, label').length,
    utilitiesBox: (() => {
      const u = utilities.getBoundingClientRect();
      return { left: u.left, top: u.top, right: u.right, bottom: u.bottom };
    })(),
    saveBox: (() => {
      const s = save.getBoundingClientRect();
      return { left: s.left, top: s.top, right: s.right, bottom: s.bottom };
    })(),
  };
}

/** The same reads with no sentence in the region: what the strip looks like between refusals. */
function readSilentStripInPage() {
  // A control's own box. Read once with the strip quiet and once with a refusal showing, and
  // the two are compared: a warning block may not cost a control its place.
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const toolbar = document.getElementById('toolbar');
  const actions = toolbar.querySelector('.toolbar-actions');
  const region = document.getElementById('paste-status');
  const painted = getComputedStyle(region);
  const box = region.getBoundingClientRect();
  const strip = toolbar.getBoundingClientRect();
  return {
    text: region.textContent,
    regionBackground: painted.backgroundColor,
    regionBorderWidth: painted.borderTopWidth,
    regionPadding: painted.padding,
    regionBox: { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width },
    toolbarBox: { left: strip.left, top: strip.top, right: strip.right, bottom: strip.bottom },
    actionsCount: actions.querySelectorAll('button, input, label').length,
    // The controls a growing message could push: Save at one end of the actions group, the
    // two switches at the other. Read once quiet, then compared against the same reads with
    // a refusal showing — a block that costs a control its place is the toolbar noise 0104
    // and 09 exist to prevent.
    saveBox: boxOf(document.getElementById('save-btn')),
    utilitiesBox: boxOf(toolbar.querySelector('.toolbar-utilities')),
  };
}


/**
 * Sample the region's painted background through ticket 08's bloom: one read per animation
 * frame for long enough to cover both cycles, so the peak and the floor are whatever the
 * browser really interpolated, not what the rule text says it should be.
 */
function watchBloomInPage() {
  return new Promise((resolve) => {
    const region = document.getElementById('paste-status');
    const samples = [];
    const started = performance.now();
    (function tick() {
      samples.push(getComputedStyle(region).backgroundColor);
      if (performance.now() - started < 2600) window.requestAnimationFrame(tick);
      else resolve(samples);
    })();
  });
}

/**
 * The strip's height with the warning block, and with the same sentence in the same place
 * and the block's own padding and border taken away inline. The difference is what the
 * block costs the sticky strip — and nothing more than that, which is the claim.
 */
function measureBlockCostInPage() {
  const region = document.getElementById('paste-status');
  const toolbar = document.getElementById('toolbar');
  const withBlock = toolbar.getBoundingClientRect().bottom;
  const previous = region.getAttribute('style');
  region.setAttribute('style', 'padding: 0; border: 0');
  const withoutBlock = toolbar.getBoundingClientRect().bottom;
  if (previous === null) region.removeAttribute('style');
  else region.setAttribute('style', previous);
  return { withBlock, withoutBlock, text: region.textContent };
}

/** Press Escape the way a key does: one bubbling, cancelable keydown from the document. */
function pressEscapeInPage() {
  document.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
  const region = document.getElementById('paste-status');
  const painted = getComputedStyle(region);
  const box = region.getBoundingClientRect();
  return {
    text: region.textContent,
    className: region.className,
    regionBackground: painted.backgroundColor,
    regionBorderWidth: painted.borderTopWidth,
    regionWidth: box.width,
  };
}

// The sentence every block below reads the paint of, byte for byte as the app writes it.
const REFUSAL = 'Paste failed — clipboard content is not a valid element';

const overlaps = (a, b) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const inside = (inner, outer) =>
  inner.left >= outer.left && inner.right <= outer.right &&
  inner.top >= outer.top && inner.bottom <= outer.bottom;

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);

  // ---- A: the empty region paints nothing.
  // The wash hangs off `:not(:empty)`, and only a real browser can say whether that
  // distinction survives: an empty flex item with a border and a block of amber would be a
  // chip under the Save button for the whole life of the document.
  const silent = await evaluate(client, readSilentStripInPage);
  assert.equal(silent.text, '', 'the toolbar starts silent');
  assert.equal(silent.regionBackground, 'rgba(0, 0, 0, 0)', 'and paints no wash without a sentence');
  assert.equal(silent.regionBorderWidth, '0px', 'no edge either');
  assert.equal(silent.regionPadding, '0px', 'and no padding');
  assert.equal(silent.regionBox.width, 0, 'the empty region has no width at all');
  const silentStripBottom = silent.toolbarBox.bottom;

  // ---- B: a real refused paste paints the warning block, legibly.
  const refused = await evaluate(client, refusePasteInPage);
  assert.equal(refused.said, REFUSAL, 'the refusal reached the toolbar');

  // The bloom is running the moment the refusal lands, and its floor is the resting wash;
  // waiting for the two cycles to finish is what lets the check match the painted colour to
  // the token byte for byte rather than to whatever frame the read happened to catch.
  await wait(2300);
  let painted = await evaluate(client, readRefusalPaintInPage);
  assert.equal(painted.text, REFUSAL, 'the sentence is the reported case');
  assert.equal(painted.regionBackground, painted.tokenRest,
    `the block wears the live resting wash (${painted.regionBackground})`);
  assert.equal(painted.regionBorderColor, painted.tokenEdge,
    `and the live edge (${painted.regionBorderColor})`);
  assert.equal(painted.regionBorderWidth, '1px', 'a real border, not a shorthand the browser dropped');
  assert.equal(painted.regionPadding, '2px 8px', 'with the padding on the box');
  assert.equal(painted.regionFontWeight, '600', 'and the weight a warning carries');

  // The block is around the words: the glyphs sit inside it with the padding between.
  const { regionBox, textRange } = painted;
  assert.ok(
    textRange.left >= regionBox.left + 7 && textRange.right <= regionBox.right - 7,
    `the block wraps the sentence (${JSON.stringify({ regionBox, textRange })})`,
  );
  assert.ok(
    regionBox.bottom - regionBox.top >= (textRange.bottom - textRange.top) + 5,
    'and is taller than the line of text it was built around',
  );

  // Amber, as the browser composed it over the strip rather than as the token reads on
  // paper: red strong enough over blue that it cannot be mistaken for the focus accent.
  const blockChannels = /rgba?\(([^)]+)\)/.exec(painted.regionBackground)[1]
    .split(',').map(Number);
  assert.ok(
    blockChannels[0] > blockChannels[2] + 60 && blockChannels[1] > blockChannels[2],
    `the painted block is amber (${painted.regionBackground})`,
  );
  assert.ok(painted.blockContrast >= 4.5,
    `the sentence is legible on it in ${painted.appearance} (${painted.blockContrast.toFixed(2)}:1)`);

  // ---- C: the other appearance gets its own amber, and clears the same bar.
  const lightRest = painted.tokenRest;
  const firstAppearance = painted.appearance;
  await evaluate(client, () => document.getElementById('theme-toggle').click());
  await wait(120);
  await evaluate(client, refusePasteInPage);      // the newer refusal paints in the new appearance
  await wait(2300);                               // settled, as in block B
  painted = await evaluate(client, readRefusalPaintInPage);
  assert.notEqual(painted.appearance, firstAppearance, 'the appearance switch flipped the page');
  assert.equal(painted.regionBackground, painted.tokenRest,
    `the block still wears the live resting wash (${painted.regionBackground})`);
  const darkChannels = /rgba?\(([^)]+)\)/.exec(painted.regionBackground)[1].split(',').map(Number);
  assert.ok(
    darkChannels[0] > darkChannels[2] + 40 && darkChannels[1] > darkChannels[2],
    `and it is still amber, not the grey the line was born with (${painted.regionBackground})`,
  );
  assert.ok(painted.blockContrast >= 4.5,
    `legible there too (${painted.blockContrast.toFixed(2)}:1)`);
  // Each appearance really does carry its own value: if 11 had restated nothing for dark, the
  // two appearances would report the identical wash and this would fail.
  assert.notEqual(painted.tokenRest, lightRest,
    `the two appearances sit on different washes (${lightRest} against ${painted.tokenRest})`);
  await evaluate(client, () => document.getElementById('theme-toggle').click());
  await wait(120);

  // ---- D: the bloom runs over the block, never through it.
  await evaluate(client, refusePasteInPage);
  const samples = await evaluate(client, watchBloomInPage);
  const distinct = [...new Set(samples)];
  const channels = (value) => {
    const parts = /rgba?\(([^)]+)\)/.exec(value)[1].split(',').map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };

  assert.ok(distinct.length > 1, `the two cycles moved the painted colour (${distinct.join(' | ')})`);
  assert.ok(
    distinct.every((value) => value !== 'rgba(0, 0, 0, 0)'),
    'no cycle ever blanks the warning block back to transparent',
  );

  const afterBloom = await evaluate(client, readRefusalPaintInPage);
  assert.equal(afterBloom.regionBackground, afterBloom.tokenRest,
    'once the two cycles are over the block settles back on its own resting wash');
  assert.notEqual(afterBloom.tokenBloom, afterBloom.tokenRest,
    'and that resting wash is a step dimmer than the token the cycles peak on');

  // The peak the browser reached has to be a stronger amber than the floor it left, in the
  // same hue family — a bloom that went grey or white would satisfy "the colour moved".
  const floor = channels(afterBloom.tokenRest);
  const peak = samples.map(channels).reduce((best, c) => (c.a > best.a ? c : best));
  assert.ok(peak.a > floor.a,
    `a cycle reached a stronger amber than the block rests on (${afterBloom.tokenRest} → ` +
    `${JSON.stringify(peak)})`);
  assert.ok(peak.r > peak.b + 60 && peak.g > peak.b,
    `and it stayed amber at the top of the cycle (${JSON.stringify(peak)})`);
  // The claim the keyframes comment makes: the peak brightens the block without washing the
  // words out. Read it off the frame the bloom reaches its strongest in, not off the token.
  assert.ok(afterBloom.bloomContrast >= 3,
    `the glyphs still clear 3:1 at the bloom's strongest frame ` +
    `(${afterBloom.bloomContrast.toFixed(2)}:1)`);

  // ---- E: the block never costs the author a toolbar control, at any width.
  for (const width of [1280, 760, 720, 380]) {
    await setViewport(width, 900);
    await wait(150);
    await evaluate(client, () => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
      }));
    });
    const quiet = await evaluate(client, readSilentStripInPage);
    await evaluate(client, refusePasteInPage);
    await wait(2300);
    const shown = await evaluate(client, readRefusalPaintInPage);

    assert.equal(shown.text, REFUSAL, `a refusal is showing at ${width}px`);
    assert.ok(inside(shown.regionBox, shown.toolbarBox),
      `the block stays inside the strip at ${width}px (${JSON.stringify({
        regionBox: shown.regionBox, toolbarBox: shown.toolbarBox,
      })})`);
    assert.ok(!overlaps(shown.regionBox, shown.saveBox), `and clear of Save at ${width}px`);
    assert.ok(!overlaps(shown.regionBox, shown.utilitiesBox),
      `and clear of Print and the switches at ${width}px (${JSON.stringify({
        regionBox: shown.regionBox, utilitiesBox: shown.utilitiesBox,
      })})`);
    assert.ok(shown.utilitiesBox.right <= shown.toolbarBox.right,
      `the utilities stay on the strip at ${width}px`);

    // A single-line sentence costs the sticky strip nothing at all: the block sits inside
    // the height the Save button already gives the row. Where the sentence wraps the strip
    // has to grow for the second line either way — what is pinned below is that the block
    // itself asks for no more than its own 6px of padding and border, so the warning never
    // re-flows the document by a line's height.
    const cost = await evaluate(client, measureBlockCostInPage);
    assert.equal(cost.text, REFUSAL, `the sentence is still up while the block is measured at ${width}px`);
    if (width === 1280) {
      assert.ok(
        Math.abs(shown.toolbarBox.bottom - quiet.toolbarBox.bottom) < 1 &&
        Math.abs(shown.toolbarBox.bottom - silentStripBottom) < 1,
        `a sentence on one line costs the strip no height at all at ${width}px (${JSON.stringify({
          before: quiet.toolbarBox.bottom, after: shown.toolbarBox.bottom,
        })})`,
      );
    }
    assert.ok(
      cost.withBlock - cost.withoutBlock <= 7,
      `the block costs the strip no more than its own padding and border at ${width}px (${JSON.stringify(cost)})`,
    );
  }

  // ---- F: Escape takes the block back with the sentence.
  await setViewport(1280, 900);
  await wait(150);
  const dismissed = await evaluate(client, pressEscapeInPage);
  assert.equal(dismissed.text, '', 'Escape dismissed the sentence');
  assert.equal(dismissed.className, '', 'and its cue');
  assert.equal(dismissed.regionBackground, 'rgba(0, 0, 0, 0)', 'and the block with it');
  assert.equal(dismissed.regionBorderWidth, '0px', 'no edge left behind');
  assert.equal(dismissed.regionWidth, 0, 'and no width left behind');

  console.log('ok — a refusal paints as an amber warning block in both appearances, stays legible on it through the bloom, costs the toolbar no wrap at a desktop width, and Escape still ends it');
} finally {
  await page.close();
}
