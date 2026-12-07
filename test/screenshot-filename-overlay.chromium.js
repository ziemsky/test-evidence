import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';

// 0120 (SPEC §26): the hover filename label is painted onto the picture, not
// on a line under it. The plate is anchored to the image's rendered
// bottom-right corner and capped to the image's rendered width, so a name
// wider than the picture wraps into several lines inside it. Anchor geometry,
// real line boxes, and a real hover are all unmodelled by jsdom, so this
// belongs to the Chromium suite. Run with `npm run test:chromium:filename`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const LONG_NAME = 'example-shop-order-204-before-the-confirmation-screen-after-voucher.png';
const SHORT_NAME = 'example-shop-order-204-after.png';
const STANDALONE_NAME = 'example-shop-order-204-confirmation.png';

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// An asset whose name is far wider than its 320px picture, so the label has
// to wrap. The document references it under the long name from the start, so
// the app derives that label at boot like any other.
copyFileSync(
  join(fixtureDir, 'assets', 'example-shop-order-204-before.png'),
  join(fixtureDir, 'assets', LONG_NAME),
);
writeFileSync(appPath, readFileSync(appPath, 'utf8').replace(
  'src="assets/example-shop-order-204-before.png"',
  `src="assets/${LONG_NAME}"`,
));

const page = await openPage({ width: 1280, height: 800 });
const client = page.client;

// Page-side helpers. Each runs as its own expression (browser.js serialises the
// function text), so they take the shot index as a parameter and close over
// nothing from this module.
function readShotInPage(index) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  const image = shot.querySelector(':scope > img.ev-img');
  const label = shot.querySelector(':scope > .ev-filename');
  const caption = shot.querySelector(':scope > .ev-caption');
  const plateStyle = getComputedStyle(label);
  return {
    name: label.textContent,
    display: plateStyle.display,
    background: plateStyle.backgroundColor,
    color: plateStyle.color,
    lineHeight: Number.parseFloat(plateStyle.lineHeight),
    image: image.getBoundingClientRect().toJSON(),
    label: label.getBoundingClientRect().toJSON(),
    captionTop: caption.getBoundingClientRect().top,
    captionHeight: caption.getBoundingClientRect().height,
  };
}

// Bring the shot into view and report the viewport point that hovers it.
function scrollIntoViewInPage(index) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  shot.scrollIntoView({ block: 'center' });
  const box = shot.querySelector(':scope > img.ev-img').getBoundingClientRect();
  return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
}

// Resize a shot and/or move its row's horizontal alignment, then let the app
// re-derive the overlay geometry from the new layout. Authored state only —
// the plate's own offsets stay the app's to compute.
function mutateShotInPage(index, mutation) {
  const shot = [...document.querySelectorAll('#evidence .ev-screenshot')][index];
  const row = shot.closest('.ev-shot-row');
  if (mutation.width) shot.querySelector(':scope > img.ev-img').style.width = mutation.width;
  if (mutation.halign && row) row.setAttribute('data-halign', mutation.halign);
  if (typeof mutation.caption === 'string') {
    shot.querySelector(':scope > .ev-caption').textContent = mutation.caption;
  }
  window.dispatchEvent(new Event('resize'));
  return true;
}

const readShot = (index) => evaluateExpression(client, `(${readShotInPage})(${index})`);
const scrollIntoView = (index) => evaluateExpression(client, `(${scrollIntoViewInPage})(${index})`);
const mutateShot = (index, mutation) =>
  evaluateExpression(client, `(${mutateShotInPage})(${index}, ${JSON.stringify(mutation)})`);

const hoverShot = async (hover) => {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hover.x, y: hover.y });
  await wait(150);
};

// Park the pointer somewhere no screenshot owns, so an at-rest read is honest.
const parkPointer = async () => {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await wait(150);
};

/**
 * Scroll one shot into view, read it at rest, hover it with a real mouse move,
 * and read it again. The hover point is measured in that same scroll position,
 * which is what makes the two readings comparable.
 */
async function revealShot(index) {
  const hover = await scrollIntoView(index);
  await parkPointer();
  const atRest = await readShot(index);
  assert.equal(atRest.display, 'none', `screenshot ${index + 1} shows no plate at rest`);
  assert.equal(atRest.label.width, 0, `screenshot ${index + 1} reserves no space for its plate`);
  await hoverShot(hover);
  const revealed = await readShot(index);
  assert.notEqual(revealed.display, 'none', `screenshot ${index + 1} shows its plate on hover`);
  return { atRest, revealed };
}

/**
 * The plate's bottom-right corner sits inset in the image's own corner and it
 * never runs past the image's sides. A name that needs more lines than the
 * picture is tall keeps that anchor and grows upwards over the page instead of
 * being clipped, so only its height may leave the picture.
 */
