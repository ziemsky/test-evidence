// Real layout only. A screenshot row is a flex box that wraps: two lines of custom-width
// pictures, the bottom line shorter than the first, and the row aligned `bottom · right`.
// Dropping a comment at the gap before the first picture of the second line splits the row
// in two. What the ticket claims is painted, not just attributed: the tail half carries the
// source row's alignment, so its pictures keep standing exactly where they stood inside the
// full row — same x, same bottom edge — and it gets its own row strip and drag handle from
// the same path the front half uses.
//
// Two rows are cut, and they pin the two halves of the rule:
//
//   • an aligned row splits into two aligned halves, each painting like the row did;
//   • a row that sets no alignment splits into two halves that set none either — the halves
//     inherit their source, they do not fall back to some other default.
//
// The geometry is read twice from the same picture elements: once while each row is whole,
// and once after the split from the half each marked element now stands in. Equal boxes in
// the two reads is the whole claim, so this file also fails if the split moves a picture
// sideways, changes its line height, or resizes it — not only if it drops an attribute.
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';


const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');

// PNG dimensions, not CSS ones, are what the layout measures — `custom` sizes come from the
// authored width/height attributes, so the two lines differ in height by captions only and
// the picture boxes themselves are identical in width.
const SHOT = { w: 420, h: 150 };
// 4 × 240 + 3 × 32 gaps needs 1056px, so four of these wrap into two lines inside the media
// measure at this page width. They are also all the same width, which is what makes "the
// tail half ends where the full row ended" a claim about alignment rather than arithmetic:
// any row that puts its first line at the right edge puts its second line there too.
const PIC_WIDTH = 240;
// A row of six 320px pictures would wrap too, but with 320px pictures the two lines of a
// right-aligned row would have only ~26px of unused room to share — the difference between
// `right` and `center` would be a 13px squint. At 240px there is ~180px of room, so `right`
// and `center` sit ~90px apart and `top` and `bottom` differ by a caption's height.
const PAGE_VIEWPORT = { width: 1280, height: 900 };

const CUT_ALIGNED = 'Cut between the aligned row';
const CUT_DEFAULT = 'Cut between the unaligned row';

// A real PNG of exact pixel dimensions, because that is what the layout measures: no
// dependency and no resampling between what is authored and what is painted.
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
      row[1 + x * 3] = 60;
      row[2 + x * 3] = 90 + Math.round((y / h) * 120);
      row[3 + x * 3] = 180;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    (() => {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;   // bit depth
      ihdr[9] = 2;   // truecolour
      return chunk('IHDR', ihdr);
    })(),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Both rows hold the same four pictures, so a row standing at the same x as the other row
// proves its own alignment, not a difference in where its pictures could fit.
function shot(asset, alt, caption) {
  return `<div class="ev-screenshot" data-size="custom"><img class="ev-img" src="assets/${asset}.png" `
    + `width="${PIC_WIDTH}" height="${SHOT.h}" alt="${alt}">`
    + `<span class="ev-caption">${caption}</span></div>`;
}

// Two-line captions against one-line ones: inside a `bottom` row the pictures of one line
// then share a bottom edge and differ at the top, which is the opposite of a `top` row. The
// captions are hard-broken with newlines (the caption is `white-space: pre-wrap`) so the
// height difference does not depend on where the text happens to wrap.
const LONG = 'A caption long enough to need two lines in this box';
const SHORT = 'A one-line caption';

function rowOfFour({ check, asset, valign, halign }) {
  const alignment = [
    valign ? ` data-valign="${valign}"` : '',
    halign ? ` data-halign="${halign}"` : '',
  ].join('');
  // One long and one short caption per line, so each half (which is one line of the
  // row) holds two boxes of different heights: a shared bottom edge and a shared top edge
  // are then different statements about that half.
  const captions = [LONG, SHORT, SHORT, LONG];
  const pics = [1, 2, 3, 4].map((i) => shot(`${asset}${i}`, `${asset}${i}`, captions[i - 1])).join('');
  return `<div class="ev-shot-row"${alignment} data-check="${check}">${pics}</div>`;
}

