import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource, loadApp, addToolbox, endAddAction, endAddShortcut, toolboxOver, toolboxTool,
  sectionBodyClasses, createFileSystemEnv, ADD_SHORTCUT_KEYS, waitFor,
} from './helpers.js';

// .scratch/section-add-family/09: the surfaces this feature deliberately leaves alone, guarded.
//
// Tickets 01-08 put the three section tools on one surface that adds each. This ticket is the other
// half of that claim: the toolbox over a strip of images, the toolbox over a single picture, the six
// content adds wherever they are offered, the `+ screenshot` placement rules, the row kinds'
// housekeeping tools, the drag-and-drop and Content-menu placement rules, the add toolbox's placement
// controls, and the saved bytes. Every one of them is guarded by a check that names the exact list,
// sentence, key, slot or byte the feature had no licence to change — so a later ticket, or a later
// refactor of the one palette builder every surface shares, that grows a screenshot toolbox, rewords
// a content add, moves a housekeeping tool out of its run, or lets a section-tool label reach the
// file, fails here rather than in someone's browser.
//
// Seam (docs/testing.md): the live rendered document, driven through the app's own gestures — a
// right-click that summons a toolbox (`toolboxOver`), a tool clicked in it (`toolboxTool`), a `Ctrl+…`
// key press on the focused surface (`endAddShortcut`), and the exported move and Content-menu seams
// (`window.__evidence.moveElement`, `window.__evidence.tocDropTarget`) for the pointer math jsdom
// cannot reach. The saved bytes come from the app's own Save serializer. No check reads the source of
// a builder, and none asserts where a toolbox sits or how it looks: that stays with the Chromium
// checks (test/row-toolbox-section-adds.chromium.js is the family's own version of that claim).
//
// Fixture rule (implementer brief): every starting document here is authored content markup — a
// section whose body opens with a three-picture strip, a subsection with a strip of its own, one row of
// each of the five row kinds, a named-asset picture and a data-URL picture for the two shapes of the
// picture kind. No check builds the document it asserts about with `+` tools.
//
// What this suite deliberately does not re-prove: what the untouched tools *do*. Their own suites are
// listed as unchanged in the ticket report; the claim here is narrower — that this feature left their
// offers, labels, order, sentences, keys, slots and bytes alone.

const BOOT_MAIN = '<main id="evidence"><h1 class="ev-doc-title">'
  + '<span class="ev-text ev-doc-title-text"></span></h1></main>';

// Content markup built by hand, the way test/screenshot-rows.test.js authors it: the app's own builders
// would route fixture-making through the tools this feature moves.
const authored = (title, inner = '') =>
  `<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">${title}</span></h2>`
  + `<div class="ev-body">${inner}</div></section>`;
const commentRow = (text = '') =>
  '<div class="ev-comment"><span class="ev-text ev-comment-text">' + text + '</span></div>';
const codeRow = (text = '') =>
  '<div class="ev-code"><span class="ev-text ev-code-text">' + text + '</span></div>';
const propertyRow = (key, value) =>
  `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span><span class="ev-sep">:</span>`
  + `<span class="ev-text ev-prop-value">${value}</span></div>`;
const fileRow = (name = 'notes.pdf') =>
  `<div class="ev-file"><a href="assets/${name}" target="_blank" rel="noopener">${name}</a></div>`;
const urlRow = (href = 'https://example.org/a', text = 'a link') =>
  `<div class="ev-url" data-text="${text}"><a class="ev-url-link" href="${href}">${text}</a></div>`;
const picture = (src, caption) =>
  `<div class="ev-screenshot" data-size="medium"><img class="ev-img" src="${src}" alt="${caption}">`
  + `<span class="ev-text ev-caption">${caption}</span></div>`;
const shotRow = (...pictures) => `<div class="ev-shot-row">${pictures.join('')}</div>`;

// One document for most of the suite. `One`'s body opens with a three-picture strip — so `+ screenshot`
// has a leading strip to join, and each picture has a strip to grow — then a comment, then a subsection
// that has a strip of its own. `Two` holds one row of each of the five row kinds, plus a picture that
// came from a file and a picture that is a data URL: the two shapes of the picture kind, which differ
// only in the rename tool. `Three` is what stands at the end of the document.
const DEEP = authored('One',
  shotRow(picture('assets/first.png', 'first'), picture('assets/second.png', 'second'),
    picture('assets/last.png', 'last'))
  + commentRow('below the strip')
  + authored('One.one', commentRow('nested') + shotRow(picture('assets/third.png', 'third'))))
  + authored('Two',
    commentRow('beta') + codeRow('gamma') + propertyRow('key', 'value') + fileRow('notes.pdf') + urlRow()
    + picture('assets/solo.png', 'solo') + picture('data:image/png;base64,AAAA', 'inline'))
  + authored('Three', commentRow('delta'));

// The same document with its ending section ending on a strip — the only shape where the fallback
// answer to `+ screenshot` can be told apart from a plain body end.
const ENDS_ON_A_STRIP = authored('One', commentRow('alpha'))
  + authored('Two', commentRow('beta')
    + authored('Two.one', shotRow(picture('assets/first.png', 'first'))));

const boot = ({ fs, noFileSystemAccess = false, main = DEEP } = {}) => loadApp(
  appSource().replace(BOOT_MAIN, '<main id="evidence"><h1 class="ev-doc-title">'
    + '<span class="ev-text ev-doc-title-text">Guarded</span></h1>' + main + '</main>'),
  { ...(fs ? { fs } : {}), ...(noFileSystemAccess ? { fileSystemAccess: false } : {}) },
);

// ---------------------------------------------------------------------------
// The locked lists. Each is written out in full on purpose: the claim is that these are exactly the
// tools, in exactly this order, and a check that re-derived them from a table the app shares with the
// builder could not tell a moved tool from a copied one.

const SECTION_TOOLS = ['add-section-top', 'add-section-sub', 'add-section-sib'];
const CONTENT_ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];

/** The toolbox over a strip of images: its six content adds, then its six alignment tools. */
const STRIP_TOOLBOX = [...CONTENT_ADDS, '-',
  'row-valign-top', 'row-valign-middle', 'row-valign-bottom', '-',
  'row-halign-left', 'row-halign-center', 'row-halign-right'];
/** The strip's own mounted chrome: alignment tools around one separator, no add of any kind. */
const STRIP_CHROME = ['row-valign-top', 'row-valign-middle', 'row-valign-bottom', '-',
  'row-halign-left', 'row-halign-center', 'row-halign-right'];
