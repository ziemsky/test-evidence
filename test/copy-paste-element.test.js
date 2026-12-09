import { latestOperationResult } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  sectionAction,
  loadApp,
  loadAppWithBody,
  addFirstSection,
  appSource,
  downloadText,
  waitFor,
  assertCaretAtEnd,
  screenStyles,
  stylesheetRule,
} from './helpers.js';

// .scratch/section-add-family/01: every check here presses copy, copy-element, paste-after or
// paste-here and reads where the pasted content landed, so the document it starts from has to be
// a document the check can see, not one assembled by clicking the `+` tools this feature moves
// (.scratch/section-add-family/03, 04 and 07). Each starting section and row below is authored
// markup booted through the one existing fixture seam — `appSource().replace(BOOT_MAIN, …)`, the
// seam `loadAppWithBody` is built on and which the picture checks at the bottom of this file
// already use — and each check reads its rows out of the booted document. The markup is the very
// body each fixture used to build with a section toolbox's `+ comment` / `+ code` / `+ property`
// or the add toolbox's `+ section`: same elements, same body order (a section toolbox's content
// adds *head* the body, so the clicked rows ended up in the reverse of the click order), same
// depths, same empty titles. The app stamps the same inline row chrome on an authored row as on a
// clicked one, which is why the locked `rowActions` tables below read unchanged.
//
// One starting row is deliberately left clicked: the URL row of
// 'pasting a URL row opens its editor with the caret at the end'. That click creates the very
// element the check copies, and it is `+ url` alone that gives the row both the inline
// copy-element tool the check presses and the editing state whose commit the copy reads — an
// authored `.ev-url` boots with neither. Its comment row sits behind it in the body only because
// the `+ comment` click heads the body, so that click and the row's order travel together and the
// pair stays as it was.
const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

const commentRow = (text = '') =>
  `<div class="ev-comment"><span class="ev-text ev-comment-text">${text}</span></div>`;

const codeRow = (text = '', softWrap = false) =>
  `<div class="ev-code"${softWrap ? ' data-soft-wrap=""' : ''}>` +
  `<span class="ev-text ev-code-text">${text}</span></div>`;

const propertyRow = (key = '', value = '') =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>` +
  `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;

/** The app booted over a document whose top-level sections are `sections`, in body order. */
function bootOver(sections) {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(
    BOOT_MAIN,
    '<main id="evidence"><h1 class="ev-doc-title">' +
    '<span class="ev-text ev-doc-title-text"></span></h1>' + sections + '</main>',
  );
}

/** The booted document's top-level sections, in body order. */
const topLevelSections = (document) => [...document.querySelectorAll('#evidence > .ev-section')];

/** One untitled section whose body holds `rows`. */
const oneSection = (rows = '') => authored('', rows);

/** One untitled section holding one comment row of `text` — the row most checks copy. */
const commentSection = (text = '') => oneSection(commentRow(text));

/** The own body children of a booted section, as class names: the authored shape it claims. */
const bodyClasses = (section) =>
  [...section.querySelectorAll(':scope > .ev-body > *')].map((el) => el.className);

function bodyRows(section) {
  return [...section.querySelectorAll(':scope > .ev-body > .ev-comment, :scope > .ev-body > .ev-code, :scope > .ev-body > .ev-property')];
}

function rowActions(row) {
  return [...row.querySelectorAll(':scope > .ev-controls button')].map((button) => button.dataset.action);
}

function copyElement(row) {
  sectionAction(row, 'copy-element').click();
}

function pasteAfter(row) {
  sectionAction(row, 'paste-after').click();
}

function pasteHere(section) {
  sectionAction(section, 'paste-here').click();
}

function nativeClipboardData() {
  const values = new Map();
  return {
    types: [],
    setData(type, value) {
      values.set(type, value);
      if (!this.types.includes(type)) this.types.push(type);
    },
    getData(type) {
      return values.get(type) || '';
    },
  };
}