// The two cases of the rule, with what each half must paint to count as aligned that way.
const CASES = [
  {
    check: 'aligned',
    asset: 'aligned',
    tag: 'aligned row',
    cut: CUT_ALIGNED,
    valign: 'bottom',
    halign: 'right',
    // Lines are counted by bottom edge, not top: in a `bottom` row the pictures of one line
    // share a bottom edge and differ at the top by their captions.
    edge: 'bottom',
    // `bottom · right`: the two pictures of a half stand on one bottom edge and end at the
    // right end of the measure. A top-aligned or centered half does neither.
    square: ([first, second], room) => {
      const heightGap = Math.abs(first.height - second.height);
      assert.ok(heightGap >= 16, `its pictures differ in height by ${heightGap}px, so a shared `
        + 'bottom edge and a shared top edge are different statements');
      assert.ok(Math.abs(first.bottom - second.bottom) <= 1,
        `both pictures stand on one bottom edge (${first.bottom} / ${second.bottom})`);
      assert.ok(Math.abs((first.top - second.top) - (second.height - first.height)) <= 1,
        'their top edges sit apart by exactly that height difference');
      assert.ok(room.right <= 1,
        `its last picture ends within ${room.right}px of the measure's right edge`);
    },
  },
  {
    check: 'unaligned',
    asset: 'unaligned',
    tag: 'unaligned row',
    cut: CUT_DEFAULT,
    valign: null,
    halign: null,
    edge: 'top',
    // No alignment set at all: the pictures leave clearly unequal-free room on both sides —
    // neither flush to an edge — and stay centered like the row they came from.
    square: ([first, second], room) => {
      assert.ok(room.left >= 40 && room.right >= 40,
        `its pictures leave ${room.left}px and ${room.right}px of room, so they are neither `
        + 'flush left nor flush right');
      assert.ok(Math.abs(room.left - room.right) <= 1,
        'the room is equal on both sides — the half reads centered, like its source');
    },
  },
];

// The app is the document: the authored rows and comments are spliced into a copy of
// test-evidence.html itself, the way every Chromium check authors a page.
const fixtureDir = mkdtempSync(path.join(tmpdir(), 'split-alignment-'));
mkdirSync(path.join(fixtureDir, 'assets'), { recursive: true });
for (const { asset } of CASES) {
  for (let i = 1; i <= 4; i++) {
    writeFileSync(path.join(fixtureDir, 'assets', `${asset}${i}.png`), png(SHOT));
  }
}
const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'Where the two halves of a cut row stand</span></h1>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Split alignment</span></h2><div class="ev-body">'
  + CASES.map((spec) => rowOfFour(spec)).join('')
  + `<div class="ev-comment"><span class="ev-text ev-comment-text">${CUT_ALIGNED}</span></div>`
  + `<div class="ev-comment"><span class="ev-text ev-comment-text">${CUT_DEFAULT}</span></div>`
  + '</div></section>'
  + '</main>';
const appSource = readFileSync(path.join(ROOT, 'test-evidence.html'), 'utf8');
const mainStart = appSource.indexOf('<main id="evidence">');
const mainEnd = appSource.indexOf('</main>', mainStart);
if (mainStart === -1 || mainEnd === -1) throw new Error('no evidence document in test-evidence.html');
const docPath = path.join(fixtureDir, DOCUMENT_FILE);
writeFileSync(docPath, appSource.slice(0, mainStart) + AUTHORED_MAIN
  + appSource.slice(mainEnd + '</main>'.length));

const page = await openPage({ width: PAGE_VIEWPORT.width, height: PAGE_VIEWPORT.height });
const client = page.client;

