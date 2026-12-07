import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/02 (spec A1, A2): the add toolbox puts a comment
// next to the element the author was working on, and "was working on" has to be
// *remembered* because a real click destroys the focus it would otherwise read.
// jsdom does not move focus on a click at all, so the load-bearing half of this
// rule can only be pinned here: real CDP pointer and keyboard input over the
// fixture document, read back as each section body's list of children.
// Run with `npm run test:chromium:comment-add`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Page-side reader. Each function runs as its own expression (browser.js
// serialises the function text), so it closes over nothing from this module.
function installHelpersInPage() {
  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  window.__ac = {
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

    /** Where the keyboard focus really is, in terms an assertion can name. */
    active() {
      const el = document.activeElement;
      const comment = el.closest ? el.closest('#evidence .ev-comment') : null;
      return {
        tag: el.tagName,
        classes: el.className || '',
        commentIndex: comment ? [...document.querySelectorAll('#evidence .ev-comment')].indexOf(comment) : -1,
        isDocTitle: el.matches ? el.matches('.ev-doc-title-text') : false,
      };
    },

    /**
     * A point in the empty space just under a comment row, plus what the
     * browser says is actually there. Non-editable space is the point: a real
     * click in it takes focus out of the field entirely.
     */
    whitespaceUnderRow(commentIndex = 0) {
      const row = [...document.querySelectorAll('#evidence .ev-comment')][commentIndex];
      row.scrollIntoView({ block: 'center' });
      const box = row.getBoundingClientRect();
      const bodyBox = row.parentElement.getBoundingClientRect();
      const point = { x: Math.round(bodyBox.left + 30), y: Math.round(box.bottom + 12) };
      const hit = document.elementFromPoint(point.x, point.y);
      return { ...point, hit: hit ? hit.tagName + '.' + hit.className : 'nothing' };
    },

    /** Where a comment row really sits in the viewport right now. */
    inView(commentIndex) {
      const row = [...document.querySelectorAll('#evidence .ev-comment')][commentIndex];
      const box = row.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, viewport: window.innerHeight };
    },

    /** The body a content add falls back to: the deepest trailing subsection. */
    endingPath() {
      let section = [...document.querySelectorAll('#evidence > .ev-section')].pop();
      const path = [];
      while (section) {
        path.push(titleOf(section));
        const body = section.querySelector(':scope > .ev-body');
        const children = [...body.children];
        const last = children[children.length - 1];
        section = last && last.matches('.ev-section') ? last : null;
      }
      return path.join(' / ');
    },
  };
}

/** One real left click at a viewport point. */
async function clickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(120);
}

/** Real Ctrl+M. */
async function pressCtrlM() {
  await client.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77, nativeVirtualKeyCode: 77,
    modifiers: 2, text: 'm',
  });
  await client.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77, nativeVirtualKeyCode: 77,
    modifiers: 2,
  });
  await wait(150);
}

/**
 * The document gained exactly one empty comment, at `at` in the body named
 * `path`. Every other body is byte-for-byte what it was.
 */
function assertCommentAdded(before, after, path, at, where) {
  assert.deepEqual(Object.keys(after), Object.keys(before), `${where}: the same sections as before`);
  Object.keys(before).forEach((key) => {
    if (key !== path) {
      assert.deepEqual(after[key], before[key], `${where}: "${key}" is untouched`);
    } else {
      const expected = [...before[key].slice(0, at), 'ev-comment', ...before[key].slice(at)];
      assert.deepEqual(after[key], expected,
        `${where}: "${key}" gained a comment at position ${at}`);
    }
  });
}