function runNativeCopy(window) {
  const clipboardData = nativeClipboardData();
  window.document.execCommand = (command) => {
    assert.equal(command, 'copy');
    const event = new window.Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    window.document.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return clipboardData;
}

function runNativePaste(window, clipboardData, target = window.document) {
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  target.dispatchEvent(event);
  return event;
}

test('supported rows expose copy element and system paste targets without a local copy', () => {
  const { document } = loadApp(bootOver(oneSection(propertyRow() + codeRow() + commentRow())));
  const [section] = topLevelSections(document);

  const rows = bodyRows(section);
  assert.deepEqual(bodyClasses(section), ['ev-property', 'ev-code', 'ev-comment'],
    'the authored body holds the property, code and comment rows in the order the three clicks left them');
  assert.deepEqual(rows.map(rowActions), [
    // 0108 (SPEC §29): comment and code legacy chrome mirror the row toolbox.
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'copy', 'copy-element', 'paste-after', 'delete'],
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'soft-wrap', 'copy', 'copy-element', 'paste-after', 'delete'],
    // 0107 (SPEC §29): the property row's legacy chrome mirrors its shared
    // toolbox — the section add family leads, then the six content adds.
    ['add-section-top', 'add-section-sub', 'add-section-sib',
      'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
      'copy', 'copy-element', 'paste-after', 'delete'],
  ]);
  assert.equal(document.querySelectorAll('[data-action="paste-after"]').length, 4,
    'rows and sections expose system paste-after targets before a local copy');
  assert.ok(sectionAction(section, 'paste-here'));

  copyElement(rows[0]);

  assert.equal(document.querySelectorAll('[data-action="paste-after"]').length, 4);
  assert.ok(sectionAction(section, 'paste-here'));
  assert.match(latestOperationResult(document).message, /Copy ready — press Ctrl\/Cmd\+C/);
});

test('copy element snapshots authored content independently and pastes across row types', () => {
  const { document } = loadApp(bootOver(
    oneSection(propertyRow('Browser', 'Firefox')) + oneSection(commentRow()),
  ));
  const [sourceSection, targetSection] = topLevelSections(document);
  const source = sourceSection.querySelector('.ev-property');
  assert.deepEqual(bodyClasses(targetSection), ['ev-comment'],
    'the authored destination is the second section, holding the one comment row the paste lands after');
  copyElement(source);

  source.querySelector('.ev-prop-key').textContent = 'Changed';
  source.querySelector('.ev-prop-value').textContent = 'Later';
  sectionAction(source, 'delete').click();

  const target = targetSection.querySelector('.ev-comment');
  pasteAfter(target);
  const pasted = target.nextElementSibling;
  assert.ok(pasted.matches('.ev-property'));
  assert.equal(pasted.querySelector('.ev-prop-key').textContent, 'Browser');
  assert.equal(pasted.querySelector('.ev-prop-value').textContent, 'Firefox');
  assert.equal(document.activeElement, pasted.querySelector('.ev-prop-key'));
  assertCaretAtEnd(pasted.querySelector('.ev-prop-key'));
  assert.match(latestOperationResult(document).message, /^Pasted element \d{2}:\d{2}:\d{2}$/);
});

test('pasting a text row places the caret after its existing content', () => {
  const { document } = loadApp(bootOver(commentSection('Copied comment')));
  const [section] = topLevelSections(document);
  const source = section.querySelector('.ev-comment');
  copyElement(source);

  pasteAfter(source);
  const pasted = source.nextElementSibling.querySelector('.ev-comment-text');
  assert.equal(document.activeElement, pasted);
  assert.equal(pasted.textContent, 'Copied comment');
  assertCaretAtEnd(pasted);
});

test('pasting a URL row opens its editor with the caret at the end', () => {
  // Left built by clicking, on purpose (see the note at the top of this file): `+ url` creates
  // the very row this check copies, and it is that click which gives the row the inline
  // copy-element tool the copy is pressed through and the editing state whose later click commits
  // the URL the copy then snapshots. `+ comment` follows it because a section toolbox's add heads
  // the body, which is what leaves the comment first and the URL row second; authoring either row
  // would move one of them, so the pair stays as the clicks made it — [comment, url].
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-url').click();
  const source = section.querySelector('.ev-url');
  const sourceInputs = source.querySelector('.ev-url-input');
  sourceInputs.value = 'https://example.test/path';
  source.querySelector('.ev-text-input').value = 'Example';
  sectionAction(section, 'add-comment').click();
  const target = section.querySelector('.ev-comment');

  copyElement(source);
  pasteAfter(target);

  const pasted = target.nextElementSibling;
  const pastedInput = pasted.querySelector('.ev-url-input');
  assert.ok(pasted.matches('.ev-url[data-editing]'));
  assert.equal(document.activeElement, pastedInput);
  assert.equal(pastedInput.value, 'https://example.test/path');
  assertCaretAtEnd(pastedInput);
});