/** The toolbox over a picture that came from a file: all six content adds, as of
 * .scratch/image-add-tools/06, then the picture's own verbs. */
const PICTURE_TOOLBOX = [...CONTENT_ADDS, '-',
  'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
  'size-original', 'standalone', '-', 'open-image', '-', 'rename-file', '-', 'paste-after', '-', 'delete'];
/** The toolbox over a picture with no file behind it: the same, minus rename file and one rule. */
const PICTURE_TOOLBOX_INLINE = [...CONTENT_ADDS, '-',
  'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
  'size-original', 'standalone', '-', 'open-image', '-', 'paste-after', '-', 'delete'];
/** The picture's own mounted chrome. */
const PICTURE_CHROME = ['size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger',
  'size-page-width', 'size-original', 'standalone', 'open-image', 'rename-file', 'paste-after', 'delete'];
/** What each row kind offers once the six content adds and the three section tools are set aside. */
const ROW_OWN_TOOLS = {
  comment: ['copy', 'copy-element', 'paste-after', '-', 'delete'],
  code: ['soft-wrap', '-', 'copy', 'copy-element', 'paste-after', '-', 'delete'],
  property: ['copy', 'copy-element', 'paste-after', '-', 'delete'],
  file: ['rename-file', '-', 'copy', 'paste-after', '-', 'delete'],
  url: ['edit', '-', 'copy', 'copy-element', '-', 'delete'],
  section: ['copy', 'copy-element', 'paste-after', 'paste-here', '-', 'delete'],
};
/** The name each summoned toolbox gives its owner. */
const OWNER_HEADERS = {
  comment: 'Comment', code: 'Code', property: 'Property', file: 'File', url: 'URL',
  strip: 'Screenshot row', picture: 'Screenshot',
};
/** The picture's own tools, once its sizes, its open-image and its two adds are set aside. */
const PICTURE_OWN_TOOLS = ['rename-file', '-', 'paste-after', '-', 'delete'];

/** The sentence every content add carries on a toolbox that has always carried it. */
const ADD_SENTENCE = 'Add after the current element';

// ---------------------------------------------------------------------------
// Readers.

// One toolbox element is shared by every owner kind (#evidence > .ev-section-palette), so a summoned
// toolbox is only good until the next right-click. Every read below summons, reads, and forgets.

/** Every slot of a summoned toolbox in the order it is built: each tool by action, each rule '-'. */
const slots = (panel) => [...panel.children]
  .filter((slot) => slot.matches('hr, button[data-action]'))
  .map((slot) => (slot.matches('hr') ? '-' : slot.dataset.action));

const headerOf = (panel) => (panel.querySelector(':scope > .ev-section-palette-header') || {}).textContent || '';
const toolIn = (panel, action) => panel.querySelector(`:scope > button[data-action="${action}"]`);
const labelOf = (panel, action) => (toolIn(panel, action) || { textContent: '' }).textContent;
const tipOf = (panel, action) => (toolIn(panel, action) || { title: '' }).title;

/** The content adds a toolbox offers, each as [action, label, tooltip], in the order it offers them. */
const contentAddsOf = (panel) => CONTENT_ADDS
  .filter((action) => toolIn(panel, action))
  .map((action) => [action, labelOf(panel, action), tipOf(panel, action)]);

/** One mounted chrome strip, in order: each button by action, each separator '-'. */
const chromeOf = (chrome) => [...chrome.children]
  .map((control) => control.dataset.action || (control.matches('span') ? '-' : control.className));

const sectionByTitle = (document, title) => {
  const found = [...document.querySelectorAll('#evidence .ev-section')]
    .find((section) => titleText(section) === title);
  if (!found) throw new Error(`no section titled ${title}`);
  return found;
};
const titleText = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;
const topTitles = (document) => [...document.querySelectorAll('#evidence > .ev-section')].map(titleText);
const bodyOf = (section) => section.querySelector(':scope > .ev-body');
const bodyClasses = (section) => [...bodyOf(section).children].map((child) => child.className.split(' ')[0]);
const numbers = (document) => [...document.querySelectorAll('#evidence .ev-section > .ev-title > .ev-num')]
  .map((number) => number.textContent);
const pictureByCaption = (document, caption) => {
  const found = [...document.querySelectorAll('#evidence .ev-screenshot')]
    .find((shot) => (shot.querySelector(':scope > .ev-caption') || {}).textContent === caption);
  if (!found) throw new Error(`no picture captioned ${caption}`);
  return found;
};
/** The captions of the pictures in the strip a given picture lives in, in order. */
const stripCaptions = (shot) => [...shot.closest('.ev-shot-row').children]
  .filter((child) => child.matches('.ev-screenshot, .ev-screenshot-pending'))
  .map((child) => (child.querySelector(':scope > .ev-caption') || { textContent: '' }).textContent);
/** The element of a row kind that a pointer is pressed on, and that a toolbox is summoned over. */
const rowTarget = (document, kind) => {
  const target = {
    comment: '.ev-comment-text', code: '.ev-code-text', property: '.ev-prop-value',
    file: '.ev-file a', url: '.ev-url-link',
  }[kind];
  const found = document.querySelector(`#evidence ${target}`);
  if (!found) throw new Error(`no ${kind} row field to summon a toolbox over`);
  return found;
};

// ---------------------------------------------------------------------------

test('the toolbox over a strip of images holds its six content adds and its six alignment tools, and no tool of the section add family', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const strip = pictureByCaption(document, 'first').closest('.ev-shot-row');

  const panel = toolboxOver(window, strip, 'a strip of images');
  assert.equal(headerOf(panel), OWNER_HEADERS.strip,
    `the toolbox names the strip it was opened on (header "${headerOf(panel)}")`);
  assert.deepEqual(slots(panel), STRIP_TOOLBOX,
    'a strip toolbox is its six content adds, a rule, then its six alignment tools — the list it held '
    + 'before the family existed, in the order it held it');
  for (const action of SECTION_TOOLS) {
    assert.ok(!toolIn(panel, action),
      `and it holds no ${action}: a strip of images names no section, so a tool that adds to the `
      + 'section holding the target has no body to add to, and that is why this surface was left alone');
  }
  assert.equal(panel.querySelectorAll('[data-action]').length,
    STRIP_TOOLBOX.filter((slot) => slot !== '-').length,
    'and nothing else in the toolbox carries an action at all — not a hidden, disabled or renamed '
    + 'section tool');

  assert.deepEqual(chromeOf(strip.querySelector(':scope > .ev-row-controls')), STRIP_CHROME,
    'the strip\'s own mounted toolbox is its six alignment tools around one separator: no add tool is '
    + 'drawn on the strip at all, so no section tool can have crept in there either');
});

