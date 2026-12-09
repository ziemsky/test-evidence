import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';

// .scratch/image-add-tools/02 (spec D7): right-click ownership follows what the
// author actually pointed at. A standalone picture — and any picture whose box
// is wider than its image — owns a box as wide as its row with the image
// centred in it, so an author plainly pointing beside the image used to be told
// they were on the image, and got the picture's toolbox. The app resolves this
// from the element under the pointer, not from rectangles, so the portable
// suite pins the element rule; this check pins the geometry that rule leans
// on, with a real pointer at real coordinates in the fixture document:
//
//   * a right-click on the empty band to the left of a standalone image inside
//     an aligned row opens the ROW's toolbox — header "Screenshot row", the
//     row's six content adds and six alignment tools, and no picture verb;
//   * a right-click on the image itself still opens the PICTURE's toolbox —
//     header "Screenshot", picture verbs, and no row-alignment tool; and the
//     same for a right-click on the caption, which hangs in the very column the
//     row took a moment earlier; (the filename plate is mounted with
//     `pointer-events: none`, so no real pointer ever lands on it — the
//     portable suite dispatches onto it directly and pins its ownership.)
//   * at the presses with room around them the panel lands centred on the click
//     point, read from the rendered box — never a hard-coded pixel size — and at
//     the low press by the fold it stays on screen, which is all the app promises
//     there.
//
// Run with `npm run test:chromium:picture-hit-area`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-picture-hit-area-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// The viewport this check runs in, stated once so the assertion that the panel
// stayed inside it speaks the same size the page was opened at.
const VIEWPORT = { width: 1280, height: 900 };

// How far left of the image the check presses inside the picture's box — and so
// the extra box width, beyond the image's own, that the box must have for that
// point to be band rather than image. Every coordinate else is read from the
// rendered boxes.
const BAND_INSET = 40;

const PAGE_HELPERS = `
  window.__helpers = {
    palette: () => document.querySelector('#evidence > .ev-section-palette'),
    // The toolbox radiates open and its box animates, so read its geometry only
    // once the app reports the settled phase. The poll is bounded: a toolbox
    // that never settles reads as a failure below rather than a silent wait.
    settle: async () => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (window.__helpers.palette()?.getAttribute('data-palette-phase') === 'settled') return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    },
    closePalette: async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
    shots: () => [...document.querySelectorAll('#evidence .ev-shot-row > .ev-screenshot')],
    standaloneShot: () => window.__helpers.shots().find((shot) => shot.hasAttribute('data-standalone')),
    row: () => document.querySelector('#evidence .ev-shot-row'),
    boxes: () => {
      const row = window.__helpers.row();
      const standalone = window.__helpers.standaloneShot();
      const box = (element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      };
      return {
        row: box(row),
        standalone: box(standalone),
        image: box(standalone.querySelector(':scope > .ev-img')),
        first: box(window.__helpers.shots()[0]),
        second: box(window.__helpers.shots()[1]),
      };
    },
    hitAt: (x, y) => {
      const hit = document.elementFromPoint(x, y);
      return {
        className: hit ? hit.className : null,
        isPictureBox: !!(hit && hit.classList.contains('ev-screenshot')),
        isRow: !!(hit && hit.classList.contains('ev-shot-row')),
        isImage: !!(hit && hit.classList.contains('ev-img')),
        isCaption: !!(hit && hit.classList.contains('ev-caption')),
      };
    },
    // The middle of one of the standalone picture's own parts, read from where it
    // painted — the picture's parts are the only things under a pointer that carry
    // the picture's ownership.
    partPoint: (selector) => {
      const part = window.__helpers.standaloneShot().querySelector(':scope > ' + selector);
      if (!part) return null;
      const rect = part.getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    },
    toolboxRead: () => {
      const palette = window.__helpers.palette();
      const rect = palette.getBoundingClientRect();
      return {
        header: palette.querySelector(':scope > .ev-section-palette-header').textContent,
        actions: [...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action),
        panel: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        rowActive: window.__helpers.row().hasAttribute('data-palette-active'),
        pictureActive: window.__helpers.shots().some((shot) => shot.hasAttribute('data-palette-active')),
      };
    },
    buttonBox: (action) => {
      const button = window.__helpers.palette().querySelector(':scope > button[data-action="' + action + '"]');
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    },
    rowHalign: () => window.__helpers.row().getAttribute('data-halign'),
  };
  true;
`;

