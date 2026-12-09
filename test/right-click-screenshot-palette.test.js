import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  dispatchContextMenu,
  downloadText,
  loadApp,
} from './helpers.js';

const paletteOf = (document) => document.querySelector('#evidence > .ev-section-palette');
const ROW_CONTROL_ACTIONS = [
  'row-valign-top', 'row-valign-middle', 'row-valign-bottom',
  'row-halign-left', 'row-halign-center', 'row-halign-right',
];

// Every check here runs on one authored document: a section holding a strip of
// `shots` pictures (or, with `flat`, one picture sitting loose in the body, as a
// document saved by an older build leaves it). `size: null` writes no `data-size`
// at all, which is the widest a picture box gets.
function pictureApp({
  size = 'medium', standalone = false, src = 'assets/shot.png', shots = 1, flat = false,
} = {}) {
  const sizeAttribute = size === null ? '' : ` data-size="${size}"`;
  const standaloneAttribute = standalone ? ' data-standalone=""' : '';
  const shot = (n) =>
    `<div class="ev-screenshot"${sizeAttribute}${standaloneAttribute}>` +
    `<img class="ev-img" src="${src}" alt="Shot ${n}">` +
    `<span class="ev-text ev-caption">Shot ${n}</span></div>`;
  const content = flat
    ? shot(1)
    : `<div class="ev-shot-row" data-halign="right">${Array.from({ length: shots }, (_, i) => shot(i + 1)).join('')}</div>`;
  return loadApp(appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>' +
      '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">Shots</span></h2>' +
      `<div class="ev-body">${content}</div></div></section></main>`,
  ));
}

function screenshotParts(document) {
  const screenshot = document.querySelector('.ev-screenshot');
  return {
    screenshot,
    image: screenshot.querySelector(':scope > .ev-img'),
    filename: screenshot.querySelector(':scope > .ev-filename'),
    caption: screenshot.querySelector(':scope > .ev-caption'),
    row: screenshot.closest('.ev-shot-row'),
  };
}

// .scratch/image-add-tools/02 (spec D7): a picture claims the right-click only
// when the pointer is on one of the picture's own parts — its image, caption,
// or filename label. On the picture element itself the author is on the empty
// band beside the image (a standalone, `original` or unsized picture owns a
// box as wide as the row), and the click belongs to the row. The shape does
// not depend on which flag widened the box, so the checks below run over a
// standalone picture and an unsized one alike.
test('a picture claims the right-click only for its image, caption, and filename label', () => {
  // The box being wider than the image is what matters, not the flag that
  // made it so: an unsized picture and every `data-size` resolve alike, and a
  // standalone one joins each row kind under the same element-based rule.
  const sizes = [null, 'small', 'medium', 'large', 'original', 'page-width'];
  for (const size of sizes) {
    for (const standalone of [false, true]) {
      const { document, window } = pictureApp({ size, standalone });
      const { screenshot, image, filename, caption, row } = screenshotParts(document);
      const palette = paletteOf(document);
      assert.ok(filename, 'an assets/ picture carries its filename label');

      for (const part of [image, filename, caption]) {
        dispatchContextMenu(window, part);
        assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot',
          `the pointer on the picture's own part (size=${size} standalone=${standalone}) opens the picture's toolbox`);
        assert.equal(screenshot.hasAttribute('data-palette-active'), true);
        assert.equal(row.hasAttribute('data-palette-active'), false);
      }

      dispatchContextMenu(window, screenshot);
      assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot row',
        `the pointer on the picture element itself (size=${size} standalone=${standalone}) opens the row's toolbox`);
      assert.deepEqual(
        [...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action),
        ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url', ...ROW_CONTROL_ACTIONS],
        'the row toolbox carries its six content adds and its six alignment tools',
      );
      assert.equal(row.hasAttribute('data-palette-active'), true);
      assert.equal(screenshot.hasAttribute('data-palette-active'), false);
    }
  }
});

test('the gap between two pictures in a row keeps opening the row\u2019s toolbox', () => {
  const { document, window } = pictureApp({ shots: 2 });
  const row = document.querySelector('.ev-shot-row');
  const palette = paletteOf(document);

  dispatchContextMenu(window, row);
  assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot row');
  assert.equal(row.hasAttribute('data-palette-active'), true);
  for (const shot of row.querySelectorAll(':scope > .ev-screenshot')) {
    assert.equal(shot.hasAttribute('data-palette-active'), false,
      'the fix does not overshoot: neither picture owns the row\u2019s toolbox');
  }
});

test('a picture outside any screenshot row hands its empty area to the section', () => {
  const { document, window } = pictureApp({ flat: true });
  const { screenshot, image } = screenshotParts(document);
  const palette = paletteOf(document);
  assert.equal(screenshot.closest('.ev-shot-row'), null, 'the legacy flat picture sits in the body');

  dispatchContextMenu(window, image);
  assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot');

  dispatchContextMenu(window, screenshot);
  assert.match(palette.querySelector(':scope > .ev-section-palette-header').textContent, /^Section/,
    'a flat picture has no row to hand the click to, so the section takes it');
  assert.equal(screenshot.closest('.ev-section').hasAttribute('data-palette-active'), true);
  assert.equal(screenshot.hasAttribute('data-palette-active'), false);
});