test('the toolbox over a single picture holds its content adds, its sizes, its standalone, open-image, rename, paste-after and delete tools, and no tool of the section add family', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const named = pictureByCaption(document, 'solo');     // came from a file, so it can be renamed
  const inline = pictureByCaption(document, 'inline');  // a data URL: there is no file to rename

  // .scratch/image-add-tools/02 (spec D7): a picture's own toolbox opens over its
  // image — the picture element itself now answers with the row's toolbox.
  const panel = toolboxOver(window, named.querySelector(':scope > .ev-img'), 'a picture that came from a file');
  assert.equal(headerOf(panel), OWNER_HEADERS.picture,
    `the toolbox names the picture it was opened on (header "${headerOf(panel)}")`);
  assert.deepEqual(slots(panel), PICTURE_TOOLBOX,
    'a picture toolbox is its content adds — all six, in the order every other toolbox offers them — '
    + 'then its sizes, its standalone, open-image, rename-file, paste-after and delete tools, each where '
    + 'it has always been');
  assert.deepEqual(contentAddsOf(panel).map(([action]) => action), CONTENT_ADDS,
    'and the adds it offers are the app\u2019s whole content-add list, `+ comment` at the head and `+ file` '
    + 'and `+ url` come in with it: no label of this toolbox\u2019s own, and the section add family still out');
  for (const action of SECTION_TOOLS) {
    assert.ok(!toolIn(panel, action),
      `and it holds no ${action} — a picture names no section either, and this surface is the other one `
      + 'the family was told not to touch');
  }

  const inlinePanel = toolboxOver(window, inline.querySelector(':scope > .ev-img'), 'a picture with no file behind it');
  assert.deepEqual(slots(inlinePanel), PICTURE_TOOLBOX_INLINE,
    'the same toolbox over a picture with no file behind it is that same list with rename file — and '
    + 'the rule that framed it — gone: the only difference the two kinds of picture have ever had');
  assert.ok(!inlinePanel.querySelector('[data-action="rename-file"]'),
    'and no rename tool hides there under another state');

  assert.deepEqual(chromeOf(named.querySelector(':scope > .ev-controls')), PICTURE_CHROME,
    'the picture\'s own mounted toolbox is its sizes, standalone, open-image, rename, paste-after and '
    + 'delete tools — no add tool, and so no section tool');
});

// .scratch/image-add-tools/04 (spec D2): two columns are a property of the *panel for a picture
// owner* — one marker on the one shared toolbox element, written where that element is prepared for
// its owner, read only by the stylesheet. The claim this guards is the shape of the panel no other
// owner may notice: a picture's toolbox carries the marker and every other owner's toolbox is the
// single column it always drew. The marker is chrome, so the saved bytes say nothing about it either.
test('only the toolbox over a picture is marked for two columns; every other owner keeps its single column', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');

  for (const caption of ['solo', 'inline']) {
    const panel = toolboxOver(window,
      pictureByCaption(document, caption).querySelector(':scope > .ev-img'), `the picture ${caption}`);
    assert.equal(headerOf(panel), OWNER_HEADERS.picture,
      `the toolbox over the picture ${caption} is a picture toolbox`);
    assert.equal(panel.hasAttribute('data-toolbox-two-column'), true,
      `and it is the one toolbox drawn in two columns — marked for it even for the picture with no `
      + 'file behind it, whose left column is a tool shorter');
  }

  const singleColumnOwners = [
    ['section', one.querySelector(':scope > .ev-title > .ev-title-text')],
    ['strip', pictureByCaption(document, 'first').closest('.ev-shot-row')],
    ...['comment', 'code', 'property', 'file', 'url'].map((kind) => [kind, rowTarget(document, kind)]),
  ];
  for (const [kind, target] of singleColumnOwners) {
    const panel = toolboxOver(window, target, kind);
    const header = headerOf(panel);
    assert.ok(kind === 'section' ? /^Section/.test(header) : header === OWNER_HEADERS[kind],
      `the toolbox over a ${kind} names its owner (${header})`);
    assert.equal(panel.hasAttribute('data-toolbox-two-column'), false,
      `the toolbox over a ${kind} is not marked for two columns: it draws the single column it always `
      + 'drew, and the marker is what the grid reads');
  }

  // The marker rides the shared panel, which is chrome: `serialize()` drops the panel whole, so a
  // two-column toolbox leaves no word of its shape in the file.
  toolboxOver(window,
    pictureByCaption(document, 'solo').querySelector(':scope > .ev-img'), 'a picture');
  const saved = new JSDOM(window.__evidence.serialize()).window.document;
  assert.equal(saved.querySelector('#evidence > .ev-section-palette'), null,
    'and the panel that carries the marker is not in the saved document at all');
  assert.equal(saved.querySelectorAll('[data-toolbox-two-column]').length, 0,
    'nor does any element in the file carry the two-column marker — the shape of the toolbox is a view, '
    + 'never content');
});

test('the six content adds keep their labels, their order and their after-the-current-element sentence on every toolbox that has always offered them', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const surfaces = [
    ['a section toolbox', one.querySelector(':scope > .ev-title > .ev-title-text'), 'section'],
    ['a strip toolbox', pictureByCaption(document, 'first').closest('.ev-shot-row'), 'strip'],
  ];
  for (const kind of ['comment', 'code', 'property', 'file', 'url']) {
    surfaces.push([`a ${kind} row toolbox`, rowTarget(document, kind), `${kind} row`]);
  }

  for (const [name, target, ownerKind] of surfaces) {
    const panel = toolboxOver(window, target, ownerKind);
    assert.deepEqual(contentAddsOf(panel),
      CONTENT_ADDS.map((action) => [action, `+ ${action.slice(4)}`, ADD_SENTENCE]),
      `${name} offers the six content adds under the labels it has always used, in the order it has `
      + `always used them, each with the sentence it has always carried — got ${JSON.stringify(contentAddsOf(panel))}`);
    const actions = slots(panel).filter((slot) => slot !== '-');
    const positions = CONTENT_ADDS.map((action) => actions.indexOf(action));
    // The strip's toolbox never holds the family, so the six lead there; on a section or a row they
    // follow the three section tools.
    const familyFirst = SECTION_TOOLS.every((action) => actions.includes(action)) ? SECTION_TOOLS.length : 0;
    assert.deepEqual(positions, CONTENT_ADDS.map((unused, index) => familyFirst + index),
      `${name} keeps those six contiguous and ahead of every housekeeping tool: the section add family `
      + 'sits in front of them where that toolbox holds it, the strip holds none of it, and no other '
      + 'tool falls between two content adds');
  }
});

