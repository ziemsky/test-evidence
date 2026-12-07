import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/section-add-family/08, the half of the ticket that only a browser can answer.
//
// The portable checks for this ticket read placement out of the document and read the two measuring
// passes through the app's measuring seams (`window.__evidence.measureSectionNumberWidth`,
// `measureKeyWidth`) — which proves the passes ran, and proves the numbers the document shows, but
// measures nothing: in jsdom every box is zero wide. What only a browser has is a column that has to
// hold what it is given. A section added four levels down is numbered five levels deep — "1.1.1.1.1" —
// a number wider than anything the authored document holds, and §21 gives every section title the same
// number column: the column has to grow, and the titles have to stay where they were.
//
// So this check presses one section tool with a real pointer, four levels into the document, and reads
// the geometry back:
//
//   1. the section lands where the answer says — inside the pressed row's own section, immediately after
//      that row, ahead of the property rows it sits beside — and carries the five-level number;
//   2. the number column is stamped wide enough for that number, and it got wider than it was before the
//      press: every section's number sits inside its slot and every title text begins on one vertical
//      line, the deep number included, with the number's box ending left of the text's box;
//   3. the two property rows of the body the press cut in half still share one key column afterwards:
//      one stamped width on both, the shorter key padded past its own text to it, and the keys and
//      values of both rows on the same two vertical lines;
//   4. a second press, `+ section: top` off a property row in the same deep body, climbs to the top
//      level with a real gesture: a new top-level section appears after the first one, and the four
//      levels below it are untouched.
//
// Run with `npm run test:chromium:depth-columns`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

// Content markup only, in the shape the portable suites author: 1 → 1.1 → 1.1.1 → 1.1.1.1, the deepest
// body holding the comment this check presses, two property rows whose keys differ in length (so their
// shared column has to be measured, not guessed), and a trailing comment. A second top-level section
// 2 → 2.1 sits at the document's end, away from every press here, so an answer that fell back to the
// ending section is visible as a change where nothing should change.
const section = (title, inner) => '<section class="ev-section"><h2 class="ev-title">'
  + `<span class="ev-text ev-title-text">${title}</span></h2><div class="ev-body">${inner}</div></section>`;
const comment = (text) => '<div class="ev-comment"><span class="ev-text ev-comment-text">'
  + `${text}</span></div>`;