test('copy element uses native copy data without asynchronous clipboard access', () => {
  const sourceApp = loadApp(bootOver(commentSection('from another document')));
  let writes = 0;
  let reads = 0;
  sourceApp.window.navigator.clipboard = {
    write() { writes++; return Promise.reject(new Error('async write must not run')); },
    writeText() { writes++; return Promise.reject(new Error('async write must not run')); },
    read() { reads++; return Promise.reject(new Error('async read must not run')); },
    readText() { reads++; return Promise.reject(new Error('async read must not run')); },
  };
  const clipboardData = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  const source = sourceSection.querySelector('.ev-comment');
  copyElement(source);

  assert.ok(clipboardData.types.includes('web application/x-test-evidence-element+json'));
  assert.match(clipboardData.getData('text/plain'), /^test-evidence-element\/v1:/);
  assert.equal(writes, 0);
  assert.equal(reads, 0);
});

test('cross-document paste consumes one armed target and does not repeat on native paste', async () => {
  const sourceApp = loadApp(bootOver(commentSection('from another document')));
  const sourceClipboard = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  const source = sourceSection.querySelector('.ev-comment');
  copyElement(source);

  const destinationApp = loadApp(bootOver(commentSection('destination')));
  let reads = 0;
  destinationApp.window.navigator.clipboard = {
    read() { reads++; return Promise.reject(new Error('async read must not run')); },
    readText() { reads++; return Promise.reject(new Error('async read must not run')); },
  };
  const destinationSection = topLevelSections(destinationApp.document)[0];
  const target = destinationSection.querySelector('.ev-comment');
  pasteAfter(target);

  assert.equal(destinationSection.querySelectorAll('.ev-comment').length, 1);
  assert.match(latestOperationResult(destinationApp.document).message, /Ctrl\/Cmd\+V/);
  assert.equal(target.querySelector('[data-action="paste-after"]').getAttribute('data-clipboard-target'), 'paste-after');

  destinationApp.document.getElementById('save-btn').click();
  const saved = await downloadText(destinationApp.downloads.find((entry) => entry.name));
  assert.equal(new JSDOM(saved).window.document.querySelector('[data-clipboard-target]'), null);

  const firstPaste = runNativePaste(destinationApp.window, sourceClipboard);
  await waitFor(() => destinationSection.querySelectorAll('.ev-comment').length === 2);
  assert.equal(firstPaste.defaultPrevented, true);
  assert.equal(target.nextElementSibling.querySelector('.ev-comment-text').textContent, 'from another document');
  assert.equal(destinationApp.document.activeElement, target.nextElementSibling.querySelector('.ev-comment-text'));
  assert.equal(target.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false);
  assert.equal(reads, 0);

  runNativePaste(destinationApp.window, sourceClipboard);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(destinationSection.querySelectorAll('.ev-comment').length, 2);
  assert.equal(reads, 0);
});

test('a local row snapshot is consumed once so the next target accepts external content', async () => {
  const sourceApp = loadApp(bootOver(commentSection('external content')));
  const sourceClipboard = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  copyElement(sourceSection.querySelector('.ev-comment'));

  const destinationApp = loadApp(bootOver(oneSection(commentRow() + commentRow())));
  const destinationSection = topLevelSections(destinationApp.document)[0];
  const [localSource, externalTarget] = destinationSection.querySelectorAll('.ev-comment');
  assert.equal(destinationSection.querySelectorAll(':scope > .ev-body > .ev-comment').length, 2,
    'the authored body holds the two comment rows this check arms one after the other');
  localSource.querySelector('.ev-comment-text').textContent = 'local content';
  copyElement(localSource);

  pasteAfter(localSource);
  assert.equal(destinationSection.querySelectorAll('.ev-comment').length, 3);
  assert.equal(destinationApp.document.querySelectorAll('[data-clipboard-source]').length, 0);

  pasteAfter(externalTarget);
  assert.equal(destinationSection.querySelectorAll('.ev-comment').length, 3,
    'a consumed local snapshot is not pasted a second time');
  assert.equal(externalTarget.querySelector('[data-action="paste-after"]').getAttribute('data-clipboard-target'), 'paste-after');
  assert.match(latestOperationResult(destinationApp.document).message, /Ctrl\/Cmd\+V/);

  runNativePaste(destinationApp.window, sourceClipboard);
  await waitFor(() => destinationSection.querySelectorAll('.ev-comment').length === 4);
  assert.equal(externalTarget.nextElementSibling.querySelector('.ev-comment-text').textContent, 'external content');

  pasteAfter(externalTarget);
  assert.equal(externalTarget.querySelector('[data-action="paste-after"]').getAttribute('data-clipboard-target'), 'paste-after');
});