test('a content add the app cannot use keeps its reason ahead of the sentence the six of them share', () => {
  const { window, document } = boot({ noFileSystemAccess: true }); // a browser with no File System Access
  const panel = toolboxOver(window, pictureByCaption(document, 'first').closest('.ev-shot-row'), 'strip');

  assert.deepEqual(['add-screenshot', 'add-file'].map((action) => tipOf(panel, action)),
    ['Adding screenshots requires File System Access. Add after the current element',
      'File attachments require File System Access. Add after the current element'],
    'the greyed file and screenshot tools still lead with the reason they are greyed and keep the shared '
    + 'sentence behind it — the family gave that same composition to its own three tools and took '
    + 'nothing from these');
  assert.deepEqual(
    CONTENT_ADDS.filter((action) => !['add-screenshot', 'add-file'].includes(action))
      .map((action) => tipOf(panel, action)),
    CONTENT_ADDS.filter((action) => !['add-screenshot', 'add-file'].includes(action))
      .map(() => ADD_SENTENCE),
    'and the four adds that do work say the sentence and nothing else');
  assert.deepEqual(['add-screenshot', 'add-file'].map((action) => labelOf(panel, action)),
    ['+ screenshot', '+ file'],
    'their labels are untouched by the reason in the tooltip');
  assert.deepEqual(['add-screenshot', 'add-file'].map((action) => toolIn(panel, action).disabled),
    [true, true],
    'and they are still the two that are disabled — the family added no new greyed tool to a strip');
});

test('the six content adds keep their shortcut keys, and the section add family took none of them', async () => {
  const app = boot({ fs: createFileSystemEnv() });
  const { document } = app;
  const before = numbers(document);

  for (const [action, key] of [
    ['add-comment', 'm'], ['add-code', 'd'], ['add-property', 'y'],
    ['add-screenshot', 'o'], ['add-file', 'l'], ['add-url', 'r'],
  ]) {
    assert.equal(ADD_SHORTCUT_KEYS[action], key,
      `Ctrl+${key} still belongs to ${action}: the family's three keys came beside these, not over them`);
  }
  assert.deepEqual(SECTION_TOOLS.map((action) => ADD_SHORTCUT_KEYS[action]), ['e', 'u', 'g'],
    'the family brought three keys of its own, one per verb');
  assert.equal(new Set(Object.values(ADD_SHORTCUT_KEYS)).size, Object.keys(ADD_SHORTCUT_KEYS).length,
    'and every one of the nine add keys is bound to exactly one action — no two share a key');

  // The behaviour behind the keys, one boot per key: a content key pressed while the caret sits in the
  // comment below the strip still adds its own kind immediately after that comment, which is not the
  // answer any of the family's three keys gives. Pinning six keys by behaviour, not only by the table,
  // is what would notice a content key quietly retargeted onto another action.
  const AFTER = [
    ['add-comment', 'ev-comment'], ['add-code', 'ev-code'], ['add-property', 'ev-property'],
    ['add-file', 'ev-file'], ['add-url', 'ev-url'],
  ];
  for (const [action, made] of AFTER) {
    const fs = createFileSystemEnv();
    const keyed = boot({ fs });
    const anchored = sectionByTitle(keyed.document, 'One');
    const comment = anchored.querySelector('.ev-comment-text');
    comment.focus();
    if (action === 'add-file') {
      // The one content add that answers only after a round trip: the same fake picker the
      // attachment suite drives, so the key is pinned by the row it eventually adds.
      fs.env.sourceFile = new keyed.window.File(['guarded bytes'], 'guarded-note.txt');
    }
    endAddShortcut(keyed.window, action, comment);
    if (action === 'add-file') {
      await waitFor(() => anchored.querySelector(':scope > .ev-body > .ev-file'));
    }
    assert.deepEqual(bodyClasses(anchored), ['ev-shot-row', 'ev-comment', made, 'ev-section'],
      `Ctrl+${ADD_SHORTCUT_KEYS[action]} with the caret in that comment added a ${made} immediately `
      + 'after it — the anchored answer this feature left alone, one step inside the same body');
    assert.equal(keyed.document.querySelectorAll('#evidence .ev-section').length, 4,
      `and Ctrl+${ADD_SHORTCUT_KEYS[action]} added no section, at any level`);
    assert.deepEqual(numbers(keyed.document), before,
      `…and left the numbering exactly as it was: only sections are numbered, and ${action} makes none`);
  }

  // The one content key whose untouched answer is not "a row beside the caret's row": a screenshot whose
  // caret sits outside any picture lands as a pending image in the body after that row, and does not
  // reach into the section's leading strip beside it.
  const shot = boot({ fs: createFileSystemEnv() });
  const shotOne = sectionByTitle(shot.document, 'One');
  const shotComment = shotOne.querySelector('.ev-comment-text');
  shotComment.focus();
  endAddShortcut(shot.window, 'add-screenshot', shotComment);
  assert.deepEqual(bodyClasses(shotOne),
    ['ev-shot-row', 'ev-comment', 'ev-screenshot-pending', 'ev-section'],
    'Ctrl+O with the caret in the comment under the strip put the pending image into the body, '
    + 'immediately after that comment — the untouched answer for a caret that sits outside a '
    + 'picture, one step inside the same body');
  assert.deepEqual([...shotOne.querySelector(':scope > .ev-body > .ev-shot-row').children]
    .filter((child) => child.matches('.ev-screenshot, .ev-screenshot-pending')).length, 3,
    'and it did not reach into the strip beside it: a caret outside a picture never grows a strip, '
    + 'which is the rule the family had no licence to bend');
  assert.equal(shot.document.querySelectorAll('#evidence .ev-section').length, 4,
    'and Ctrl+O added no section, at any level');
});

