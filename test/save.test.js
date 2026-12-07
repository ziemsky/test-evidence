import { latestOperationResult } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  sectionAction,
  loadApp,
  appSource,
  downloadText,
  addFirstSection,
  createFileSystemEnv,
  endAddAction,
  endAddShortcut,
  tick,
} from './helpers.js';

test('boot renders the Save action without mode or status displays — no + section button (0023)', () => {
  const { document } = loadApp();
  const toolbar = document.getElementById('toolbar');
  assert.ok(toolbar, 'toolbar exists');
  assert.ok(toolbar.hasAttribute('data-chrome'), 'toolbar is chrome');
  assert.ok(document.getElementById('save-btn'));
  assert.ok(!document.getElementById('add-section-btn'), 'the toolbar + section button is retired');
  assert.ok(!toolbar.querySelector('.ev-add-section-btn'), 'no + section button in the toolbar');
  assert.equal(document.getElementById('mode-indicator'), null);
  assert.equal(document.getElementById('save-status'), null);
  assert.ok(!document.getElementById('evidence').contains(toolbar), 'toolbar is not inside the evidence root');
});

test('save stays labeled Save when download fallback is active', () => {
  const { document } = loadApp();
  assert.equal(document.getElementById('save-btn').textContent, 'Save');
});

test('save shows Saving... with its glow until an in-place save completes', async () => {
  const fs = createFileSystemEnv();
  const { document, window } = loadApp(undefined, { fs });
  addFirstSection(document);

  window.showDirectoryPicker = () => Promise.resolve(fs.env.pickedDir);

  const save = document.getElementById('save-btn');
  save.click();
  assert.equal(save.textContent, 'Saving...');
  assert.equal(save.classList.contains('has-unsaved-changes'), true);
  assert.equal(save.disabled, true);

  await tick();
  assert.equal(save.textContent, 'Saved');
  assert.equal(save.classList.contains('has-unsaved-changes'), false);
  assert.equal(save.disabled, false);
});

test('clicking Save downloads the whole file named after the file basename', async () => {
  const { document, downloads } = loadApp();
  const section = addFirstSection(document);
  section.querySelector(':scope > h2.ev-title > .ev-title-text').textContent = 'Results';
  document.getElementById('save-btn').click();
  const entry = downloads.find((d) => d.name);
  assert.ok(entry, 'a download happened');
  assert.equal(document.getElementById('save-btn').textContent, 'Saved');
  assert.equal(entry.name, 'index.html');
  const text = await downloadText(entry);
  assert.ok(text.startsWith('<!DOCTYPE html>\n'), 'serialized with doctype');
  assert.ok(text.includes('<main id="evidence">'), 'full document serialized');
  assert.ok(text.includes('Results'), 'evidence content present');
});

test('typed values are included in the saved file as readable plain HTML', async () => {
  const { document, downloads } = loadApp();
  const section = addFirstSection(document);
  for (let i = 0; i < 3; i++) sectionAction(section, 'add-property').click();
  const values = document.querySelectorAll('.ev-prop-value');
  values[0].textContent = 'Firefox 139.0.1';
  values[1].textContent = 'Linux';
  values[2].textContent = 'login flow';
  document.getElementById('save-btn').click();
  const text = await downloadText(downloads.find((d) => d.name));
  assert.ok(text.includes('Firefox 139.0.1'));
  assert.ok(text.includes('Linux'));
  assert.ok(text.includes('login flow'));
});

test('saved file contains no data-chrome elements and no contenteditable attributes', async () => {
  const { document, downloads } = loadApp();
  const section = addFirstSection(document);
  section.querySelector(':scope > h2.ev-title > .ev-title-text').textContent = 'Results';
  sectionAction(section, 'add-property').click();
  section.querySelector(':scope > .ev-body > .ev-property > .ev-prop-key').textContent = 'Tool';
  document.getElementById('save-btn').click();
  const text = await downloadText(downloads.find((d) => d.name));
  // Parse the saved file (scripts not executed) and assert structurally:
  const saved = new JSDOM(text).window.document;
  assert.equal(saved.querySelectorAll('[data-chrome]').length, 0, 'no data-chrome elements');
  assert.equal(saved.querySelectorAll('[contenteditable]').length, 0, 'no contenteditable attributes');
  // and the content is readable, greppable plain HTML:
  assert.ok(text.includes('>Results<') || text.includes('>Results '), 'title visible as plain HTML');
  assert.match(text, />Tool</);
  assert.match(text, /<main id="evidence"/);
});

test('Ctrl+S saves and is preventDefault-ed', async () => {
  const { document, window, downloads } = loadApp();
  const event = new window.KeyboardEvent('keydown', {
    key: 's',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true, 'Ctrl+S preventDefault');
  assert.ok(downloads.find((d) => d.name), 'download happened');
});

test('Cmd+S saves (mac)', async () => {
  const { document, window, downloads } = loadApp();
  document.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true }),
  );
  assert.ok(downloads.find((d) => d.name), 'download happened');
});