test('an incompatible local target preserves the snapshot for a compatible retry', () => {
  const { document } = loadApp(bootOver(commentSection('local content')));
  const [section] = topLevelSections(document);
  const comment = section.querySelector('.ev-comment');
  copyElement(comment);

  sectionAction(section, 'paste-after').click();
  assert.equal(section.querySelectorAll('.ev-comment').length, 1);
  assert.equal(latestOperationResult(document).message, 'Paste failed — rows can only paste after a row');

  pasteAfter(comment);
  assert.equal(section.querySelectorAll('.ev-comment').length, 2);
  assert.equal(comment.nextElementSibling.querySelector('.ev-comment-text').textContent, 'local content');
});

test('text fallback parsing, target changes, and Escape cancellation are safe', async () => {
  const sourceApp = loadApp(bootOver(commentSection('fallback content')));
  const sourceClipboard = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  copyElement(sourceSection.querySelector('.ev-comment'));

  const destinationApp = loadApp(bootOver(oneSection(codeRow() + commentRow())));
  const destinationSection = topLevelSections(destinationApp.document)[0];
  const target = destinationSection.querySelector('.ev-comment');
  const otherTarget = destinationSection.querySelector('.ev-code');
  assert.deepEqual(bodyClasses(destinationSection), ['ev-code', 'ev-comment'],
    'the authored body holds the code row ahead of the comment row, the order the two clicks left');
  pasteAfter(target);
  assert.equal(target.querySelector('[data-action="paste-after"]').getAttribute('data-clipboard-target'), 'paste-after');
  pasteAfter(otherTarget);
  assert.equal(target.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false);
  assert.equal(otherTarget.querySelector('[data-action="paste-after"]').getAttribute('data-clipboard-target'), 'paste-after');
  destinationApp.document.dispatchEvent(new destinationApp.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(otherTarget.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false);

  pasteAfter(target);
  const fallback = nativeClipboardData();
  fallback.setData('text/plain', sourceClipboard.getData('text/plain'));
  runNativePaste(destinationApp.window, fallback);
  await waitFor(() => destinationSection.querySelectorAll('.ev-comment').length === 2);

  const invalidApp = loadApp(bootOver(commentSection()));
  const invalidSection = topLevelSections(invalidApp.document)[0];
  const secondTarget = invalidSection.querySelector('.ev-comment');
  pasteAfter(secondTarget);
  const malformed = nativeClipboardData();
  malformed.setData('text/plain', 'test-evidence-element/v1:{"not":"valid"}');
  const malformedPaste = runNativePaste(invalidApp.window, malformed);
  assert.equal(malformedPaste.defaultPrevented, true);
  assert.equal(invalidSection.querySelectorAll('.ev-comment').length, 1);
  assert.equal(secondTarget.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false);

  runNativePaste(invalidApp.window, sourceClipboard);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(invalidSection.querySelectorAll('.ev-comment').length, 1,
    'an invalid external paste requires a new target before a later paste');
});

test('structured fallback is not inserted into an editable without an armed target', () => {
  const sourceApp = loadApp(bootOver(commentSection('external content')));
  const sourceClipboard = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  const source = sourceSection.querySelector('.ev-comment');
  copyElement(source);

  const destinationApp = loadApp(bootOver(commentSection('keep this text')));
  const destinationSection = topLevelSections(destinationApp.document)[0];
  const field = destinationSection.querySelector('.ev-comment-text');
  const paste = runNativePaste(destinationApp.window, {
    types: ['text/plain'],
    getData(type) {
      return type === 'text/plain' ? sourceClipboard.getData('text/plain') : '';
    },
  }, field);

  assert.equal(paste.defaultPrevented, true);
  assert.equal(field.textContent, 'keep this text');
});

test('paste after consumes the local snapshot and paste here requires a new copy', () => {
  const raw = '  first line\n\n\tlast line\n';
  const { document } = loadApp(bootOver(
    oneSection(codeRow(raw, true)) + oneSection() + oneSection(),
  ));
  const [section, , emptySection] = topLevelSections(document);
  const source = section.querySelector('.ev-code');
  assert.equal(source.querySelector('.ev-code-text').textContent, raw,
    'the authored code row carries the raw text, soft-wrap marked on, that gets copied');
  assert.equal(topLevelSections(document).length, 3,
    'the authored document is the code section plus the two empty sections the add toolbox used to add');
  copyElement(source);

  pasteAfter(source);
  pasteAfter(source);
  const copies = [...section.querySelectorAll(':scope > .ev-body > .ev-code')];
  assert.equal(copies.length, 2);
  assert.deepEqual(copies.map((row) => row.querySelector('.ev-code-text').textContent), [raw, raw]);
  assert.ok(copies.every((row) => row.hasAttribute('data-soft-wrap')));
  assert.equal(sectionAction(source, 'paste-after').getAttribute('data-clipboard-target'), 'paste-after');

  copyElement(source);
  pasteHere(emptySection);
  assert.equal(emptySection.querySelectorAll(':scope > .ev-body > .ev-code').length, 1);
  assert.equal(document.activeElement, emptySection.querySelector('.ev-code-text'));
  assert.equal(document.querySelectorAll('.ev-code').length, 3);
});

test('next copy element replaces the local fallback, and external copy is unchanged', async () => {
  const { window, document } = loadApp(bootOver(
    oneSection(propertyRow('Key', 'property value') + commentRow('comment text')),
  ));
  const [section] = topLevelSections(document);
  const comment = section.querySelector('.ev-comment');
  const property = section.querySelector('.ev-property');
  assert.deepEqual(bodyClasses(section), ['ev-property', 'ev-comment'],
    'the authored body holds the property row ahead of the comment row, the order the two clicks left');
  const external = [];
  window.navigator.clipboard = { writeText: (text) => { external.push(text); return Promise.resolve(); } };

  copyElement(comment);
  copyElement(property);
  external.length = 0;
  pasteAfter(comment);
  assert.equal(comment.nextElementSibling.matches('.ev-property'), true);
  assert.equal(comment.nextElementSibling.querySelector('.ev-prop-value').textContent, 'property value');

  sectionAction(property, 'copy').click();
  await Promise.resolve();
  assert.deepEqual(external, ['property value']);

});

test('pasted rows are ordinary saved content and reopen without copied chrome', async () => {
  const first = loadApp(bootOver(commentSection('line one\nline two')));
  const [section] = topLevelSections(first.document);
  const source = section.querySelector('.ev-comment');
  copyElement(source);
  pasteAfter(source);
  const pasted = source.nextElementSibling;
  first.document.getElementById('save-btn').click();
  const saved = await downloadText(first.downloads.find((entry) => entry.name));
  const savedDocument = new JSDOM(saved).window.document;
  assert.equal(savedDocument.querySelectorAll('[data-chrome]').length, 0);
  assert.equal(savedDocument.querySelectorAll('[data-action="copy-element"]').length, 0);
  assert.equal(savedDocument.querySelectorAll('.ev-comment-text').length, 2);
  assert.equal([...savedDocument.querySelectorAll('.ev-comment-text')].at(-1).textContent, 'line one\nline two');

  const reopened = loadApp(saved);
  assert.equal(reopened.document.querySelectorAll('.ev-comment').length, 2);
  assert.equal(reopened.document.querySelectorAll('.ev-comment-text')[1].textContent, 'line one\nline two');
  assert.ok(reopened.document.querySelector('[data-action="paste-after"]'));
  assert.equal(pasted.querySelector('.ev-comment-text').textContent, 'line one\nline two');
});

test('an armed external paste shows guidance at its insertion point and moves when retargeted', () => {
  const { document } = loadApp(bootOver(commentSection()));
  const [section] = topLevelSections(document);
  const target = section.querySelector('.ev-comment');

  pasteAfter(target);

  let cue = document.querySelector('.ev-paste-target-pending');
  assert.ok(cue, 'arming an external target shows a status placeholder');
  assert.equal(cue.textContent, 'Press Ctrl+V to paste from clipboard');
  assert.equal(target.nextElementSibling, cue, 'paste-after places the cue immediately after its row');
  assert.ok(cue.hasAttribute('data-chrome'), 'the cue is temporary document chrome');
  assert.equal(target.querySelector('[data-action="paste-after"]').dataset.clipboardTarget, 'paste-after');

  pasteHere(section);

  cue = document.querySelector('.ev-paste-target-pending');
  assert.equal(section.querySelector(':scope > .ev-body').lastElementChild, cue,
    'paste-here moves the cue to the end of the selected section body');
  assert.equal(target.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false,
    'retargeting clears the previous destination marker');
  assert.equal(sectionAction(section, 'paste-here').dataset.clipboardTarget, 'paste-here');
});

test('armed paste guidance spans the content panel and adapts its shortcut for macOS', () => {
  const { document } = loadApp(bootOver(oneSection()));
  const [section] = topLevelSections(document);
  pasteHere(section);
  const cue = document.querySelector('.ev-paste-target-pending');
  assert.equal(cue.textContent, 'Press Ctrl+V to paste from clipboard');

  const styles = stylesheetRule(screenStyles(), '.ev-paste-target-pending');
  assert.match(styles, /box-sizing:\s*border-box/);
  assert.match(styles, /width:\s*100%/);
  assert.match(styles, /border:\s*1px dashed/);
  assert.match(styles, /border-radius:\s*6px/);
  assert.match(styles, /text-align:\s*center/);

  const mac = loadApp(bootOver(oneSection()), {
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'MacIntel' });
    },
  });
  const [macSection] = topLevelSections(mac.document);
  pasteHere(macSection);
  assert.equal(mac.document.querySelector('.ev-paste-target-pending').textContent,
    'Press ⌘+V to paste from clipboard');
});

