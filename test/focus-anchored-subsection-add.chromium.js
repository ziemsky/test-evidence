import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/08 (spec A2, the `+ subsection` column of the rule
// table): a real click on a row deep inside the document, then a real click on the
// `+ subsection` button at the foot of it, and the new section lands immediately after
// that row — and the browser scrolls it into view, so the author sees where it went.
//
// This is the half of the rule the portable suite cannot produce. A jsdom click never
// moves focus, so it can only pretend the author was in that row; and jsdom has no
// layout at all, so it cannot see whether what the app created is on screen. Here the
// pointer really moves: the anchored row is scrolled out of sight, the toolbox button
// really takes focus when it is pressed (measured, not assumed), the child section is
// inserted between two rows of a nested subsection, and its empty title is then measured
// inside the viewport — which only a real scroll-into-view can produce.
//
// .scratch/sticky-add-toolbox/03 changed how step 2 reaches the toolbox: the add toolbox is
// now a band pinned to the bottom edge of the page, so the foot of the document is scrolled
// to by the document itself and the button's point is read where it stands, instead of the
// point doubling as a way of dragging the foot into view. See the step-2 comment.
//
// Run with `npm run test:chromium:subsection-add`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// The fixture places these checks at three different depths.
const NESTED = 'Test data / Checkout request';   // comment, code, three properties — mid-document
const DEEP_NUMBER = '2.5.1';                     // the section the deep insert creates
const TOP_SECTION = 'Expected result';           // comment, code — second from the end
const ENDING_SECTION = 'Evidence';               // the section that ends the document

// Page-side reader. Each function runs as its own expression (browser.js
// serialises the function text), so it closes over nothing from this module.
function installHelpersInPage() {
  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  const pathOf = (section) => {
    const parts = [];
    for (let el = section; el && el.matches('.ev-section'); el = el.parentElement.closest('.ev-section')) {
      parts.unshift(titleOf(el));
    }
    return parts.join(' / ');
  };

  /** The section a 'Parent / Child' path names, walked one own-title at a time.
   * Top-level sections are direct children of #evidence; every deeper one sits in its
   * parent's own body. */
  const sectionFor = (path) => path.split(' / ').reduce((scope, title) => {
    const siblings = scope.id === 'evidence'
      ? scope.querySelectorAll(':scope > .ev-section')
      : scope.querySelectorAll(':scope > .ev-body > .ev-section');
    const nested = [...siblings]
      .find((section) => titleOf(section) === title);
    if (!nested) throw new Error(`no section titled "${title}" under ${path}`);
    return nested;
  }, document.getElementById('evidence'));

  const pointOf = (el, capWidth) => {
    el.scrollIntoView({ block: 'center' });
    const box = el.getBoundingClientRect();
    return {
      x: Math.round(box.left + (capWidth ? Math.min(box.width / 2, 120) : box.width / 2)),
      y: Math.round(box.top + box.height / 2),
    };
  };

  window.__ss = {
    /** Viewport point at the centre of a selector match, brought into view first. */
    point(selector, index = 0) {
      const el = [...document.querySelectorAll(selector)][index];
      return el ? pointOf(el, false) : null;
    },

    /** The point of a named section's own title text, in real viewport terms. */
    titlePoint(title) {
      const matches = [...document.querySelectorAll('#evidence .ev-section')]
        .filter((section) => titleOf(section) === title);
      if (matches.length !== 1) throw new Error(`${matches.length} sections titled ${title}`);
      return pointOf(matches[0].querySelector(':scope > .ev-title > .ev-title-text'), true);
    },

    /** The point of the title of the section carrying a given section number. */
    numberPoint(num) {
      const numEl = [...document.querySelectorAll('#evidence .ev-num')]
        .find((n) => n.textContent === num);
      return numEl ? pointOf(numEl.closest('.ev-title').querySelector('.ev-title-text'), true) : null;
    },

    /** The point of the editable field of one row, inside a section path's own body. */
    rowFieldPoint(path, rowClass, index = 0) {
      const row = [...sectionFor(path).querySelectorAll(`:scope > .ev-body > .${rowClass}`)][index];
      if (!row) throw new Error(`no ${rowClass} in ${path}`);
      const field = row.querySelector(':scope > .ev-text');
      return { ...pointOf(field, true), field: field.className };
    },

    /** Where that row really sits in the viewport right now — no scrolling. */
    rowView(path, rowClass, index = 0) {
      const row = [...sectionFor(path).querySelectorAll(`:scope > .ev-body > .${rowClass}`)][index];
      const box = row.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, viewport: window.innerHeight };
    },

    /**
     * Scroll the document to its foot the way the author would, and report where the page
     * ended up. .scratch/sticky-add-toolbox/03 took this over from the toolbox button's
     * own point: with the band pinned to the bottom of the page the button is on screen
     * from anywhere, so reading it no longer drags the foot of the document into view.
     */
    toFoot() {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return {
        scrollY: window.scrollY,
        max: document.documentElement.scrollHeight - window.innerHeight,
      };
    },

    /**
     * The viewport point at the centre of one toolbox button, read without scrolling and
     * without moving the page — the band keeps the tools in view wherever the reader is.
     */
    toolPoint(action) {
      const button = document.querySelector(
        `#evidence > .ev-end-add-toolbox > button[data-action="${action}"]`,
      );
      if (!button) throw new Error(`no toolbox button for ${action}`);
      const box = button.getBoundingClientRect();
      return {
        x: Math.round(box.left + box.width / 2),
        y: Math.round(box.top + box.height / 2),
        top: box.top,
        bottom: box.bottom,
        viewport: window.innerHeight,
        scrollY: window.scrollY,
      };
    },

    /** Every section body's children as class names, keyed by section path. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        const body = section.querySelector(':scope > .ev-body');
        out[path] = [...body.children].map((child) => child.className);
        [...body.querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /** Every section number, in document order. */
    numbers() {
      return [...document.querySelectorAll('#evidence .ev-num')].map((n) => n.textContent);
    },

    /**
     * Where the keyboard focus really is. For a section title that is the section it
     * belongs to, the section that owns it, its number, where its heading sits in the
     * viewport, and whether the caret sits at the end of the title.
     */
    active() {
      const el = document.activeElement;
      const out = { tag: el.tagName, classes: el.className || '', action: el.dataset ? el.dataset.action : null };
      if (el.matches && el.matches('.ev-doc-title-text')) out.docTitle = true;
      const title = el.closest ? el.closest('#evidence .ev-title') : null;
      if (title) {
        const section = title.closest('.ev-section');
        out.number = section.querySelector(':scope > .ev-title > .ev-num').textContent;
        out.owner = pathOf(section.parentElement.closest('.ev-section') || section);
        const box = title.getBoundingClientRect();
        out.top = box.top;
        out.bottom = box.bottom;
        out.viewport = window.innerHeight;
        const selection = window.getSelection();
        const node = selection && selection.anchorNode;
        const offset = selection ? selection.anchorOffset : -1;
        const length = node ? (node.nodeType === 3 ? node.textContent.length : node.childNodes.length) : -1;
        let last = el;
        while (last.lastChild) last = last.lastChild;
        out.caretAtEnd = Boolean(selection && selection.isCollapsed
          && node && node === last && offset >= length);
      }
      const row = el.closest
        ? el.closest('#evidence .ev-comment, #evidence .ev-code, #evidence .ev-property')
        : null;
      if (row) {
        out.rowClass = row.className;
        out.rowIndex = [...row.parentElement.children].indexOf(row);
        out.bodyPath = pathOf(row.closest('.ev-section'));
      }
      return out;
    },
  };
}