test('+ screenshot from a section toolbox still joins the strip that heads the body, where + section: sub starts that body', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');

  toolboxTool(window, one.querySelector(':scope > .ev-title > .ev-title-text'), 'add-screenshot', 'section').click();
  const rows = bodyOf(one).querySelectorAll(':scope > .ev-shot-row');
  assert.equal(rows.length, 1,
    'the strip the section toolbox added to is still the one strip the body has — no row was opened '
    + 'beside it and none was split');
  assert.deepEqual([...rows[0].children].map((child) => child.className.split(' ')[0]),
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot-pending',
      'ev-screenshot', 'ev-screenshot', 'ev-screenshot'],
    'and it joined that strip — as its first image, the head-of-section answer — rather than opening a '
    + 'row of its own at the head of the body or joining the strip at its end. Which strip the section '
    + 'toolbox\'s screenshot add joins is the rule this feature left alone');
  assert.deepEqual(bodyClasses(one), ['ev-shot-row', 'ev-comment', 'ev-section'],
    'the body itself gained nothing: its strip, its comment and its subsection keep their places');

  const three = sectionByTitle(document, 'Three');
  toolboxTool(window, three.querySelector(':scope > .ev-title > .ev-title-text'), 'add-section-sub', 'section').click();
  assert.deepEqual(bodyClasses(three), ['ev-section', 'ev-comment'],
    '+ section: sub from the same kind of toolbox starts that body with the new section — the '
    + 'difference between the two families of add, pinned side by side on purpose so neither moves '
    + 'towards the other by accident');
});

test('+ screenshot from a picture toolbox grows the strip that picture lives in, immediately after that picture', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const second = pictureByCaption(document, 'second');

  // The toolbox opens over the picture's image (.scratch/image-add-tools/02,
  // spec D7: the picture element itself
  // now answers with its row's toolbox); the strip read-back still follows the
  // picture the toolbox was opened on.
  toolboxTool(window, second.querySelector(':scope > .ev-img'), 'add-screenshot', 'a picture').click();
  assert.deepEqual(stripCaptions(second), ['first', 'second', '', 'last'],
    'the pending screenshot joined the strip after the picture the toolbox was opened on, ahead of the '
    + 'picture that follows it — not at the strip end, which is where the strip\'s own toolbox answers, '
    + 'and not in the body beside it. The after-the-target rule every row toolbox has always answered '
    + 'with, on the middle picture of three, where the three answers part company');
  assert.deepEqual(bodyClasses(sectionByTitle(document, 'One')), ['ev-shot-row', 'ev-comment', 'ev-section'],
    'and the body still holds its one strip, its comment and its subsection: no row was split, added '
    + 'or moved');
});

test('+ screenshot from a strip toolbox joins that same strip, at its end and not after some picture it was not aimed at', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const strip = document.querySelector('#evidence .ev-shot-row');

  toolboxTool(window, strip, 'add-screenshot', 'a screenshot row').click();
  assert.deepEqual([...strip.children]
    .filter((child) => child.matches('.ev-screenshot, .ev-screenshot-pending'))
    .map((child) => (child.querySelector(':scope > .ev-caption') || { textContent: '' }).textContent),
  ['first', 'second', 'last', ''],
  'the strip\'s own answer puts the pending screenshot behind every picture the strip holds — the slot '
  + 'the picture answer above deliberately did not take. Both screenshot answers are pinned because the '
  + 'one palette builder serves both surfaces, and the two are only told apart by which element the '
  + 'toolbox was opened on');
  assert.equal(document.querySelectorAll('#evidence .ev-shot-row').length, 2,
    'and it opened no second strip: the document still holds the strip it started with, plus the one in '
    + 'the subsection');
  assert.deepEqual(bodyClasses(sectionByTitle(document, 'One')), ['ev-shot-row', 'ev-comment', 'ev-section'],
    'and that body gained nothing but a picture inside its own strip');
});

test('the add toolbox keeps its anchored and its fallback answers for + screenshot', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const caption = pictureByCaption(document, 'third').querySelector(':scope > .ev-caption');

  // Anchored: the caret sits in a picture caption inside a strip, so the pending image belongs to that
  // strip, after that picture. The app anchors on the focused element, so the caption is focused first.
  caption.focus();
  const caret = document.createRange();
  caret.selectNodeContents(caption);
  caret.collapse(false);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(caret);
  assert.ok(endAddButtonExists(document, 'add-screenshot'),
    'the add toolbox at the foot of the document offers + screenshot');
  endAddAction(document, 'add-screenshot');
  assert.deepEqual(stripCaptions(pictureByCaption(document, 'third')), ['third', ''],
    'the anchored answer still put the pending screenshot in the strip the caret sat in, after its '
    + 'last picture');
  assert.deepEqual(bodyClasses(sectionByTitle(document, 'One.one')), ['ev-comment', 'ev-shot-row'],
    'and it added no row, body child or section anywhere else in that body');

  // Fallback: nothing but the document title is focused, so the answer is the end of the document —
  // which is the ending section's last strip when that section has one.
  const fresh = boot({ fs: createFileSystemEnv(), main: ENDS_ON_A_STRIP });
  fresh.document.querySelector('.ev-doc-title-text').click();
  endAddAction(fresh.document, 'add-screenshot');
  const ending = sectionByTitle(fresh.document, 'Two.one');
  assert.deepEqual(bodyClasses(ending), ['ev-shot-row'],
    'the ending section is the deepest trailing subsection, and it holds a strip');
  assert.deepEqual([...ending.querySelector(':scope > .ev-body > .ev-shot-row').children]
    .filter((child) => child.matches('.ev-screenshot, .ev-screenshot-pending')).length, 2,
    'and the pending screenshot joined that strip — the fallback answer this feature left alone');
  assert.deepEqual(bodyClasses(sectionByTitle(fresh.document, 'Two')), ['ev-comment', 'ev-section'],
    'and nothing appeared at the end of the section above it, which is the answer a section toolbox '
    + 'would have given instead');
});

function endAddButtonExists(document, action) {
  return Boolean(addToolbox(document).querySelector('[data-action="' + action + '"]'));
}