// ---------------------------------------------------------------------
// Paste after a picture (0051, SPEC §23): the pasted content sits right after
// the picture whose tool was pressed, so a row with pictures behind the
// pressed one splits in two around it.
// ---------------------------------------------------------------------

/** Authored markup for one screenshot row of `count` pictures. */
function shotRowMarkup(count, attributes = '') {
  const shots = Array.from({ length: count }, (unused, index) =>
    `<div class="ev-screenshot"><img class="ev-img" src="assets/shot${index + 1}.png"></div>`);
  return `<div class="ev-shot-row"${attributes}>${shots.join('')}</div>`;
}

/** A section holding one comment followed by one screenshot row. */
function loadShotTargetApp(rowMarkup) {
  const app = loadAppWithBody(
    '<div class="ev-comment"><span class="ev-text ev-comment-text">Copied note</span></div>' +
    rowMarkup,
  );
  app.body = app.document.querySelector('#evidence > .ev-section > .ev-body');
  app.comment = app.body.querySelector(':scope > .ev-comment');
  app.rowShots = (row) => [...row.querySelectorAll(':scope > .ev-screenshot')];
  // The comment stays put; every check reads the content that moved.
  app.contentChildren = () => [...app.body.children].filter((el) => el !== app.comment);
  return app;
}

