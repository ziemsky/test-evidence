import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/05 (spec A1, A2): `+ screenshot` grows the row strip the
// author is working on. Every portable check for that rule leans on a fake — a click
// that moves no focus, a focus event no browser sent — and this is the one check where
// none of it is faked: a real pointer click on a real picture, a real contenteditable
// caption, a real contenteditable comment, and the placeholder the app then opens.
//
// Two things only a real browser can answer, and the ticket asks for both.
//
// One: what focus is when a screenshot add fires. A real click on the `+ screenshot`
// button takes focus off whatever field the author was in and leaves it resting on the
// button, so live focus is not what placed the placeholder — the anchor the app
// remembered is. That is pinned here rather than assumed.
//
// Two: whether a screenshot picture can be a focus target at all. It cannot: a bare
// picture has no tabindex, so a real click on one ends with focus on the document and
// nothing remembered — the same measurement spec A1 records for non-editable content.
// Spec A1's "the screenshot image itself when it is the focus target" therefore never
// fires from a plain click, and this check pins that outcome — picture-click adds keep
// today's fallback — next to the caption, which is focusable and is how an author really
// anchors on a strip. So the twice-pressed case below is driven from a focused caption;
// the slot immediately after one picture is driven in the portable suite through the
// app's own document-level focus-in seam (test/focus-anchored-screenshot-adds.test.js),
// because no browser can reach it while a picture holds no tabindex (ticket 06 expects
// tabbing into a picture to be possible, and will have to make it so).
//
// It also pins the invariant in real layout: a placeholder that joins a row strip is a
// real box inside that wrapping flex container, and a body-level add anchored on a strip
// lands outside it, as the strip's next sibling.
// Run with `npm run test:chromium:screenshot-add`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);
const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Where the fixture puts the interesting parts, pinned from the page below.
const EVIDENCE = 'Evidence';
const EXPECTED = 'Expected result';
const TOOLBOX = (action) => `#evidence > .ev-end-add-toolbox > button[data-action="${action}"]`;

// Page-side readers. Each runs as its own expression (browser.js serialises the
// function text), so nothing else here leaks into the page.
function installReadersInPage() {
  const token = (el) => (el.className || el.tagName.toLowerCase()).split(' ')[0];

  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  const pathOf = (node) => {
    const parts = [];
    for (let el = node.closest('.ev-section'); el; el = el.parentElement.closest('.ev-section')) {
      parts.unshift(titleOf(el));
    }
    return parts.join(' / ');
  };

  const bodyOf = (section) => section.querySelector(':scope > .ev-body');

  const sectionByTitle = (title) => {
    const found = [...document.querySelectorAll('#evidence .ev-section')].find(
      (section) => titleOf(section) === title,
    );
    if (!found) throw new Error(`no section titled ${title}`);
    return found;
  };

  window.__p = {
    /** Viewport point at the centre of the nth match inside one section, in view first. */
    pointInSection(title, selector, index) {
      const scope = title ? sectionByTitle(title) : document.querySelector('#evidence');
      const match = [...scope.querySelectorAll(selector)][index || 0];
      if (!match) return null;
      match.scrollIntoView({ block: 'center' });
      const box = match.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    },

    /** Viewport point at the centre of the nth match anywhere, in view first. */
    point(selector, index) {
      return window.__p.pointInSection(null, selector, index);
    },

    /** Every section body's children as leading class names, keyed by section path. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        out[path] = [...bodyOf(section).children].map(token);
        [...bodyOf(section).querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')].forEach((section) =>
        walk(section, titleOf(section)));
      return out;
    },

    /**
     * One body's rows with their authored text. Two rows of the same kind are otherwise
     * indistinguishable, and "a comment after the strip" and "a comment at the end of the
     * body" are the same class-name list — which row is the empty one the author just
     * added is what tells the two apart.
     */
    rows(title) {
      const authored = (row) => {
        // The row's own text field, not its textContent: every row carries chrome
        // buttons whose labels ("+ comment", "+ code") would otherwise read as text.
        const field = row.querySelector(':scope > .ev-text');
        return field ? (field.textContent || '').trim().slice(0, 30) : '';
      };
      return [...bodyOf(sectionByTitle(title)).children].map((row) => ({
        cls: token(row),
        text: authored(row),
      }));
    },

    /** Each row strip as its children's class names, keyed by where it sits. */
    strips() {
      return [...document.querySelectorAll('#evidence .ev-shot-row')].map((strip) => ({
        where: pathOf(strip),
        children: [...strip.children].map(token),
      }));
    },

    /** Where the keyboard focus really is. */
    active() {
      const el = document.activeElement;
      return {
        tag: el.tagName,
        classes: el.className || '',
        action: el.dataset ? el.dataset.action || '' : '',
      };
    },

    /** Everything about the one placeholder the app can hold: slot, parent, box. */
    placeholder() {
      const list = [...document.querySelectorAll('#evidence .ev-screenshot-pending')];
      if (!list.length) return { count: 0 };
      const pending = list[0];
      const parent = pending.parentElement;
      const strip = pending.closest('.ev-shot-row');
      const box = pending.getBoundingClientRect();
      const lane = (strip || parent).getBoundingClientRect();
      return {
        count: list.length,
        parent: token(parent),
        parentIsStrip: parent.matches('.ev-shot-row'),
        stripWhere: strip ? pathOf(strip) : null,
        siblings: [...parent.children].map(token),
        slot: [...parent.children].indexOf(pending),
        previous: pending.previousElementSibling ? token(pending.previousElementSibling) : null,
        next: pending.nextElementSibling ? token(pending.nextElementSibling) : null,
        box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) },
        insideLane: box.width > 40 && box.height > 20
          && box.left >= lane.left - 1 && box.right <= lane.right + 1
          && box.top >= lane.top - 1 && box.bottom <= lane.bottom + 1,
      };
    },
  };
}

