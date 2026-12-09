import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';

// .scratch/image-add-tools/04 (spec D2, D3, D9): a picture's toolbox draws in two columns under one
// header — the picture's settings in a column of their own on the right, everything else on the left,
// the gutter between them ruled, and the left column's group rules drawn in the row gap.
//
// This is a shape, so it can only be proved where the shape is painted. Every claim below is read off
// rendered boxes and computed styles in a real browser: the two horizontal clusters the tools fall
// into, the header's box reaching across both of them, one row rhythm shared by the two columns, the
// five rules' thickness and colour and position, the panel compared against a one-column toolbox
// measured in the same run, and the clamp arithmetic keeping the wider, shorter panel inside the
// window at an anchor near the edges. Not one assertion quotes a hard-coded panel size: the tool list
// grows and the panel grows with it, and what this check pins is the arrangement.
//
// Nothing here is observable under jsdom — its layout engine reports every box as zero — so the
// portable suite pins only the marker the grid hangs off
// (test/section-add-unchanged-surfaces.test.js, "only the toolbox over a picture is marked for two
// columns"), and every other toolbox's tool list and look stay with the checks that already guard
// them. Run with `npm run test:chromium:palette-two-column`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-two-column-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// The panel's own clamp padding, read off the app rather than assumed: `PALETTE_VIEWPORT_PADDING_PX`
// in test-evidence.html, the same figure test/right-edge-palette.chromium.js works its arithmetic on.
const PAD = 8;
const RULE_COLOUR = 'rgba(128, 128, 128, 0.3)';

// The app's content-add list, and the left column of a picture's toolbox: that list whole, then the
// four verbs of the picture that are not settings. .scratch/image-add-tools/06 filled the adds out from
// two to six, and this column is the taller of the two.
const CONTENT_ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];
const PICTURE_LEFT_COLUMN = [...CONTENT_ADDS, 'open-image', 'rename-file', 'paste-after', 'delete'];
const PICTURE_SETTINGS = ['size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger',
  'size-page-width', 'size-original', 'standalone'];

// The page-side helpers are their own expressions: browser.js serialises the function text, so they
// close over nothing from this module.

/**
 * Open the toolbox on a picture of the fixture's screenshot row and on the row itself, and hand back
 * every box the two panels take: the panel, its header, each tool, and the computed row rhythm.
 */
async function readTwoColumnPanelsInPage() {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  // .scratch/image-add-tools/02 (spec D7): the picture's own toolbox opens over its image; the
  // picture element's own area belongs to the row, which is exactly how the one-column panel of the
  // same run is summoned — by pressing on the row.
  const openOn = async (element) => {
    await closePalette();
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
    }));
    return settled();
  };
  const boxOf = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const readPanel = () => {
    const painted = getComputedStyle(palette);
    const header = palette.querySelector(':scope > .ev-section-palette-header');
    const headerPaint = getComputedStyle(header);
    return {
      marker: palette.hasAttribute('data-toolbox-two-column'),
      headerText: header.textContent,
      headerBox: boxOf(header),
      headerRule: { width: headerPaint.borderBottomWidth, style: headerPaint.borderBottomStyle },
      panelBox: boxOf(palette),
      display: painted.display,
      columnGap: painted.columnGap,
      rowGap: painted.rowGap,
      gridTemplateColumns: painted.gridTemplateColumns,
      tools: [...palette.querySelectorAll(':scope > button[data-action]')].map((button) => ({
        action: button.dataset.action,
        box: boxOf(button),
      })),
      separators: [...palette.querySelectorAll(':scope > .ev-palette-separator')]
        .map((rule) => getComputedStyle(rule).display),
    };
  };

  const row = document.querySelector('#evidence .ev-shot-row');
  const shot = [...row.querySelectorAll(':scope > .ev-screenshot')][0];
  const openedOnPicture = await openOn(shot.querySelector(':scope > img.ev-img'));
  const picture = readPanel();
  const openedOnRow = await openOn(row);
  const rowPanel = readPanel();
  await closePalette();
  return { openedOnPicture, openedOnRow, picture, rowPanel };
}

/**
 * Open the toolbox over a picture, measure it as drawn, then take the two-column marker off the very
 * same panel and measure it again. That is the honest comparison for "shorter and wider": the same
 * eighteen tools, in one column and in two, in one run.
 */