test('paste after a picture splits its row so the element follows that picture', () => {
  const app = loadShotTargetApp(shotRowMarkup(3, ' data-valign="middle" data-halign="right"'));
  const { document } = app;
  const row = app.body.querySelector(':scope > .ev-shot-row');
  const shots = app.rowShots(row);
  assert.equal(shots.length, 3, 'the authored row holds three pictures');

  copyElement(app.comment);
  pasteAfter(shots[1]);

  const [head, pasted, tail] = app.contentChildren();
  assert.equal(head, row, 'the pressed picture keeps its row wrapper');
  assert.ok(pasted.matches('.ev-comment'), 'the pasted element sits between the halves');
  assert.ok(tail.matches('.ev-shot-row'), 'the pictures behind it move to a row of their own');
  assert.ok(tail.querySelector(':scope > .ev-row-controls'), 'the new row is dressed like any other row');
  assert.ok(tail.querySelector(':scope > .ev-drag-handle'), 'and can be dragged like any other row');
  assert.deepEqual(app.rowShots(head), [shots[0], shots[1]], 'the head keeps the pressed picture');
  assert.deepEqual(app.rowShots(tail), [shots[2]], 'the tail holds the pictures behind it');
  assert.equal(pasted.querySelector('.ev-comment-text').textContent, 'Copied note');
  assert.equal(head.getAttribute('data-valign'), 'middle', 'the head keeps the row alignment');
  assert.equal(head.getAttribute('data-halign'), 'right');
  assert.equal(tail.getAttribute('data-valign'), 'middle',
    'the tail keeps the row alignment too, not the defaults (.scratch/image-add-tools/03)');
  assert.equal(tail.getAttribute('data-halign'), 'right',
    '…both ways: the second half lines up exactly like the first');
  assert.equal(document.activeElement, pasted.querySelector('.ev-comment-text'),
    'the pasted element takes focus');
  assert.match(latestOperationResult(document).message, /^Pasted element \d{2}:\d{2}:\d{2}$/);
});