// Installed in the page: stamp the four pictures of a row, then read where they paint. The
// marks are element identity, so the row can be split into two halves and each half read
// through whichever marked picture it now contains — the boxes being compared are the same
// elements the row held whole, which is the only way "the same place in the row" means
// anything.
function installReadersInPage() {
  const marks = new Map();
  let nextId = 1;
  // Document coordinates, not viewport ones: the page scrolls and the split
  // moves content around, and a picture's own place on the page must be
  // comparable across both.
  const boxOf = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left + window.scrollX,
      top: rect.top + window.scrollY,
      right: rect.right + window.scrollX,
      bottom: rect.bottom + window.scrollY,
      width: rect.width,
      height: rect.height,
    };
  };
  const rowOf = (pictureElement) => pictureElement.closest('.ev-shot-row');

  window.__h = {
    /** Stamp one row's pictures; return their ids and everything measurable about them. */
    readRow(check) {
      // Addressed by its authored marker, never by position: the first split
      // inserts a row, and a positional reader would then read the wrong one.
      const row = document.querySelector(`#evidence .ev-shot-row[data-check="${check}"]`);
      const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
      const ids = shots.map((shot) => {
        marks.set(nextId, shot);
        return nextId++;
      });
      return {
        ids,
        valign: row.getAttribute('data-valign'),
        halign: row.getAttribute('data-halign'),
        shots: shots.map(boxOf),
        images: shots.map((shot) => boxOf(shot.querySelector(':scope > .ev-img'))),
      };
    },

    /** The half a marked picture now stands in: its attributes, its chrome, its painted boxes. */
    readHalf(id) {
      const row = rowOf(marks.get(id));
      const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
      const style = getComputedStyle(row);
      const rowBox = row.getBoundingClientRect();
      return {
        valign: row.getAttribute('data-valign'),
        halign: row.getAttribute('data-halign'),
        ids: shots.map((shot) => [...marks].find(([, element]) => element === shot)?.[0] ?? null),
        shots: shots.map(boxOf),
        rowStrips: row.querySelectorAll(':scope > .ev-row-controls').length,
        dragHandles: row.querySelectorAll(':scope > .ev-drag-handle').length,
        contentLeft: rowBox.left + window.scrollX + Number.parseFloat(style.paddingLeft),
        contentRight: rowBox.right + window.scrollX - Number.parseFloat(style.paddingRight),
      };
    },

    /** The app's own move seam: drop the named comment at the in-row gap before a marked picture. */
    dropIntoRow(commentText, beforeId) {
      const before = marks.get(beforeId);
      const unit = [...document.querySelectorAll('#evidence .ev-comment')]
        .find((element) => {
          const field = element.querySelector(':scope > .ev-comment-text');
          return field && field.textContent === commentText;
        });
      if (!unit || !before) return { found: false };
      const row = rowOf(before);
      const body = row.parentElement;
      return {
        found: true,
        moved: window.__evidence.moveElement(unit, row, before),
        bodyOrder: [...body.children].map((child) => child.className.split(' ')[0]),
      };
    },

    imagesReady: () => [...document.querySelectorAll('#evidence .ev-img')]
      .every((image) => image.complete && image.naturalWidth > 0),
  };
  return true;
}

/** Two boxes standing at the same x — the horizontal claim this ticket is about. */
function assertSameX(before, after, label) {
  assert.ok(Math.abs(before.left - after.left) <= 1,
    `${label}: left edge ${before.left} → ${after.left}`);
  assert.ok(Math.abs(before.right - after.right) <= 1,
    `${label}: right edge ${before.right} → ${after.right}`);
}

function assertSameBox(before, after, label) {
  assertSameX(before, after, label);
  assert.ok(Math.abs(before.top - after.top) <= 1,
    `${label}: top edge ${before.top} → ${after.top}`);
  assert.ok(Math.abs(before.height - after.height) <= 1,
    `${label}: height ${before.height} → ${after.height}`);
}