const property = (key, value) => '<div class="ev-property"><span class="ev-text ev-prop-key">'
  + `${key}</span><span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

const DEEPEST_BODY = comment('the comment four levels down')
  + property('Key', 'ORD-204')
  + property('A longer key', 'second')
  + comment('a row the press must not pass');

const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'A deep document, measured after a section add</span></h1>'
  + section('Alpha', section('Beta 1', section('Beta 1 1', section('Beta 1 1 1', DEEPEST_BODY))))
  + section('Gamma', comment('a section the presses must not touch')
    + section('Gamma 1', comment('the document\'s ending section')))
  + '</main>';

const fixtureDir = mkdtempSync(join(tmpdir(), 'test-evidence-depth-columns-'));
// The app shell, read straight from the working tree, with its empty evidence document swapped for the
// authored one under the one name every generated-fixture consumer uses (DOCUMENT_FILE).
const appSource = readFileSync(join(projectRoot, 'test-evidence.html'), 'utf8');
const mainStart = appSource.indexOf('<main id="evidence">');
const mainEnd = appSource.indexOf('</main>', mainStart);
if (mainStart === -1 || mainEnd === -1) throw new Error('no evidence document in test-evidence.html');
const docPath = join(fixtureDir, DOCUMENT_FILE);
writeFileSync(docPath, appSource.slice(0, mainStart) + AUTHORED_MAIN
  + appSource.slice(mainEnd + '</main>'.length));

const page = await openPage({ width: 1280, height: 700 });
const client = page.client;

// Page-side readers. Each runs as its own expression (browser.js serialises the function text), so it
// closes over nothing from this module.
function installReadersInPage() {
  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;
  const bodyOf = (section) => section.querySelector(':scope > .ev-body');
  const sectionByTitle = (title) => {
    const found = [...document.querySelectorAll('#evidence .ev-section')]
      .find((section) => titleOf(section) === title);
    if (!found) throw new Error(`no section titled ${title}`);
    return found;
  };

  // Identity without disturbing the layout: a WeakMap number per element seen before the press, so a
  // later read can tell the section the press made from the sections the document already had.
  const ids = new WeakMap();
  let nextId = 1;

  window.__h = {
    mark(title) {
      [...bodyOf(sectionByTitle(title)).children].forEach((child) => ids.set(child, nextId++));
      return nextId - 1;
    },

    /** One body as {cls, id, text} per own child — ordered, identified, text-named. */
    body(title) {
      return [...bodyOf(sectionByTitle(title)).children].map((child) => {
        const field = child.querySelector(':scope > .ev-text')
          || child.querySelector(':scope > .ev-title-text');
        return {
          cls: (child.className || child.tagName.toLowerCase()).split(' ')[0],
          id: ids.get(child) || 'new',
          text: field ? (field.textContent || '').trim().slice(0, 20) : '',
        };
      });
    },

    /** The document's own children that matter: its top-level sections, in order, identified. */
    roots() {
      return [...document.querySelectorAll('#evidence > .ev-section')]
        .map((section) => ({ id: ids.get(section) || 'new', title: titleOf(section) }));
    },

    /** Every section as {title, num}, in document order — the numbering on show. */
    numbers() {
      return [...document.querySelectorAll('#evidence .ev-section')].map((section) => ({
        title: titleOf(section),
        num: section.querySelector(':scope > .ev-title > .ev-num').textContent,
      }));
    },

    /** Every body in the document, as class-name lists keyed by section title. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        out[path] = [...bodyOf(section).children]
          .map((child) => (child.className || '').split(' ')[0]);
        [...bodyOf(section).querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /**
     * The number column as painted: what the app stamped, and what the numbers and titles really are.
     * A section's `.ev-num` box is padded to the column, so its own box says nothing about how wide the
     * number is — the text extent is measured with a Range over its contents instead, which is what has
     * to fit. Every section's number text and title text, so "the column is wide enough" is a statement
     * about geometry rather than about a CSS custom property the app could stamp from a stale reading.
     */
    numberColumn() {
      const root = document.getElementById('evidence');
      const stamped = ['--ev-gutter-width', '--ev-number-width', '--ev-number-gap', '--ev-content-start']
        .reduce((out, name) => {
          out[name] = root.style.getPropertyValue(name);
          return out;
        }, {});
      const textExtent = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      };
      const rows = [...document.querySelectorAll('#evidence .ev-section')].map((section) => {
        const number = section.querySelector(':scope > .ev-title > .ev-num');
        const text = section.querySelector(':scope > .ev-title > .ev-text:not(.ev-num)');
        const numberBox = textExtent(number);
        const textBox = text.getBoundingClientRect();
        return {
          num: number.textContent,
          numberRight: Math.round(numberBox.right * 10) / 10,
          numberWidth: Math.round(numberBox.width * 10) / 10,
          textLeft: Math.round(textBox.left * 10) / 10,
        };
      });
      return {
        stamped,
        rows,
        widest: rows.reduce((max, row) => Math.max(max, row.numberWidth), 0),
        titleStarts: [...new Set(rows.map((row) => row.textLeft))],
      };
    },

    /** The property rows of one body: their stamped key column, and where their values really begin.
     * Whole pixels: the columns line up to the same box edge, and a sub-pixel difference between two
     * text extents is a rounding of the same line, not a column out of step. */
    propertyColumn(title) {
      const textExtent = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      };
      return [...bodyOf(sectionByTitle(title)).querySelectorAll(':scope > .ev-property')]
        .map((row) => {
          const key = row.querySelector(':scope > .ev-prop-key');
          const value = row.querySelector(':scope > .ev-prop-value');
          return {
            key: (key.textContent || '').trim(),
            stampedKeyWidth: row.style.getPropertyValue('--key-w'),
            keyTextWidth: Math.round(textExtent(key).width * 10) / 10,
            keyBoxWidth: Math.round(key.getBoundingClientRect().width * 10) / 10,
            keyRight: Math.round(key.getBoundingClientRect().right),
            valueLeft: Math.round(value.getBoundingClientRect().left),
          };
        });
    },

    /**
     * The toolbox as drawn and settled: its owner's name and every tool row by action. It settles when
     * the app says so (`data-palette-phase`), and also when the radiate placeholders it opens with are
     * gone and the tool rows are in place — a second summoning, while the panel from the first press is
     * still on its way out, does not always report a phase again.
     */
    async settle() {
      const read = () => {
        const palette = document.querySelector('#evidence > .ev-section-palette');
        if (!palette) return { present: false, phase: '', header: '', actions: [], settling: false };
        const header = palette.querySelector(':scope > .ev-section-palette-header');
        const actions = [...palette.querySelectorAll('[data-action]')].map((b) => b.dataset.action);
        return {
          present: true,
          phase: palette.getAttribute('data-palette-phase') || '',
          header: header ? header.textContent : '',
          actions,
          settling: palette.querySelectorAll('.ev-palette-placeholder').length > 0,
        };
      };
      for (let attempt = 0; attempt < 80; attempt++) {
        const now = read();
        if (now.present && !now.settling && now.actions.length > 0
          && (now.phase === 'settled' || !now.phase)) return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return read();
    },

    /** The viewport point at the centre of one toolbox tool, and what is really under it. */
    toolPoint(action) {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      const button = palette && palette.querySelector(`[data-action="${action}"]`);
      if (!button) throw new Error(`no toolbox tool for ${action}`);
      const box = button.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        x, y,
        onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
        hitIsTheTool: !!(hit && button.contains(hit)),
      };
    },

    /** The point of a row's own text, by row type and index — the part a pointer is pressed on. */
    rowPoint(kind, index) {
      const field = document.querySelectorAll(`#evidence .${kind} > .ev-text`)[index];
      if (!field) throw new Error(`no ${kind} text at index ${index}`);
      field.scrollIntoView({ block: 'center' });
      const box = field.getBoundingClientRect();
      return {
        x: Math.round(box.left + Math.min(box.width / 2, 100)),
        y: Math.round(box.top + box.height / 2),
      };
    },

    /** Where the keyboard focus really is. */
    active() {
      const el = document.activeElement;
      const title = el.closest ? el.closest('#evidence .ev-section > .ev-title') : null;
      return {
        classes: el.className || '',
        num: title ? (title.querySelector(':scope > .ev-num') || {}).textContent || '' : '',
      };
    },
  };
}