async function readPicturePanelInOneColumnInPage() {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  for (let attempt = 0; attempt < 60; attempt++) {
    if (palette.getAttribute('data-palette-phase') === 'settled') break;
    await waitIn(50);
  }
  const row = document.querySelector('#evidence .ev-shot-row');
  const shot = [...row.querySelectorAll(':scope > .ev-screenshot')][0];
  const box = shot.querySelector(':scope > img.ev-img').getBoundingClientRect();
  shot.querySelector(':scope > img.ev-img').dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2,
    clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
  }));
  for (let attempt = 0; attempt < 60; attempt++) {
    if (palette.getAttribute('data-palette-phase') === 'settled') break;
    await waitIn(50);
  }
  const measured = () => {
    const r = palette.getBoundingClientRect();
    return {
      marker: palette.hasAttribute('data-toolbox-two-column'),
      display: getComputedStyle(palette).display,
      tools: palette.querySelectorAll(':scope > button[data-action]').length,
      height: r.height,
      width: r.width,
    };
  };
  const twoColumn = measured();
  palette.removeAttribute('data-toolbox-two-column');
  await waitIn(150);
  const oneColumn = measured();
  palette.setAttribute('data-toolbox-two-column', '');
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  await waitIn(300);
  return { twoColumn, oneColumn };
}

/**
 * Read the five rules the two-column shape draws: the panel's gutter rule and the four rules the
 * left column's tools carry in the gap above them. A pseudo-element has no box to measure, so these
 * are computed styles — and the extent they cover is checked against the boxes of the real tools the
 * rules were drawn to separate.
 */
async function readTwoColumnRulesInPage() {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  const openOn = async (element) => {
    await closePalette();
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
    }));
    return settled();
  };
  const boxOf = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const pxIn = (value) => Number.parseFloat(value) || 0;
  const pseudo = (element, part) => {
    const painted = getComputedStyle(element, part);
    return {
      content: painted.content,
      display: painted.display,
      position: painted.position,
      width: painted.width,
      height: painted.height,
      top: painted.top,
      left: painted.left,
      right: painted.right,
      margin: `${painted.marginTop} / ${painted.marginBottom}`,
      background: painted.backgroundColor,
      pointerEvents: painted.pointerEvents,
      gridArea: `${painted.gridColumnStart} / ${painted.gridRowStart} / ${painted.gridRowEnd}`,
    };
  };

  const row = document.querySelector('#evidence .ev-shot-row');
  const shot = [...row.querySelectorAll(':scope > .ev-screenshot')][0];
  const opened = await openOn(shot.querySelector(':scope > img.ev-img'));
  const gutter = pseudo(palette, '::after');
  const tools = {};
  for (const button of palette.querySelectorAll(':scope > button[data-action]')) {
    const painted = getComputedStyle(button);
    const box = boxOf(button);
    const before = pseudo(button, '::before');
    // A pseudo-element has no box to measure, so where it was painted is derived: an absolutely
    // positioned child sits against its tool's padding box, one border-width inside the edge the eye
    // sees. Every claim about a rule below is made against these painted coordinates and the painted
    // boxes of the tools around it, never against the numbers written in the stylesheet.
    tools[button.dataset.action] = {
      box,
      position: painted.position,
      before,
      rule: before.content === 'none' ? null : {
        top: box.top + pxIn(painted.borderTopWidth) + pxIn(before.top),
        left: box.left + pxIn(painted.borderLeftWidth) + pxIn(before.left),
        width: pxIn(before.width),
        height: pxIn(before.height),
      },
    };
  }
  // The same buttons at the same rules in both columns: one measurement of the shared parts of a
  // left-column tool and a right-column tool says whether the second column was styled again.
  const shared = (action) => {
    const painted = getComputedStyle(palette.querySelector(`:scope > button[data-action="${action}"]`));
    return {
      padding: `${painted.paddingTop} ${painted.paddingRight} ${painted.paddingBottom} ${painted.paddingLeft}`,
      font: `${painted.fontSize}/${painted.lineHeight} ${painted.fontFamily}`,
    };
  };
  const sameRules = [['open-image', shared('open-image')], ['size-medium', shared('size-medium')]];
  // And every tool of both columns still paints its whole label: a column sized to its tools must not
  // clip one, and no label may be left out of the panel by the re-flow.
  const labels = {};
  for (const button of palette.querySelectorAll(':scope > button[data-action]')) {
    const label = button.querySelector(':scope > .ev-action-label');
    const labelBox = label ? label.getBoundingClientRect() : null;
    labels[button.dataset.action] = {
      text: label ? label.textContent.trim() : '',
      painted: !!labelBox && labelBox.width > 0 && labelBox.height > 0,
      clipped: !!label && label.scrollWidth > label.clientWidth + 1,
    };
  }
  const separatorDisplays = [...palette.querySelectorAll(':scope > .ev-palette-separator')]
    .map((rule) => getComputedStyle(rule).display);
  await closePalette();

  // Every other toolbox keeps the separators it has always drawn — and this is the yardstick the two
  // column shape's own rules are held to: the weight, the inset from the tool it separates, and the air
  // on either side of a rule in the panel that has always drawn one.
  await openOn(row);
  const rowSeparatorDisplays = [...palette.querySelectorAll(':scope > .ev-palette-separator')]
    .map((rule) => getComputedStyle(rule).display);
  const separator = palette.querySelector(':scope > .ev-palette-separator');
  const separatorBox = boxOf(separator);
  const separated = [separator.previousElementSibling, separator.nextElementSibling].map(boxOf);
  const oneColumnRule = {
    thickness: separatorBox.height,
    insetLeft: separatorBox.left - separated[0].left,
    insetRight: separated[1].right - separatorBox.right,
    airAbove: separatorBox.top - separated[0].bottom,
    airBelow: separated[1].top - separatorBox.bottom,
  };
  await closePalette();
  return { opened, gutter, tools, sameRules, labels, separatorDisplays, rowSeparatorDisplays, oneColumnRule };
}