test('the row kinds keep the housekeeping tools they had, and the differences between them are the differences they had', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });

  const over = (target, ownerKind) => toolboxOver(window, target, ownerKind);

  assert.deepEqual(slots(over(
    sectionByTitle(document, 'One').querySelector(':scope > .ev-title > .ev-title-text'), 'section')),
  [...SECTION_TOOLS, '-', ...CONTENT_ADDS, '-', ...ROW_OWN_TOOLS.section],
  'a section toolbox is the three section tools, a rule, the six content adds, a rule, then copy, copy '
  + 'element, paste after, paste here and delete — the housekeeping run it had before the family, in the '
  + 'order it had it');
  assert.equal(headerOf(over(
    sectionByTitle(document, 'One').querySelector(':scope > .ev-title > .ev-title-text'), 'section')),
  'Section 1',
  'and that toolbox names the section by the number this suite\'s own numbering guard gives it');

  for (const kind of ['comment', 'code', 'property', 'file', 'url']) {
    const panel = over(rowTarget(document, kind), `${kind} row`);
    assert.equal(headerOf(panel), OWNER_HEADERS[kind],
      `the toolbox is still named for the ${kind} row it was opened on`);
    assert.deepEqual(slots(panel), [...SECTION_TOOLS, '-', ...CONTENT_ADDS, '-', ...ROW_OWN_TOOLS[kind]],
      `a ${kind} row's toolbox is the three section tools, a rule, the six content adds, a rule, then `
      + `the ${kind} kind's own tools — and the run after the second rule is exactly what that kind has `
      + 'always offered, in the order it offered it');
  }

  assert.deepEqual(slots(over(pictureByCaption(document, 'solo').querySelector(':scope > .ev-img'), 'a picture')), [...CONTENT_ADDS, '-',
    'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
    'size-original', 'standalone', '-', 'open-image', '-', ...PICTURE_OWN_TOOLS],
  'and a picture\'s toolbox is its six adds, then its sizes, its standalone and its open-image, then '
  + 'rename file, paste after and delete — no section tool between any of them');

  // The differences the spec names by kind, said plainly. Each summons its own toolbox, because one
  // toolbox element serves them all.
  const filePanel = over(rowTarget(document, 'file'), 'file row');
  assert.ok(!toolIn(filePanel, 'copy-element'),
    'a file row offers copy of its text and no copy element — a file row has no element to copy, and '
    + 'the family did not make one');
  const urlPanel = over(rowTarget(document, 'url'), 'url row');
  assert.ok(!toolIn(urlPanel, 'paste-after'),
    'a URL row offers no paste after, and never has');
  assert.ok(toolIn(over(rowTarget(document, 'file'), 'file row'), 'rename-file'),
    'rename file sits on the file row, where it has always sat');
  assert.ok(toolIn(over(pictureByCaption(document, 'solo').querySelector(':scope > .ev-img'), 'a picture'), 'rename-file'),
    '…and on the picture that has a file behind it, and on no other surface in this document');
  assert.ok(toolIn(over(rowTarget(document, 'url'), 'url row'), 'edit'),
    'edit sits on the URL row, first among its kind\'s own tools');
  assert.ok(!toolIn(over(
    sectionByTitle(document, 'One').querySelector(':scope > .ev-title > .ev-title-text'), 'section'),
  'rename-file'),
  'and no rename tool moved onto a section toolbox');

  const stripPanel = over(pictureByCaption(document, 'first').closest('.ev-shot-row'), 'strip');
  for (const action of ['copy', 'copy-element', 'paste-after', 'paste-here', 'delete', 'rename-file', 'edit']) {
    assert.ok(!toolIn(stripPanel, action),
      `and the strip's toolbox holds no ${action} — no housekeeping tool belongs to a strip of images`);
  }
});

test('copy element and paste after still put the copy immediately after the row it was pressed on', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const two = sectionByTitle(document, 'Two');

  toolboxTool(window, one.querySelector('.ev-comment-text'), 'copy-element', 'comment row').click();
  toolboxTool(window, document.querySelector('.ev-prop-value'), 'paste-after', 'property row').click();
  assert.deepEqual(bodyClasses(two),
    ['ev-comment', 'ev-code', 'ev-property', 'ev-comment', 'ev-file', 'ev-url', 'ev-screenshot',
      'ev-screenshot'],
    'the copied comment landed immediately after the property row the paste was pressed on — a row the '
    + 'copy did not come from, in a different section, which is the rule this feature left alone');

  toolboxTool(window, two.querySelector(':scope > .ev-title > .ev-title-text'), 'copy-element', 'section').click();
  toolboxTool(window, one.querySelector(':scope > .ev-title > .ev-title-text'), 'paste-after', 'section').click();
  assert.deepEqual(topTitles(document), ['One', 'Two', 'Two', 'Three'],
    'a section copied and pasted after a section lands immediately after it at that level');
  assert.deepEqual(numbers(document), ['1', '1.1', '2', '3', '4'],
    'and the numbering re-reads the copy and everything after it — a pasted section is numbered by the '
    + 'same rule as any other, which is not the numbering a family add would have given it at the head');
});

test('paste here still puts the copy at the end of the body it was pressed on', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const three = sectionByTitle(document, 'Three');

  toolboxTool(window, one.querySelector('.ev-comment-text'), 'copy-element', 'comment row').click();
  toolboxTool(window, three.querySelector(':scope > .ev-title > .ev-title-text'), 'paste-here', 'section').click();
  const body = bodyClasses(three);
  assert.deepEqual(body, ['ev-comment', 'ev-comment'],
    'the pasted comment is the body\'s last child — the end this tool has always answered with, where '
    + 'the family\'s + section: sub answers with its first child. Both are still on the same toolbox');
});

test('delete still asks its confirmation for a section, and a declined answer leaves the document untouched', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const before = {
    titles: topTitles(document), numbers: numbers(document), one: bodyClasses(one),
    pictures: document.querySelectorAll('#evidence .ev-screenshot').length,
  };

  let asked = '';
  window.confirm = (message) => { asked = message; return false; };
  toolboxTool(window, one.querySelector(':scope > .ev-title > .ev-title-text'), 'delete', 'section').click();
  assert.equal(asked, 'Delete section "1 One" and all of its contents?',
    'a section delete still asks, naming the section by its number and its title and warning that what '
    + 'hangs below it goes too');
  assert.deepEqual(topTitles(document), before.titles, 'and a declined answer removes nothing');
  assert.deepEqual(numbers(document), before.numbers, '…leaves the numbering alone');
  assert.deepEqual(bodyClasses(one), before.one,
    '…and leaves the declined section\'s own body — its strip, its comment, its subsection — alone');
  assert.equal(document.querySelectorAll('#evidence .ev-screenshot').length, before.pictures,
    '…and leaves every picture in place, since the strip the body opens with is one of the things the '
    + 'confirmation was protecting');

  window.confirm = () => true;
  toolboxTool(window, sectionByTitle(document, 'Two').querySelector(':scope > .ev-title > .ev-title-text'),
    'delete', 'section').click();
  assert.deepEqual(topTitles(document), ['One', 'Three'],
    'an accepted answer removes the section and everything under it');
  assert.deepEqual(numbers(document), ['1', '1.1', '2'],
    'and the sections that remain re-number');
  assert.equal(document.querySelector('#evidence .ev-paste-target-pending'), null,
    'and no marker, cue or placeholder is left behind');
});

