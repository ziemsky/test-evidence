import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  createFileSystemEnv,
  dispatchContextMenu,
  downloadText,
  latestOperationResult,
  loadApp,
  loadSectionWithBody,
  pasteImage,
  sectionAction,
  sectionBodyClasses,
  stubImagePipeline,
  waitFor,
  assertCaretAtEnd,
} from './helpers.js';

const ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];
// 07 (spec D4): the section add family leads the toolbox of every row that adds, as one unbroken run
// in the order top, sub, sib, with the six content adds behind it.
const FAMILY = ['add-section-top', 'add-section-sub', 'add-section-sib'];
const COMMENT_ACTIONS = [...FAMILY, ...ADDS, 'copy', 'copy-element', 'paste-after', 'delete'];
const CODE_ACTIONS = [...FAMILY, ...ADDS, 'soft-wrap', 'copy', 'copy-element', 'paste-after', 'delete'];
const paletteOf = (document) => document.querySelector('#evidence > .ev-section-palette');
const bodyOf = (section) => section.querySelector(':scope > .ev-body');

// The three starting rows are authored, not clicked: the comment, code and comment a
// section toolbox's three adds used to build, empty as those adds leave them, so the app
// stamps the same chrome and the same print-hidden state on them. Every list of body child
// class names below is then read off a document the check wrote, never off where a section
// toolbox happened to append.
//
// .scratch/section-add-family/01 takes the authoring further for the adds-stay-at-the-end
// check: its document is no longer assembled by a section toolbox's `+ subsection`, the
// standalone `+ section` button and the new section's `+ comment` — `+` tools this family
// moves or renames — but booted as the markup those clicks left (see
// appWithSubsectionAndNextSection below). What stays clicked: the row toolbox add each
// check measures, and a section toolbox's `+ property` / `+ screenshot` in two checks that
// only need those rows to exist and never read the slot they land in — the property pair
// shares one aligned column in any order, and the shot row is moved by hand before it is
// measured.
const COMMENT_ROW = '<div class="ev-comment"><span class="ev-text ev-comment-text"></span></div>';
const CODE_ROW = '<div class="ev-code"><span class="ev-text ev-code-text"></span></div>';

/** Section body authored as comment, code, comment — comment and code are the owner rows. */
function appWithMiddleRows({ fs } = {}) {
  const app = loadSectionWithBody(COMMENT_ROW + CODE_ROW + COMMENT_ROW, fs ? { fs } : {});
  const body = bodyOf(app.section);
  return { ...app, body, comment: body.children[0], code: body.children[1] };
}

// The adds-stay-at-the-end check's starting document, authored (01): section 1 — the titled
// section the authored-body seam gives — whose body starts with the untitled subsection the
// `+ subsection` started there and ends with the owner row the fixture moved last, plus a
// second top-level section holding the one comment its toolbox's `+ comment` built. The
// clicks appended the subsection at the head of the body (the section toolbox answers that
// add at the head now) and appendChild moved the owner row to the end, so that is the order
// below; the app renumbers the authored tree to the same 1 / 1.1 / 2 it renumbered the
// clicked one, and the check reads its owner row back by identity: the body's last child.
const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

const bootOver = (main) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
};

const OWNER_ROWS_LAST = {
  comment: `${CODE_ROW}${COMMENT_ROW}${COMMENT_ROW}`,
  code: `${COMMENT_ROW}${COMMENT_ROW}${CODE_ROW}`,
};

/** The clicked fixture's document: subsection head, owner row last, and a second section with a comment. */
function appWithSubsectionAndNextSection(type) {
  const main = '<main id="evidence"><h1 class="ev-doc-title">' +
    '<span class="ev-text ev-doc-title-text"></span></h1>' +
    authored('Shots', authored('', '') + OWNER_ROWS_LAST[type]) +
    authored('', COMMENT_ROW) + '</main>';
  const app = loadApp(bootOver(main));
  const [section, secondSection] = [...app.document.querySelectorAll('#evidence > .ev-section')];
  const row = bodyOf(section).lastElementChild;
  assert.ok(row.matches(`.ev-${type}`), 'the authored body ends in the owner row whose toolbox the check drives');
  return { ...app, section, secondSection, row };
}

