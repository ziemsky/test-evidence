// Real pointer, real layout: `+ comment` pressed on a picture splits that picture's row, and the
// document that is left is painted as three blocks in the section body — the front half, the comment,
// the tail half — with the tail half aligned like the row it came from.
//
// .scratch/image-add-tools/05 (spec D4, D5). The portable check (test/screenshot-add-splits-row.test.js)
// reads the DOM this press writes; this one reads what a pointer and a layout engine add to it:
//
//   • the pointer reaches a picture through its image, and the toolbox that answers is the picture's own
//     — drawn in two columns under one header, with `+ comment` sitting in the left column beside the
//     picture's other verbs, not spanning the gutter and not in the settings column;
//   • a real press at that drawn tool's box performs the split: the section body's three children, the
//     pictures each half holds, and the alignment both halves carry;
//   • the halves are measured where they paint. The authored row is one line of five pictures, flushed to
//     the right end of the section's content measure with room to spare on its left, so "aligned like the
//     source" is a measurable claim rather than arithmetic: both halves end at that same right edge, the
//     front half slides right by exactly the room the tail took out of the row, and the tail half's
//     pictures do not move sideways at all;
//   • the comment is a block of the body between them, from one content edge of the body to the other;
//   • the half the split made carries the row chrome a row has, and a right-click on an empty part of it
//     answers as a screenshot row whose alignment tools read back the state the split carried over;
//   • the new comment's text field holds focus — a real keystroke lands in it.
//
// Run with `npm run test:chromium:screenshot-add-splits-row`.
// One shared headless Chromium for every Chromium check — see ./browser.js.
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');

// Real PNG dimensions are what the layout measures, so the pictures are authored at a fixed box: five of
// them plus the row's gaps fit on one line inside the section's content measure (~694px at this viewport
// width), with ~86px of room left over. That room is the premise for every horizontal claim below: a row
// that had no room could be called right-aligned by arithmetic alone.
const PIC = { w: 96, h: 64 };
const VIEWPORT = { width: 1280, height: 900 };
const CAPTIONS = ['one', 'two', 'three', 'four', 'five'];

// A minimal PNG, generated here so nothing between what is authored and what is painted resamples it.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function png({ w, h }) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      row[1 + x * 3] = 40;
      row[2 + x * 3] = 80 + Math.round((y / h) * 120);
      row[3 + x * 3] = 170;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    (() => {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2;
      return chunk('IHDR', ihdr);
    })(),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The app is the document: the authored row is spliced into a copy of test-evidence.html itself, the way
// every Chromium check authors a page. `middle · right` on the row is what both halves have to carry;
// neither value is a default, so a half that fell back to defaults loses an attribute and an edge.
const pictures = CAPTIONS.map((caption, index) => `<div class="ev-screenshot" data-size="custom">`
  + `<img class="ev-img" src="assets/shot${index + 1}.png" width="${PIC.w}" height="${PIC.h}" `
  + `alt="shot${index + 1}"><span class="ev-caption">${caption}</span></div>`).join('');
const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'A row cut by a content add</span></h1>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Split by an add</span></h2><div class="ev-body">'
  + `<div class="ev-shot-row" data-valign="middle" data-halign="right">${pictures}</div>`
  + '</div></section></main>';

const fixtureDir = mkdtempSync(path.join(tmpdir(), 'add-splits-row-'));
mkdirSync(path.join(fixtureDir, 'assets'), { recursive: true });
for (let i = 1; i <= CAPTIONS.length; i++) {
  writeFileSync(path.join(fixtureDir, 'assets', `shot${i}.png`), png(PIC));
}
const appSource = readFileSync(path.join(ROOT, 'test-evidence.html'), 'utf8');
const mainStart = appSource.indexOf('<main id="evidence">');
const mainEnd = appSource.indexOf('</main>', mainStart);
if (mainStart === -1 || mainEnd === -1) throw new Error('no evidence document in test-evidence.html');
const docPath = path.join(fixtureDir, DOCUMENT_FILE);
writeFileSync(docPath, appSource.slice(0, mainStart) + AUTHORED_MAIN
  + appSource.slice(mainEnd + '</main>'.length));

