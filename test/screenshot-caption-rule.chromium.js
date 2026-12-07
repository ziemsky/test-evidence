import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';

// 0121: a caption's faint left rule is what sits flush with its picture, and
// the text hangs off that rule. Which edge the caption box actually lands on,
// the glyphs' real position, and whether an empty caption paints a rule at all
// are all layout facts jsdom does not model, so this belongs to the Chromium
// suite. Run with `npm run test:chromium:caption-rule`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Page-side reader. Runs as its own expression (browser.js serialises the
// function text), so it closes over nothing from this module.
function readCaptionInPage(index) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  const image = shot.querySelector(':scope > img.ev-img');
  const caption = shot.querySelector(':scope > .ev-caption');
  const painted = getComputedStyle(caption);
  const box = caption.getBoundingClientRect();

  // The first glyph's position, so the gap is measured to real text rather
  // than to the caption's own content box. An empty caption has only its
  // generated "Caption…" hint, which no Range can reach.
  const textNode = caption.firstChild;
  let firstGlyphLeft = null;
  if (textNode) {
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 1);
    firstGlyphLeft = range.getBoundingClientRect().left;
  }

  // Resolve the shared faint-divider token in whatever appearance is live, so
  // the colour claim holds in light and dark alike.
  const probe = document.createElement('div');
  probe.style.borderLeft = '1px solid var(--ev-divider-faint)';
  document.body.appendChild(probe);
  const faint = getComputedStyle(probe).borderLeftColor;
  probe.remove();

  return {
    text: caption.textContent,
    standalone: shot.hasAttribute('data-standalone'),
    imageLeft: image.getBoundingClientRect().left,
    imageTop: image.getBoundingClientRect().top,
    imageWidth: image.getBoundingClientRect().width,
    captionLeft: box.left,
    captionTop: box.top,
    captionWidth: box.width,
    captionHeight: box.height,
    borderLeftStyle: painted.borderLeftStyle,
    borderLeftWidth: Number.parseFloat(painted.borderLeftWidth),
    borderLeftColor: painted.borderLeftColor,
    faintTokenColor: faint,
    paddingLeft: Number.parseFloat(painted.paddingLeft),
    display: painted.display,
    firstGlyphLeft,
  };
}

const readCaption = (index) =>
  evaluateExpression(client, `(${readCaptionInPage})(${index})`);

// Author the caption's text from the page, so the check can watch a shot that
// has no caption of its own.
function setCaptionInPage(index, text) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  const caption = shot.querySelector(':scope > .ev-caption');
  caption.textContent = text;
  return caption.textContent;
}

const setCaption = (index, text) =>
  evaluateExpression(client, `(${setCaptionInPage})(${index}, ${JSON.stringify(text)})`);

// Viewport point that hovers one shot, measured after bringing it into view.
function shotHoverPointInPage(index) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  shot.scrollIntoView({ block: 'center' });
  const box = shot.querySelector(':scope > img.ev-img').getBoundingClientRect();
  return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
}

const shotHoverPoint = (index) =>
  evaluateExpression(client, `(${shotHoverPointInPage})(${index})`);

// Park the pointer where no screenshot owns it, so an at-rest read is honest.
async function parkPointer() {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await wait(150);
}

async function hoverShot(hover) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hover.x, y: hover.y });
  await wait(150);
}

/**
 * The rule owns the picture's left edge and the text starts a small, visible
 * step to its right.
 */
function assertRuleLinksShot(shotIndex, measured) {
  const where = `screenshot ${shotIndex + 1}${measured.standalone ? ' (standalone)' : ''}`;
  assert.equal(measured.borderLeftStyle, 'solid', `${where}: the caption paints a left rule`);
  assert.equal(measured.borderLeftWidth, 2, `${where}: the rule is 2px wide`);
  assert.equal(
    measured.borderLeftColor,
    measured.faintTokenColor,
    `${where}: the rule uses the shared faint divider token, not its own colour`,
  );

  assert.ok(
    Math.abs(measured.captionLeft - measured.imageLeft) < 1,
    `${where}: the rule sits on the image's left edge (rule ${measured.captionLeft}, image ${measured.imageLeft})`,
  );
  assert.ok(
    measured.captionTop > measured.imageTop,
    `${where}: the rule belongs to the caption under the picture, not to the picture`,
  );

  const textOffset = measured.firstGlyphLeft - measured.captionLeft;
  const expectedOffset = measured.borderLeftWidth + measured.paddingLeft;
  assert.ok(
    Math.abs(textOffset - expectedOffset) < 0.5,
    `${where}: the text starts one rule width plus its padding off the rule (got ${textOffset}, expected ${expectedOffset})`,
  );
  assert.ok(
    expectedOffset > 2 && expectedOffset < 16,
    `${where}: the gap between rule and text is small, got ${expectedOffset}px`,
  );
  assert.ok(
    measured.captionWidth <= measured.imageWidth + 1,
    `${where}: in this layout the caption stays inside the image's width (${measured.captionWidth} vs ${measured.imageWidth})`,
  );
}

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);

  const rendered = await page.evaluate(async () => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const shots = [...document.querySelectorAll('#evidence .ev-screenshot')];
      if (shots.length >= 3 && shots.every((shot) => {
        const image = shot.querySelector('img');
        return image && image.complete && image.naturalWidth > 0;
      })) return true;
      if (Date.now() > deadline) throw new Error('fixture screenshots did not render');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  assert.ok(rendered, 'the fixture screenshots rendered');

  // Two shots sharing one row: each caption is ruled to its own picture, not to
  // the row, so a wrapped row still reads as caption-per-image.
  for (const index of [0, 1, 2]) {
    const measured = await readCaption(index);
    assert.ok(measured.text.length, `screenshot ${index + 1} has a populated caption to measure`);
    assertRuleLinksShot(index, measured);
  }
  const atMeasuredText = (await readCaption(0)).text;

  // An un-captioned shot paints no rule at rest (0068 collapses the field),
  // and the hover reveal brings the field and its rule back together.
  const hover = await shotHoverPoint(0);
  const emptied = await setCaption(0, '');
  assert.equal(emptied, '', 'screenshot 1 now has no caption text');
  await parkPointer();
  const atRest = await readCaption(0);
  assert.equal(atRest.display, 'none', 'an empty caption stays collapsed at rest');
  assert.ok(
    atRest.captionWidth === 0 && atRest.captionHeight === 0,
    `an empty caption reserves no space and so paints no rule (${atRest.captionWidth}x${atRest.captionHeight})`,
  );
  await hoverShot(hover);
  const revealed = await readCaption(0);
  assert.notEqual(revealed.display, 'none', 'hovering the shot reveals its empty caption');
  assert.ok(revealed.captionHeight > 0, 'the revealed caption takes its line back');
  assert.equal(revealed.borderLeftStyle, 'solid', 'the revealed caption carries its rule too');
  assert.ok(
    Math.abs(revealed.captionLeft - revealed.imageLeft) < 1,
    `the revealed caption's rule sits on the image's left edge (${revealed.captionLeft} vs ${revealed.imageLeft})`,
  );

  // Leave the shot as the fixture authored it, so nothing here reads later
  // assertions off a mutated caption.
  await setCaption(0, atMeasuredText);
  await parkPointer();
  const restored = await readCaption(0);
  assertRuleLinksShot(0, restored);

  console.log('ok — every caption is ruled to its own image, with the text hanging a small step off the rule');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