const page = await openPage(VIEWPORT);
const client = page.client;

/** Real pointer press+release of `button` at a viewport point. */
async function clickAt(point, button = 'left') {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button, clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button, clickCount: 1,
  });
  await wait(120);
}

const rightClickAt = (point) => clickAt(point, 'right');

/** Read the settled toolbox: its header, its tool list, and where it landed. */
async function readToolbox() {
  const settled = await evaluateExpression(client, 'window.__helpers.settle()');
  assert.ok(settled, 'the summoned toolbox settles before the check reads it');
  return evaluateExpression(client, 'window.__helpers.toolboxRead()');
}

/** The panel is fixed and centred on the activation point; assert that from the rendered box. */
function assertCentredOnPoint(panel, point) {
  const centreX = panel.left + panel.width / 2;
  const centreY = panel.top + panel.height / 2;
  assert.ok(Math.abs(centreX - point.x) <= 1,
    `the panel centred on the click point (panel centre x ${centreX}, click x ${point.x})`);
  assert.ok(Math.abs(centreY - point.y) <= 1,
    `the panel centred on the click point (panel centre y ${centreY}, click y ${point.y})`);
  assertPanelInViewport(panel);
}

/** However it was placed, the whole panel stayed on screen. */
function assertPanelInViewport(panel) {
  assert.ok(panel.left >= 0 && panel.top >= 0 &&
    panel.left + panel.width <= VIEWPORT.width && panel.top + panel.height <= VIEWPORT.height,
    'the whole panel stayed inside the viewport');
}