const page = await openPage(VIEWPORT);
const client = page.client;

// Page-side readers. Each runs as its own expression (browser.js serialises the function text), so it
// names every element it needs inside itself. Picture identity is stamped once, before the press: the
// boxes compared on either side of the split are the same nodes' boxes, which is the only way "the tail
// half is where that half's pictures were" means anything.
function installReadersInPage() {
  const marks = new Map();
  let nextId = 1;
  // Document coordinates: the split moves content down the page, and a picture's place on the page has to
  // be comparable before and after it.
  const boxOf = (element) => {
    const r = element.getBoundingClientRect();
    return {
      left: r.left + window.scrollX,
      top: r.top + window.scrollY,
      right: r.right + window.scrollX,
      bottom: r.bottom + window.scrollY,
      width: r.width,
      height: r.height,
    };
  };
  const viewportBoxOf = (element) => {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const contentEdges = (element) => {
    const style = window.getComputedStyle(element);
    const r = element.getBoundingClientRect();
    return {
      left: r.left + window.scrollX + Number.parseFloat(style.paddingLeft),
      right: r.right + window.scrollX - Number.parseFloat(style.paddingRight),
    };
  };
  const body = () => document.querySelector('#evidence > .ev-section > .ev-body');
  const pictureAt = (index) => [...document.querySelectorAll('#evidence .ev-screenshot')][index];

  window.__h = {
    imagesReady: () => [...document.querySelectorAll('#evidence .ev-img')]
      .every((image) => image.complete && image.naturalWidth > 0),

    /** Stamp the row's five pictures; return their ids, their boxes, and the row's own edges. */
    readRow() {
      const row = document.querySelector('#evidence .ev-shot-row');
      const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
      const ids = shots.map((shot) => { marks.set(nextId, shot); return nextId++; });
      return {
        ids,
        valign: row.getAttribute('data-valign'),
        halign: row.getAttribute('data-halign'),
        shots: shots.map(boxOf),
        edges: contentEdges(row),
      };
    },

    /** A pointer point at the centre of one picture's image, and what is really under it. */
    imagePoint(index) {
      const shot = pictureAt(index);
      shot.scrollIntoView({ block: 'center' });
      const image = shot.querySelector(':scope > .ev-img');
      const box = image.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return { x, y, hitIsImage: hit === image };
    },

    /** The summoned toolbox: its header, its two-column marker, and every tool's painted box. */
    readPanel() {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      if (!palette) return { opened: false };
      const header = palette.querySelector(':scope > .ev-section-palette-header');
      return {
        opened: palette.hasAttribute('data-palette-visible'),
        headerText: header ? header.textContent : null,
        headerBox: header ? viewportBoxOf(header) : null,
        marker: palette.hasAttribute('data-toolbox-two-column'),
        panelBox: viewportBoxOf(palette),
        tools: [...palette.querySelectorAll(':scope > button[data-action]')].map((button) => ({
          action: button.dataset.action,
          label: (button.querySelector(':scope > .ev-action-label') || button).textContent.trim(),
          active: button.hasAttribute('data-active'),
          box: viewportBoxOf(button),
        })),
      };
    },

    /** A pointer point at the centre of one drawn tool, and whether the tool is what is there. */
    toolPoint(action) {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      const button = palette && palette.querySelector(`:scope > button[data-action="${action}"]`);
      if (!button) return { found: false };
      const box = button.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        found: true, x, y,
        hitIsTheTool: !!(hit && button.contains(hit)),
        onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
        disabled: button.disabled,
      };
    },

    /**
     * A pointer point that lies on one body row and on no picture inside it — the only way a pointer can
     * address the row itself rather than one of its images.
     */
    rowPoint(rowIndex) {
      const rows = [...document.querySelectorAll('#evidence > .ev-section > .ev-body > .ev-shot-row')];
      const row = rows[rowIndex];
      if (!row) return { found: false };
      row.scrollIntoView({ block: 'center' });
      const box = row.getBoundingClientRect();
      const y = Math.round(box.top + box.height / 2);
      for (let x = Math.round(box.right - 4); x > box.left; x -= 2) {
        if (document.elementFromPoint(x, y) === row) return { x, y, found: true };
      }
      return { found: false, rowBox: { left: box.left, right: box.right } };
    },

    /** The body, its halves, the comment between them, and where the focus landed. */
    readBody() {
      const owner = body();
      const rows = [...owner.querySelectorAll(':scope > .ev-shot-row')];
      const halfOf = (row) => ({
        valign: row.getAttribute('data-valign'),
        halign: row.getAttribute('data-halign'),
        ids: [...row.querySelectorAll(':scope > .ev-screenshot')]
          .map((shot) => [...marks].find(([, element]) => element === shot)?.[0] ?? null),
        shots: [...row.querySelectorAll(':scope > .ev-screenshot')].map(boxOf),
        rowStrips: row.querySelectorAll(':scope > .ev-row-controls').length,
        dragHandles: row.querySelectorAll(':scope > .ev-drag-handle').length,
      });
      const comment = owner.querySelector(':scope > .ev-comment');
      const field = comment && comment.querySelector(':scope > .ev-comment-text');
      const selection = window.getSelection();
      return {
        order: [...owner.children].map((child) => child.className.split(' ')[0]),
        edges: contentEdges(owner),
        head: rows.length ? halfOf(rows[0]) : null,
        tail: rows.length > 1 ? halfOf(rows[1]) : null,
        comment: comment ? boxOf(comment) : null,
        commentText: field ? field.textContent : null,
        focus: field
          ? {
            isField: document.activeElement === field,
            collapsed: Boolean(selection && selection.isCollapsed),
            inField: Boolean(selection && selection.anchorNode
              && (selection.anchorNode === field || field.contains(selection.anchorNode))),
            caretAtEnd: selection && selection.anchorNode
              ? selection.anchorOffset === (selection.anchorNode.textContent || '').length
              : false,
          }
          : null,
      };
    },
  };
  return true;
}