/** Press and release at a viewport point, reading focus in between the two halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => window.__ss.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(150);
  return during;
}

/** One real left click at a viewport point. */
async function clickAt(point) {
  await pressAt(point);
}

/**
 * The body at `path` gained exactly one `rowClass` at `at`, and every body that existed
 * before is exactly what it was. A `+ subsection` add is itself a section, so its empty
 * body is the one new key a snapshot can gain - and the only one.
 */
function assertAdded(before, after, path, at, rowClass, where) {
  Object.keys(before).forEach((key) => {
    if (key !== path) {
      assert.deepEqual(after[key], before[key], `${where}: "${key}" is untouched`);
      return;
    }
    const expected = [...before[key].slice(0, at), rowClass, ...before[key].slice(at)];
    assert.deepEqual(after[key], expected, `${where}: "${key}" gained a ${rowClass} at position ${at}`);
  });
  const added = Object.keys(after).filter((key) => !(key in before));
  if (rowClass !== 'ev-section') {
    assert.deepEqual(added, [], `${where}: no section appeared anywhere`);
    return;
  }
  assert.equal(added.length, 1, `${where}: exactly one new body, the added section`);
  assert.ok(added[0].startsWith(`${path} / `),
    `${where}: the new section is inside "${path}", not somewhere else (${added[0]})`);
  assert.deepEqual(after[added[0]], [], `${where}: the new section's body starts empty`);
}