// The rule is "the tail is aligned like the source", never "the tail gets the defaults": a source
// row that carries neither attribute still produces a tail that carries neither.
test('paste after a picture in a row with no alignment leaves a tail row with no alignment', () => {
  const app = loadShotTargetApp(shotRowMarkup(3));
  const row = app.body.querySelector(':scope > .ev-shot-row');
  const shots = app.rowShots(row);

  copyElement(app.comment);
  pasteAfter(shots[0]);

  const [head, pasted, tail] = app.contentChildren();
  assert.ok(pasted.matches('.ev-comment'), 'the row split into head, comment, tail');
  assert.deepEqual(app.rowShots(head), [shots[0]], 'the head is the pressed picture alone');
  assert.deepEqual(app.rowShots(tail), [shots[1], shots[2]], 'the tail is the pictures behind it');
  assert.ok(!head.hasAttribute('data-valign') && !head.hasAttribute('data-halign'),
    'the source row set no alignment');
  assert.ok(!tail.hasAttribute('data-valign') && !tail.hasAttribute('data-halign'),
    'the tail inherits that: neither attribute, so it reads top/center like its source');
});

test('paste after the last picture of a row leaves the row whole', () => {
  const app = loadShotTargetApp(shotRowMarkup(3));
  const row = app.body.querySelector(':scope > .ev-shot-row');
  const shots = app.rowShots(row);

  copyElement(app.comment);
  pasteAfter(shots[2]);

  const [kept, pasted] = app.contentChildren();
  assert.equal(kept, row, 'no row is created or rebuilt');
  assert.deepEqual(app.rowShots(kept), shots, 'the row keeps all three pictures');
  assert.ok(pasted.matches('.ev-comment'), 'the element follows the row');
});

test('paste after a lone picture puts the element directly after its row', () => {
  const app = loadShotTargetApp(shotRowMarkup(1));
  const row = app.body.querySelector(':scope > .ev-shot-row');

  copyElement(app.comment);
  pasteAfter(app.rowShots(row)[0]);

  const [kept, pasted] = app.contentChildren();
  assert.equal(kept, row);
  assert.equal(app.rowShots(kept).length, 1);
  assert.ok(pasted.matches('.ev-comment'));
});

test('paste after a picture that is not in a row puts the element after it in the body', () => {
  const app = loadShotTargetApp(
    '<div class="ev-screenshot"><img class="ev-img" src="assets/legacy.png"></div>' +
    '<div class="ev-code"><span class="ev-text ev-code-text">code below</span></div>',
  );
  const shot = app.body.querySelector(':scope > .ev-screenshot');
  assert.equal(shot.parentElement, app.body, 'a legacy flat picture is a body child');

  copyElement(app.comment);
  pasteAfter(shot);

  const [kept, pasted, below] = app.contentChildren();
  assert.equal(kept, shot, 'the flat picture keeps its place');
  assert.ok(pasted.matches('.ev-comment'), 'the element follows the flat picture');
  assert.equal(below.matches('.ev-code'), true, 'the row behind stays put');
});

test('arming paste after a flat picture cues the body gap right after it', () => {
  const app = loadShotTargetApp(
    '<div class="ev-screenshot"><img class="ev-img" src="assets/legacy.png"></div>',
  );
  const shot = app.body.querySelector(':scope > .ev-screenshot');

  pasteAfter(shot);

  const cue = app.document.querySelector('.ev-paste-target-pending');
  assert.ok(cue, 'a flat picture takes an armed paste target');
  assert.equal(cue.previousElementSibling, shot, 'the cue sits in the body right after the picture');
});

test('pasting a section after a picture splits its row the same way', () => {
  const app = loadShotTargetApp(shotRowMarkup(2));
  const { document } = app;
  const row = app.body.querySelector(':scope > .ev-shot-row');
  const shots = app.rowShots(row);

  copyElement(document.querySelector('#evidence > .ev-section'));
  pasteAfter(shots[0]);

  const [head, pasted, tail] = app.contentChildren();
  assert.equal(head, row);
  assert.ok(pasted.matches('.ev-section'), 'the pasted section sits between the halves');
  assert.deepEqual(app.rowShots(head), [shots[0]]);
  assert.deepEqual(app.rowShots(tail), [shots[1]]);
});