test('a section dropped into another section\'s body lands as that body\'s last child, where + section: sub lands it as the first', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const two = sectionByTitle(document, 'Two');

  // The move seam, because the pointer math in front of it is out of jsdom's reach (docs/testing.md):
  // a drop into a body asks for `moveElement(section, body, null)`.
  assert.equal(window.__evidence.moveElement(two, bodyOf(one), null), true,
    'a section may still be dropped into another section\'s body');
  assert.deepEqual(bodyClasses(one), ['ev-shot-row', 'ev-comment', 'ev-section', 'ev-section'],
    'and it lands as that body\'s last child, after the subsection that was already there — the end, '
    + 'not the head');
  assert.deepEqual(topTitles(document), ['One', 'Three'],
    'and no top-level section is left where the dragged one was');
  assert.deepEqual(numbers(document), ['1', '1.1', '1.2', '2'],
    'and the numbering re-reads both the dragged section and its new neighbours');

  const fresh = boot({ fs: createFileSystemEnv() });
  toolboxTool(fresh.window, sectionByTitle(fresh.document, 'One')
    .querySelector(':scope > .ev-title > .ev-title-text'), 'add-section-sub', 'section').click();
  assert.deepEqual(bodyClasses(sectionByTitle(fresh.document, 'One')).slice(0, 2), ['ev-section', 'ev-shot-row'],
    '+ section: sub from that heading is the opposite answer on purpose: the new section is the body\'s '
    + 'first child. Drag-and-drop has never worked that way, and it did not start to');
});

test('drag-and-drop still promotes and demotes, and the numbering rules re-read both shapes', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const nested = one.querySelector(':scope > .ev-body > .ev-section');

  assert.equal(window.__evidence.moveElement(nested, document.getElementById('evidence'), one), true,
    'a subsection dropped at the top level moves');
  assert.deepEqual(topTitles(document), ['One.one', 'One', 'Two', 'Three'],
    'and it comes out at the top level, in front of the section it used to sit inside');
  assert.deepEqual(numbers(document), ['1', '2', '3', '4'],
    'the promoted section takes a top-level number and everything after it follows');

  assert.equal(window.__evidence.moveElement(
    sectionByTitle(document, 'Two'), bodyOf(sectionByTitle(document, 'One')), null,
  ), true, 'a top-level section dropped into another section\'s body moves');
  assert.deepEqual(topTitles(document), ['One.one', 'One', 'Three'],
    'and it is a top-level section no longer');
  assert.deepEqual(bodyClasses(sectionByTitle(document, 'One')),
    ['ev-shot-row', 'ev-comment', 'ev-section'],
    'it landed at the end of that body, after the strip and the comment that were there');
  assert.deepEqual(numbers(document), ['1', '2', '2.1', '3'],
    'and it takes a nested number while the section that followed it at the top level moves up');
});

test('the Content menu keeps its drop rules, and it lists the sections the three verbs make at the depth each names', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  const three = sectionByTitle(document, 'Three');
  const entries = () => [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
  const entryFor = (title) => entries().find((entry) => entry.textContent.includes(title));
  const answer = (entry, zone, dragged) => {
    const found = window.__evidence.tocDropTarget(entry, zone, dragged);
    if (!found) return null;
    const container = found.container.id === 'evidence' ? 'evidence' : found.container.className;
    return [container, found.before ? found.before.className.split(' ')[0] : null];
  };

  assert.deepEqual(answer(entryFor('One'), 'inside', three), ['ev-body', null],
    'an entry dropped inside another maps to that section\'s body at its end — the seam a Content-menu '
    + 'drop asks, unchanged');
  assert.deepEqual(answer(entryFor('One'), 'before', three), ['evidence', 'ev-section'],
    'an entry dropped before another maps to the container the entry lives in, in front of that section');
  assert.deepEqual(answer(entryFor('One'), 'after', three), ['evidence', 'ev-section'],
    'and after maps to that container in front of the section that followed it');
  assert.deepEqual(answer(entryFor('One.one'), 'inside', one), null,
    'and an entry inside the dragged section\'s own subtree is still refused — the family added no new '
    + 'kind of target to the tree');

  const treeFor = (action) => {
    const fresh = boot({ fs: createFileSystemEnv() });
    toolboxTool(fresh.window, sectionByTitle(fresh.document, 'One')
      .querySelector(':scope > .ev-title > .ev-title-text'), action, 'section').click();
    return [...fresh.document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
      .map((entry) => entry.textContent.replace(/\s+/g, ' ').trim());
  };
  assert.deepEqual(treeFor('add-section-sub'),
    ['1 One', '1.1 Untitled', '1.2 One.one', '2 Two', '3 Three'],
    'a `+ section: sub` pressed on a heading appears in the tree one level below it, at the head of '
    + 'that body — the Content menu follows the document, and this feature changed nothing about how it '
    + 'reads it');
  assert.deepEqual(treeFor('add-section-sib'),
    ['1 One', '1.1 One.one', '2 Untitled', '3 Two', '4 Three'],
    'a `+ section: sib` appears beside it, at the top level, immediately after it');
  assert.deepEqual(treeFor('add-section-top'),
    ['1 One', '1.1 One.one', '2 Untitled', '3 Two', '4 Three'],
    'and a `+ section: top` appears at the top level too — beside a top-level section, and inside a '
    + 'subsection it would be at the top level, which is the difference the tree shows');
});

test('the add toolbox keeps its placement controls and its fold, and pressing a section tool changes none of them', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const band = addToolbox(document);
  const group = band.querySelector(':scope > .ev-add-toolbox-group');
  const placement = () => [band.dataset.place, [...group.children].map((control) => control.dataset.action)];

  assert.deepEqual(placement(), ['bottom', ['arrow-left', 'arrow-right', 'collapse']],
    'the band opens at the bottom of the document with its two travel arrows and its fold control — the '
    + 'controls this feature had no licence to touch');
  assert.deepEqual([...band.children].map((child) => child.dataset.action || child.className),
    [...SECTION_TOOLS, ...CONTENT_ADDS, 'ev-add-toolbox-group'],
    'and the band is its nine tools in one run — the family first, then the six content adds — with the '
    + 'placement group last: what changed in ticket 04 was the tool count of that run, nothing else');

  for (const [action, place] of [['arrow-right', 'right'], ['arrow-down', 'bottom'], ['arrow-left', 'left']]) {
    endAddAction(document, action);
    assert.equal(band.dataset.place, place, `${action} still moves the band to the ${place} placement`);
  }
  endAddAction(document, 'arrow-down');
  endAddAction(document, 'collapse');
  assert.deepEqual(placement(), ['hidden', ['expand']],
    'and the fold still takes the band out to its single expand control');
  endAddAction(document, 'expand');
  assert.deepEqual(placement(), ['bottom', ['arrow-left', 'arrow-right', 'collapse']],
    '…and still brings the band and all its controls back');

  const one = sectionByTitle(document, 'One');
  for (const action of SECTION_TOOLS) {
    toolboxTool(window, one.querySelector(':scope > .ev-title > .ev-title-text'), action, 'section').click();
    assert.deepEqual(placement(), ['bottom', ['arrow-left', 'arrow-right', 'collapse']],
      `pressing ${action} from a section toolbox left the band's placement, arrows and fold exactly as `
      + 'they were: the family added tools to the band\'s row, and nothing else about it');
    assert.equal(band.querySelectorAll(`[data-action="${action}"]`).length, 1,
      `…and it did not duplicate the tool that was pressed, or move it out of the band's row`);
  }
});