test('plain "s" keydown does not save', async () => {
  const { document, window, downloads } = loadApp();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
  assert.equal(downloads.find((d) => d.name), undefined);
});

test('save status shows Downloaded HH:MM:SS after a save', async () => {
  const { document, downloads } = loadApp();
  document.getElementById('save-btn').click();
  assert.ok(downloads.find((d) => d.name));
  assert.match(latestOperationResult(document).message, /^Downloaded \d{2}:\d{2}:\d{2}$/);
});

test('reopening a saved file adopts its content exactly as-is', async () => {
  const first = loadApp();
  const section = addFirstSection(first.document);
  section.querySelector(':scope > h2.ev-title > .ev-title-text').textContent = 'Results';
  sectionAction(section, 'add-property').click();
  section.querySelector(':scope > .ev-body > .ev-property > .ev-prop-value').textContent = 'Brave 138';
  first.document.getElementById('save-btn').click();
  const savedText = await downloadText(first.downloads.find((d) => d.name));

  const second = loadApp(savedText);
  const adopted = second.document.querySelectorAll('.ev-prop-value');
  assert.equal(adopted[0].textContent, 'Brave 138');
  assert.equal(second.document.querySelectorAll('#evidence > .ev-section').length, 1);
  assert.equal(second.document.querySelector('.ev-title-text').textContent, 'Results');
});

// .scratch/toc-current-section/06: the current-section mark is panel chrome.
// The save suite's existing properties (the A4 round trips above) cannot catch
// a leaked marker — a saved marker would come back unchanged on reload and the
// round trip would pass on a corrupted file. So: take one app through every
// rebuild the panel survives — a title keystroke, an add, a delete, and a
// re-nest — with the panel held 120px down its own list, save it with a live
// mark on screen, and compare against the same edits with the panel never
// scrolled at all.

const TEMPLATE_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>';

const SECTION = (title) =>
  `<section class="ev-section">
    <h2 class="ev-title"><span class="ev-text ev-title-text">${title}</span></h2>
    <div class="ev-body"></div>
  </section>`;

const SECTIONS = 12;

/** Twelve top-level sections — a tree long enough for the panel to scroll. */
function flatMain() {
  const source = appSource();
  assert.ok(source.includes(TEMPLATE_MAIN), 'the template main is the expected seam');
  const inner = Array.from({ length: SECTIONS }, (_, i) => SECTION(`S${i + 1}`)).join('');
  return source.replace(TEMPLATE_MAIN, `<main id="evidence">${inner}</main>`);
}

/**
 * Paint the panel at the prototype level: a tree rebuild re-creates the panel,
 * so boxes stamped on the outgoing one are gone when the app marks the new one.
 * A section title no test has positioned sits far below the reference line, so
 * a section the app creates mid-test never becomes the current one by accident.
 * The panel still reports no overflow, so its reveal leaves the offset alone
 * (the Chromium harness is where a real reveal is pinned).
 */
function paintPanel(window) {
  window.HTMLElement.prototype.getClientRects = () => [
    { top: 0, bottom: 800, left: 0, right: 240, toJSON: () => ({}) },
  ];
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const top = this.classList && this.classList.contains('ev-title') ? 1000000 : 0;
    return { top, bottom: top + 20, left: 0, right: 240, width: 240, height: 20, toJSON: () => ({}) };
  };
}

/** 100px apart: 6 S6's title is 12px past the 56px line, 7 S7's is 88px short of it. */
const flatTops = () => Array.from({ length: SECTIONS }, (_, i) => 100 * i - 456);

const topLevel = (document) => [...document.querySelectorAll('#evidence > .ev-section')];
const markedEntries = (document) => [...document.querySelectorAll('#toc-tree [aria-current]')];

/**
 * One reader's session: mark established, document and panel optionally
 * scrolled, then the four edits that rebuild the tree, then Save. Returns the
 * saved bytes and the mark that was live at the moment of saving.
 */