for (const type of ['comment', 'code']) {
  test(`${type} file add keeps fallback gating and uses the existing attachment lifecycle`, async () => {
    const fallback = appWithMiddleRows();
    const fallbackPalette = openPalette(fallback.window, fallback[type]);
    assert.equal(fallbackPalette.querySelector('[data-action="add-file"]').disabled, true);

    const fs = createFileSystemEnv();
    const attached = appWithMiddleRows({ fs });
    fs.env.sourceFile = new attached.window.File(['evidence'], 'run.log');
    openPalette(attached.window, attached[type]).querySelector('[data-action="add-file"]').click();
    await waitFor(() => attached.body.querySelector('.ev-file'));
    assert.equal(attached[type].nextElementSibling, attached.body.querySelector('.ev-file'));
    assert.equal(attached.body.querySelector('.ev-file > a').textContent, 'run.log');
    assert.deepEqual(latestOperationResult(attached.document), {
      name: 'Attach file', outcome: 'success', message: 'File attached: run.log',
      log: 'Operation finished: Attach file — success — File attached: run.log',
    });
  });
}

function openPalette(window, row) {
  const surface = row.matches('.ev-comment')
    ? row.querySelector(':scope > .ev-comment-text')
    : row.querySelector(':scope > .ev-code-text');
  dispatchContextMenu(window, surface);
  return paletteOf(window.document);
}

for (const type of ['comment', 'code']) {
  test(`${type} toolbox puts the section add family and the six adds at the top and preserves the existing tools`,
    () => {
    const { window, [type]: row } = appWithMiddleRows();
    const palette = openPalette(window, row);
    const expected = type === 'comment' ? COMMENT_ACTIONS : CODE_ACTIONS;
    assert.deepEqual([...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action), expected);
    assert.deepEqual([...palette.querySelectorAll(':scope > button .ev-action-label')]
      .slice(0, ADDS.length + FAMILY.length).map((label) => label.textContent),
      ['+ section: top', '+ section: sub', '+ section: sib',
        '+ comment', '+ code', '+ property', '+ screenshot', '+ file', '+ url']);
    assert.equal(row.hasAttribute('data-palette-active'), true);
  });

  test(`${type} adds stay at the end of the owning section and preserve numbering`, () => {
    const { window, document, section, row, secondSection } = appWithSubsectionAndNextSection(type);
    const secondBodyBefore = sectionBodyClasses(secondSection);
    const firstBody = bodyOf(section);

    openPalette(window, row).querySelector('[data-action="add-code"]').click();
    assert.equal(row.nextElementSibling, firstBody.lastElementChild);
    assert.equal(row.nextElementSibling.matches('.ev-code'), true);
    assert.deepEqual(sectionBodyClasses(secondSection), secondBodyBefore, 'the next section remains untouched');
    assert.deepEqual([...document.querySelectorAll('#evidence .ev-num')].map((number) => number.textContent),
      ['1', '1.1', '2'], 'section numbering stays in order');
  });

  test(`${type} add refreshes property alignment in its body`, () => {
    const { window, section, [type]: row } = appWithMiddleRows();
    sectionAction(section, 'add-property').click();
    sectionAction(section, 'add-property').click();
    const body = bodyOf(section);
    const properties = [...body.querySelectorAll(':scope > .ev-property')];
    properties[0].querySelector(':scope > .ev-prop-key').textContent = 'A';
    properties[1].querySelector(':scope > .ev-prop-key').textContent = 'Longest';
    window.__evidence.measureKeyWidth = (key) => key.textContent.length * 10;
    Object.defineProperty(body, 'clientWidth', { configurable: true, value: 500 });

    openPalette(window, row).querySelector('[data-action="add-property"]').click();
    const aligned = [...body.querySelectorAll(':scope > .ev-property')];
    assert.equal(new Set(aligned.map((property) => property.getAttribute('data-key-w'))).size, 1);
    assert.equal(aligned[0].getAttribute('data-key-w'), '70', 'the longest key still sets the shared column');
  });

  test(`${type} adds insert after the owner and URL add focuses its field`, () => {
    const { window, document, section, [type]: row } = appWithMiddleRows();
    const palette = openPalette(window, row);
    palette.querySelector('[data-action="add-comment"]').click();
    assert.equal(row.nextElementSibling.matches('.ev-comment'), true);
    assert.equal(document.activeElement, row.nextElementSibling.querySelector('.ev-comment-text'));
    assertCaretAtEnd(row.nextElementSibling.querySelector('.ev-comment-text'));
    openPalette(window, row).querySelector('[data-action="add-code"]').click();
    assert.equal(row.nextElementSibling.matches('.ev-code'), true);
    assert.equal(document.activeElement, row.nextElementSibling.querySelector('.ev-code-text'));
    assertCaretAtEnd(row.nextElementSibling.querySelector('.ev-code-text'));
    openPalette(window, row).querySelector('[data-action="add-property"]').click();
    assert.equal(row.nextElementSibling.matches('.ev-property'), true);
    assert.equal(document.activeElement, row.nextElementSibling.querySelector('.ev-prop-key'));
    assertCaretAtEnd(row.nextElementSibling.querySelector('.ev-prop-key'));
    openPalette(window, row).querySelector('[data-action="add-url"]').click();
    assert.equal(row.nextElementSibling.matches('.ev-url'), true);
    assert.equal(document.activeElement, row.nextElementSibling.querySelector('.ev-url-input'));
    assertCaretAtEnd(row.nextElementSibling.querySelector('.ev-url-input'));
    assert.deepEqual(sectionBodyClasses(section), type === 'comment'
      ? ['.ev-comment', '.ev-url', '.ev-property', '.ev-code', '.ev-comment', '.ev-code', '.ev-comment']
      : ['.ev-comment', '.ev-code', '.ev-url', '.ev-property', '.ev-code', '.ev-comment', '.ev-comment']);
  });

  test(`${type} screenshot add joins a directly following screenshot row, otherwise inserts after owner`, async () => {
    const { window, section, body, [type]: row } = appWithMiddleRows();
    stubImagePipeline(window);
    sectionAction(section, 'add-screenshot').click();
    pasteImage(window, body.querySelector('.ev-screenshot-pending'));
    await waitFor(() => body.querySelector('.ev-shot-row img'));
    const palette = openPalette(window, row);
    palette.querySelector('[data-action="add-screenshot"]').click();
    assert.equal(body.querySelector('.ev-screenshot-pending').parentElement, body);
    assert.equal(body.querySelector('.ev-screenshot-pending'), row.nextElementSibling);

    // Move the image row immediately after the owner to exercise the container rule.
    body.querySelector('.ev-screenshot-pending').remove();
    sectionAction(section, 'add-screenshot').click();
    pasteImage(window, body.querySelector('.ev-screenshot-pending'));
    await waitFor(() => body.querySelector('.ev-shot-row img'));
    const shotRow = body.querySelector('.ev-shot-row');
    row.insertAdjacentElement('afterend', shotRow);
    openPalette(window, row).querySelector('[data-action="add-screenshot"]').click();
    const pending = shotRow.querySelector('.ev-screenshot-pending');
    assert.ok(pending);
    assert.equal(pending, shotRow.lastElementChild);
  });
}