const snapshot = () => evaluate(client, () => window.__ss.snapshot());
const active = () => evaluate(client, () => window.__ss.active());
const numbers = () => evaluate(client, () => window.__ss.numbers());
const rowView = (path, rowClass, index) =>
  evaluateExpression(client,
    `window.__ss.rowView(${JSON.stringify(path)}, ${JSON.stringify(rowClass)}, ${index})`);
const titlePoint = (title) =>
  evaluateExpression(client, `window.__ss.titlePoint(${JSON.stringify(title)})`);
const numberPoint = (num) =>
  evaluateExpression(client, `window.__ss.numberPoint(${JSON.stringify(num)})`);
const rowFieldPoint = (path, rowClass, index) =>
  evaluateExpression(client,
    `window.__ss.rowFieldPoint(${JSON.stringify(path)}, ${JSON.stringify(rowClass)}, ${index})`);
const toolPoint = (action) =>
  evaluateExpression(client, `window.__ss.toolPoint(${JSON.stringify(action)})`);

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const start = await snapshot();
  assert.deepEqual(start[NESTED],
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property'],
    'the nested subsection these adds land in holds five rows, so a mid-list slot is provable');

  // 1 — a real click into the code row in the middle of that nested subsection's rows.
  const onRow = await pressAt(await rowFieldPoint(NESTED, 'ev-code', 0));
  assert.equal(onRow.classes, 'ev-text ev-code-text', 'the click landed in the code field');
  assert.equal(onRow.bodyPath, NESTED, '…in the nested subsection, mid-document');
  assert.equal(onRow.rowIndex, 1, '…which is the second of that body\'s five rows');

  // 2 — the author is at the foot of the document, and the row they just left is measured
  // out of sight. Everything below then depends on the app scrolling what it creates back
  // into view.
  //
  // The foot is reached by scrolling the document itself now: ticket 03 of
  // .scratch/sticky-add-toolbox pins the band to the bottom edge of the page, so the
  // toolbox button is already on screen here and reading its point is not a way of moving
  // the page. The row is measured after that scroll and before the press, since the add
  // itself scrolls the new section (right next to the anchored row) back into view.
  const foot = await evaluate(client, () => window.__ss.toFoot());
  assert.ok(Math.abs(foot.scrollY - foot.max) < 1,
    `the page really scrolled to the foot of the document (${foot.scrollY} of ${foot.max})`);
  const rowNow = await rowView(NESTED, 'ev-code', 0);
  assert.ok(rowNow.bottom < 0 || rowNow.top > rowNow.viewport,
    `the anchored row is out of view before the add `
    + `(${rowNow.top}–${rowNow.bottom} in a ${rowNow.viewport}px viewport)`);

  const buttonPoint = await toolPoint('add-section-sub');
  assert.ok(buttonPoint.top >= 0 && buttonPoint.bottom <= buttonPoint.viewport,
    `the pinned band keeps + subsection on screen at that scroll `
    + `(${buttonPoint.top}–${buttonPoint.bottom} in a ${buttonPoint.viewport}px viewport)`);
  assert.equal(buttonPoint.scrollY, foot.scrollY,
    '…and reading its point leaves the page exactly where it was');

  const onButton = await pressAt(buttonPoint);
  assert.equal(onButton.action, 'add-section-sub',
    'the + subsection click moves focus onto the toolbox button it is clicking');
  assert.notEqual(onButton.classes, 'ev-text ev-code-text',
    '…and the caret really has left the row that was anchored');

  const afterRow = await snapshot();
  assertAdded(start, afterRow, NESTED, 2, 'ev-section',
    'the subsection landed immediately after the row the author was in — between two rows of a nested body');
  const onNewTitle = await active();
  assert.equal(onNewTitle.classes, 'ev-text ev-title-text',
    'the new section title field holds focus, with the caret ready');
  assert.ok(onNewTitle.caretAtEnd, 'the caret sits at the end of that empty title');
  assert.equal(onNewTitle.number, DEEP_NUMBER, 'the deep insert is numbered where it landed');
  assert.equal(onNewTitle.owner, NESTED, '…inside the nested subsection, not at the document end');
  assert.ok(onNewTitle.top >= -1 && onNewTitle.bottom <= onNewTitle.viewport + 1,
    `the browser scrolled the new section into view to be typed in `
    + `(${onNewTitle.top}–${onNewTitle.bottom} in a ${onNewTitle.viewport}px viewport)`);

  // 3 — a real click on a section's own title: the same button now starts that section,
  // ahead of the rows it already holds.
  await clickAt(await titlePoint(TOP_SECTION));
  const onTitle = await active();
  assert.equal(onTitle.classes, 'ev-text ev-title-text', 'the click landed in the section title');
  assert.equal(onTitle.owner, TOP_SECTION, '…of the section being worked on');
  const beforeTitle = await snapshot();
  await clickAt(await toolPoint('add-section-sub'));
  const afterTitle = await snapshot();
  assertAdded(beforeTitle, afterTitle, TOP_SECTION, 0, 'ev-section',
    'the add anchored on a section title put the child section at the head of that body');
  assert.deepEqual(afterTitle[TOP_SECTION], ['ev-section', 'ev-comment', 'ev-code'],
    'the new child section heads the section, ahead of the rows it already had');
  assert.equal((await active()).owner, TOP_SECTION,
    'focus is in the new child section of the section whose title was clicked');

  // 4 — a subsection of a subsection: working downward from a deep heading keeps every
  // new section at the level the author is at.
  await clickAt(await numberPoint(DEEP_NUMBER));
  await clickAt(await toolPoint('add-section-sub'));
  const deepNumbers = await numbers();
  assert.ok(deepNumbers.includes(`${DEEP_NUMBER}.1`),
    `a subsection added under a focused subsection nests one level deeper: ${deepNumbers.join(' ')}`);

  // 5 — the document title names no place in the section tree: clicking it clears the
  // anchor, and the add takes today's fallback under the last top-level section.
  await clickAt(await evaluateExpression(client,
    'window.__ss.point("#evidence > .ev-doc-title > .ev-doc-title-text", 0)'));
  assert.ok((await active()).docTitle, 'the real click focused the document title');
  const beforeFallback = await snapshot();
  await clickAt(await toolPoint('add-section-sub'));
  const afterFallback = await snapshot();
  assertAdded(beforeFallback, afterFallback, ENDING_SECTION,
    beforeFallback[ENDING_SECTION].length, 'ev-section',
    'with nothing anchored the subsection still went to the last child of the last top-level section');
  assert.deepEqual(afterFallback[NESTED], afterRow[NESTED],
    'the deep body gained nothing from the fallback add');

  console.log('ok — a real click deep in the document puts + subsection after that row, in view, '
    + 'and a click on a heading starts that section');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