const same = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance;
const round = (value) => Math.round(value * 10) / 10;
// The pictures' boxes are only final once they have decoded, and decoding is not instant in a
// throwaway context: poll rather than assume a fixed wait was enough.
async function until(expression, limit = 40) {
  for (let attempt = 0; attempt < limit; attempt++) {
    if (await evaluateExpression(client, expression)) return true;
    await wait(50);
  }
  return false;
}

try {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await evaluate(client, installReadersInPage);
  assert.ok(await until('window.__h.imagesReady()'),
    'every authored picture has rendered, so the boxes read below are its final ones');

  const whole = await evaluateExpression(client, 'window.__h.readRow()');
  assert.deepEqual([whole.valign, whole.halign], ['middle', 'right'],
    'the authored row carries the alignment it was authored with');
  assert.equal(whole.shots.length, 5, 'and it holds five pictures');
  const lines = new Set(whole.shots.map((box) => Math.round(box.top)));
  assert.equal(lines.size, 1,
    `its five pictures stand on one line, so each half is one line too (lines: ${lines.size})`);
  const wholeRoomRight = whole.edges.right - whole.shots[4].right;
  const wholeRoomLeft = whole.shots[0].left - whole.edges.left;
  assert.ok(wholeRoomRight <= 1,
    `the whole row is flushed to the right end of the measure (${round(wholeRoomRight)}px of room)`);
  assert.ok(wholeRoomLeft > 60,
    `and leaves ${round(wholeRoomLeft)}px of room on its left, so that flush edge is a claim about `
    + 'alignment rather than the only place the pictures could fit');
  const gap = whole.shots[1].left - whole.shots[0].right;

  // ---- The toolbox a pointer reaches on a picture, and the column its + comment tool stands in.

  const image = await evaluateExpression(client, 'window.__h.imagePoint(2)');
  assert.ok(image.hitIsImage,
    'the point pressed is on the third picture\u2019s image — the part of a picture whose toolbox the '
    + 'picture owns (.scratch/image-add-tools/02)');
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: image.x, y: image.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: image.x, y: image.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: image.x, y: image.y, button: 'right', clickCount: 1,
  });
  await wait(400);

  const panel = await evaluateExpression(client, 'window.__h.readPanel()');
  assert.ok(panel.opened, 'the right-button gesture leaves the toolbox painted open');
  assert.equal(panel.headerText, 'Screenshot', 'and it names the picture the pointer was on');
  assert.equal(panel.marker, true, 'drawn in the two-column shape a picture panel takes');

  const toolOf = (action) => panel.tools.find((tool) => tool.action === action);
  const commentTool = toolOf('add-comment');
  assert.ok(commentTool, 'the picture\u2019s toolbox offers a + comment tool');
  assert.equal(commentTool.label, '+ comment', 'drawn under the label the shared toolbox gives it');
  const settings = panel.tools.filter((tool) => tool.action.startsWith('size-')
    || tool.action === 'standalone');
  assert.ok(settings.length, 'the settings column is drawn beside it');
  const settingsLeft = Math.min(...settings.map((tool) => tool.box.left));
  const leftColumnTools = ['add-screenshot', 'open-image', 'rename-file', 'paste-after', 'delete']
    .map(toolOf);
  for (const tool of leftColumnTools) {
    assert.ok(same(commentTool.box.left, tool.box.left, 0.5),
      `+ comment stands at the same left edge as ${tool.action} — one column, not a column of its own`);
  }
  assert.ok(commentTool.box.right < settingsLeft,
    `and its box ends ${round(settingsLeft - commentTool.box.right)}px before the settings column begins: `
    + 'the entry sits in the left column of the two-column layout, alongside the other tools of that column');
  assert.ok(panel.headerBox.left <= commentTool.box.left + 0.5
    && panel.headerBox.right >= settingsLeft - 0.5,
    'under the one header that spans both columns');

  // ---- A real press on that drawn tool.

  const press = await evaluateExpression(client, 'window.__h.toolPoint("add-comment")');
  assert.ok(press.found && !press.disabled, 'the + comment tool is offered and sayable');
  assert.ok(press.onScreen, 'the tool is painted inside the viewport, where a pointer can reach it');
  assert.ok(press.hitIsTheTool,
    'the point pressed is the tool itself, unobstructed at the centre of its box');
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: press.x, y: press.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: press.x, y: press.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: press.x, y: press.y, button: 'left', clickCount: 1,
  });
  await wait(300);

  // ---- What the press left in the body, and where it painted it.

  const after = await evaluateExpression(client, 'window.__h.readBody()');
  assert.deepEqual(after.order, ['ev-shot-row', 'ev-comment', 'ev-shot-row'],
    'the section body is three blocks: the front half, the comment, the tail half');
  assert.ok(after.head && after.tail, 'and both halves are rows of the body');
  assert.deepEqual(after.head.ids, [1, 2, 3],
    'the front half holds the first three pictures — the pressed one and every picture ahead of it');
  assert.deepEqual(after.tail.ids, [4, 5],
    'and the tail half the two that were behind it, in the same order');
  for (const [name, half] of [['front half', after.head], ['tail half', after.tail]]) {
    assert.deepEqual([half.valign, half.halign], ['middle', 'right'],
      `the ${name} carries the row\u2019s alignment on both axes`);
    assert.equal(new Set(half.shots.map((box) => Math.round(box.top))).size, 1,
      `the ${name}\u2019s pictures stand on one line`);
    const room = after.edges.right - half.shots[half.shots.length - 1].right;
    assert.ok(room <= 1,
      `and the ${name} is flushed to the same right end of the measure (${round(room)}px of room): the `
      + 'tail half is aligned like the row the split came from');
  }
  assert.ok(after.head.shots[0].left > whole.shots[0].left + 60,
    `the front half starts ${round(after.head.shots[0].left - whole.shots[0].left)}px further right than `
    + 'the whole row did — it kept the row\u2019s right edge, not its left one');
  const slidBy = after.head.shots[0].left - whole.shots[0].left;
  const expectedSlide = after.tail.shots.length * PIC.w
    + (after.tail.shots.length - 1) * gap + gap;
  assert.ok(same(slidBy, expectedSlide, 1),
    `and it slid right by exactly the room the tail half took out of the row plus the gap that went with `
    + `it: ${round(slidBy)}px measured, ${round(expectedSlide)}px expected`);
  after.tail.ids.forEach((id, index) => {
    const before = whole.shots[whole.ids.indexOf(id)];
    const now = after.tail.shots[index];
    assert.ok(same(now.left, before.left) && same(now.right, before.right),
      `the tail half\u2019s picture ${id} stands at the very x it held inside the whole row `
      + `(${round(before.left)} -> ${round(now.left)}): inheriting the alignment moved it nothing `
      + 'sideways, only down below the comment');
  });
  assert.equal(after.tail.rowStrips, 1, 'the half the split made carries the row strip a row has');
  assert.equal(after.tail.dragHandles, 1, 'and its own drag handle, so it drags like any other row');
  assert.equal(after.head.rowStrips, 1, 'while the front half still has exactly one');

  assert.ok(after.comment, 'the comment is a block of the body between them');
  assert.ok(same(after.comment.left, after.edges.left) && same(after.comment.right, after.edges.right),
    `spanning the body from ${round(after.comment.left)} to ${round(after.comment.right)} — its whole `
    + 'content width, not a column beside a row');
  assert.ok(after.comment.top >= after.head.shots[0].top,
    'below the front half of the row');
  assert.ok(after.tail.shots[0].top > after.comment.bottom,
    'and the tail half begins below the comment');

  assert.ok(after.focus && after.focus.isField,
    'the new comment\u2019s text field holds focus, as every other add branch leaves it');
  assert.ok(after.focus.collapsed && after.focus.inField && after.focus.caretAtEnd,
    'with a collapsed caret at the end of its text');
  await client.send('Input.insertText', { text: 'typed' });
  const typed = await evaluateExpression(client, 'window.__h.readBody()');
  assert.equal(typed.commentText, 'typed',
    'and a keystroke lands in that comment: the focus is the field\u2019s, not a look-alike slot');

  // ---- The tail half answers as a row of its own: its toolbox names a screenshot row, and reads back the
  // ---- alignment the split gave it.

  const tailRow = await evaluateExpression(client, 'window.__h.rowPoint(1)');
  assert.ok(tailRow.found,
    'a pointer point exists on the tail half that lies on the row and on no picture in it');
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tailRow.x, y: tailRow.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: tailRow.x, y: tailRow.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: tailRow.x, y: tailRow.y, button: 'right', clickCount: 1,
  });
  await wait(400);
  const rowPanel = await evaluateExpression(client, 'window.__h.readPanel()');
  assert.ok(rowPanel.opened, 'the gesture on the half\u2019s own area opens a toolbox');
  assert.equal(rowPanel.headerText, 'Screenshot row',
    'and it names a screenshot row — the tail half is a row in its own right, not a fragment of the '
    + 'front half\u2019s');
  assert.equal(rowPanel.marker, false,
    'drawn in one column, as a row\u2019s toolbox is (a picture panel is the two-column one)');
  const activeOf = (action) => rowPanel.tools.some((tool) => tool.action === action && tool.active);
  assert.ok(activeOf('row-valign-middle') && activeOf('row-halign-right'),
    'with its alignment tools reading back the state the split carried over: middle · right');
  assert.ok(!activeOf('row-halign-left') && !activeOf('row-valign-top'),
    'and not the defaults it could have fallen back to');

  console.log('ok — a pointer on a picture\u2019s image opens a two-column toolbox whose + comment tool '
    + 'stands in the left column; pressing it splits the row into two right-flushed halves with the '
    + 'source\u2019s alignment, a comment block between them, focus in the new comment, and a tail half '
    + 'that answers as a screenshot row reading back middle · right');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