async function readThenSave({ scrolled, deep = 0 }) {
  const { document, window, downloads } = loadApp(flatMain());
  paintPanel(window);
  if (deep) {
    // jsdom does not implement window.scrollTo, so the reader's depth in the
    // document is held directly. It is inert for the mark (the positions come
    // from the stubs below) and it must be inert for the bytes too: the file
    // stores no scroll state of any kind.
    Object.defineProperty(window, 'scrollY', { value: deep, configurable: true });
    Object.defineProperty(window, 'pageYOffset', { value: deep, configurable: true });
  }
  topLevel(document).forEach((section, i) => {
    section.querySelector(':scope > .ev-title').getBoundingClientRect = () => ({
      top: flatTops()[i],
      toJSON: () => ({}),
    });
  });
  window.dispatchEvent(new window.Event('scroll'));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(
    markedEntries(document).map((e) => e.textContent.trim()),
    ['6 S6'],
    'the reader is inside 6 S6 before the edits',
  );

  if (scrolled) document.getElementById('toc-panel').scrollTop = 120;
  window.confirm = () => true;

  const title = topLevel(document)[5].querySelector(':scope > .ev-title > .ev-title-text');
  title.textContent = 'S6 x';
  title.dispatchEvent(new window.Event('input', { bubbles: true }));
  sectionAction(topLevel(document)[1], 'add-section-sub').click();
  sectionAction(topLevel(document)[1], 'delete').click();
  assert.ok(
    window.__evidence.moveElement(topLevel(document)[1], topLevel(document)[4].querySelector(':scope > .ev-body'), null),
    'the re-nest lands',
  );
  const live = markedEntries(document);
  assert.equal(live.length, 1, 'exactly one live mark at the moment of saving');
  assert.equal(live[0].textContent.trim(), '4 S6 x', 'the settled label of the section being read — renumbered twice by the edits, retitled by the keystroke');

  document.getElementById('save-btn').click();
  const text = await downloadText(downloads.find((d) => d.name));
  return { text, live: live.map((e) => e.textContent.trim()) };
}

test('the current-section mark never reaches the saved bytes, across every kind of tree rebuild', async () => {
  const read = await readThenSave({ scrolled: true });
  const saved = new JSDOM(read.text).window.document;
  assert.equal(saved.querySelectorAll('[aria-current]').length, 0, 'no current-entry marker in the bytes');
  assert.equal(saved.querySelectorAll('[data-action="toc-goto"]').length, 0, 'and no TOC entry for it to sit on');
  assert.equal(saved.getElementById('toc-panel'), null, 'no panel at all');

  const untouched = await readThenSave({ scrolled: false });
  assert.deepEqual(untouched.live, read.live, 'the same session showed the same mark');
  assert.equal(
    read.text,
    untouched.text,
    'and the bytes are identical whether or not the reader scrolled the panel',
  );

  // The spec's wording: a reader deep in the DOCUMENT, deep in the list, with a
  // live mark on screen, still saves to the bytes of a session that was never
  // scrolled anywhere. Nothing about where the reader is reaches the file.
  const deepRead = await readThenSave({ scrolled: true, deep: 3000 });
  assert.deepEqual(deepRead.live, read.live, 'deep in the document, the same mark was live at the moment of saving');
  assert.equal(
    deepRead.text,
    untouched.text,
    'and a session 3000px into the document and 120px down its TOC list saves byte-identically to one at the top of both',
  );
});

// .scratch/focus-anchored-adds/11 (spec Testing Decisions, "Save invariance"): the focus
// anchor an add grows from is script state and nothing else, so a save taken after an
// anchored add differs from one taken before it by the added element — no anchor marker,
// no focus attribute, no extra wrapper. The round trips above cannot catch a leak: a
// saved marker comes back untouched and the property passes on a corrupted document. So
// the bytes are compared directly, and the marker shapes that comparison rules out are
// named by scanning the saved document's own evidence root — searching the whole file for
// "focus" would prove nothing, since the app's inline script and stylesheet say it.
// Ticket 02 pinned the same property in test/focus-anchored-comment-add.test.js for a
// single-section document, scanning an enumerated list of marker selectors in the live DOM.
// This is the save suite's own version, asked for by ticket 11: it compares the bytes of a
// document whose anchor and fallback are different *sections*, and it scans every attribute
// and class name in the saved root instead of a list someone had to think of.

/**
 * A document built only through the app's own tools: a top-level "Working" section with
 * two comments, and a second top-level "Ends" section that holds a "Deep" subsection with
 * a comment of its own. An add anchored on the first comment lands inside "Working", while
 * today's fallback walks to the deepest trailing subsection, "Deep" — so the check can
 * tell an anchored add from a fallback one by which body grew, and say which one it is.
 */
function anchoredScenario() {
  const app = loadApp();
  const { document, window } = app;
  const working = addFirstSection(document);
  working.querySelector(':scope > .ev-title > .ev-title-text').textContent = 'Working';
  sectionAction(working, 'add-comment').click();
  sectionAction(working, 'add-comment').click();
  const [anchored, following] = [...working.querySelectorAll(':scope > .ev-body > .ev-comment')];
  anchored.querySelector(':scope > .ev-comment-text').textContent = 'first';
  following.querySelector(':scope > .ev-comment-text').textContent = 'second';

  endAddAction(document, 'add-section-top');
  const ends = [...document.querySelectorAll('#evidence > .ev-section')][1];
  ends.querySelector(':scope > .ev-title > .ev-title-text').textContent = 'Ends';
  sectionAction(ends, 'add-section-sub').click();
  const deep = ends.querySelector(':scope > .ev-body > .ev-section');
  deep.querySelector(':scope > .ev-title > .ev-title-text').textContent = 'Deep';
  sectionAction(deep, 'add-comment').click();
  deep.querySelector(':scope > .ev-body > .ev-comment > .ev-comment-text').textContent = 'deep';
  return { ...app, working, ends, deep, anchored };
}