// .scratch/image-add-tools/02 (spec D7): the exclusions resolve before the picture rule, so a
// picture's own drag handle over the wide box it owns is still no toolbox at all — the row that
// takes the click next to the image does not borrow a click made on the handle.
test('a picture handle above its own empty band keeps the exclusion ahead of the row rule', () => {
  const { document, window } = pictureApp({ size: null, standalone: true });
  const { screenshot, row } = screenshotParts(document);
  const palette = paletteOf(document);

  dispatchContextMenu(window, screenshot);
  assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot row',
    'the empty band opens the row\u2019s toolbox');

  const placed = palette.style.cssText;
  dispatchContextMenu(window, screenshot.querySelector(':scope > .ev-drag-handle'), { x: 420, y: 220 });
  assert.equal(row.hasAttribute('data-palette-active'), true, 'the row keeps the toolbox it was handed');
  assert.equal(screenshot.hasAttribute('data-palette-active'), false, 'and the picture does not take it back');
  assert.equal(palette.style.cssText, placed, 'the excluded handle neither moves nor redraws the panel');
});

test('right-clicking either position leaves the saved document byte-identical', async () => {
  const app = pictureApp({ size: 'small', standalone: true });
  const { document, window } = app;
  const { screenshot, image } = screenshotParts(document);

  document.getElementById('save-btn').click();
  const before = await downloadText(app.downloads.filter((entry) => entry.name).at(-1));
  dispatchContextMenu(window, image);
  document.getElementById('save-btn').click();
  const savedOnImage = await downloadText(app.downloads.filter((entry) => entry.name).at(-1));
  dispatchContextMenu(window, screenshot);
  document.getElementById('save-btn').click();
  const savedOnBox = await downloadText(app.downloads.filter((entry) => entry.name).at(-1));

  assert.equal(savedOnImage, before, 'a right-click on the image writes no ownership to the file');
  assert.equal(savedOnBox, before, 'a right-click on the picture\u2019s empty area writes no ownership to the file');
});

test('screenshot content owns the shared palette, with current screenshot state and asset actions', () => {
  const { document, window } = pictureApp();
  const { screenshot, image, filename, caption, row } = screenshotParts(document);
  const palette = paletteOf(document);

  for (const target of [image, filename, caption]) {
    dispatchContextMenu(window, target);
    assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot');
    assert.deepEqual(
      [...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action),
      [
        // .scratch/image-add-tools/05 and 06: the picture's list is the whole content-add list; every
        // tool behind it stays where it was.
        'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
        'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width', 'size-original',
        'standalone', 'open-image', 'rename-file', 'paste-after', 'delete',
      ],
    );
    assert.equal(palette.querySelector('[data-action="size-medium"]').hasAttribute('data-active'), true);
    assert.equal(palette.querySelector('[data-action="standalone"]').hasAttribute('data-active'), false);
    assert.equal(row.hasAttribute('data-palette-active'), false);
    assert.equal(screenshot.hasAttribute('data-palette-active'), true);
  }
});

test('screenshot palette refreshes size, standalone, and asset-name state', () => {
  const { document, window } = pictureApp({ standalone: true });
  const { screenshot, image, row } = screenshotParts(document);
  const palette = paletteOf(document);

  dispatchContextMenu(window, image);
  assert.equal(palette.querySelector('[data-action="size-medium"]').hasAttribute('data-active'), true);
  assert.equal(palette.querySelector('[data-action="standalone"]').hasAttribute('data-active'), true);
  palette.querySelector('[data-action="size-small"]').click();
  assert.equal(screenshot.dataset.size, 'small');

  dispatchContextMenu(window, image);
  assert.equal(palette.querySelector('[data-action="size-small"]').hasAttribute('data-active'), true);
  palette.querySelector('[data-action="standalone"]').click();
  assert.equal(screenshot.hasAttribute('data-standalone'), false);
  dispatchContextMenu(window, image);
  assert.equal(palette.querySelector('[data-action="standalone"]').hasAttribute('data-active'), false);

  const dataUrl = pictureApp({ src: 'data:image/png;base64,abc' });
  dispatchContextMenu(dataUrl.window, dataUrl.document.querySelector('.ev-img'));
  assert.equal(dataUrl.document.querySelector('[data-action="rename-file"]'), null);
  assert.equal(row.hasAttribute('data-palette-active'), false);
});

