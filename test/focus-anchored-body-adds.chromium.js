import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/03 (spec A1, A2): the code, property and URL adds from
// the persistent add toolbox land after the row the author was working in — under a
// *real* mouse click, which in a real browser moves focus onto the toolbox button (or,
// for the two controls whose mouse-down is prevented, leaves it where it was). jsdom
// never moves focus on a click, so that is pinned here and nowhere else: real CDP
// pointer and keyboard input over the fixture document, read back as each section
// body's list of children.
// Run with `npm run test:chromium:body-adds`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// The two fixture bodies these adds are driven into. Both put a row between other
// rows, so "after the row I was in" and "at the end of the body" are different places.
const CODE_SECTION = 'Test data / Checkout request';
const SHORTCUT_SECTION = 'Test data / Basket';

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

  window.__bp = {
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
     * Where the keyboard focus really is, and — when it sits in a content row —
     * which row of which body: class, position in that body, and the path of the
     * section that owns it.
     */
    active() {
      const el = document.activeElement;
      const out = { tag: el.tagName, classes: el.className || '', action: el.dataset ? el.dataset.action : null };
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
  const during = await evaluate(client, () => window.__bp.active());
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

/** One real Ctrl+key. */
async function pressCtrlKey(key, code, virtualKey) {
  await client.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key, code,
    windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey,
    modifiers: 2, text: key,
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key, code,
    windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey,
    modifiers: 2,
  });
  await wait(150);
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

const snapshot = () => evaluate(client, () => window.__bp.snapshot());
const active = () => evaluate(client, () => window.__bp.active());
const toolboxPoint = (action) =>
  evaluateExpression(client, `window.__bp.point("#evidence > .ev-end-add-toolbox > button[data-action='${action}']")`);

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const start = await snapshot();
  assert.deepEqual(start[CODE_SECTION],
    ['ev-comment', 'ev-code', 'ev-property', 'ev-property', 'ev-property'],
    'the fixture body these adds land in has a code row between other rows');
  assert.deepEqual(start[SHORTCUT_SECTION], ['ev-property', 'ev-property', 'ev-property', 'ev-property', 'ev-property'],
    'and the shortcut body is a run of property rows');

  // 1 — a real click puts the caret in that code row. Everything below depends on
  // focus really being there, so check it before trusting it.
  await clickAt(await evaluateExpression(client,
    'window.__bp.point("#evidence .ev-code > .ev-code-text", 0)'));
  const onCode = await active();
  assert.equal(onCode.classes, 'ev-text ev-code-text', 'the click landed in a code field');
  assert.equal(onCode.bodyPath, CODE_SECTION, '…in the code row of the target section');
  assert.equal(onCode.rowIndex, 1, '…the second row of that body');

  // 2 — `+ code`, pressed for real at the foot of the document. Measured: this
  // control's mouse-down is prevented, so focus stays in the code field while the
  // button is held. The new snippet lands after the anchored row, mid-body.
  const duringCode = await pressAt(await toolboxPoint('add-code'));
  assert.equal(duringCode.classes, 'ev-text ev-code-text',
    'holding the + code button leaves the caret in the code row it was in');
  const afterCode = await snapshot();
  assertAdded(start, afterCode, CODE_SECTION, 2, 'ev-code', 'the code add after the focused code row');
  const onNewCode = await active();
  assert.equal(onNewCode.classes, 'ev-text ev-code-text', 'the new snippet\'s field holds focus');
  assert.equal(onNewCode.rowIndex, 2, '…in the row that landed after the anchored one');

  // 3 — `+ property` from that new snippet. Measured: this control does not prevent
  // its mouse-down, so focus really is on the toolbox button at the moment the
  // action runs — the case the remembered anchor exists for. The property row still
  // lands after the anchored row, not at the end of the body.
  const duringProperty = await pressAt(await toolboxPoint('add-property'));
  assert.equal(duringProperty.action, 'add-property',
    'the + property click moves focus onto the toolbox button it is clicking');
  assert.notEqual(duringProperty.classes, 'ev-text ev-code-text',
    '…and the caret really has left the anchored code row');
  const afterProperty = await snapshot();
  assertAdded(afterCode, afterProperty, CODE_SECTION, 3, 'ev-property',
    'the property add after the focused code row');
  const onNewProperty = await active();
  assert.equal(onNewProperty.classes, 'ev-text ev-prop-key', 'the new property\'s key field holds focus');
  assert.equal(onNewProperty.rowIndex, 3, '…in the row that landed after the anchored one');

  // 4 — `+ URL`, clicked from that new property row. The new URL row opens in
  // edit mode, so the caret sits in an input inside it — and what the next add
  // anchors on is that row, which is what the next step leans on.
  const duringUrl = await pressAt(await toolboxPoint('add-url'));
  assert.equal(duringUrl.action, 'add-url', 'the + URL click moves focus onto its button');
  const afterUrl = await snapshot();
  assertAdded(afterProperty, afterUrl, CODE_SECTION, 4, 'ev-url',
    'the URL add after the focused property row');
  const onUrl = await active();
  assert.equal(onUrl.tag, 'INPUT', 'the new URL row is open for editing');
  assert.equal(onUrl.classes, 'ev-url-input', '…with the caret in its URL field');
  assert.equal(onUrl.rowClass, 'ev-url', '…inside the URL row the add created');
  assert.equal(onUrl.rowIndex, 4, '…which sits mid-body');

  // 5 — the URL row, not the input inside it, is the anchor: a second `+ URL`
  // lands after that row, ahead of the property rows that were already below it.
  await clickAt(await toolboxPoint('add-url'));
  const afterSecondUrl = await snapshot();
  assertAdded(afterUrl, afterSecondUrl, CODE_SECTION, 5, 'ev-url',
    'the second URL add follows the URL row the first one created');
  const onSecondUrl = await active();
  assert.equal(onSecondUrl.rowClass, 'ev-url', 'the newest URL row holds the caret');
  assert.equal(onSecondUrl.rowIndex, 5, '…in the fifth row of that body, still mid-body');

  // 6 — the shortcut is the button: a real Ctrl+D, with the caret in a property
  // row of a different section, grows that section mid-body.
  await clickAt(await evaluateExpression(client,
    'window.__bp.point("#evidence .ev-property > .ev-prop-key", 0)'));
  const onProperty = await active();
  assert.equal(onProperty.rowClass, 'ev-property', 'the click landed in a property key field');
  assert.equal(onProperty.bodyPath, SHORTCUT_SECTION, '…in the shortcut body');
  assert.equal(onProperty.rowIndex, 0, '…the first row of that body');
  const beforeShortcut = await snapshot();
  await pressCtrlKey('d', 'KeyD', 68);
  const afterShortcut = await snapshot();
  assertAdded(beforeShortcut, afterShortcut, SHORTCUT_SECTION, 1, 'ev-code',
    'Ctrl+D lands where the + code button would have landed');
  const onShortcutCode = await active();
  assert.equal(onShortcutCode.classes, 'ev-text ev-code-text',
    'the shortcut focuses the new snippet\'s field');
  assert.equal(onShortcutCode.bodyPath, SHORTCUT_SECTION, '…in the section the caret was in');
  assert.equal(onShortcutCode.rowIndex, 1, '…immediately after the focused property row');

  console.log('ok — a real click keeps the row the author was working in, and code, property and URL adds grow after it');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
