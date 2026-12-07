import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/section-add-family/07: a real pointer right-clicks a comment row, presses
// `+ section: sib`, and the document is read back.
//
// Every portable check for this ticket drives a row toolbox through jsdom, where a click is
// `element.click()` and a "box" is a number that never had a layout behind it. What only a browser
// answers, and what this check pins:
//
//   1. a real right-button gesture on the *text* of a comment row three levels into the document
//      opens that row's toolbox — not the section's — and the panel is drawn as the ticket locks it:
//      six content-add rows, a rule, three section-tool rows in one unbroken run, a rule, then the
//      comment kind's own tools;
//   2. the pressed point is the box the `+ section: sib` row really occupies, unobstructed, so the
//      press is known to have landed on that tool and not on whatever is painted near it;
//   3. the section that comes out of it sits in the body of the section one level up, immediately
//      after the section that holds the pressed row — an ordered, identified read of that body — and
//      nothing appeared inside the pressed row's own section or anywhere else in the document;
//   4. the author is left typing in the new section's empty title, and the numbering on show is the
//      numbering that slot implies.
//
// Run with `npm run test:chromium:row-toolbox-adds`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

// An authored document, content markup only, in the shape the portable suites author: 1 → 1.1 →
// 1.1.1, whose body holds the comment this check presses and a property row, and a second top-level
// section 2. Three levels of depth and two top-level sections, so "beside 1.1.1 at its own level" is
// a slot a reader — and an assertion — can tell apart from "inside 1.1.1", "after 1" and "at the end
// of the document".
const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'A row toolbox, pressed with a pointer</span></h1>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Alpha</span></h2><div class="ev-body">'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Beta 1</span></h2><div class="ev-body">'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Beta 1 1</span></h2><div class="ev-body">'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">the comment that is pressed</span>'
  + '</div>'
  + '<div class="ev-property"><span class="ev-text ev-prop-key">Order</span><span class="ev-sep">:</span>'
  + '<span class="ev-text ev-prop-value">ORD-204</span></div>'
  + '</div></section>'
  + '</div></section>'
  + '</div></section>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Gamma</span></h2><div class="ev-body">'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">a section the press must not '
  + 'touch</span></div>'
  + '</div></section>'
  + '</main>';