test('code soft-wrap state remains intact across add actions and palette refreshes', () => {
  const { window, code } = appWithMiddleRows();
  let palette = openPalette(window, code);
  const softWrap = palette.querySelector('[data-action="soft-wrap"]');
  softWrap.click();
  assert.equal(code.hasAttribute('data-soft-wrap'), true);
  palette = openPalette(window, code);
  assert.equal(palette.querySelector('[data-action="soft-wrap"]').getAttribute('aria-pressed'), 'true');
  palette.querySelector('[data-action="add-code"]').click();
  assert.equal(code.hasAttribute('data-soft-wrap'), true);
  assert.deepEqual([...palette.querySelectorAll(':scope > button')].map((button) => button.dataset.action), CODE_ACTIONS);
});

test('comment and code toolbox chrome is stripped on save while added rows persist', async () => {
  const { window, document, section, comment, code, downloads } = appWithMiddleRows();
  openPalette(window, comment).querySelector('[data-action="add-comment"]').click();
  openPalette(window, code).querySelector('[data-action="add-property"]').click();
  document.getElementById('save-btn').click();
  const saved = await downloadText(downloads.find((entry) => entry.name));
  const savedDocument = new JSDOM(saved).window.document;
  assert.equal(savedDocument.querySelector('[data-palette-active]'), null);
  assert.equal(savedDocument.querySelector('#evidence > .ev-section-palette'), null);
  const savedBody = savedDocument.querySelector('.ev-section > .ev-body');
  assert.deepEqual(sectionBodyClasses(savedDocument.querySelector('.ev-section')),
    sectionBodyClasses(section));
  assert.equal(savedBody.querySelectorAll('.ev-comment .ev-controls, .ev-code .ev-controls').length, 0);
});

test('comment and code content adds retain typed operation logging', () => {
  for (const type of ['comment', 'code']) {
    const { window, document, [type]: row } = appWithMiddleRows();
    openPalette(window, row).querySelector('[data-action="add-comment"]').click();
    assert.equal(latestOperationResult(document).name, 'Add comment');
    assert.equal(latestOperationResult(document).outcome, 'success');
  }
});