try {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await page.evaluate(installReadersInPage);

  assert.ok(await evaluateExpression(client, 'window.__h.imagesReady()'),
    'every authored picture has rendered, so its boxes are its final ones');

  for (const spec of CASES) {
    // Stamped and measured while both authored rows are still the only two rows in the
    // document, so a row can be addressed by position. The pictures themselves stay the same
    // nodes, so every later read is by mark, not by position.
    const whole = await evaluateExpression(client, `window.__h.readRow(${JSON.stringify(spec.check)})`);
    assert.deepEqual([whole.valign, whole.halign], [spec.valign, spec.halign],
      `the authored ${spec.tag} carries exactly the alignment it was authored with`);
    // The premise for "the tail half carries on": both lines stand where the two halves will
    // stand once the row is cut, so a half that aligns like the row paints like the row.
    const edges = new Set(whole.shots.map((box) => Math.round(box[spec.edge])));
    assert.equal(edges.size, 2, `its four pictures wrap into two lines, sharing a ${spec.edge} edge`);
    assertSameX(whole.shots[2], whole.shots[0], 'line two starts where line one starts');
    assertSameX(whole.shots[3], whole.shots[1], 'line two ends where line one ends');

    const cut = await evaluateExpression(
      client, `window.__h.dropIntoRow(${JSON.stringify(
        spec.cut,
      )}, ${whole.ids[2]})`,
    );
    assert.ok(cut.found && cut.moved, 'the comment dropped at the in-row gap between the two lines');
    assert.deepEqual(cut.bodyOrder.slice(0, 3), ['ev-shot-row', 'ev-comment', 'ev-shot-row'],
      'the body reads front half, comment, tail half');

    const head = await evaluateExpression(client, `window.__h.readHalf(${whole.ids[0]})`);
    const tail = await evaluateExpression(client, `window.__h.readHalf(${whole.ids[2]})`);
    assert.ok(head.ids && tail.ids && head.ids.every(Boolean) && tail.ids.every(Boolean),
      'both halves hold marked pictures — the same nodes the row held before the cut');
    assert.deepEqual([head.valign, head.halign], [spec.valign, spec.halign],
      'the front half keeps the alignment');
    assert.deepEqual([tail.valign, tail.halign], [spec.valign, spec.halign],
      `the tail half carries the ${spec.tag}'s alignment too (.scratch/image-add-tools/03)`);
    assert.equal(head.shots.length, 2, 'the front half holds the pictures before the gap');
    assert.equal(tail.shots.length, 2, 'the tail half holds the two that were on the second line');
    assert.equal(head.rowStrips, 1, 'the front half has one row strip — chrome through the normal path');
    assert.equal(tail.rowStrips, 1, 'and so does the half the split made');
    assert.equal(tail.dragHandles, 1, 'the tail half is draggable like any other row');
    assertSameBox(head.shots[0], whole.shots[0], 'the front half paints its first picture unmoved');
    assertSameBox(head.shots[1], whole.shots[1], 'and its second picture unmoved');
    assertSameX(tail.shots[0], whole.shots[2], 'the tail half starts its first picture on the same x');
    assertSameX(tail.shots[1], whole.shots[3], 'and its second picture on the same x');
    assert.ok(tail.shots[0].top > head.shots[0].top, 'the tail half is below the front half');

    for (const [label, half] of [['front half', head], ['tail half', tail]]) {
      spec.square(half.shots, {
        left: half.shots[0].left - half.contentLeft,
        right: half.contentRight - half.shots[1].right,
      });
    }
    // Only the two lines of one row were ever in question: the tail half paints on the same x
    // as the front half, which is the split being invisible in both directions.
    assertSameX(tail.shots[0], head.shots[0], 'the halves start their first pictures on the same x');
    assertSameX(tail.shots[1], head.shots[1], 'and their second pictures on the same x');
  }

  console.log('ok — a row cut in two paints both halves alike: the front half unmoved, the tail half '
    + 'on the same x with the same ' + CASES.map((spec) => spec.edge).join('/') + ' edge, and a row '
    + 'that set no alignment splits into two halves that set none and stay centered');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