const ROW_CONTROL_ACTIONS = [
  'row-valign-top', 'row-valign-middle', 'row-valign-bottom',
  'row-halign-left', 'row-halign-center', 'row-halign-right',
];
const CONTENT_ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);
  await evaluateExpression(client, PAGE_HELPERS);

  // The fixture row sits far below the fold, and a real pointer lives in the
  // viewport: scroll it into view first, and take every coordinate from the
  // boxes as they stand after that scroll.
  await evaluateExpression(client, `(() => {
    document.querySelector('#evidence .ev-shot-row').scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await wait(200);

  // The fixture row carries three small pictures, the last standalone. Wait for
  // that picture's image to render before taking any coordinates from it.
  const imageReady = await evaluateExpression(client, `(() => {
    const shot = window.__helpers.standaloneShot();
    const img = shot && shot.querySelector(':scope > .ev-img');
    return !!(img && img.complete && img.naturalWidth > 0);
  })()`);
  assert.ok(imageReady, 'the fixture row holds a standalone picture whose image has rendered');

  // A real right-click in the gap between the two leading pictures is the row
  // element already — pin that the fix does not overshoot the pictures — and
  // through that toolbox the row is set right-aligned, so the standalone
  // picture's empty band sits to the LEFT of its image.
  const gapBoxes = await evaluateExpression(client, 'window.__helpers.boxes()');
  const gapPoint = {
    x: Math.round((gapBoxes.first.left + gapBoxes.first.width + gapBoxes.second.left) / 2),
    y: Math.round(gapBoxes.first.top + gapBoxes.first.height / 2),
  };
  const gapHit = await evaluateExpression(client, `window.__helpers.hitAt(${gapPoint.x}, ${gapPoint.y})`);
  assert.ok(gapHit.isRow, 'the gap between two pictures is the row element, not a picture');
  await rightClickAt(gapPoint);
  const gapToolbox = await readToolbox();
  assert.equal(gapToolbox.header, 'Screenshot row');
  assert.ok(gapToolbox.rowActive && !gapToolbox.pictureActive,
    'the row owns the toolbox opened between two pictures');
  const halignButton = await evaluateExpression(client, 'window.__helpers.buttonBox("row-halign-right")');
  assert.ok(halignButton, 'the row toolbox offers its right-align tool');
  await clickAt(halignButton);
  const halign = await evaluateExpression(client, 'window.__helpers.rowHalign()');
  assert.equal(halign, 'right', 'the row is now right-aligned');
  await evaluateExpression(client, 'window.__helpers.closePalette()');

  // The empty band: the standalone picture's box is wider than its image, and a
  // point left of the image inside that box hits the picture element itself —
  // nothing of the picture's. That is where the author stands.
  const boxes = await evaluateExpression(client, 'window.__helpers.boxes()');
  assert.ok(boxes.standalone.width - boxes.image.width > BAND_INSET,
    `the standalone picture's box (${boxes.standalone.width}px) owns more band beside its image `
    + `(${boxes.image.width}px) than the ${BAND_INSET}px the point presses into it`);
  const bandPoint = {
    x: Math.round(boxes.image.left - BAND_INSET),
    y: Math.round(boxes.image.top + boxes.image.height / 2),
  };
  assert.ok(bandPoint.x > boxes.standalone.left, 'the band point sits inside the picture box');
  const bandHit = await evaluateExpression(client, `window.__helpers.hitAt(${bandPoint.x}, ${bandPoint.y})`);
  assert.ok(bandHit.isPictureBox,
    `the band beside the image is the picture element itself, not its chrome (hit: ${bandHit.className})`);

  await rightClickAt(bandPoint);
  const bandToolbox = await readToolbox();
  assert.equal(bandToolbox.header, 'Screenshot row',
    'a right-click on the empty band beside a standalone image opens the row\u2019s toolbox');
  assert.deepEqual(bandToolbox.actions, [...CONTENT_ADDS, ...ROW_CONTROL_ACTIONS],
    'the panel carries the row\u2019s six content adds and its six alignment tools');
  assert.ok(bandToolbox.rowActive && !bandToolbox.pictureActive,
    'the row owns the toolbox, and no picture claims it');
  assertCentredOnPoint(bandToolbox.panel, bandPoint);

  // A real right-click on the image itself still opens the picture's toolbox.
  const imagePoint = {
    x: Math.round(boxes.image.left + boxes.image.width / 2),
    y: Math.round(boxes.image.top + boxes.image.height / 2),
  };
  const imageHit = await evaluateExpression(client, `window.__helpers.hitAt(${imagePoint.x}, ${imagePoint.y})`);
  assert.ok(imageHit.isImage, 'the image point hits the image itself');
  await rightClickAt(imagePoint);
  const imageToolbox = await readToolbox();
  assert.equal(imageToolbox.header, 'Screenshot',
    'a right-click on the image still opens the picture\u2019s toolbox');
  assert.ok(
    imageToolbox.actions.includes('open-image') && imageToolbox.actions.includes('standalone'),
    'the picture\u2019s toolbox carries the picture\u2019s own verbs',
  );
  for (const action of ROW_CONTROL_ACTIONS) {
    assert.ok(!imageToolbox.actions.includes(action),
      `the picture's toolbox carries no ${action} row tool`);
  }
  assert.ok(imageToolbox.pictureActive && !imageToolbox.rowActive,
    'the picture owns the toolbox opened on its image');
  assertCentredOnPoint(imageToolbox.panel, imagePoint);

  // The caption is the picture's other part, and it hangs in the column the row
  // took a moment ago: a real pointer there is still standing on the picture. The
  // panel opened over the image sits right on top of that column, so close it first
  // — nothing of the toolbox may stand between this pointer and the caption.
  await evaluateExpression(client, 'window.__helpers.closePalette()');
  const captionPoint = await evaluateExpression(client, 'window.__helpers.partPoint(".ev-caption")');
  assert.ok(captionPoint, 'the standalone fixture picture carries a caption to press');
  const captionHit = await evaluateExpression(client, `window.__helpers.hitAt(${captionPoint.x}, ${captionPoint.y})`);
  assert.ok(captionHit.isCaption,
    `the caption under the pointer is the caption itself (hit: ${captionHit.className})`);
  await rightClickAt(captionPoint);
  const captionToolbox = await readToolbox();
  assert.equal(captionToolbox.header, 'Screenshot',
    'a right-click on the picture\u2019s caption opens the picture\u2019s toolbox');
  assert.ok(captionToolbox.pictureActive && !captionToolbox.rowActive,
    'the picture owns the toolbox opened on its caption, and the row does not');
  // This press sits low against the fold, where the app keeps the panel on screen
  // instead of centring it — placement is pinned above at the two presses with room
  // to spare, so what matters here is that the panel stayed put and on screen.
  assertPanelInViewport(captionToolbox.panel);

  console.log('ok — real right-button gestures at real coordinates: the empty band beside a standalone '
    + 'image hits the picture element itself and opens the row\u2019s toolbox, the image and the caption '
    + 'still open the picture\u2019s, the gap between two pictures still opens the row\u2019s, and the '
    + 'panel landed centred on the points that had room and stayed on screen at the one that did not');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
