import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/09 (spec A2, the `+ section` column of the rule table):
// `+ section` from the bottom toolbox lands after the top-level section the author is
// working inside, and the new section is top level itself. This is the half of the rule the
// portable suite cannot produce. A jsdom click never moves focus, so it can only pretend the
// author was in that row; and jsdom has no layout at all, so it cannot see whether what the
// app created is on screen. Here the pointer really moves: the anchor is a row deep inside a
// nested subsection of a middle top-level section, the toolbox button at the foot of the
// document really takes focus when it is pressed (measured, not assumed), the new section is
// inserted at the top level in the middle of the document, and its empty title is then
// measured inside the viewport — which only a real scroll-into-view can produce.
//
// Run with `npm run test:chromium:add-section`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// The fixture's top-level sections, in document order: Test objective, Test data,
// Preconditions, Test steps, Expected result, Evidence.
const DEEP = 'Test data / Checkout request';   // nested, mid-document: comment, code, three properties
const NESTED_PARENT = 'Test data';             // the top-level section that holds it — 2.1 to 2.7
const TOP_SECTION = 'Expected result';         // a top-level section, second from the end
const ENDING_SECTION = 'Evidence';             // the section that ends the document
const SECTION_BUTTON = '#evidence > .ev-end-add-toolbox > button[data-action=\'add-section-top\']';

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
    const nested = [...siblings].find((section) => titleOf(section) === title);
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

  window.__as9 = {
    /** Viewport point at the centre of a selector match, brought into view first. */
    point(selector, index = 0) {
      const el = [...document.querySelectorAll(selector)][index];
      return el ? pointOf(el, false) : null;
    },

    /** The point of the title of the section carrying a given section number. */
    numberPoint(num) {
      const numEl = [...document.querySelectorAll('#evidence .ev-num')]
        .find((n) => n.textContent === num);
      return numEl ? pointOf(numEl.closest('.ev-title').querySelector('.ev-title-text'), true) : null;
    },

    /** The point of one row's editable field, inside a section path's own body. */
    rowFieldPoint(path, rowClass, index = 0) {
      const row = [...sectionFor(path).querySelectorAll(`:scope > .ev-body > .${rowClass}`)][index];
      if (!row) throw new Error(`no ${rowClass} in ${path}`);
      const field = row.querySelector(':scope > .ev-text');
      return { ...pointOf(field, true), field: field.className };
    },

    /**
     * The evidence root's children, named for the part each plays in placement: the title
     * row, every top-level section by its own title, and the add toolbox. The shared
     * palette is chrome and never takes part in placement, so it is left out.
     */
    rootOrder() {
      return [...document.getElementById('evidence').children]
        .filter((el) => !el.matches('[data-section-palette]'))
        .map((el) => (el.matches('.ev-section') ? titleOf(el)
          : el.matches('.ev-doc-title') ? 'doc-title'
          : el.matches('[data-add-toolbox]') ? 'toolbox' : el.className));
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
     * belongs to, its number, where its heading sits in the viewport, and whether the
     * caret sits at the end of the title.
     */
    active() {
      const el = document.activeElement;
      const out = { tag: el.tagName, classes: el.className || '', action: el.dataset ? el.dataset.action : null };
      if (el.matches && el.matches('.ev-doc-title-text')) out.docTitle = true;
      const title = el.closest ? el.closest('#evidence .ev-title') : null;
      if (title) {
        const section = title.closest('.ev-section');
        out.number = section.querySelector(':scope > .ev-title > .ev-num').textContent;
        out.owner = pathOf(section);
        out.topLevel = section.parentElement.id === 'evidence';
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
  const during = await evaluate(client, () => window.__as9.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(150);
  return during;
}

const rootOrder = () => evaluate(client, () => window.__as9.rootOrder());
const snapshot = () => evaluate(client, () => window.__as9.snapshot());
const active = () => evaluate(client, () => window.__as9.active());
const numbers = () => evaluate(client, () => window.__as9.numbers());
const numberPoint = (num) =>
  evaluateExpression(client, `window.__as9.numberPoint(${JSON.stringify(num)})`);
const rowFieldPoint = (path, rowClass, index) =>
  evaluateExpression(client,
    `window.__as9.rowFieldPoint(${JSON.stringify(path)}, ${JSON.stringify(rowClass)}, ${index})`);
const sectionButton = () =>
  evaluateExpression(client, `window.__as9.point(${JSON.stringify(SECTION_BUTTON)})`);

/**
 * The bodies of the document are exactly what they were: `+ section` adds at the top
 * level, so it grows no body of the document at all.
 */
function assertBodiesUnchanged(before, after, where) {
  Object.keys(before).forEach((key) => {
    assert.deepEqual(after[key], before[key], `${where}: "${key}" is untouched`);
  });
}

/** The one new body a single top-level add leaves behind is top level and empty. */
function assertNewTopLevelBody(before, after, where) {
  const added = Object.keys(after).filter((key) => !(key in before));
  assert.deepEqual(added, [''], `${where}: the only new body is one empty-titled top-level section`);
  assert.deepEqual(after[''], [], `${where}: its body starts empty`);
}

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const startOrder = await rootOrder();
  assert.deepEqual(startOrder,
    ['doc-title', 'Test objective', 'Test data', 'Preconditions', 'Test steps', 'Expected result',
      'Evidence', 'toolbox'],
    'the fixture starts with six top-level sections and the toolbox after the last of them');
  const startBodies = await snapshot();
  assert.deepEqual(startBodies[DEEP],
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property'],
    'the nested subsection these checks anchor in holds five rows, well inside a top-level section');

  // 1 — a real click into the code row of that nested subsection. The author is deep
  // inside top-level section 2, and `+ section` has to answer for section 2 as a whole.
  const onRow = await pressAt(await rowFieldPoint(DEEP, 'ev-code', 0));
  assert.equal(onRow.classes, 'ev-text ev-code-text', 'the click landed in the code field');
  assert.equal(onRow.bodyPath, DEEP, '…in the nested subsection, mid-document');
  assert.equal(onRow.rowIndex, 1, '…which is the second of that body\'s five rows');

  // The author then reaches the toolbox at the foot of the document. The button's point is
  // taken first, because taking it is what scrolls the foot into the viewport — and the
  // anchored row has to be measured after that scroll and before the press, since the add
  // itself scrolls the new section back into view.
  const buttonPoint = await sectionButton();
  const beforeSection = await snapshot();
  const onButton = await pressAt(buttonPoint);
  assert.equal(onButton.action, 'add-section-top',
    'the + section click moves focus onto the toolbox button it is clicking');
  assert.notEqual(onButton.classes, 'ev-text ev-code-text',
    '…and the caret really has left the row that was anchored');

  const afterSection = await snapshot();
  assertBodiesUnchanged(beforeSection, afterSection,
    'the section landed at the top level: no body of the document grew');
  assertNewTopLevelBody(beforeSection, afterSection, 'the added section starts empty at the top level');

  const order = await rootOrder();
  assert.deepEqual(order,
    ['doc-title', 'Test objective', 'Test data', '', 'Preconditions', 'Test steps', 'Expected result',
      'Evidence', 'toolbox'],
    'the new top-level section sits immediately after the one holding the anchored row, and the toolbox is still last');
  const newTitle = await active();
  assert.equal(newTitle.classes, 'ev-text ev-title-text',
    'the new section title field holds focus, with the caret ready');
  assert.ok(newTitle.caretAtEnd, 'the caret sits at the end of that empty title');
  assert.equal(newTitle.number, '3', 'the new section is numbered in place at the top level');
  assert.ok(newTitle.topLevel, '…and it really is a child of the evidence root, not of section 2');
  assert.ok(newTitle.top >= -1 && newTitle.bottom <= newTitle.viewport + 1,
    `the browser scrolled the mid-document section into view to be typed in `
    + `(${newTitle.top}–${newTitle.bottom} in a ${newTitle.viewport}px viewport)`);
  // The fixture: Test objective (1), Test data (2, subsections 2.1-2.7), Preconditions (3),
  // Test steps (4, subsections 4.1-4.3), Expected result (5), Evidence (6). One top-level
  // section inserted after Test data moves every later one down by one.
  const inserted = await numbers();
  assert.deepEqual(inserted,
    ['1', '2', '2.1', '2.2', '2.3', '2.4', '2.5', '2.6', '2.7', '3', '4', '5', '5.1', '5.2', '5.3',
      '6', '7'],
    'everything after it renumbered, and the anchored subsection kept its number at its own depth');

  // 2 — a real click on a top-level section's own title: the same button now lands the new
  // section after that one, which is second from the end.
  await pressAt(await numberPoint('6'));
  const onTitle = await active();
  assert.equal(onTitle.classes, 'ev-text ev-title-text', 'the click landed in a section title');
  assert.equal(onTitle.owner, TOP_SECTION, '…of the top-level section being worked on');
  await pressAt(await sectionButton());
  assert.deepEqual(await rootOrder(),
    ['doc-title', 'Test objective', 'Test data', '', 'Preconditions', 'Test steps', 'Expected result',
      '', 'Evidence', 'toolbox'],
    'the new section went between that section and the one after it');

  // 3 — the document title names no place in the section tree: clicking it clears the
  // anchor, and the add takes today's fallback, immediately before the toolbox.
  await pressAt(await evaluateExpression(client,
    'window.__as9.point("#evidence > .ev-doc-title > .ev-doc-title-text", 0)'));
  assert.ok((await active()).docTitle, 'the real click focused the document title');
  await pressAt(await sectionButton());
  const lastOrder = await rootOrder();
  assert.equal(lastOrder.at(-1), 'toolbox', 'the toolbox is still the root\'s last child');
  assert.equal(lastOrder.at(-2), '', 'the new section went immediately before it');
  assert.equal(lastOrder.at(-3), ENDING_SECTION,
    '…which is after the last top-level section, exactly as today');
  const finalBodies = await snapshot();
  assertBodiesUnchanged(startBodies, finalBodies, 'three top-level adds grew no body of their own');
  assert.equal(lastOrder.filter((title) => title === '').length, 3,
    'the three adds made three top-level sections, and only those');

  console.log('ok — a real click deep inside a top-level section puts + section: top after that section, '
    + 'at the top level and in view, with the toolbox left where it was');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