test('screenshot-row whitespace and alignment controls own a separate alignment palette', () => {
  const { document, window } = pictureApp();
  const { row, image } = screenshotParts(document);
  const palette = paletteOf(document);
  const targets = [row, row.querySelector(':scope > .ev-row-controls')];

  for (const target of targets) {
    dispatchContextMenu(window, target);
    assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot row');
    assert.deepEqual(
      [...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action).slice(6),
      ROW_CONTROL_ACTIONS,
    );
  }

  palette.querySelector('[data-action="row-valign-middle"]').click();
  assert.equal(row.getAttribute('data-valign'), 'middle');
  dispatchContextMenu(window, row);
  assert.equal(palette.querySelector('[data-action="row-valign-middle"]').hasAttribute('data-active'), true);
  dispatchContextMenu(window, image);
  assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot');
});

test('screenshot handles do not take ownership, and legacy toolboxes are inert and layout-neutral', async () => {
  const first = pictureApp();
  const { document, window } = first;
  const { screenshot, image, row } = screenshotParts(document);
  const palette = paletteOf(document);

  dispatchContextMenu(window, image);
  const before = palette.style.cssText;
  dispatchContextMenu(window, screenshot.querySelector(':scope > .ev-drag-handle'), { x: 420, y: 220 });
  assert.equal(screenshot.hasAttribute('data-palette-active'), true);
  assert.equal(palette.style.cssText, before);
  dispatchContextMenu(window, row.querySelector(':scope > .ev-drag-handle'), { x: 460, y: 240 });
  assert.equal(screenshot.hasAttribute('data-palette-active'), true);
  assert.equal(row.hasAttribute('data-palette-active'), false);
  assert.equal(window.getComputedStyle(screenshot.querySelector(':scope > .ev-controls')).display, 'none');
  assert.equal(window.getComputedStyle(row.querySelector(':scope > .ev-row-controls')).display, 'none');

  document.getElementById('save-btn').click();
  const saved = await downloadText(first.downloads.find((entry) => entry.name));
  const savedDocument = new JSDOM(saved).window.document;
  assert.equal(savedDocument.querySelector('#evidence > .ev-section-palette'), null);
  assert.equal(savedDocument.querySelector('.ev-shot-row > .ev-row-controls'), null);
  assert.equal(savedDocument.querySelector('.ev-screenshot > .ev-controls'), null);
});

test('the screenshot toolbox carries no copy tool, for a named shot or an inline one', () => {
  for (const src of ['assets/shot.png', 'data:image/png;base64,iVBORw0KGgo=']) {
    const { document, window } = pictureApp({ src });
    const { screenshot, image, filename, caption } = screenshotParts(document);
    const palette = paletteOf(document);

    for (const target of [image, filename, caption].filter(Boolean)) {
      dispatchContextMenu(window, target);
      assert.equal(palette.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot');
      assert.equal(palette.querySelector('[data-action="copy"]'), null,
        `no copy tool in the toolbox summoned over ${src}`);
    }
    assert.equal(screenshot.querySelector(':scope > .ev-controls [data-action="copy"]'), null,
      `no copy tool left in the legacy chrome of ${src} either`);
    assert.ok(screenshot.querySelector(':scope > .ev-controls [data-action="delete"]'),
      `the legacy chrome is rebuilt from the same action list for ${src}`);
  }
});

test('the screenshot toolbox copies nothing to the clipboard and keeps delete on the existing lifecycle', async () => {
  const { document, window } = pictureApp({ src: 'data:image/png;base64,iVBORw0KGgo=' });
  const { image, row } = screenshotParts(document);
  // Any image-bytes write (the removed 0022 Copy tool) lands in `writes`.
  const writes = [];
  window.ClipboardItem = class ClipboardItem {
    constructor(formats) { this.formats = formats; }
  };
  window.navigator.clipboard = {
    write(items) { writes.push(items); return Promise.resolve(); },
  };
  const palette = paletteOf(document);

  dispatchContextMenu(window, image);
  palette.querySelector('[data-action="delete"]').click();
  assert.equal(row.isConnected, false);
  assert.equal(palette.hasAttribute('data-palette-visible'), false);
  assert.equal(writes.length, 0, 'the screenshot toolbox never writes image bytes to the clipboard');
});

test('a document saved by an older build does not bring the copy tool back', () => {
  const staleShot = '<div class="ev-screenshot" data-size="medium">' +
    '<img class="ev-img" src="assets/shot.png" alt="Shot">' +
    '<span class="ev-text ev-caption">Shot</span>' +
    '<span class="ev-controls" data-chrome><button data-action="copy">copy</button></span>' +
    '</div>';
  const { document, window } = loadApp(appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>' +
      '<section class="ev-section"><h2 class="ev-title">' +
      '<span class="ev-text ev-title-text">Shots</span></h2>' +
      `<div class="ev-body">${staleShot}</div></div></section></main>`,
  ));
  const screenshot = document.querySelector('.ev-screenshot');

  assert.ok(screenshot, 'the authored screenshot survives boot');
  assert.equal(screenshot.querySelector('[data-action="copy"]'), null,
    'the copy button an older build wrote into the shot chrome is not re-rendered');
  dispatchContextMenu(window, screenshot.querySelector(':scope > .ev-img'));
  assert.equal(paletteOf(document).querySelector('[data-action="copy"]'), null,
    'and the summoned toolbox offers no copy tool either');
});
