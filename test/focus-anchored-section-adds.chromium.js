import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/07 (spec A2, section row of the rule table): a *real*
// click on a section's own title puts the caret in that heading, and the next add from
// the bottom toolbox starts that section instead of ending it. This is the half of the
// rule the portable suite cannot produce: a jsdom click never moves focus, so it can
// only pretend a title was focused. Here a real pointer click focuses the title, a real
// pointer click on the toolbox button takes focus off it (measured, not assumed), and
// the new element still lands at the head of the body the heading owns — including for
// a nested subsection, whose body is not the body its heading sits in.
// Run with `npm run test:chromium:section-adds`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// The section-add tools this file's last two checks drive only get interesting below two levels, and the
// stock example stops there. So a third level is authored into the example here rather than built by the
// tools under test (.scratch/section-add-family/01): the starting shape stays literal. It goes under
// `Test steps`, a branch none of the checks above reads, so every section those checks pin stays exactly
// as it was.
const DEEP_TITLE = 'Refund window';
const DEEP_HOST = 'Review basket';
const deepAppPath = join(fixtureDir, 'three-deep.html');
{
  const example = readFileSync(appPath, 'utf8');
  const host = `<section class="ev-section"><h2 class="ev-title">`
    + `<span class="ev-text ev-title-text">${DEEP_HOST}</span></h2><div class="ev-body">`;
  const deep = '<section class="ev-section"><h2 class="ev-title">'
    + '<span class="ev-text ev-title-text">' + DEEP_TITLE + '</span></h2><div class="ev-body">'
    + '<div class="ev-comment"><span class="ev-text ev-comment-text">Confirm the basket offers a 30-day '
    + 'refund window before the order is placed.</span></div></div></section>';
  assert.equal(example.split(host).length, 2,
    `the example holds one ${DEEP_HOST} section to author a third level inside`);
  writeFileSync(deepAppPath, example.replace(host, host + deep));
}

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// The fixture sections these adds are driven into.
const TOP_SECTION = 'Expected result';             // comment, code — mid-document
const NESTED_TITLE = 'Checkout request';           // the subsection's own title
const NESTED_PARENT = 'Test data';                 // the section holding that subsection
const NESTED_SECTION = 'Test data / Checkout request'; // the subsection's own body
const OBJECTIVE_SECTION = 'Test objective';        // a section with one comment
const ENDING_SECTION = 'Evidence';                 // the section that ends the document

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

  const sectionByTitle = (title) => {
    const matches = [...document.querySelectorAll('#evidence .ev-section')]
      .filter((section) => titleOf(section) === title);
    if (matches.length !== 1) throw new Error(`${matches.length} sections titled ${title}`);
    return matches[0];
  };

  window.__sa = {
    /** Viewport point at the centre of an element, brought into view first. */
    point(selector, index = 0) {
      const el = [...document.querySelectorAll(selector)][index];
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const box = el.getBoundingClientRect();
      return {
        x: Math.round(box.left + box.width / 2),
        y: Math.round(box.top + box.height / 2),
        width: box.width,
        height: box.height,
      };
    },

    /** The point of a named section's own title text, in real viewport terms. */
    titlePoint(title) {
      const titleEl = sectionByTitle(title).querySelector(':scope > .ev-title > .ev-title-text');
      titleEl.scrollIntoView({ block: 'center' });
      const box = titleEl.getBoundingClientRect();
      return {
        x: Math.round(box.left + Math.min(box.width / 2, 120)),
        y: Math.round(box.top + box.height / 2),
        width: box.width,
        height: box.height,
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

    /**
     * Every section in the document, keyed by where it sits rather than what it is called: the index of
     * the top-level section, then the index of each section inside it (`4.1.0` is the first section
     * inside the second section inside the fifth at the top). A brand-new section has no title, so
     * "beside it, at its own level" is only a checkable claim if the key is structural.
     */
    sections() {
      const out = {};
      const walk = (section, address, parent, index, siblings) => {
        out[address] = {
          address,
          parent,
          index,
          siblings,
          depth: address.split('.').length - 1,
          num: section.querySelector(':scope > .ev-title > .ev-num')?.textContent.trim() ?? '',
          title: titleOf(section),
          path: pathOf(section),
        };
        const nested = [...section.querySelectorAll(':scope > .ev-body > .ev-section')];
        nested.forEach((child, i) => walk(child, `${address}.${i}`, address, i, nested.length));
      };
      const top = [...document.querySelectorAll('#evidence > .ev-section')];
      top.forEach((section, i) => walk(section, `${i}`, '', i, top.length));
      return out;
    },

    /** Viewport point at the first editable field of the named section's own body. */
    fieldPoint(title) {
      const field = sectionByTitle(title).querySelector(':scope > .ev-body .ev-text');
      if (!field) throw new Error(`no editable field in the body of ${title}`);
      field.scrollIntoView({ block: 'center' });
      const box = field.getBoundingClientRect();
      return { x: Math.round(box.left + 20), y: Math.round(box.top + box.height / 2) };
    },

    /** Viewport point at the comment row the named section owns directly — not at a nested section's own
     *  title, which is the first editable field a check 8 leaves at the head of that body. */
    commentPoint(title) {
      const field = sectionByTitle(title)
        .querySelector(':scope > .ev-body > .ev-comment > .ev-comment-text');
      if (!field) throw new Error(`no comment row of its own in the body of ${title}`);
      field.scrollIntoView({ block: 'center' });
      const box = field.getBoundingClientRect();
      return { x: Math.round(box.left + 20), y: Math.round(box.top + box.height / 2) };
    },

    /** The number of the section holding focus — '' when focus is not inside one. */
    activeNum() {
      const el = document.activeElement;
      const section = el && el.closest ? el.closest('#evidence .ev-section') : null;
      if (!section) return '';
      return section.querySelector(':scope > .ev-title > .ev-num')?.textContent.trim() ?? '';
    },

    /**
     * Where the keyboard focus really is, and — when it sits in a section title or a
     * content row — which body that element owns.
     */
    active() {
      const el = document.activeElement;
      const out = { tag: el.tagName, classes: el.className || '', action: el.dataset ? el.dataset.action : null };
      const title = el.closest ? el.closest('#evidence .ev-title') : null;
      if (title) out.titleOf = pathOf(title.closest('.ev-section'));
      const row = el.closest
        ? el.closest('#evidence .ev-comment, #evidence .ev-code, #evidence .ev-property, #evidence .ev-url')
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
  const during = await evaluate(client, () => window.__sa.active());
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

/** The number a section sitting immediately after `num`, at the same level, would carry. */
/** A real Ctrl+letter — rawKeyDown then keyUp, the pair a browser sends for one press. */
async function pressCtrlKey(letter) {
  const keyCode = letter.toUpperCase().charCodeAt(0);
  await client.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: letter, code: `Key${letter.toUpperCase()}`,
    windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: 2, text: letter,
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: letter, code: `Key${letter.toUpperCase()}`,
    windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: 2,
  });
  await wait(200);
}

function nextNumber(num) {
  const parts = num.split('.').map(Number);
  parts[parts.length - 1] += 1;
  return parts.join('.');
}

/**
 * The document gained exactly one row of `rowClass` at `at` in the body named
 * `path`. Every other body is exactly what it was.
 */
function assertAdded(before, after, path, at, rowClass, where) {
  assert.deepEqual(Object.keys(after), Object.keys(before), `${where}: the same sections as before`);
  Object.keys(before).forEach((key) => {
    if (key !== path) {
      assert.deepEqual(after[key], before[key], `${where}: "${key}" is untouched`);
      return;
    }
    const expected = [...before[key].slice(0, at), rowClass, ...before[key].slice(at)];
    assert.deepEqual(after[key], expected, `${where}: "${key}" gained a ${rowClass} at position ${at}`);
  });
}

const snapshot = () => evaluate(client, () => window.__sa.snapshot());
const sections = () => evaluate(client, () => window.__sa.sections());
const active = () => evaluate(client, () => window.__sa.active());
const activeNum = () => evaluate(client, () => window.__sa.activeNum());
const titlePoint = (title) =>
  evaluateExpression(client, `window.__sa.titlePoint(${JSON.stringify(title)})`);
const fieldPoint = (title) =>
  evaluateExpression(client, `window.__sa.fieldPoint(${JSON.stringify(title)})`);
const commentPoint = (title) =>
  evaluateExpression(client, `window.__sa.commentPoint(${JSON.stringify(title)})`);
const toolboxPoint = (action) =>
  evaluateExpression(client, `window.__sa.point("#evidence > .ev-end-add-toolbox > button[data-action='${action}']")`);

try {
  await client.send('Page.navigate', { url: `file://${deepAppPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const start = await snapshot();
  assert.deepEqual(start[TOP_SECTION], ['ev-comment', 'ev-code'],
    'the section these adds land in already holds two rows, so first and last are different slots');
  assert.deepEqual(start[NESTED_SECTION],
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property'],
    'and the nested subsection holds five rows of its own');

  // 1 — a real click on a section's own title. Everything below depends on the caret
  // really being in that heading, so check it before trusting it.
  const onTitle = await pressAt(await titlePoint(TOP_SECTION));
  assert.equal(onTitle.classes, 'ev-text ev-title-text', 'the click landed in the section title');
  assert.equal(onTitle.titleOf, TOP_SECTION, '…the title of the section being worked on');

  // 2 — `+ comment`, clicked for real at the foot of the document. Measured: this
  // control does not prevent its mouse-down, so focus really is on the toolbox button
  // while the action runs — the case the remembered anchor exists for.
  const duringComment = await pressAt(await toolboxPoint('add-comment'));
  assert.equal(duringComment.action, 'add-comment',
    'the + comment click moves focus onto the toolbox button it is clicking');
  assert.notEqual(duringComment.classes, 'ev-text ev-title-text',
    '…and the caret really has left the focused section title');
  const afterComment = await snapshot();
  assertAdded(start, afterComment, TOP_SECTION, 0, 'ev-comment',
    'the add anchored on a section title starts that section');
  const onNewComment = await active();
  assert.equal(onNewComment.classes, 'ev-text ev-comment-text', 'the new comment field holds focus');
  assert.equal(onNewComment.bodyPath, TOP_SECTION, '…in the section whose title was clicked');
  assert.equal(onNewComment.rowIndex, 0, '…as that body\'s first child');

  // 3 — a second add, re-anchored on the same heading: it takes the front slot and
  // pushes the first add down, so a run written under one heading reads top-to-bottom.
  await clickAt(await titlePoint(TOP_SECTION));
  const duringCode = await pressAt(await toolboxPoint('add-code'));
  assert.equal(duringCode.classes, 'ev-text ev-title-text',
    'holding the + code button leaves the caret in the section title it was in');
  const afterCode = await snapshot();
  assertAdded(afterComment, afterCode, TOP_SECTION, 0, 'ev-code',
    'the second add on the same heading goes in front of the first');
  assert.deepEqual(afterCode[TOP_SECTION], ['ev-code', 'ev-comment', 'ev-comment', 'ev-code'],
    'newest first at the head of the section, ahead of the rows it already had');

  // 4 — a nested subsection's title anchors inside that subsection, not the body its
  // heading sits in: the section the author is in is the section the heading belongs to,
  // whatever level it is at.
  await clickAt(await titlePoint(NESTED_TITLE));
  const onNestedTitle = await active();
  assert.equal(onNestedTitle.titleOf, NESTED_SECTION, 'the click landed in the subsection title');
  const beforeNested = await snapshot();
  await clickAt(await toolboxPoint('add-comment'));
  const afterNested = await snapshot();
  assertAdded(beforeNested, afterNested, NESTED_SECTION, 0, 'ev-comment',
    'the subsection title started its own subsection');
  const onNestedComment = await active();
  assert.equal(onNestedComment.bodyPath, NESTED_SECTION,
    'the new row is in the subsection, not the section around it');
  assert.equal(onNestedComment.rowIndex, 0, '…first in that body');
  assert.deepEqual(afterNested[NESTED_PARENT], beforeNested[NESTED_PARENT],
    'the body holding that subsection gained no row of its own');

  // 5 — a pending screenshot anchored on a heading starts the section too: a plain
  // placeholder, not a member of a row strip, and not the ending section's. That section holds one
  // comment and no strip at its head, which is why there is no strip for the placeholder to join
  // (.scratch/section-palette-head-adds/06 puts it inside a leading strip when the body has one).
  await clickAt(await titlePoint(OBJECTIVE_SECTION));
  const beforeShot = await snapshot();
  await clickAt(await toolboxPoint('add-screenshot'));
  const afterShot = await snapshot();
  assertAdded(beforeShot, afterShot, OBJECTIVE_SECTION, 0, 'ev-screenshot-pending',
    'the paste placeholder starts the section whose title was clicked');
  assert.deepEqual(afterShot[OBJECTIVE_SECTION], ['ev-screenshot-pending', 'ev-comment'],
    'ahead of the comment that section already had');
  assert.equal((await evaluate(client,
    () => document.querySelectorAll('#evidence .ev-screenshot-pending').length)), 1,
    'exactly one placeholder in the document');

  // 6 — the document title names no place in the section tree: clicking it clears the
  // anchor, and the add takes today's fallback at the end of the ending section.
  await clickAt(await evaluateExpression(client,
    'window.__sa.point("#evidence > .ev-doc-title > .ev-doc-title-text", 0)'));
  const onDocTitle = await active();
  assert.equal(onDocTitle.classes, 'ev-text ev-doc-title-text', 'the real click focused the document title');
  const beforeFallback = await snapshot();
  await clickAt(await toolboxPoint('add-comment'));
  const afterFallback = await snapshot();
  assertAdded(beforeFallback, afterFallback, ENDING_SECTION,
    beforeFallback[ENDING_SECTION].length, 'ev-comment',
    'the add after the document title was clicked still appends at the document end');

  // 7 — .scratch/section-add-family/04: the foot's `+ section: sib`, pressed with a real pointer while a
  //     row three levels down holds the caret. The sibling tool belongs beside the section holding the
  //     focus, at that section's own level — not beside the top-level section around it, not inside it,
  //     and not wherever the document happens to end. Focus is measured between mouse-down and mouse-up
  //     because it is the press on the toolbox button that takes the caret away from the row.
  const DEEP_PATH = `Test steps / ${DEEP_HOST} / ${DEEP_TITLE}`;
  const onDeepRow = await pressAt(await fieldPoint(DEEP_TITLE));
  assert.equal(onDeepRow.classes, 'ev-text ev-comment-text', 'a real click landed in a row deep in the tree');
  assert.equal(onDeepRow.bodyPath, DEEP_PATH, '…in the body of the deepest section the document holds');

  const beforeTree = await sections();
  const anchor = Object.values(beforeTree).find((section) => section.title === DEEP_TITLE);
  assert.ok(anchor, `the example holds the authored ${DEEP_TITLE} section to anchor on`);
  assert.equal(anchor.depth, 2, `and it really is three levels down (${anchor.num})`);
  const atItsLevel = (tree) => Object.values(tree).filter((section) => section.depth === anchor.depth
    && section.num.startsWith(`${anchor.num.slice(0, anchor.num.lastIndexOf('.'))}.`));

  const duringSib = await pressAt(await toolboxPoint('add-section-sib'));
  assert.equal(duringSib.action, 'add-section-sib',
    'the press lands on the foot\'s sibling tool, which holds focus while the action runs');

  const afterSib = await sections();
  const beforeSiblings = new Set(atItsLevel(beforeTree).map((section) => section.num));
  const appeared = atItsLevel(afterSib).filter((section) => !beforeSiblings.has(section.num));
  assert.equal(appeared.length, 1,
    `exactly one section appeared at ${anchor.num}'s level (${appeared.map((s) => s.num).join(', ') || 'none'})`);
  const [sibling] = appeared;
  assert.equal(Object.values(afterSib).find((section) => section.num === anchor.num)?.title, DEEP_TITLE,
    `and the focused section keeps its own number (${anchor.num}), so the numbers name the same sections here as above`);
  assert.equal(sibling.num, nextNumber(anchor.num),
    `immediately after the focused section — ${anchor.num} is followed by ${sibling.num}`);
  assert.equal(sibling.depth, anchor.depth, 'at the same depth as the section it follows');
  assert.equal(Object.values(afterSib).filter((section) => section.depth === 0).length,
    Object.values(beforeTree).filter((section) => section.depth === 0).length,
    'and nothing appeared at the top level: the sibling tool never fell back to document level');
  assert.equal((await active()).classes, 'ev-text ev-title-text',
    'the new section is created in edit, its own title field holding focus');
  assert.equal(await activeNum(), sibling.num,
    `…and the focus is inside the new section (${sibling.num}), not the one the caret came from`);

  // 8 — and the foot's `+ section: sub` on that same deep focus nests inside the section the author is
  //     standing in, at its head. That is the change this ticket makes at this surface: the subsection
  //     tool used to reach the ending section, however far from the reader it was.
  await clickAt(await titlePoint(DEEP_TITLE));
  assert.equal((await active()).titleOf, DEEP_PATH,
    'the caret is on the deep section\'s own title');
  const beforeSub = await sections();
  const deep = Object.values(beforeSub).find((section) => section.num === anchor.num);
  assert.ok(deep, `and the section from the check above is still at ${anchor.num}`);
  const inside = (tree) => Object.values(tree).filter((section) => section.num.startsWith(`${anchor.num}.`));
  const beforeChildren = new Set(inside(beforeSub).map((section) => section.num));

  await clickAt(await toolboxPoint('add-section-sub'));
  const afterSub = await sections();
  const children = inside(afterSub).filter((section) => !beforeChildren.has(section.num));
  assert.equal(children.length, 1,
    `the focused section gained exactly one child (${children.map((c) => c.num).join(', ') || 'none'})`);
  const [child] = children;
  assert.equal(child.num, `${anchor.num}.1`, `as its first child (${child.num})`);
  assert.equal(child.depth, deep.depth + 1, 'one level below the section that held focus');
  assert.equal(Object.values(afterSub).filter((section) => section.depth === 0).length,
    Object.values(beforeSub).filter((section) => section.depth === 0).length,
    'with no new top-level section — no fallback to the end of the last one happened');
  assert.equal(await activeNum(), child.num,
    'and this one is created in edit too, focus in its own title');

  // 9 — .scratch/section-add-family/05: the same sibling add, asked for with the keyboard. A real Ctrl+G
  //     with the caret back in that row three levels down must give the answer the pointer gave in check 7
  //     — one section beside the section holding the focus, at its own depth, carrying the next number —
  //     because the key clicks that same tool rather than placing anything itself. So this is not a second
  //     keyboard API: it is check 7's answer, reached without touching a button.
  await clickAt(await commentPoint(DEEP_TITLE));
  assert.equal((await active()).classes, 'ev-text ev-comment-text',
    'the caret is back in a row of the deepest section the example holds');
  const beforeKey = await sections();
  const deepAgain = Object.values(beforeKey).find((section) => section.title === DEEP_TITLE);
  assert.ok(deepAgain, `and that section is still numbered ${deepAgain?.num}`);
  const atDepth = (tree) => Object.values(tree).filter((section) => section.depth === deepAgain.depth
    && section.num.startsWith(`${deepAgain.num.slice(0, deepAgain.num.lastIndexOf('.'))}.`));

  await pressCtrlKey('g');

  const afterKey = await sections();
  assert.equal(atDepth(afterKey).length, atDepth(beforeKey).length + 1,
    `Ctrl+G grew that level by exactly one section (${atDepth(beforeKey).map((s) => s.num).join(', ')} became `
    + `${atDepth(afterKey).map((s) => s.num).join(', ')})`);
  const keyed = atDepth(afterKey).find((section) => section.index === deepAgain.index + 1);
  assert.ok(keyed, `and one section now sits immediately after the focused one (${keyed?.num})`);
  assert.deepEqual({ title: keyed.title, num: keyed.num, depth: keyed.depth },
    { title: '', num: nextNumber(deepAgain.num), depth: deepAgain.depth },
    'untitled, numbered the next number down, at the focused section\'s own depth — the answer check 7 measured '
    + 'when the same add was started by clicking the foot\'s own tool');
  assert.equal(Object.values(afterKey).find((section) => section.num === deepAgain.num)?.title, DEEP_TITLE,
    'and the section the caret was in kept its own number, so the two numbers name what they named before');
  assert.equal(Object.values(afterKey).filter((section) => section.depth === 0).length,
    Object.values(beforeKey).filter((section) => section.depth === 0).length,
    'with nothing new at the top level: the key took the anchored answer, not the document-level fallback');
  assert.equal((await active()).classes, 'ev-text ev-title-text',
    'and the key left the author typing in the new section\'s own title, as the tool does');
  assert.equal(await activeNum(), keyed.num, `…in the section it made (${keyed.num})`);

  console.log('ok — a real click on a section title starts that section, at any nesting level, and the '
    + 'foot\'s sibling and subsection tools work on the section holding a deep focus — by pointer and by '
    + 'Ctrl+G alike');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