/**
 * Open the toolbox on a picture whose file is in the bundle, then on the same picture with its file
 * taken away (a data URL: there is nothing to rename), and hand back both panels' boxes. `rename file`
 * is the one tool whose absence the shape has to absorb without disturbing the settings column.
 */
async function readPanelWithoutRenameInPage() {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  const openOn = async (element) => {
    await closePalette();
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
    }));
    return settled();
  };
  const boxOf = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const read = () => ({
    hasRename: !!palette.querySelector(':scope > button[data-action="rename-file"]'),
    panelBox: boxOf(palette),
    tools: [...palette.querySelectorAll(':scope > button[data-action]')].map((button) => ({
      action: button.dataset.action,
      box: boxOf(button),
    })),
  });

  const row = document.querySelector('#evidence .ev-shot-row');
  const shot = [...row.querySelectorAll(':scope > .ev-screenshot')][0];
  const image = shot.querySelector(':scope > img.ev-img');
  const authoredSrc = image.getAttribute('src');
  const withRename = (await openOn(image)) ? read() : null;
  image.setAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
  const withoutRename = (await openOn(image)) ? read() : null;
  image.setAttribute('src', authoredSrc);
  await closePalette();
  return { withRename, withoutRename };
}

/**
 * Stand the same picture near the top edge and the right edge of a narrow viewport, open its toolbox
 * there, and hand back the panel's rendered box with the anchor it was centred on. The clamp is
 * arithmetic on the panel's rendered box, so a panel that was measured before it changed shape
 * overflows the window here.
 */
async function readPictureToolboxAtTheEdgesInPage() {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  const pressAt = async (element, x, y) => {
    await closePalette();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
    }));
    const opened = await settled();
    const box = palette.getBoundingClientRect();
    return {
      opened,
      header: palette.querySelector(':scope > .ev-section-palette-header').textContent,
      marker: palette.hasAttribute('data-toolbox-two-column'),
      anchor: { x, y },
      panel: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height },
    };
  };
  const clickTool = async (action) => {
    palette.querySelector(`:scope > button[data-action="${action}"]`).click();
    await waitIn(250);
  };

  const row = document.querySelector('#evidence .ev-shot-row');
  const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
  const shot = shots[shots.length - 1];   // the standalone picture, whose box spans the row

  // Put the row's pictures against the right of the row through the row's own toolbox, then bring the
  // picture up to the top of the window. Both moves are the app's own gestures.
  await closePalette();
  const rowBox = row.getBoundingClientRect();
  await pressAt(row, Math.round(rowBox.left + rowBox.width / 2), Math.round(rowBox.top + 6));
  await clickTool('row-halign-right');
  await waitIn(200);

  const image = shot.querySelector(':scope > img.ev-img');
  let box = image.getBoundingClientRect();
  window.scrollTo(0, window.scrollY + box.top - 12);
  box = image.getBoundingClientRect();
  const imageTopAfterScroll = box.top;

  // Near both edges at once: the pointer sits on the image, at its top-right corner.
  const atTheTopRight = await pressAt(image, Math.round(box.right - 6), Math.round(box.top + 4));
  // Near the right edge with room above and below, so the horizontal half of the clamp is on its own.
  const atTheRightEdge = await pressAt(image, Math.round(box.right - 6), Math.round(window.innerHeight / 2));
  await closePalette();
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    imageTopAfterScroll,
    rowAlignment: { valign: row.getAttribute('data-valign'), halign: row.getAttribute('data-halign') },
    atTheTopRight,
    atTheRightEdge,
  };
}

// ---------------------------------------------------------------------------
// Readers for the node side: every one of them works from the boxes the page measured.

const round = (value) => Math.round(value * 100) / 100;
const px = (value) => Number.parseFloat(value);