test('a split row is ordinary saved content and reopens split', async () => {
  const app = loadShotTargetApp(shotRowMarkup(2));
  const { document, window, downloads } = app;
  const row = app.body.querySelector(':scope > .ev-shot-row');

  copyElement(app.comment);
  pasteAfter(app.rowShots(row)[0]);
  document.getElementById('save-btn').click();
  const saved = await downloadText(downloads.find((entry) => entry.name));
  const savedDocument = new JSDOM(saved).window.document;
  const savedRow = savedDocument.querySelector('#evidence .ev-body > .ev-shot-row');
  const comments = savedDocument.querySelectorAll('#evidence .ev-comment');
  assert.equal(comments.length, 2, 'the pasted element is saved as authored content');
  assert.equal(savedRow.nextElementSibling, comments[1], 'the split survives the save');

  const reopened = loadApp(saved);
  assert.equal(reopened.document.querySelectorAll('.ev-shot-row').length, 2);
});

test('arming paste after a picture marks its tool and cues the split point', async () => {
  const sourceApp = loadApp(bootOver(commentSection('from another document')));
  const sourceClipboard = runNativeCopy(sourceApp.window);
  const sourceSection = topLevelSections(sourceApp.document)[0];
  const source = sourceSection.querySelector('.ev-comment');
  copyElement(source);

  const app = loadShotTargetApp(shotRowMarkup(3));
  const row = app.body.querySelector(':scope > .ev-shot-row');
  const shots = app.rowShots(row);

  pasteAfter(shots[1]);

  const cue = app.document.querySelector('.ev-paste-target-pending');
  assert.ok(cue, 'arming the picture shows a placeholder');
  assert.equal(row.nextElementSibling, cue,
    'the cue marks the body gap the split opens, not a slot inside the row');
  assert.equal(shots[1].querySelector('[data-action="paste-after"]').dataset.clipboardTarget, 'paste-after',
    'the pressed tool reads as armed');

  runNativePaste(app.window, sourceClipboard);
  await waitFor(() => app.contentChildren().length === 3);

  const [head, pasted, tail] = app.contentChildren();
  assert.equal(head, row);
  assert.deepEqual(app.rowShots(head), [shots[0], shots[1]]);
  assert.deepEqual(app.rowShots(tail), [shots[2]]);
  assert.ok(pasted.matches('.ev-comment'));
  assert.equal(pasted.querySelector('.ev-comment-text').textContent, 'from another document');
  assert.equal(app.rowShots(tail)[0].querySelector(':scope > .ev-drag-handle') !== null, true,
    'the new row wears its chrome');
});

test('a rejected paste at an armed picture splits nothing', async () => {
  const sourceApp = loadApp(bootOver(commentSection()));
  const sourceSection = topLevelSections(sourceApp.document)[0];
  copyElement(sourceSection.querySelector('.ev-comment'));

  const app = loadShotTargetApp(shotRowMarkup(2));
  const { document } = app;
  const row = app.body.querySelector(':scope > .ev-shot-row');

  pasteAfter(app.rowShots(row)[0]);
  assert.ok(document.querySelector('.ev-paste-target-pending'), 'the picture accepts an armed target');

  const malformed = nativeClipboardData();
  malformed.setData('text/plain', 'test-evidence-element/v1:{"not":"valid"}');
  runNativePaste(app.window, malformed);
  await waitFor(() => !document.querySelector('.ev-paste-target-pending'));

  assert.equal(app.body.querySelectorAll(':scope > .ev-comment').length, 1, 'a rejected paste adds nothing');
  assert.equal(app.body.querySelectorAll(':scope > .ev-shot-row').length, 1, 'and splits nothing');
  assert.equal(app.rowShots(row).length, 2, 'the row keeps both pictures');
  assert.match(latestOperationResult(document).message, /Paste failed/);
});

test('armed paste guidance clears on Escape and any paste attempt and stays out of saved evidence', async () => {
  const { document, window, downloads } = loadApp(bootOver(commentSection()));
  const [section] = topLevelSections(document);
  const target = section.querySelector('.ev-comment');

  pasteAfter(target);
  assert.ok(document.querySelector('.ev-paste-target-pending'));
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.querySelector('.ev-paste-target-pending'), null);

  pasteAfter(target);
  const unrelatedPaste = runNativePaste(window, nativeClipboardData());
  assert.equal(unrelatedPaste.defaultPrevented, true, 'the armed target consumes unrelated content as before');
  assert.equal(document.querySelector('.ev-paste-target-pending'), null);
  assert.equal(target.querySelector('[data-action="paste-after"]').hasAttribute('data-clipboard-target'), false);

  pasteAfter(target);
  document.getElementById('save-btn').click();
  const saved = await downloadText(downloads.find((entry) => entry.name));
  assert.equal(new JSDOM(saved).window.document.querySelector('.ev-paste-target-pending'), null);
});