test('no section tool brings a placement preview, a marker or a drop line with it, whichever surface pressed it', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');
  // The three surfaces that carry the family. The two that do not — a strip's toolbox and a picture's —
  // are guarded by the two checks at the top of this file, which is why they are not pressed here.
  const surfaces = [
    ['a section toolbox', () => one.querySelector(':scope > .ev-title > .ev-title-text')],
    ['a comment row toolbox', () => one.querySelector('.ev-comment-text')],
    ['a file row toolbox', () => document.querySelector('.ev-file a')],
    ['the add toolbox at the foot', () => addToolbox(document)],
  ];
  const SHAPES = /drop|preview|marker|ghost|guide|cue|insert/i;
  const shaped = () => [...document.querySelectorAll('body *')]
    .filter((el) => SHAPES.test(String(el.className || '')))
    .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
  assert.deepEqual(shaped(), [], 'nothing in the page reads as a drop line, preview, marker or guide '
    + 'before anything is pressed');

  for (const [name, target] of surfaces) {
    const sectionsBefore = new Set(document.querySelectorAll('#evidence .ev-section'));
    const chromeBefore = chromeActions(document);
    const rowsBefore = containersOf(document);

    if (name === 'the add toolbox at the foot') endAddAction(document, 'add-section-sib');
    else toolboxTool(window, target(), SECTION_TOOLS[0], name).click();

    const made = [...document.querySelectorAll('#evidence .ev-section')]
      .filter((section) => !sectionsBefore.has(section));
    assert.equal(made.length, 1, `${name}: exactly one section appeared`);
    assert.deepEqual([...made[0].querySelector(':scope > .ev-body').children], [],
      `${name}: and it is the empty section the tool makes — no content, and no placeholder or marker `
      + 'inside it');
    assert.deepEqual(chromeActions(document, made[0]), chromeBefore,
      `${name}: every mounted control outside the section that appeared is the control it was — no `
      + 'handle, rule or cue appeared on an element the tool did not make');
    assert.deepEqual(containersOf(document, made[0]), rowsBefore,
      `${name}: no body or screenshot row was split, wrapped or re-placed — the only containers that `
      + 'appeared belong to the new section');
    assert.deepEqual(shaped(), [], `${name}: and nothing drop-line, preview, marker or guide shaped`);
  }
});

/** Every mounted control in the document, by owner class and action, in document order — optionally
 *  with one subtree left out, which is how a check says "outside the section that just appeared". */
function chromeActions(document, except) {
  return [...document.querySelectorAll('#evidence [data-chrome] *')]
    .filter((control) => control.dataset.action && !(except && except.contains(control))
      && !control.closest('#evidence > .ev-section-palette')
      && !control.closest('#evidence > [data-add-toolbox]'))
    .map((control) => `${control.parentElement.parentElement.className.split(' ')[0]}:${control.dataset.action}`);
}

/** The containers a drop could have re-placed: bodies, strips and pictures — optionally with one
 *  subtree left out. */
function containersOf(document, except) {
  return [...document.querySelectorAll('#evidence .ev-body, #evidence .ev-shot-row, #evidence .ev-screenshot')]
    .filter((el) => !(except && except.contains(el)))
    .map((el) => el.className);
}

test('none of this feature\'s labels, sentences, glyphs, chips or separators reach the saved document, whichever surface pressed it', () => {
  const { window, document } = boot({ fs: createFileSystemEnv() });
  const one = sectionByTitle(document, 'One');

  toolboxTool(window, one.querySelector(':scope > .ev-title > .ev-title-text'), 'add-section-top', 'section').click();
  toolboxTool(window, one.querySelector('.ev-comment-text'), 'add-section-sib', 'comment row').click();
  toolboxTool(window, document.querySelector('.ev-url-link'), 'add-section-sib', 'url row').click();
  endAddAction(document, 'add-section-sub');

  const saved = window.__evidence.serialize();
  const evidence = new JSDOM(saved).window.document.querySelector('#evidence');
  for (const fragment of [
    'Add before this section', 'Add as the first thing inside this section',
    'Add after this section and at its level', 'Add after the current element',
    '+ section: top', '+ section: sub', '+ section: sib', '+ comment', '+ screenshot',
    'section-toolbox-group', 'ev-add-toolbox-group', 'ev-add-toolbox-row',
    'data-action=', 'data-section-palette', '<hr', 'Ctrl+', 'title="',
  ]) {
    assert.ok(!evidence.innerHTML.includes(fragment),
      `the saved evidence holds none of the family's chrome — not "${fragment}" — however many of its `
      + 'tools were pressed, from how many surfaces');
  }
  assert.equal(evidence.querySelectorAll('button').length, 0, 'no button of any kind was written out');
  assert.equal(evidence.querySelectorAll('svg').length, 0, 'nor any glyph');
  assert.equal(evidence.querySelectorAll('[data-chrome]').length, 0, 'nor any mounted chrome');
  assert.equal(evidence.querySelectorAll('.ev-section').length, 8,
    'while the four sections the presses made are in the file, beside the four the document started with');

  const reloaded = loadApp(saved, { fs: createFileSystemEnv() });
  assert.equal(reloaded.window.__evidence.serialize(), saved,
    'and a reload-then-save round trip leaves the bytes untouched — no state the presses left behind '
    + 'leaks into the file on the next save');
  assert.deepEqual(topTitles(reloaded.document), topTitles(document),
    'reloaded, the same sections stand in the same order');
  assert.deepEqual([...reloaded.document.querySelectorAll('#evidence .ev-section')]
    .map((section) => sectionBodyClasses(section)),
  [...document.querySelectorAll('#evidence .ev-section')].map((section) => sectionBodyClasses(section)),
    'with the same content in every body');
});