/** Press and release at a viewport point, reading focus in between the two halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => window.__p.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(150);
  return during;
}

const snapshot = () => evaluate(client, () => window.__p.snapshot());
const rows = (title) => evaluateExpression(client, `window.__p.rows(${JSON.stringify(title)})`);
const strips = () => evaluate(client, () => window.__p.strips());
const focus = () => evaluate(client, () => window.__p.active());
const placeholder = () => evaluate(client, () => window.__p.placeholder());
const pointIn = (selector, index = 0) =>
  evaluateExpression(client, `window.__p.point(${JSON.stringify(selector)}, ${index})`);
const pointInSection = (title, selector, index = 0) =>
  evaluateExpression(client, `window.__p.pointInSection(${JSON.stringify(title)}, ${JSON.stringify(selector)}, ${index})`);

/** Back to the fixture as it was written, with the readers bolted on again. */
async function reload() {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await evaluateExpression(client, `(${installReadersInPage.toString()})()`);
}

const STRIP_CHROME = ['ev-drag-handle', 'ev-row-controls'];

try {
  await reload();
  const start = await snapshot();
  const startStrips = await strips();
  const evidenceStart = start[EVIDENCE];
  assert.deepEqual(evidenceStart,
    ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment'],
    'the fixture ends in a section whose body holds one row strip with a comment after it');
  assert.deepEqual(startStrips, [{ where: EVIDENCE, children:
    [...STRIP_CHROME, 'ev-screenshot', 'ev-screenshot', 'ev-screenshot'] }],
    'one strip in the document, holding three pictures');
  assert.deepEqual(start[EXPECTED], ['ev-comment', 'ev-code'],
    'a section away from the document end holds a comment followed by a code row');

  // 1 — nothing focused: today's fallback, in a real browser. The fixture leaves the
  // document title as the focused element, which is how the app holds no anchor at all.
  assert.equal((await focus()).classes, 'ev-text ev-doc-title-text',
    'the loaded page rests its focus on the document title, which anchors nothing');
  const press = await pressAt(await pointIn(TOOLBOX('add-screenshot')));
  assert.equal(press.action, 'add-screenshot', 'the press landed on the + screenshot button');
  assert.equal((await focus()).tag, 'BUTTON',
    'and focus stays on the button that took the click: the author is left holding no focus '
    + 'of their own, so nothing about the add can be read off live focus');
  let pending = await placeholder();
  assert.equal(pending.count, 1, 'one placeholder');
  assert.ok(pending.parentIsStrip, 'it opened inside a row strip rather than starting a new one');
  assert.equal(pending.stripWhere, EVIDENCE,
    'the strip it joined is the last strip of the section that ends the document');
  assert.deepEqual(pending.siblings,
    [...startStrips[0].children, 'ev-screenshot-pending'],
    'at the end of that strip, after its last picture');
  assert.ok(pending.insideLane, `a real box inside the strip's flex lines: ${JSON.stringify(pending.box)}`);
  assert.deepEqual((await snapshot())[EVIDENCE], evidenceStart,
    'the strip was not split and no new strip appeared in the body');

  // 2 — a click on a picture. A bare picture has no tabindex, so the click moves focus
  // to the document and remembers nothing: this is what spec A1's "the screenshot image
  // itself when it is the focus target" is worth in a real browser, which is why the
  // picture slot is driven through the app's focus-in seam in the portable suite instead.
  await reload();
  await pressAt(await pointInSection(EVIDENCE, '.ev-shot-row > .ev-screenshot > .ev-img', 1));
  assert.equal((await focus()).tag, 'BODY', 'a real click on a screenshot image focuses nothing');
  await pressAt(await pointIn(TOOLBOX('add-screenshot')));
  pending = await placeholder();
  assert.ok(pending.parentIsStrip, 'the screenshot add still joined a row strip rather than starting one');
  assert.deepEqual(pending.siblings,
    [...startStrips[0].children, 'ev-screenshot-pending'],
    'at the end of the last strip: an unfocused document takes today\'s fallback, and the '
    + 'clicked picture picks no slot of its own');

  // 3 — the same click, read through a body-level add, which is how we know the picture
  // click anchored nothing at all: the comment came after the body's last row rather
  // than after the strip the picture sits in.
  await reload();
  await pressAt(await pointInSection(EVIDENCE, '.ev-shot-row > .ev-screenshot > .ev-img', 0));
  await pressAt(await pointIn(TOOLBOX('add-comment')));
  let body = await rows(EVIDENCE);
  assert.deepEqual(body.map((row) => row.cls),
    ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment', 'ev-comment'],
    'a second comment joined the end of the body');
  assert.equal(body.at(-1).text, '',
    'and it is the last row, not the strip\'s next sibling: the document-end fallback, so '
    + 'the picture the pointer was on named no anchor');
  assert.deepEqual((await strips())[0].children, startStrips[0].children,
    'the strip kept its chrome and its three pictures: nothing landed inside it');

  // 4 — a click on a caption, the focusable part of a picture. Focus really lands in a
  // content field, the add then takes it away again, and the placeholder still finds the
  // strip because the app remembered the screenshot rather than watching focus.
  await reload();
  await pressAt(await pointInSection(EVIDENCE, '.ev-shot-row > .ev-screenshot > .ev-caption', 0));
  assert.equal((await focus()).classes, 'ev-text ev-caption', 'the click put the caret in the picture caption');
  await pressAt(await pointIn(TOOLBOX('add-screenshot')));
  assert.notEqual((await focus()).classes, 'ev-text ev-caption',
    'the screenshot add moved the caret to its own button');
  const firstSlot = (await placeholder()).siblings;
  await pressAt(await pointIn(TOOLBOX('add-screenshot')));
  assert.equal((await focus()).tag, 'BUTTON',
    'the second press left focus resting on the + screenshot button again');
  pending = await placeholder();
  assert.ok(pending.parentIsStrip, 'the placeholder opened inside a row strip');
  assert.equal(pending.count, 1, 'and pressing twice still holds exactly one placeholder');
  assert.deepEqual(pending.siblings, firstSlot,
    'replaced in the same slot, since nothing about the anchor changed between presses');
  assert.equal(pending.stripWhere, EVIDENCE, 'the strip the clicked caption belongs to');
  assert.deepEqual(pending.siblings,
    [...startStrips[0].children, 'ev-screenshot-pending'],
    'at the end of that strip — the answer for the strip as a whole');
  assert.ok(pending.insideLane, `a real box inside the strip, not a collapsed one: ${JSON.stringify(pending.box)}`);
  assert.deepEqual((await snapshot())[EVIDENCE], evidenceStart, 'the body shape never changed');

  // 5 — and the same anchored strip read through a body-level add, which is where the
  // two placement systems could disagree. The comment comes after the whole strip, with
  // the fixture comment still closing the body.
  await reload();
  await pressAt(await pointInSection(EVIDENCE, '.ev-shot-row > .ev-screenshot > .ev-caption', 1));
  assert.equal((await focus()).classes, 'ev-text ev-caption', 'the caret is in the second picture\'s caption');
  await pressAt(await pointIn(TOOLBOX('add-comment')));
  body = await rows(EVIDENCE);
  assert.deepEqual(body.map((row) => row.cls),
    ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment', 'ev-comment'],
    'a second comment joined the body');
  assert.equal(body[4].text, '',
    'and it is the strip\'s next sibling, ahead of the comment that closed the body: the '
    + 'strip\'s neighbour grew, not the strip');
  assert.deepEqual((await strips())[0].children, startStrips[0].children,
    'and the strip itself is untouched: a body-level add never lands inside one');

  // 6 — an ordinary row away from the document end, focused for real by a click: a
  // plain pending screenshot sits between that comment and the row that followed it.
  await reload();
  await pressAt(await pointInSection(EXPECTED, '.ev-comment > .ev-comment-text', 0));
  assert.equal((await focus()).classes, 'ev-text ev-comment-text', 'the click put the caret in that comment');
  await pressAt(await pointIn(TOOLBOX('add-screenshot')));
  pending = await placeholder();
  assert.equal(pending.parent, 'ev-body', 'a plain pending shot, not a strip member');
  assert.equal(pending.previous, 'ev-comment', 'directly after the comment that was clicked');
  assert.equal(pending.next, 'ev-code', 'and before the row that followed it — not at the body end');
  assert.deepEqual((await snapshot())[EXPECTED],
    ['ev-comment', 'ev-screenshot-pending', 'ev-code'],
    'the anchored section body grew by one row and moved nothing else');
  assert.deepEqual((await strips())[0].children, startStrips[0].children,
    'the strip at the document end gained nothing');

  console.log('ok — a real click on a caption or an ordinary row puts the screenshot '
    + 'placeholder in that strip or after that row even though the add itself leaves focus '
    + 'on its button, and a bare picture, which no browser can focus, keeps today\'s fallback');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