function assertAnchored(shotIndex, measured, what) {
  const rightInset = measured.image.right - measured.label.right;
  const bottomInset = measured.image.bottom - measured.label.bottom;
  assert.ok(
    Math.abs(rightInset - 2) < 1,
    `screenshot ${shotIndex + 1} (${what}): plate right edge 2px inside the image edge, got ${rightInset}`,
  );
  assert.ok(
    Math.abs(bottomInset - 2) < 1,
    `screenshot ${shotIndex + 1} (${what}): plate bottom edge 2px inside the image edge, got ${bottomInset}`,
  );
  assert.ok(
    measured.label.left >= measured.image.left - 0.5,
    `screenshot ${shotIndex + 1} (${what}): the wrapped plate stays inside the image's left edge (plate left ${measured.label.left}, image left ${measured.image.left})`,
  );
  assert.ok(
    measured.label.width <= measured.image.width - 4 + 0.5,
    `screenshot ${shotIndex + 1} (${what}): plate width ${measured.label.width} never outgrows the image width ${measured.image.width}`,
  );
  if (measured.label.height <= measured.image.height - 4) {
    assert.ok(
      measured.label.top >= measured.image.top - 0.5,
      `screenshot ${shotIndex + 1} (${what}): a plate that fits the picture is painted wholly on it`,
    );
  } else {
    assert.ok(
      measured.label.top < measured.image.top,
      `screenshot ${shotIndex + 1} (${what}): taller than the picture, the plate keeps its corner and grows up`,
    );
  }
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

  // A short name: one line, painted in the image's own corner, and no reflow
  // of the caption that used to sit under the image.
  const short = await revealShot(1);
  assert.equal(short.revealed.name, SHORT_NAME, 'the plate shows the asset name');
  assert.ok(
    Math.abs(short.revealed.captionTop - short.atRest.captionTop) < 0.5,
    'the caption does not shift: the plate overlays the image instead of taking a line under it',
  );
  assertAnchored(1, short.revealed, 'short name');
  assert.ok(
    short.revealed.label.height < short.revealed.lineHeight * 1.6,
    `a short name stays on one line (height ${short.revealed.label.height}, line ${short.revealed.lineHeight})`,
  );
  const alpha = Number.parseFloat(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?/.exec(short.revealed.background)[1]);
  assert.ok(alpha > 0 && alpha < 1, `the plate is translucent, got ${short.revealed.background}`);
  assert.notEqual(short.revealed.color, 'rgb(0, 0, 0)', 'the plate sets its own text color');

    // A name wider than the picture: several lines, anchored in the same corner.
  const wrapped = await revealShot(0);
  assert.equal(wrapped.revealed.name, LONG_NAME, 'the over-long name reaches the plate in full');
  assertAnchored(0, wrapped.revealed, 'long name');
  assert.ok(
    wrapped.revealed.label.height >= wrapped.revealed.lineHeight * 2 - 0.5,
    `a name wider than the image wraps into several lines (height ${wrapped.revealed.label.height}, line ${wrapped.revealed.lineHeight})`,
  );

  // Shrink that shot to a narrow custom width: the wrap column follows the new
  // image width, so the name breaks into many lines yet still fits the picture
  // edge to edge rather than running past its left side.
  await mutateShot(0, { width: '140px' });
  await wait(150);
  const narrow = await revealShot(0);
  assertAnchored(0, narrow.revealed, 'narrow shot');
  assert.ok(
    narrow.revealed.label.height >= narrow.revealed.lineHeight * 4 - 0.5,
    `the name wraps again into even more lines at the narrower width (height ${narrow.revealed.label.height}, line ${narrow.revealed.lineHeight})`,
  );
  await mutateShot(0, { width: '' });
  await wait(150);

  // The standalone shot: its grid image column is the anchor too, whichever way
  // the row aligns it. The plate is deliberately not placed on that grid area,
  // so its insets resolve against the screenshot item, as the offsets assume.
  const standalone = await revealShot(2);
  assert.equal(standalone.revealed.name, STANDALONE_NAME, 'the standalone shot is labelled');
  assertAnchored(2, standalone.revealed, 'standalone, as authored');
  const columnLeft = {};
  for (const halign of ['left', 'center', 'right']) {
    await mutateShot(2, { halign });
    await wait(150);
    const aligned = await revealShot(2);
    assertAnchored(2, aligned.revealed, `standalone, ${halign}-aligned column`);
    columnLeft[halign] = aligned.revealed.image.left;
  }
  assert.ok(
    columnLeft.left < columnLeft.center - 1 && columnLeft.center < columnLeft.right - 1,
    `the plate follows the image wherever its standalone column sits (left ${columnLeft.left}, center ${columnLeft.center}, right ${columnLeft.right})`,
  );

  // An empty caption reveals its hover hint, and that hint grows this one
  // screenshot unit. A taller sibling fixes the row's height, so the section
  // body does not change size at all: only the unit reflows, and a plate
  // anchored from the last body-wide layout would hang off the picture's bottom
  // edge onto the revealed caption line.
  await mutateShot(1, { caption: 'a caption long enough to wrap the pair onto several lines and set the height of the whole row' });
  await mutateShot(0, { caption: '' });
  await wait(200);
  {
    const revealedCaption = await revealShot(0);
    assert.ok(
      revealedCaption.revealed.captionHeight > revealedCaption.atRest.captionHeight,
      `the empty caption reveals its hover hint on hover (${revealedCaption.atRest.captionHeight} -> ${revealedCaption.revealed.captionHeight}px)`,
    );
    assertAnchored(0, revealedCaption.revealed, 'empty caption revealed on hover');
  }

  console.log('ok — hover filename labels overlay the image bottom-right corner, wrap inside it, and follow a unit that reflows on hover');
} finally {
  // Drops this check's tab and its throwaway browser context; the browser
  // itself stays up for the next check.
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