/** The tools of a panel sorted into horizontal clusters: boxes that overlap side by side are one cluster. */
function clustersOf(tools) {
  const sorted = [...tools].sort((a, b) => a.box.left - b.box.left);
  const clusters = [];
  for (const tool of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && tool.box.left < last.right - 0.01) {
      last.right = Math.max(last.right, tool.box.right);
      last.tools.push(tool);
    } else {
      clusters.push({ left: tool.box.left, right: tool.box.right, tools: [tool] });
    }
  }
  return clusters;
}

/** The distinct rows of the grid, read as the distinct (top, bottom) pairs the tools were given. */
function rowsOf(tools) {
  const rows = new Map();
  for (const tool of tools) {
    const key = `${round(tool.box.top)}|${round(tool.box.bottom)}`;
    if (!rows.has(key)) rows.set(key, { top: tool.box.top, bottom: tool.box.bottom, tools: [] });
    rows.get(key).tools.push(tool);
  }
  return [...rows.values()].sort((a, b) => a.top - b.top);
}

const same = (a, b) => Math.abs(a - b) < 0.01;
const toolsIn = (panel) => panel.tools.map((tool) => tool.action);

// ---------------------------------------------------------------------------

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;
try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);

  // ---- The shape: two columns, one header, one rhythm, and a panel that is shorter and wider.

  const panels = await evaluateExpression(client, `(${readTwoColumnPanelsInPage})()`);
  assert.equal(panels.openedOnPicture, true, 'the toolbox over a picture settles');
  assert.equal(panels.openedOnRow, true, 'the toolbox over its row settles');
  assert.equal(panels.picture.marker, true, 'the panel prepared for a picture carries the two-column marker');
  assert.equal(panels.rowPanel.marker, false, 'and the panel prepared for its row does not');
  assert.equal(panels.picture.headerText, 'Screenshot', 'the header still names the picture');
  assert.equal(panels.rowPanel.headerText, 'Screenshot row', 'while the row toolbox still names the row');
  assert.equal(panels.picture.display, 'grid', 'the picture panel is laid out as a grid');
  assert.equal(panels.rowPanel.display, 'flex', 'and every other panel is laid out as it always was');
  const tracks = panels.picture.gridTemplateColumns.split(' ');
  assert.equal(tracks.length, 3, `three tracks \u2014 content, gutter, content \u2014 and they are: ${tracks.join(' ')}`);
  assert.equal(tracks[1], '1px', 'the middle track is the one-pixel gutter itself');
  assert.ok(px(tracks[0]) > 60 && px(tracks[2]) > 60,
    `and the two beside it are columns of tools: ${tracks[0]} and ${tracks[2]}`);
  assert.equal(panels.picture.columnGap, '4px', 'with a four-pixel gap between the tools and the gutter');

  const clusters = clustersOf(panels.picture.tools);
  assert.equal(clusters.length, 2,
    `the eighteen tools fall into exactly two horizontal clusters, not ${clusters.length}`);
  const [left, right] = clusters;
  assert.deepEqual(left.tools.map((tool) => tool.action), PICTURE_LEFT_COLUMN,
    'the left cluster is the picture\u2019s six content adds — the list as .scratch/image-add-tools/05 and '
    + '06 filled it out — and the picture\u2019s own verbs, in toolbox order');
  assert.deepEqual(right.tools.map((tool) => tool.action), PICTURE_SETTINGS,
    'the right cluster is the whole settings block — the seven size tools and standalone — and nothing else');
  const gutter = right.left - left.right;
  assert.ok(gutter > 4 && gutter < 12,
    `the two clusters are separated by a gutter of ${round(gutter)}px — the one-pixel rule and the two `
    + 'four-pixel gaps beside it, with no tool sitting in it');

  // One header over both: its box reaches from one inner edge of the panel to the other, covering the
  // left edge of the left cluster and the right edge of the right cluster, and it keeps the rule it has
  // always carried underneath it.
  assert.ok(panels.picture.headerBox.left <= left.left + 0.01
    && panels.picture.headerBox.right >= right.right - 0.01,
    `the header spans both columns (header ${round(panels.picture.headerBox.left)}\u2192`
    + `${round(panels.picture.headerBox.right)}, tools ${round(left.left)}\u2192${round(right.right)})`);
  assert.ok(panels.picture.headerBox.left >= panels.picture.panelBox.left
    && panels.picture.headerBox.right <= panels.picture.panelBox.right,
    'and it stays inside the panel, from one of its edges to the other');
  assert.ok(panels.picture.headerRule.width === '1px' && panels.picture.headerRule.style === 'solid',
    'and it still has its bottom rule');

  // One row rhythm: every tool sits on a grid row, each row holds at most one tool of each column, and
  // the air between consecutive rows is the panel's own row gap — the nine pixels a rule drawn in a
  // gap needs to have the same air above and below it as a rule owns in the one-column panel.
  const rows = rowsOf(panels.picture.tools);
  const rowGap = px(panels.picture.rowGap);
  assert.equal(rowGap, 9, 'the two-column panel is gapped by nine pixels between rows');
  assert.equal(rows.length, 10, `the panel's tools stand on ten grid rows, not ${rows.length}`);
  assert.deepEqual(rows.map((row) => row.tools.length), [2, 2, 2, 2, 2, 2, 2, 2, 1, 1],
    'the eight rows the settings column reaches are each shared with a tool of the left column, and the '
    + 'two rows below them belong to the left column alone — six adds over four verbs outlast the eight '
    + 'settings tools, so since .scratch/image-add-tools/06 the left column is the longer one');
  assert.ok(rows.filter((row) => row.tools.length === 2).every((row) => clustersOf(row.tools).length === 2),
    'every shared row holds one tool of each column, never two of one');
  const pitches = rows.slice(1).map((row, index) => round(row.top - rows[index].bottom));
  assert.ok(pitches.every((gap) => same(gap, rowGap)),
    `the gap between every pair of rows is the same ${rowGap}px: ${pitches.join(', ')}`);
  assert.ok(rows.every((row) => row.tools.every((tool) =>
    same(tool.box.top, row.top) && same(tool.box.bottom, row.bottom))),
    'the tools of both columns fill the row they were given — same top, same bottom, one vertical rhythm');

  // Shorter and wider than the same toolbox in one column: the eighteen tools of this very panel
  // stacked in a single column, measured in the same run with only the marker taken off. And shorter
  // than the row's one-column panel too, which lists fewer tools than this one.
  const flattened = await evaluateExpression(client, `(${readPicturePanelInOneColumnInPage})()`);
  assert.ok(flattened.twoColumn.marker && flattened.twoColumn.display === 'grid'
    && !flattened.oneColumn.marker && flattened.oneColumn.display === 'flex',
    'the panel measured twice is the same panel, in its two-column shape and then in the one-column '
    + 'shape every other toolbox is drawn in');
  assert.equal(flattened.twoColumn.tools, flattened.oneColumn.tools,
    'and the same tools are in it both times: only the shape changed');
  assert.ok(flattened.twoColumn.height < flattened.oneColumn.height * 0.7,
    `two columns cut the panel's height by more than a third (${round(flattened.twoColumn.height)}px in two `
    + `columns against ${round(flattened.oneColumn.height)}px in one, for the same `
    + `${flattened.twoColumn.tools} tools)`);
  assert.ok(flattened.twoColumn.width > flattened.oneColumn.width * 1.4,
    `and widen it by more than a half (${round(flattened.twoColumn.width)}px against `
    + `${round(flattened.oneColumn.width)}px)`);
  const two = panels.picture.panelBox;
  const one = panels.rowPanel.panelBox;
  assert.ok(two.height < one.height,
    `the eighteen-tool two-column panel is still the shorter of the two panels this run opens `
    + `(${round(two.height)}px against ${round(one.height)}px for the row toolbox\u2019s twelve tools in one)`);
  assert.ok(two.width > one.width * 1.4,
    `and somewhat wider (${round(two.width)}px against ${round(one.width)}px)`);
  assert.equal(panels.picture.tools.length, 18,
    'the picture panel still offers all eighteen of its tools');
  assert.deepEqual(toolsIn(panels.picture), [...CONTENT_ADDS, ...PICTURE_SETTINGS,
    ...PICTURE_LEFT_COLUMN.slice(6),
  ], 'in the order the toolbox lists them: the DOM is untouched, only the grid places them');
  assert.deepEqual(toolsIn(panels.rowPanel), [
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
    'row-valign-top', 'row-valign-middle', 'row-valign-bottom',
    'row-halign-left', 'row-halign-center', 'row-halign-right',
  ], 'and the row\u2019s toolbox offers exactly what it offered before this shape existed');

  // ---- The five rules: one in the gutter, four in the left column's row gaps.

  const rules = await evaluateExpression(client, `(${readTwoColumnRulesInPage})()`);
  assert.equal(rules.opened, true, 'the toolbox over a picture settles for the rule read');
  const leftColumn = PICTURE_LEFT_COLUMN;
  assert.equal(rules.gutter.background, RULE_COLOUR, 'the gutter rule is the translucent grey of the toolbox\u2019s own separators');
  assert.equal(rules.gutter.width, '1px', 'one pixel across');
  assert.equal(rules.gutter.pointerEvents, 'none', 'and transparent to the pointer');
  assert.equal(rules.gutter.gridArea, '2 / 2 / -1',
    'drawn in the gutter track, from the row under the header down the panel');
  assert.equal(rules.gutter.margin, '1px / 1px', 'stopping short of the panel\u2019s own edge by a pixel');
  const settingsBottom = Math.max(...Object.entries(rules.tools)
    .filter(([action]) => action.startsWith('size-') || action === 'standalone')
    .map(([, tool]) => tool.box.bottom));
  const settingsTop = Math.min(...Object.entries(rules.tools)
    .filter(([action]) => action.startsWith('size-') || action === 'standalone')
    .map(([, tool]) => tool.box.top));
  const leftTools = Object.entries(rules.tools)
    .filter(([action]) => !PICTURE_SETTINGS.includes(action));
  const leftBottom = Math.max(...leftTools.map(([, tool]) => tool.box.bottom));
  const leftTop = Math.min(...leftTools.map(([, tool]) => tool.box.top));
  const gutterPainted = px(rules.gutter.height);
  assert.ok(Math.abs(gutterPainted - (leftBottom - leftTop - 2)) < 0.5,
    `and it reaches the whole way down the columns: painted ${round(gutterPainted)}px over the `
    + `${round(leftBottom - leftTop)}px the ten-tool left column takes, less its two-pixel inset — the `
    + 'gutter runs to the panel\u2019s own bottom, past the eight settings rows that stop short of it');

  const ruledActions = ['open-image', 'rename-file', 'paste-after', 'delete'];
  const settingsTools = Object.entries(rules.tools)
    .filter(([action]) => action.startsWith('size-') || action === 'standalone');
  for (const action of ruledActions) {
    const tool = rules.tools[action];
    const aboveAction = leftColumn[leftColumn.indexOf(action) - 1];
    const above = rules.tools[aboveAction];
    const band = tool.box.top - above.box.bottom;
    assert.ok(Math.abs(band - rowGap) < 0.01,
      `${aboveAction} and ${action} stand ${round(band)}px apart \u2014 the panel\u2019s own row gap, and `
      + 'the whole of the band its rule is drawn in');
    assert.equal(tool.position, 'relative', `${action} carries its own rule`);
    assert.equal(tool.before.content, '""', `${action} draws a rule above itself`);
    assert.ok(Math.abs(tool.rule.height - rules.oneColumnRule.thickness) < 0.01,
      `${action}\u2019s rule is ${round(tool.rule.height)}px thick \u2014 the weight of a separator in the `
      + 'one-column toolbox');
    assert.equal(tool.before.background, RULE_COLOUR, `${action}\u2019s rule is the same grey as every other rule here`);
    const airAbove = tool.rule.top - above.box.bottom;
    const airBelow = tool.box.top - (tool.rule.top + tool.rule.height);
    assert.ok(Math.abs(airAbove - airBelow) < 0.01,
      `and with equal air: ${round(airAbove)}px under ${aboveAction} and ${round(airBelow)}px above ${action}`);
    assert.ok(Math.abs(airAbove + tool.rule.height + airBelow - rowGap) < 0.01,
      `inside the gap and not on either tool: ${round(airAbove)} + ${round(tool.rule.height)} + `
      + `${round(airBelow)} = ${round(rowGap)}px`);
    const insetLeft = tool.rule.left - tool.box.left;
    const insetRight = tool.box.right - (tool.rule.left + tool.rule.width);
    assert.ok(same(insetLeft, rules.oneColumnRule.insetLeft) && same(insetRight, rules.oneColumnRule.insetRight),
      `inset ${round(insetLeft)}px and ${round(insetRight)}px from the tool\u2019s own edges, which is the `
      + `inset the one-column toolbox gives its separators (${round(rules.oneColumnRule.insetLeft)}px and `
      + `${round(rules.oneColumnRule.insetRight)}px)`);
    // The same band on the other side of the gutter: where the settings column still reaches, the rule
    // is level with a real tool of it above and below, so "equal air" is a claim about the shared row
    // rhythm and not about a column of its own. Below the eighth row the settings column has simply
    // stopped, and the rule sits in a row that belongs to the left column alone.
    const levelBelow = settingsTools.filter(([, other]) => same(other.box.top, tool.box.top));
    const levelAbove = settingsTools.filter(([, other]) => same(other.box.bottom, above.box.bottom));
    if (tool.box.top <= settingsBottom) {
      assert.ok(levelBelow.length === 1 && levelAbove.length === 1,
        `${action}\u2019s rule sits in a gap that is level with `
        + `${levelAbove[0] ? levelAbove[0][0] : 'nothing'} above the gutter and `
        + `${levelBelow[0] ? levelBelow[0][0] : 'nothing'} below it`);
    } else {
      // Below the settings column's last row the left column owns the band on its own: nothing of that
      // column is level with the tool below the rule, and one row further down nothing is level with it
      // on either side. The shared rhythm stops where the shorter column stops; it does not break.
      assert.deepEqual(levelBelow.map(([name]) => name), [],
        `${action} stands below the last tool of the settings column (${round(settingsBottom)}px) with `
        + 'nothing of that column level with it below the rule '
        + `(this tool's top ${round(tool.box.top)}px) \u2014 the left column carries on past the rows the `
        + 'two columns share');
      assert.deepEqual(levelAbove.map(([name]) => name), action === 'paste-after' ? ['standalone'] : [],
        `and the band above it is level with the settings column `
        + `${action === 'paste-after' ? 'once more \u2014 standalone, the last tool of that column, sits in the row above the gutter'
          : 'nowhere at all: this row belongs to the left column alone'}`);
    }
  }
  for (const action of [...CONTENT_ADDS, ...PICTURE_SETTINGS]) {
    assert.equal(rules.tools[action].before.content, 'none',
      `and no rule is drawn above ${action}: the left column\u2019s six adds stand at its head as one `
      + 'group, with nothing above them, and the settings column stays one unbroken block');
  }
  const [[leftTool, leftPaint], [rightTool, rightPaint]] = rules.sameRules;
  assert.deepEqual(rightPaint, leftPaint,
    `a tool of the left column (${leftTool}) and a tool of the right (${rightTool}) are painted as the `
    + 'same control — same padding, same font — because the second column was never given its own '
    + 'button rules');
  assert.deepEqual(Object.entries(rules.labels).map(([action, label]) => [action, label.text]), [
    ['add-comment', '+ comment'], ['add-code', '+ code'], ['add-property', '+ property'],
    ['add-screenshot', '+ screenshot'], ['add-file', '+ file'], ['add-url', '+ url'],
    ['size-smaller', 'smaller'], ['size-small', 'small'],
    ['size-medium', 'medium'], ['size-large', 'large'], ['size-larger', 'larger'],
    ['size-page-width', 'page-width'], ['size-original', 'original'], ['standalone', 'standalone'],
    ['open-image', 'open image'], ['rename-file', 'rename file'], ['paste-after', 'paste after'],
    ['delete', 'delete'],
  ], 'every tool of both columns paints the label it has always painted');
  assert.ok(Object.values(rules.labels).every((label) => label.painted && !label.clipped),
    'and each label is painted whole: no tool is clipped by the column it was put in');
  assert.ok(rules.separatorDisplays.every((display) => display === 'none'),
    `the ${rules.separatorDisplays.length} separator elements the toolbox inserts between groups have no `
    + 'grid row of their own to occupy in this shape, so they are hidden here');
  assert.deepEqual(rules.rowSeparatorDisplays, ['block', 'block'],
    'and they draw exactly as they always did in the one-column toolbox of every other owner');

  // ---- `rename file` absent: the left column loses a row, the settings column keeps every one of
  //      its rows, and the panel — whose bottom the left column now reaches — gives up that row.

  const renamed = await evaluateExpression(client, `(${readPanelWithoutRenameInPage})()`);
  assert.ok(renamed.withRename.hasRename, 'a picture whose file is in the bundle is offered rename file');
  assert.equal(renamed.withoutRename.hasRename, false, 'and a picture that is only a data URL is not');
  const keptActions = PICTURE_SETTINGS;
  const belowPanelTop = (read, box) => box.top - read.panelBox.top;
  for (const action of keptActions) {
    const before = renamed.withRename.tools.find((tool) => tool.action === action).box;
    const after = renamed.withoutRename.tools.find((tool) => tool.action === action).box;
    assert.ok(same(before.left, after.left) && same(before.right, after.right)
      && same(belowPanelTop(renamed.withRename, before), belowPanelTop(renamed.withoutRename, after))
      && same(before.height, after.height),
      `${action} keeps its row of the grid: the same column edges, the same distance below the panel\u2019s `
      + 'own top edge, the same height — a shorter left column cannot re-flow the settings column');
  }
  const leftBefore = renamed.withRename.tools
    .filter((tool) => !keptActions.includes(tool.action)).map((tool) => tool.action);
  const leftAfter = renamed.withoutRename.tools
    .filter((tool) => !keptActions.includes(tool.action)).map((tool) => tool.action);
  assert.deepEqual(leftBefore, PICTURE_LEFT_COLUMN);
  assert.deepEqual(leftAfter, PICTURE_LEFT_COLUMN.filter((action) => action !== 'rename-file'),
    'the left column is simply one tool shorter');
  const rowTops = rowsOf(renamed.withRename.tools).map((row) => row.top);
  const afterRows = rowsOf(renamed.withoutRename.tools);
  const afterTops = renamed.withoutRename.tools
    .filter((tool) => !keptActions.includes(tool.action))
    .map((tool) => round(belowPanelTop(renamed.withoutRename, tool.box)));
  assert.deepEqual(afterTops, afterRows.slice(0, leftAfter.length)
    .map((row) => round(row.top - renamed.withoutRename.panelBox.top)),
    `and its ${leftAfter.length} tools stand on the first ${leftAfter.length} rows of the same grid — the `
    + 'column is a row shorter, the settings column is exactly where it was, and nothing was re-flowed '
    + 'around the gap');
  const pitch = round(rowTops[1] - rowTops[0]);
  const lowestBefore = Math.max(...renamed.withRename.tools
    .filter((tool) => !keptActions.includes(tool.action)).map((tool) => belowPanelTop(renamed.withRename, tool.box)));
  const lowestAfter = Math.max(...renamed.withoutRename.tools
    .filter((tool) => !keptActions.includes(tool.action)).map((tool) => belowPanelTop(renamed.withoutRename, tool.box)));
  assert.equal(round(lowestBefore - lowestAfter), pitch,
    `the left column\u2019s last tool moved up exactly one row (${pitch}px)`);
  // The panel's own height is set by the taller of the two columns, and since
  // .scratch/image-add-tools/06 the ten-tool left column is the taller one — the settings block stops
  // two rows short of the panel's bottom. So a left column that loses a row costs the panel exactly one
  // row of height, while the settings tools themselves do not move a pixel.
  const heightLost = renamed.withRename.panelBox.height - renamed.withoutRename.panelBox.height;
  assert.ok(same(heightLost, pitch - rowGap),
    `the panel gave up a row of tools and the gap above it stays: ${round(heightLost)}px, the ${pitch}px `
    + `row pitch less the ${round(rowGap)}px gap — the declared rows outlast a nine-tool left column, `
    + 'and it is the left column, not the settings column, that reaches the panel\u2019s bottom edge now');

  // ---- Positioning and clamping, untouched: the wider, shorter panel still fits the window.

  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 720, height: 520, deviceScaleFactor: 1, mobile: false,
  });
  const edges = await evaluateExpression(client, `(${readPictureToolboxAtTheEdgesInPage})()`);
  assert.deepEqual(edges.rowAlignment, { valign: null, halign: 'right' },
    'the row\u2019s pictures were moved to its right edge through the row\u2019s own toolbox');
  assert.ok(edges.imageTopAfterScroll > 10 && edges.imageTopAfterScroll < 16,
    'and the picture was scrolled to the top edge of the window');
  for (const [name, run, expectVertical] of [['near the top-right corner', edges.atTheTopRight, true],
    ['near the right edge, with room above and below', edges.atTheRightEdge, false]]) {
    assert.equal(run.opened, true, `the toolbox opens on a picture ${name}`);
    assert.equal(run.header, 'Screenshot', `and it is the picture\u2019s toolbox ${name}`);
    assert.equal(run.marker, true, `drawn in two columns ${name}`);
    const halfWidth = run.panel.width / 2;
    const halfHeight = run.panel.height / 2;
    // The premise: this anchor is outside the window of anchors the panel can be centred on, so the
    // clamp — and the box the clamp measured — is what is being reported on.
    assert.ok(run.anchor.x > edges.viewport.width - PAD - halfWidth,
      `the anchor ${run.anchor.x}px is past the furthest anchor the panel can centre on `
      + `(${round(edges.viewport.width - PAD - halfWidth)}px), so the clamp had to engage horizontally`);
    const clampedVertically = run.anchor.y < PAD + halfHeight;
    assert.equal(clampedVertically, expectVertical,
      `${name}: the anchor at y=${run.anchor.y} lies ${expectVertical ? 'above' : 'inside'} the window of `
      + `anchors this panel can be centred on (${PAD}\u2026${round(edges.viewport.height - PAD - halfHeight)}px), `
      + `so the clamp ${expectVertical ? 'is engaged on both axes here' : 'is engaged horizontally only'}`);
    assert.ok(run.panel.left >= PAD - 0.5 && run.panel.right <= edges.viewport.width - PAD + 0.5,
      `the whole panel sits inside the window horizontally: ${round(run.panel.left)}\u2192`
      + `${round(run.panel.right)} in a ${edges.viewport.width}px viewport`);
    assert.ok(run.panel.top >= PAD - 0.5 && run.panel.bottom <= edges.viewport.height - PAD + 0.5,
      `and vertically: ${round(run.panel.top)}\u2192${round(run.panel.bottom)} in a `
      + `${edges.viewport.height}px viewport`);
    assert.ok(Math.abs(run.panel.width - panels.picture.panelBox.width) < 1,
      'the panel is the same box at the edge as in the middle of the window, which is the box the clamp halved');
  }

  console.log('ok — a picture\u2019s toolbox draws in two columns under one header');
} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