/** Right-button press and release at a viewport point: a real context menu gesture. */
async function rightClickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await wait(120);
}

/** Left-button press and release at a viewport point. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(180);
}

const snapshot = () => evaluate(client, () => window.__h.snapshot());
const roots = () => evaluate(client, () => window.__h.roots());
const numbers = () => evaluate(client, () => window.__h.numbers());
const settle = () => evaluate(client, () => window.__h.settle());
const focus = () => evaluate(client, () => window.__h.active());
const numberColumn = () => evaluate(client, () => window.__h.numberColumn());
const propertyColumn = (title) => evaluateExpression(client, `window.__h.propertyColumn(${JSON.stringify(title)})`);
const readBody = (title) => evaluateExpression(client, `window.__h.body(${JSON.stringify(title)})`);
const mark = (title) => evaluateExpression(client, `window.__h.mark(${JSON.stringify(title)})`);
const toolPoint = (action) => evaluateExpression(client, `window.__h.toolPoint(${JSON.stringify(action)})`);
const rowPoint = (kind, index) => evaluateExpression(client,
  `window.__h.rowPoint(${JSON.stringify(kind)}, ${index})`);
const px = (value) => parseFloat(value) || 0;

try {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await page.evaluate(installReadersInPage);

  const start = await snapshot();
  assert.deepEqual(start['Alpha / Beta 1 / Beta 1 1 / Beta 1 1 1'],
    ['ev-comment', 'ev-property', 'ev-property', 'ev-comment'],
    'the body this check works in is four levels down, and holds the pressed row, two property rows whose '
    + 'keys differ in length, and a trailing row');

  const before = await numberColumn();
  assert.ok(before.widest > 0, `the authored document's widest number really is drawn `
    + `(${before.widest}px of text)`);
  assert.equal(before.rows.length, 6, 'six sections, the deepest of them numbered 1.1.1.1');
  assert.equal(before.rows.reduce((a, b) => (b.numberWidth > a.numberWidth ? b : a)).num, '1.1.1.1',
    'and the widest number the authored document holds is its deepest one');

  // 1 — a real right-button gesture on the comment four levels down, and a real press on
  // `+ section: sub`: the section the press makes goes inside that body, after the row.
  await mark('Beta 1 1 1');
  await rightClickAt(await rowPoint('ev-comment', 0));
  const open = await settle();
  assert.ok(open.present, 'a real right-button gesture four levels down opens a toolbox');
  assert.equal(open.phase, 'settled', `and it is read once it has settled (${open.phase})`);
  assert.equal(open.header, 'Comment',
    `and it is the row's toolbox, not the section's (header "${open.header}")`);
  const subTool = await toolPoint('add-section-sub');
  assert.ok(subTool.onScreen && subTool.hitIsTheTool,
    'its `+ section: sub` row is on screen and unobstructed, so the press lands on that tool');
  await pressAt(subTool);

  const joined = await readBody('Beta 1 1 1');
  assert.deepEqual(joined.map((row) => [row.cls, row.id]), [
    ['ev-comment', 1], ['ev-section', 'new'], ['ev-property', 2], ['ev-property', 3], ['ev-comment', 4],
  ], 'the new section went into the pressed row\'s own body, immediately after that row and ahead of both '
    + 'property rows — while every row that was there kept its place');
  const onNew = await focus();
  assert.equal(onNew.num, '1.1.1.1.1',
    `the author is left typing in a section numbered ${onNew.num} — five levels deep, a number wider `
    + 'than any the document was authored with');
  assert.ok(onNew.classes.includes('ev-title-text'), `in a section title (${onNew.classes})`);

  // 2 — the number column, re-measured. It grew for the five-level number, and every section still
  // starts its title on one line, with its number inside its own slot.
  const after = await numberColumn();
  const stampedBefore = px(before.stamped['--ev-number-width']);
  const stampedAfter = px(after.stamped['--ev-number-width']);
  assert.ok(stampedAfter >= before.widest, `the stamped column (${stampedAfter}px) is at least as wide as `
    + `the widest number now drawn (${after.widest}px)`);
  assert.ok(stampedAfter > stampedBefore, `and it is wider than the ${stampedBefore}px the authored `
    + 'document measured — the insert re-measured it rather than keeping the old width');
  assert.equal(after.rows.length, 7, 'seven sections after the press');
  const widestRow = after.rows.reduce((a, b) => (b.numberWidth > a.numberWidth ? b : a));
  assert.equal(widestRow.num, '1.1.1.1.1',
    'and the number that forced the column open is the five-level one the press made');
  assert.equal(after.titleStarts.length, 1,
    `every section's title text begins on one vertical line (${after.titleStarts.join(', ')}px)`);
  assert.ok(after.rows.every((row) => row.numberRight <= row.textLeft),
    'no number, however deep, runs into the title it belongs to');
  assert.ok(after.titleStarts[0] > widestRow.numberRight,
    'the titles start clear of even the widest number');

  // 3 — the two property rows of the body the press cut in half still share one key column: one stamped
  // width on both, the shorter key padded out to it rather than sitting at its own text width, and the
  // keys and values of both rows on the same two vertical lines. (That the measuring pass ran again is
  // pinned in the portable file, where the app's measuring seams can be watched; here what matters is
  // that the column the author sees came out of the split body in one piece.)
  const props = await propertyColumn('Beta 1 1 1');
  assert.equal(props.length, 2, 'two property rows in that body');
  assert.ok(props[0].key.length < props[1].key.length,
    `and their keys differ in length ("${props[0].key}" against "${props[1].key}"), so the column is a `
    + 'measurement rather than a coincidence');
  assert.equal(props[1].stampedKeyWidth, props[0].stampedKeyWidth,
    `both rows carry the same stamped key column (${props[0].stampedKeyWidth})`);
  assert.ok(px(props[0].stampedKeyWidth) > 0, 'and that column is a real width, not a leftover zero');
  assert.ok(px(props[0].stampedKeyWidth) + 1 >= props[1].keyTextWidth,
    `wide enough to hold the wider key's own text (${props[1].keyTextWidth}px of it, stamped in whole `
    + 'pixels)');
  assert.ok(props[0].keyBoxWidth > props[0].keyTextWidth,
    `and the shorter key is padded to that column rather than left at its own ${props[0].keyTextWidth}px `
    + `— its box is ${props[0].keyBoxWidth}px, which is what lines the colons up`);
  for (const edge of ['keyRight', 'valueLeft']) {
    const spread = Math.max(...props.map((row) => row[edge])) - Math.min(...props.map((row) => row[edge]));
    assert.ok(spread <= 1, `the two rows' ${edge} sits on one vertical line (across by ${spread}px)`);
  }

  // 4 — the deep climb, with a real gesture: `+ section: top` off a property row in the same body goes
  // to the top level, and the four levels below it are untouched.
  await wait(500);
  await rightClickAt(await rowPoint('ev-property', 0));
  const reopened = await settle();
  assert.deepEqual(['add-section-top', 'add-section-sub', 'add-section-sib']
    .filter((action) => !reopened.actions.includes(action)), [],
    `the property row's own toolbox offers the family too (${reopened.actions.join(' ')})`);
  const topTool = await toolPoint('add-section-top');
  assert.ok(topTool.onScreen && topTool.hitIsTheTool,
    'and its `+ section: top` row is on screen and unobstructed');
  await pressAt(topTool);

  assert.deepEqual((await roots()).map((row) => row.title), ['Alpha', '', 'Gamma'],
    'the new top-level section sits between the two the document was authored with — after the top-level '
    + 'ancestor of the deep row, not after the document\'s last section');
  const afterDeep = await snapshot();
  assert.deepEqual(afterDeep['Alpha / Beta 1 / Beta 1 1 / Beta 1 1 1'],
    ['ev-comment', 'ev-section', 'ev-property', 'ev-property', 'ev-comment'],
    'the deep body kept the section the first press made and gained nothing from the second');
  assert.deepEqual(afterDeep['Gamma / Gamma 1'], start['Gamma / Gamma 1'],
    'and the document\'s ending section gained nothing either — the climb stopped at the top level');
  assert.deepEqual((await numbers()).map((row) => row.num),
    ['1', '1.1', '1.1.1', '1.1.1.1', '1.1.1.1.1', '2', '3', '3.1'],
    'the numbering on show says the new section is the second top-level one, with the deep chain still '
    + 'numbered under the first');

  console.log('ok — a real pointer presses + section: sub four levels down, the new section is numbered '
    + '1.1.1.1.1 and the number column widens for it without moving any title off its line; and + '
    + 'section: top pressed off a property row in that same deep body lands after the first top-level '
    + 'section, leaving everything below it alone');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
