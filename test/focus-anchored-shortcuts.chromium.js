import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/focus-anchored-adds/11 (spec Testing Decisions): the one real-browser check for
// the keyboard path. It reaches an anchor with no pointer at all — a real Tab traversal
// from the document title the app boots into — and presses Ctrl+M with real key events,
// then reads back what the page collected itself: not one pointer or mouse event anywhere
// in the run, and every click the document received aimed at the add toolbox's own
// `+ comment` button and reported as untrusted. That is the ticket's claim measured rather
// than asserted about code paths: the shortcut dispatches a click on the very button a
// mouse would have pressed, so there is one placement path and no second API.
//
// The key is then pressed twice more with the focus in app chrome — once on a row's own
// control cluster, once on a table-of-contents entry — and the add lands where the author
// left it both times, never at the document end a chrome anchor would have fallen back to.
//
// A real Ctrl+G closes the run (.scratch/section-add-family/05): the section add family's
// third verb gets a key of its own, and this is the check that presses it with real key
// events and reads the section it made straight out of the document — a new top-level
// section at the author's own level, in the same place the band's `+ section: sib` button
// would have put it, with the pointer still nowhere in the page.
//
// Run with `npm run test:chromium:shortcuts`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Page-side reader. Each function runs as its own expression (browser.js serialises the
// function text), so it closes over nothing from this module.
function installHelpersInPage() {
  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  // Everything here is collected by the page, not inferred by the test: the pointer
  // counters are the evidence that no mouse was involved, and the click list is the
  // evidence that the key went through the button.
  const seen = { pointerdown: 0, mousedown: 0, clicks: [], focus: [] };
  document.addEventListener('pointerdown', () => { seen.pointerdown++; }, true);
  document.addEventListener('mousedown', () => { seen.mousedown++; }, true);
  document.addEventListener('click', (event) => {
    const target = event.target.closest ? event.target.closest('[data-action]') : null;
    seen.clicks.push({
      trusted: event.isTrusted,
      action: target ? target.dataset.action : null,
      inAddToolbox: !!(target && target.closest('#evidence > [data-add-toolbox]')),
    });
  }, true);
  document.addEventListener('focusin', () => {
    const el = document.activeElement;
    seen.focus.push(el.tagName + '.' + (el.className || ''));
  }, true);

  window.__sc = {
    seen() {
      return {
        pointerdown: seen.pointerdown,
        mousedown: seen.mousedown,
        clicks: seen.clicks.slice(),
        focus: seen.focus.slice(),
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
     * The comment rows of every section body, read as the words in them and keyed by
     * section path. Rows of one class are told apart by their text, so a run that kept
     * growing from a fixed spot cannot pass for one that grew from the previous add.
     */
    comments() {
      const out = {};
      const walk = (section, path) => {
        const body = section.querySelector(':scope > .ev-body');
        out[path] = [...body.children]
          .filter((child) => child.matches('.ev-comment'))
          .map((child) => child.querySelector(':scope > .ev-comment-text').textContent.trim());
        [...body.querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /** Write a word into the comment field the caret is in, marking one add of the run. */
    write(word) {
      const el = document.activeElement;
      if (!el.matches('.ev-comment-text')) return false;
      el.textContent = word;
      return true;
    },

    /** The document's top-level sections as an author reads them — number, title text, and the
     *  children of the body each one owns — in document order. A section a shortcut made is
     *  empty-titled, which is how the reader tells it from the six the fixture was written with.
     *  (The numbering is the point: `sib` at the top level is a claim about where a number moves.) */
    topLevelNumbering() {
      return [...document.querySelectorAll('#evidence > .ev-section')].map((section) => ({
        number: section.querySelector(':scope > .ev-title > .ev-num')?.textContent || '',
        title: titleOf(section),
        children: [...section.querySelector(':scope > .ev-body').children]
          .map((child) => child.className),
      }));
    },

    /** Where the keyboard focus really is, in terms an assertion can name. */
    active() {
      const el = document.activeElement;
      const comment = el.closest ? el.closest('#evidence .ev-comment') : null;
      const controls = el.closest ? el.closest('#evidence [data-chrome]') : null;
      return {
        tag: el.tagName,
        classes: el.className || '',
        action: el.dataset ? el.dataset.action || null : null,
        inEvidence: !!(el.closest && el.closest('#evidence')),
        inRowChrome: !!controls,
        tocEntry: !!(el.closest && el.closest('#toc-tree .toc-entry')),
        text: (el.textContent || '').trim().slice(0, 40),
        commentIndex: comment ? [...document.querySelectorAll('#evidence .ev-comment')].indexOf(comment) : -1,
        commentField: !!(el.closest && el.closest('.ev-comment-text')) && el.matches('.ev-comment-text'),
        sectionOfFocus: el.closest && el.closest('.ev-section') ? titleOf(el.closest('.ev-section')) : null,
      };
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

/** Real Tab, the only way this check reaches its anchor: the keyboard, no pointer. */
async function pressTab() {
  const key = {
    type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
  };
  await client.send('Input.dispatchKeyEvent', key);
  await client.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  await wait(60);
}

/** A real Ctrl+letter, with the fields every browser sends for one: rawKeyDown then keyUp. */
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
  await wait(180);
}

/** A real Ctrl+M — the `+ comment` shortcut — through the same two key events as every other key here. */
async function pressCtrlM() {
  await pressCtrlKey('m');
}

/** A real Ctrl+G — the `+ section: sib` shortcut of the section add family (spec D7). */
async function pressCtrlG() {
  await pressCtrlKey('g');
}

/**
 * The document gained exactly one comment, at `at` in the body named `path`, and every
 * other body — the fallback target above all — is exactly what it was.
 */
function assertCommentAdded(before, after, path, at, where) {
  assert.deepEqual(Object.keys(after), Object.keys(before), `${where}: the same sections as before`);
  Object.keys(before).forEach((key) => {
    if (key === path) return;
    assert.deepEqual(after[key], before[key], `${where}: "${key}" is untouched`);
  });
  const expected = [...before[path].slice(0, at), 'ev-comment', ...before[path].slice(at)];
  assert.deepEqual(after[path], expected, `${where}: "${path}" gained a comment at position ${at}`);
}

const snapshot = () => evaluate(client, () => window.__sc.snapshot());
const topLevelSections = () => evaluate(client, () => window.__sc.topLevelNumbering());
const words = () => evaluate(client, () => window.__sc.comments()['Test objective']);
const mark = (word) => evaluateExpression(client, `window.__sc.write(${JSON.stringify(word)})`);
const active = () => evaluate(client, () => window.__sc.active());
const seen = () => evaluate(client, () => window.__sc.seen());

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  const start = await snapshot();
  assert.deepEqual(start['Test objective'], ['ev-comment'],
    'the fixture opens with one comment in its first section, well clear of the document end');
  const opened = await words();
  assert.equal(opened.length, 1, 'that comment is the one row this run of shortcuts grows from');
  const ending = await evaluate(client, () => window.__sc.endingPath());
  assert.equal(ending, 'Evidence', 'the ending section this document falls back to is the last one');
  assert.deepEqual(start['Evidence'], ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment'],
    'the ending section starts with five rows, which is where an unanchored add would land');

  const atBoot = await active();
  assert.equal(atBoot.classes, 'ev-text ev-doc-title-text',
    'the page opens with the caret in the document title — nothing in the section tree is anchored');
  const untouched = await seen();
  assert.deepEqual(
    { pointerdown: untouched.pointerdown, mousedown: untouched.mousedown, clicks: untouched.clicks },
    { pointerdown: 0, mousedown: 0, clicks: [] },
    'nothing has clicked or pressed anything in this page yet');

  // 1 — the author reaches a row with the keyboard only. Two real Tabs from the document
  // title land in the first section's comment field, and no mouse is anywhere in sight.
  await pressTab();
  await pressTab();
  const onRow = await active();
  assert.ok(onRow.commentField, 'a real Tab traversal landed the caret in a comment field');
  assert.equal(onRow.commentIndex, 0, "…the document's first comment");
  assert.equal(onRow.sectionOfFocus, 'Test objective', '…which sits in the first section, not at the end');

  // 2 — the shortcut, twice. The first add lands after the Tab-focused comment; the second
  // grows the run from the comment the first one created.
  await pressCtrlM();
  const first = await snapshot();
  assertCommentAdded(start, first, 'Test objective', 1, 'the shortcut after a keyboard-only focus move');
  assert.ok(await mark('one'), 'the caret is in the comment this shortcut created');
  assert.deepEqual(await words(), [opened[0], 'one'],
    'the new comment reads as the row straight below the one the Tab key found');
  await pressCtrlM();
  const second = await snapshot();
  assertCommentAdded(first, second, 'Test objective', 2,
    'the next shortcut grows the run from the comment the previous one created');
  assert.ok(await mark('two'), 'the caret is in the second comment this shortcut created');
  assert.deepEqual(await words(), [opened[0], 'one', 'two'],
    'the second comment reads below the first, not beside the row the Tab key found — '
    + 'each add took the anchor from the comment above it');
  const onNewComment = await active();
  assert.ok(onNewComment.commentField, 'the shortcut left the caret in the comment it created');
  assert.equal(onNewComment.sectionOfFocus, 'Test objective', '…in the same section, and that row is the anchor');

  // 3 — what the page collected while all of that happened. Not one pointer or mouse
  // event, and the only clicks in the document are the app's own untrusted clicks on the
  // add toolbox's `+ comment` button: the key has no placement path of its own.
  const duringShortcuts = await seen();
  assert.deepEqual(
    { pointerdown: duringShortcuts.pointerdown, mousedown: duringShortcuts.mousedown },
    { pointerdown: 0, mousedown: 0 },
    'no pointer and no mouse event was ever seen — this whole path is keyboard only');
  assert.deepEqual(duringShortcuts.clicks,
    [
      { trusted: false, action: 'add-comment', inAddToolbox: true },
      { trusted: false, action: 'add-comment', inAddToolbox: true },
    ],
    'the only clicks in the document are the two the shortcuts dispatched on the toolbox button, neither trusted');

  // 4 — the focus moves onto the row's own control buttons, which are app chrome and name
  // no place of their own: the next key still uses the anchor from the comment field.
  let onChrome = await active();
  for (let presses = 0; presses < 8 && !onChrome.inRowChrome; presses++) {
    await pressTab();
    onChrome = await active();
  }
  assert.ok(onChrome.inRowChrome && onChrome.inEvidence,
    'a real Tab traversal moved the focus onto a control button of the row, which is app chrome');
  assert.deepEqual({ tag: onChrome.tag, action: onChrome.action, commentField: onChrome.commentField },
    { tag: 'BUTTON', action: 'copy', commentField: false },
    '… the copy control of the row itself, so the caret is no longer in a comment field at all');

  const beforeControls = await snapshot();
  await pressCtrlM();
  const afterControls = await snapshot();
  assertCommentAdded(beforeControls, afterControls, 'Test objective', 3,
    'the shortcut from a row control button used the anchor remembered from the comment field');
  assert.ok(await mark('three'), 'the caret is in the comment this shortcut created');
  assert.deepEqual(await words(), [opened[0], 'one', 'two', 'three'],
    'and it joined the bottom of the run, below the comment named "two"');

  // 5 — and the focus moves out of the content into the table of contents panel. A real
  // focus move, still with no pointer: the panel is the last thing in the tab order, so
  // traversing to it by key would pass the document end and anchor there instead, which is
  // not what this step is about.
  await evaluate(client, () => document.querySelector('#toc-tree .toc-entry').focus());
  const onToc = await active();
  assert.ok(onToc.tocEntry, 'the focus really sits on a table-of-contents entry');
  assert.ok(!onToc.inEvidence, '…which is app chrome, outside the evidence root');

  const beforeToc = await snapshot();
  await pressCtrlM();
  const afterToc = await snapshot();
  assertCommentAdded(beforeToc, afterToc, 'Test objective', 4,
    'the shortcut from a table-of-contents entry used the anchor remembered from the last content focus');
  assert.ok(await mark('four'), 'the caret is in the comment this shortcut created');
  assert.deepEqual(await words(), [opened[0], 'one', 'two', 'three', 'four'],
    'one run of five comments, in the order the keys were pressed, in a section that ends nowhere near the document end');

  const focusTrail = await evaluate(client, () => window.__sc.seen().focus.slice(-4));
  assert.equal(focusTrail.at(-1), 'SPAN.ev-text ev-comment-text',
    'the last focus the document saw is the new comment field, not the entry it was pressed from');

  // 6 — the section add family's third verb has a key of its own now, and this is the check
  // that presses it for real (.scratch/section-add-family/05): Ctrl+G, still with the caret
  // on a table-of-contents entry and the anchor still the comment field the Tab key found.
  // `sib` answers for the section holding that anchor — 'Test objective', a top-level one —
  // so the key must put a new top-level section immediately after it, at the author's own
  // level, exactly where the band's own `+ section: sib` button would have put it.
  const beforeSib = await topLevelSections();
  assert.deepEqual(beforeSib.map((section) => section.number), ['1', '2', '3', '4', '5', '6'],
    'the fixture holds six top-level sections, numbered straight through');

  await pressCtrlG();

  const afterSib = await topLevelSections();
  assert.equal(afterSib.length, beforeSib.length + 1, 'one real Ctrl+G made exactly one section');
  const [madeByG] = afterSib.filter((section) => section.title === '');
  assert.ok(madeByG, 'and it is the empty-titled one — the section the key just grew');
  assert.equal(afterSib[1], madeByG,
    'it is the second top-level section: immediately after the section the author was working in, at '
    + 'that section\'s own level, and not one level deeper');
  const theSix = afterSib.filter((section) => section !== madeByG);
  assert.deepEqual(theSix.map((section) => [section.title, section.children]),
    beforeSib.map((section) => [section.title, section.children]),
    'the six sections the fixture was written with kept their titles and their bodies exactly');
  assert.deepEqual(theSix.map((section) => section.number), ['1', '3', '4', '5', '6', '7'],
    'each section below the new one took the next number down, so the numbering holds end to end');
  assert.deepEqual(madeByG.children, [], 'and the new section came out empty, as the tool has always made it');
  const onNewTitle = await active();
  assert.equal(onNewTitle.classes, 'ev-text ev-title-text',
    'the key left the caret typing in the new section\'s title, not in the entry it was pressed from');
  assert.ok(onNewTitle.inEvidence, '…which is inside the document, not in the panel the key was pressed in');

  // 7 — the run of keys, end to end.
  const finalSeen = await seen();
  assert.deepEqual(
    { pointerdown: finalSeen.pointerdown, mousedown: finalSeen.mousedown },
    { pointerdown: 0, mousedown: 0 },
    'still not one pointer or mouse event anywhere in the run');
  assert.deepEqual(finalSeen.clicks,
    [
      ...new Array(4).fill({ trusted: false, action: 'add-comment', inAddToolbox: true }),
      { trusted: false, action: 'add-section-sib', inAddToolbox: true },
    ],
    'every click the page ever received is an untrusted one on a tool of the add toolbox\'s own band — '
    + 'four on its + comment button, one on its + section: sib button — so neither key follows a '
    + 'placement path of its own');

  const settled = await snapshot();
  assert.deepEqual(settled['Test objective'],
    ['ev-comment', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-comment'],
    'four keyboard-only adds, all of them where the author was working');
  assert.deepEqual(settled['Evidence'], ['ev-comment', 'ev-file', 'ev-url', 'ev-shot-row', 'ev-comment'],
    'the ending section never gained a thing');

  console.log('ok — a shortcut with no pointer at all lands at the remembered anchor, from chrome too, '
    + 'and the section family\'s third key grows a sibling section there');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