const snapshot = () => evaluate(client, () => window.__ac.snapshot());
const active = () => evaluate(client, () => window.__ac.active());
const toolboxPoint = () =>
  evaluateExpression(client, 'window.__ac.point("#evidence > .ev-end-add-toolbox > button[data-action=\'add-comment\']")');

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const start = await snapshot();
  assert.deepEqual(start['Test objective'], ['ev-comment'],
    'the fixture opens with one comment in its first section, well clear of the document end');

  // 1 — a real click puts the caret in that comment. Everything below depends
  // on focus really being there, so check it before trusting it.
  await clickAt(await evaluateExpression(client,
    'window.__ac.point("#evidence .ev-comment > .ev-comment-text", 0)'));
  const focused = await active();
  assert.equal(focused.classes, 'ev-text ev-comment-text', 'the click landed in a comment field');
  assert.equal(focused.commentIndex, 0, '…the document\'s first comment');

  // 2 — a real click in the empty space under that row. Measured here: the
  // caret is gone from the field (focus sits on BODY) and no focusin fires for
  // it at all — the fact jsdom cannot model, and the reason the anchor is
  // remembered instead of read off document.activeElement at click time.
  const gap = await evaluate(client, () => window.__ac.whitespaceUnderRow(0));
  assert.ok(!/ev-(comment|title|code|prop|caption)/.test(gap.hit),
    `the click point is empty space, not a content field (it hits ${gap.hit})`);
  await clickAt(gap);
  const afterGap = await active();
  assert.equal(afterGap.tag, 'BODY', 'a real click on empty space takes focus out of the comment field');
  assert.equal(afterGap.commentIndex, -1, '…and it lands nowhere in the section tree');

  // 3 — the toolbox `+ comment`, clicked for real at the foot of the document.
  await clickAt(await toolboxPoint());
  const afterToolbox = await active();
  assert.equal(afterToolbox.classes, 'ev-text ev-comment-text', 'the add focuses its own new comment field');
  assert.equal(afterToolbox.commentIndex, 1, '…which sits right after the comment that was focused');
  const anchored = await snapshot();
  assertCommentAdded(start, anchored, 'Test objective', 1, 'the add after the focused comment');
  const placed = await evaluate(client, () => window.__ac.inView(1));
  assert.ok(placed.top >= -1 && placed.bottom <= placed.viewport + 1,
    `the browser scrolled the new comment into view to be typed in (row ${placed.top}–${placed.bottom} in a ${placed.viewport}px viewport)`);

  // 4 — the comment just created is the anchor: the run grows downward rather
  // than piling up at the end of the document.
  await clickAt(await toolboxPoint());
  const chained = await snapshot();
  assertCommentAdded(anchored, chained, 'Test objective', 2,
    'the second add follows the comment the first one created');

  // 5 — the shortcut is the button: real Ctrl+M key events.
  await pressCtrlM();
  const withShortcut = await snapshot();
  assertCommentAdded(chained, withShortcut, 'Test objective', 3,
    'Ctrl+M lands where the button would have landed');
  assert.deepEqual(withShortcut['Test objective'],
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-comment'],
    'a run of adds grows its own section downward');

  // 6 — a click on a section's number puts the caret in its title (measured:
  // the number itself is not editable, and Chromium's caret lands in the title
  // text beside it). A focused section title is an anchor of its own (07), and its
  // answer is the *start* of that section: the comment lands ahead of the run this
  // check has already grown under that heading, not at the document end.
  const numberPoint = await evaluate(client,
    () => window.__ac.point('#evidence .ev-section > .ev-title > .ev-num', 0));
  assert.ok(numberPoint && numberPoint.width > 0, 'the section number is on screen to click');
  await clickAt(numberPoint);
  const onNumber = await active();
  assert.equal(onNumber.classes, 'ev-text ev-title-text',
    'clicking the number lands the caret in that section\'s title');
  const beforeSectionAnchor = await snapshot();
  await clickAt(await toolboxPoint());
  const withSectionAnchor = await snapshot();
  assertCommentAdded(beforeSectionAnchor, withSectionAnchor, 'Test objective', 0,
    'the add with a section title under the caret starts that section');

  // 7 — the document title names no place in the section tree at all, so it
  // clears the anchor and the add falls back the same way.
  await clickAt(await evaluateExpression(client,
    'window.__ac.point("#evidence > .ev-doc-title > .ev-doc-title-text", 0)'));
  const onTitle = await active();
  assert.ok(onTitle.isDocTitle, 'the real click focused the document title');
  const ending = await evaluate(client, () => window.__ac.endingPath());
  const beforeFallback = await snapshot();
  await clickAt(await toolboxPoint());
  const withFallback = await snapshot();
  assertCommentAdded(beforeFallback, withFallback, ending,
    beforeFallback[ending].length, 'the add after the document title was clicked');

  console.log('ok — a real click keeps the element the author was working on, and the add grows after it');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