const bodyOf = (section) => section.querySelector(':scope > .ev-body');
const classList = (element) => [...element.children].map((child) => child.className);

/** Every attribute or class in the saved document's own evidence root that smells of an anchor. */
const anchorSmells = (savedDocument) => [...savedDocument.getElementById('evidence').querySelectorAll('*')]
  .flatMap((element) => [
    ...[...element.attributes]
      .filter((attribute) => /anchor|focus/i.test(attribute.name))
      .map((attribute) => `${element.tagName}.${element.className}[${attribute.name}]`),
    ...[...element.classList]
      .filter((name) => /anchor|focus/i.test(name))
      .map((name) => `${element.tagName}.${element.className}.${name}`),
  ]);

test('an anchored add changes the saved bytes by the added element and by nothing else', async () => {
  const scene = anchoredScenario();
  const { document, downloads } = scene;

  document.getElementById('save-btn').click();
  const before = await downloadText(downloads.at(-1));

  scene.anchored.querySelector(':scope > .ev-comment-text').focus();
  endAddShortcut(document.defaultView, 'add-comment', document.activeElement);
  assert.deepEqual(
    classList(bodyOf(scene.working)),
    ['ev-comment', 'ev-comment', 'ev-comment'],
    'the comment landed immediately after the focused row, away from the document end',
  );
  assert.deepEqual(classList(bodyOf(scene.deep)), ['ev-comment'], 'the ending subsection gained nothing');

  document.getElementById('save-btn').click();
  const after = await downloadText(downloads.at(-1));

  // One exact string swapped for two: the focused comment and the comment added after it.
  // No marker, no reordered sibling, no extra wrapper, and no second add somewhere else.
  const focusedRow = '<div class="ev-comment"><span class="ev-text ev-comment-text">first</span></div>';
  const addedRow = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';
  assert.equal(before.split(focusedRow).length - 1, 1, 'the focused row appears once in the pre-add bytes');
  assert.equal(after, before.replace(focusedRow, focusedRow + addedRow),
    'the saved bytes differ from the pre-add bytes by the added comment, and by nothing else');

  const saved = new JSDOM(after).window.document;
  assert.deepEqual(anchorSmells(saved), [],
    'no anchor marker, focus attribute or anchor class anywhere in the saved evidence root');
});

test('a reopened document remembers no anchor, so its first add takes the fallback', async () => {
  const scene = anchoredScenario();
  const { document } = scene;

  // Save while a row in the middle of the document holds focus, so a remembered anchor —
  // or anything that stands for one — would have had every chance to be written down.
  scene.anchored.querySelector(':scope > .ev-comment-text').focus();
  assert.equal(document.activeElement,
    scene.anchored.querySelector(':scope > .ev-comment-text'),
    'the mid-document row really holds focus at the moment of saving');
  document.getElementById('save-btn').click();
  const saved = await downloadText(scene.downloads.at(-1));
  assert.deepEqual(anchorSmells(new JSDOM(saved).window.document), [],
    'a save taken while a row holds focus writes nothing about that focus into the file');

  // The app's genuine reopen path: one fresh load of the saved file, not the save →
  // reload → save round trip the header above says out loud is not sufficient here.
  const reopened = loadApp(saved);
  const titleField = reopened.document.querySelector('.ev-doc-title-text');
  assert.equal(reopened.document.activeElement, titleField,
    'opening a document focuses its title, which holds nothing in the section tree');

  const working = [...reopened.document.querySelectorAll('#evidence > .ev-section')][0];
  const ends = [...reopened.document.querySelectorAll('#evidence > .ev-section')][1];
  const deep = ends.querySelector(':scope > .ev-body > .ev-section');
  assert.deepEqual(
    [...working.querySelectorAll(':scope > .ev-body > .ev-comment')].map((row) =>
      row.querySelector(':scope > .ev-comment-text').textContent),
    ['first', 'second'],
    'the row the anchor was sitting on survived the save and is still mid-document',
  );

  endAddShortcut(reopened.window, 'add-comment', reopened.document.activeElement);

  assert.deepEqual(classList(bodyOf(working)), ['ev-comment', 'ev-comment'],
    'the reopened document added nothing beside the row that came back from the file');
  assert.deepEqual(classList(bodyOf(deep)), ['ev-comment', 'ev-comment'],
    'the first add after a reload went to the ending subsection, the fallback');
});