const fixtureDir = mkdtempSync(join(tmpdir(), 'test-evidence-row-toolbox-'));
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
  const token = (el) => (el.className || el.tagName.toLowerCase()).split(' ')[0];
  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;
  const bodyOf = (section) => section.querySelector(':scope > .ev-body');

  const sectionByTitle = (title) => {
    const found = [...document.querySelectorAll('#evidence .ev-section')]
      .find((section) => titleOf(section) === title);
    if (!found) throw new Error(`no section titled ${title}`);
    return found;
  };

  // Identity without touching the document: each body child gets a number in a WeakMap and a later
  // read reports that number or 'new'. A class-name list alone cannot tell the section the press just
  // made from the section the document already had, and that difference is the whole claim.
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
        const field = child.querySelector(':scope > .ev-text');
        return {
          cls: token(child),
          id: ids.get(child) || 'new',
          text: field ? (field.textContent || '').trim().slice(0, 24) : '',
        };
      });
    },

    /** Every body in the document, as class-name lists keyed by section title. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        out[path] = [...bodyOf(section).children].map(token);
        [...bodyOf(section).querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /** The document's top-level sections, in document order, by title. */
    roots() {
      return [...document.querySelectorAll('#evidence > .ev-section')].map(titleOf);
    },

    /** Every section number on show, in document order. */
    numbers() {
      return [...document.querySelectorAll('#evidence .ev-section > .ev-title > .ev-num')]
        .map((number) => number.textContent);
    },

    /**
     * The settled toolbox as it is drawn, top to bottom: every tool by its action, every separator as
     * '-', each with the box it occupies. A group in this chrome is a run of rows with a rule between
     * runs and no rule inside one, which is a claim about painted geometry no DOM-only read has.
     */
    toolboxRows() {
      const panel = document.querySelector('#evidence > .ev-section-palette');
      const panelBox = panel.getBoundingClientRect();
      return {
        panel: { top: panelBox.top, bottom: panelBox.bottom },
        rows: [...panel.children]
          .filter((slot) => slot.matches('hr, button[data-action]'))
          .map((slot) => {
            const box = slot.getBoundingClientRect();
            return {
              slot: slot.matches('hr') ? '-' : slot.dataset.action,
              label: slot.matches('hr') ? '' : (slot.textContent || '').replace(/\s+/g, ' ').trim(),
              top: Math.round(box.top * 10) / 10,
              bottom: Math.round(box.bottom * 10) / 10,
              height: Math.round(box.height * 10) / 10,
            };
          }),
      };
    },

    /** The viewport point at the centre of one toolbox tool — read, never scrolled. */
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
        top: box.top, bottom: box.bottom,
        onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
        hitIsTheTool: !!(hit && button.contains(hit)),
        viewport: window.innerHeight,
      };
    },

    /** The point of the comment row's own text — the part of a row a pointer is pressed on. */
    commentPoint(index) {
      const field = document.querySelectorAll('#evidence .ev-comment > .ev-comment-text')[index];
      if (!field) throw new Error(`no comment row text at index ${index}`);
      field.scrollIntoView({ block: 'center' });
      const box = field.getBoundingClientRect();
      return {
        x: Math.round(box.left + Math.min(box.width / 2, 120)),
        y: Math.round(box.top + box.height / 2),
      };
    },

    /** The toolbox as the app holds it: phase, whose toolbox it says it is, and its tools in order. */
    palette() {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      if (!palette) return { present: false };
      const header = palette.querySelector(':scope > .ev-section-palette-header');
      return {
        present: true,
        phase: palette.getAttribute('data-palette-phase'),
        header: header ? header.textContent : '',
        actions: [...palette.querySelectorAll('[data-action]')].map((b) => b.dataset.action),
      };
    },

    /** Wait out the radiate-open animation, then report the settled toolbox. */
    async settle() {
      for (let attempt = 0; attempt < 80; attempt++) {
        const now = window.__h.palette();
        if (now.present && now.phase === 'settled') return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return window.__h.palette();
    },

    /** Where the keyboard focus really is, and whether the caret is ready in it. */
    active() {
      const el = document.activeElement;
      const out = { tag: el.tagName, classes: el.className || '', action: el.dataset ? el.dataset.action || '' : '' };
      const title = el.closest ? el.closest('#evidence .ev-section > .ev-title') : null;
      if (title) {
        out.titleText = (title.querySelector(':scope > .ev-text') || {}).textContent || '';
        out.section = titleOf(title.closest('.ev-section'));
        out.num = (title.querySelector(':scope > .ev-num') || {}).textContent || '';
      }
      const selection = window.getSelection();
      out.caretInActive = Boolean(selection && selection.anchorNode && el.contains(selection.anchorNode));
      out.caretCollapsed = Boolean(selection && selection.isCollapsed);
      return out;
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

/** Press and release at a viewport point, reading focus in between the two halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => window.__h.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(180);
  return during;
}

const snapshot = () => evaluate(client, () => window.__h.snapshot());
const roots = () => evaluate(client, () => window.__h.roots());
const numbers = () => evaluate(client, () => window.__h.numbers());
const settle = () => evaluate(client, () => window.__h.settle());
const focus = () => evaluate(client, () => window.__h.active());
const toolboxRows = () => evaluate(client, () => window.__h.toolboxRows());
const readBody = (title) => evaluateExpression(client, `window.__h.body(${JSON.stringify(title)})`);
const mark = (title) => evaluateExpression(client, `window.__h.mark(${JSON.stringify(title)})`);
const toolPoint = (action) => evaluateExpression(client, `window.__h.toolPoint(${JSON.stringify(action)})`);
const commentPoint = (index) => evaluateExpression(client, `window.__h.commentPoint(${index})`);

try {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await page.evaluate(installReadersInPage);

  const start = await snapshot();
  assert.deepEqual(start['Alpha / Beta 1 / Beta 1 1'], ['ev-comment', 'ev-property'],
    'the comment this check presses sits three levels down, beside one property row');
  assert.deepEqual(start['Alpha / Beta 1'], ['ev-section'],
    'the body one level up holds only the section that holds the pressed row — so a section beside it '
    + 'has a slot of its own');

  // 1 — a real right-button gesture on the comment row's text opens that row's toolbox.
  await rightClickAt(await commentPoint(0));
  const open = await settle();
  assert.ok(open.present, 'a real right-button gesture on a comment opens a toolbox');
  assert.equal(open.phase, 'settled', '…and it is read only once its radiate-open animation settles');
  assert.equal(open.header, 'Comment',
    `the toolbox names the comment row the pointer was on, not a section (header "${open.header}")`);

  // 2 — the panel as drawn: the family in one unbroken run at the head, one rule, the content adds,
  // one rule, then the comment kind's own tools. Every row of it is a box the browser painted.
  const { panel, rows } = await toolboxRows();
  assert.deepEqual(rows.map((row) => row.slot), [
    'add-section-top', 'add-section-sub', 'add-section-sib', '-',
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url', '-',
    'copy', 'copy-element', 'paste-after', '-', 'delete',
  ], 'the comment row\'s toolbox is drawn as the ticket locks it: the three section tools in one run at '
    + 'the head, a rule, the content adds, a rule, then the comment\'s own tools');
  assert.deepEqual(
    ['add-section-top', 'add-section-sub', 'add-section-sib']
      .map((action) => rows.find((row) => row.slot === action).label),
    ['+ section: top', '+ section: sub', '+ section: sib'],
    'each under the label the family gives it — the wide form, which is what a row toolbox is wide '
    + 'enough for');
  const family = ['add-section-top', 'add-section-sub', 'add-section-sib']
    .map((action) => rows.find((row) => row.slot === action));
  assert.ok(family.every((row) => row.height > 12),
    'each of the three is a row of its own, tall enough to be pressed');
  assert.ok(family.every((row) => row.top >= panel.top - 1 && row.bottom <= panel.bottom + 1),
    'and all three are drawn inside the panel');
  for (let i = 0; i < family.length - 1; i += 1) {
    assert.ok(family[i].bottom <= family[i + 1].top + 0.5,
      'one under the next, with nothing drawn between them');
  }
  const gapBelow = (action) => {
    const at = rows.findIndex((row) => row.slot === action);
    return +(rows[at + 1].top - rows[at].bottom).toFixed(1);
  };
  const familyGaps = ['add-section-top', 'add-section-sub'].map(gapBelow);
  const contentGaps = ['add-comment', 'add-code', 'add-property'].map(gapBelow);
  assert.ok(familyGaps.every((gap) => contentGaps.every((other) => Math.abs(gap - other) < 0.2)),
    `the space between two rows of the family (${familyGaps.join(', ')}px) is the space between two `
    + `rows of the content adds (${contentGaps.join(', ')}px) — one group of rows, not three blocks`);
  assert.equal(rows.filter((row) => row.slot === '-').length, 3,
    'and exactly three rules are drawn: after the family, after the content adds, and before delete');

  // 3 — the press. The point is read off the tool's own box, and the element under it is the tool.
  const marked = await mark('Beta 1');
  assert.ok(marked > 0, 'the body the new section must join is numbered, so the fresh one is identifiable');
  const sibTool = await toolPoint('add-section-sib');
  assert.ok(sibTool.onScreen && sibTool.hitIsTheTool,
    `the sibling tool sits where a pointer can reach it, unobstructed `
    + `(${Math.round(sibTool.top)}–${Math.round(sibTool.bottom)} of ${sibTool.viewport})`);
  const during = await pressAt(sibTool);
  assert.equal(during.action, 'add-section-sib',
    'the press lands on the tool it is pointing at — focus moves onto the button between press and release');

  // 4 — the document read back. Ordered and identified, because "a section appeared in Beta 1's body"
  // is worth nothing unless it is the one the press made and it is in the slot the verb names.
  const joined = await readBody('Beta 1');
  assert.deepEqual(joined.map((row) => [row.cls, row.id]), [['ev-section', 1], ['ev-section', 'new']],
    'the body one level up holds the section that holds the pressed row and then, immediately after '
    + 'it, the section the press made');
  assert.deepEqual(joined[1], { cls: 'ev-section', id: 'new', text: '' },
    'and the new section is the empty one — an untitled section, not a renamed existing one');
  assert.deepEqual(await roots(), ['Alpha', 'Gamma'],
    'no top-level section appeared: the press read the row, not the document');
  const after = await snapshot();
  assert.deepEqual(after['Alpha / Beta 1 / Beta 1 1'], start['Alpha / Beta 1 / Beta 1 1'],
    'the section holding the pressed row gained nothing — the new section is beside it, not inside it');
  assert.deepEqual(after['Gamma'], start['Gamma'],
    'and the other top-level section gained nothing either');
  assert.deepEqual(await numbers(), ['1', '1.1', '1.1.1', '1.1.2', '2'],
    'the numbering on show is the numbering that slot implies');

  const onNew = await focus();
  assert.ok(onNew.classes.includes('ev-title-text'),
    `the author is left in a section title (${onNew.classes})`);
  assert.equal(onNew.titleText, '', 'the empty title of the section the press just made');
  assert.equal(onNew.num, '1.1.2',
    `in the section numbered ${onNew.num} — beside 1.1.1, at its own level`);
  assert.ok(onNew.caretInActive && onNew.caretCollapsed, 'with the caret sitting ready in it');

  console.log('ok — a real pointer right-clicks a comment three levels down, its toolbox is drawn with '
    + 'the three section tools as one ruled group above the comment\'s own tools, and a real press on '
    + '+ section: sib puts an untitled section immediately after the section that holds the row, at '
    + 'that section\'s own level, with the author typing in its title');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
