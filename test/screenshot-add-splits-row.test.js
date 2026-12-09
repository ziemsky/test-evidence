// .scratch/image-add-tools/05 and 06 (spec D4, D5, D6): a content add on a picture splits that
// picture's row at that picture. A row of five, the toolbox opened on the third picture, and the document reads
// `1 2 3 · comment · 4 5`: the comment takes the section-body slot immediately after the row and the
// pictures behind the pressed one carry on in a row of their own, aligned exactly like the row they came
// from. `+ screenshot` is the exception, as it is everywhere in this app — a picture add names the
// inside of a row and only ever grows it — and the row's own toolbox still never splits a row, which is
// the difference this whole feature turns on.
//
// Ticket 05 grew the route with `+ comment`; ticket 06 opened it for the rest of the app's content adds
// — `+ code`, `+ property`, `+ url` and the slow `+ file` round trip — so the toolbox over a picture now
// offers all six. Every check the split rule needs is written once per add: the ticket asks for each of
// the four to be checked, and the row-level rules of ticket 05 (last picture, no alignment written,
// a placeholder waiting, a picture flat in the body, the row's own toolbox) are read per add too.
// `+ file` is the one whose insert lands seconds after its click, so its checks hold the source picker
// open and read the document mid round trip.
//
// Every check here goes through the two seams the spec names: the summoned toolbox as DOM (right-click
// the part of the picture whose toolbox it is, read the panel's buttons) and the document after the tool
// is pressed (the section body's children as a class-name list, each row's pictures in order, each half's
// alignment attributes). The split is asserted against the same shape `paste after a picture` pins in
// test/copy-paste-element.test.js: the pressed picture keeps its own row wrapper, the new element sits
// between the halves, the tail stands in its own row dressed with its own chrome, and one row is left
// whole when there is no tail. Where the document's bytes are involved the check reads them back as a
// document, not as a regex over the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  appSource,
  assertCaretAtEnd,
  createFileSystemEnv,
  downloadText,
  elementClasses,
  functionBody,
  latestOperationResult,
  loadApp,
  loadAppWithBody,
  operationLines,
  toolboxOver,
  toolboxTool,
  waitFor,
} from './helpers.js';

// `middle · right` is the alignment the halves have to keep: neither is a default, so a half that fell
// back to defaults loses an attribute rather than merely painting differently.
const ALIGNED = ' data-valign="middle" data-halign="right"';

const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">'
  + '<span class="ev-text ev-doc-title-text"></span></h1></main>';

/** `count` authored pictures in document order, inside one screenshot row. */
function rowMarkup(count, attributes = ALIGNED) {
  const shots = Array.from({ length: count }, (unused, index) =>
    `<div class="ev-screenshot"><img class="ev-img" src="assets/shot${index + 1}.png">`
    + `<span class="ev-text ev-caption">shot ${index + 1}</span></div>`);
  return `<div class="ev-shot-row"${attributes}>${shots.join('')}</div>`;
}

/**
 * A one-section document whose body is one screenshot row of `count` pictures, plus anything else.
 * Pass `fs` for a document in folder mode, which is the only mode in which `+ file` is live.
 */
function appWithRow({ count = 5, attributes = ALIGNED, extra = '', fs, noFileSystemAccess } = {}) {
  const app = loadAppWithBody(rowMarkup(count, attributes) + extra,
    fs ? { fs } : (noFileSystemAccess ? { fileSystemAccess: false } : undefined));
  app.fs = fs;
  app.section = app.document.querySelector('#evidence > .ev-section');
  app.body = app.section.querySelector(':scope > .ev-body');
  app.rows = () => [...app.body.querySelectorAll(':scope > .ev-shot-row')];
  app.pictures = (row) => [...row.querySelectorAll(':scope > .ev-screenshot')];
  return app;
}

/**
 * Press one tool of the toolbox over a picture. The pointer sits on the picture's image, which is the
 * part of a picture that owns its own toolbox (.scratch/image-add-tools/02); the picture element's own
 * area belongs to the row.
 */
function pressPictureTool(app, picture, action) {
  const image = picture.querySelector(':scope > .ev-img');
  assert.ok(image, 'the picture carries the image a real pointer presses on');
  toolboxTool(app.window, image, action, 'picture').click();
}

/** The toolbox over a picture's image. */
const pictureToolbox = (app, picture) =>
  toolboxOver(app.window, picture.querySelector(':scope > .ev-img'), 'picture');

/**
 * The four content adds ticket 06 put into a picture's toolbox, in the order the toolbox lists
 * them, each with the row it puts in the gap it opens. `+ comment` — ticket 05's — is already
 * checked one by one above, so this list is what the new checks run over.
 */
const TICKET_06_ADDS = [
  { action: 'add-code', label: '+ code', rowClass: 'ev-code' },
  { action: 'add-property', label: '+ property', rowClass: 'ev-property' },
  { action: 'add-file', label: '+ file', rowClass: 'ev-file' },
  { action: 'add-url', label: '+ url', rowClass: 'ev-url' },
];

/** `+ file` of that list, named for the checks that read its round trip. */
const FILE_ADD = TICKET_06_ADDS.find((add) => add.action === 'add-file');

/** Every content add the toolbox over a picture offers, in its own order. */
const PICTURE_CONTENT_ADDS = ['add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url'];

/**
 * Keep the source picker open until the test releases it, so a check can read the document while
 * `+ file` is mid round trip. Everything before the picker — folder handle, permission check — has
 * already run; the asset write and the insert only run once the picker resolves.
 */
function holdSourcePicker(env) {
  env.holdSourcePicker = true;
  return () => env.releaseSourcePicker();
}

/**
 * Press one content add and wait for its row to be in the document. A synchronous add is in the
 * document by the time the click returns; `+ file` needs its picker held and released, which is the
 * round trip every one of its checks drives. `target` is the element the toolbox is summoned over and
 * `owner` says whose toolbox it is — a picture's, or the row's.
 */
async function pressAdd(app, target, add, owner = 'picture') {
  // A picture's toolbox opens over the picture's image; the row's toolbox opens over the row itself.
  const node = owner === 'picture' ? target.querySelector(':scope > .ev-img') : target;
  const tool = toolboxTool(app.window, node, add.action, owner);
  if (add.action !== 'add-file') {
    tool.click();
    return null;
  }
  // Every loop over the four adds presses `+ file` the same way: one ordinary file, held at the picker
  // until the check releases it.
  app.fs.env.sourceFile = app.fs.env.sourceFile ?? new app.window.File(['payload'], 'evidence note.txt');
  const release = holdSourcePicker(app.fs.env);
  tool.click();
  await waitFor(() => app.fs.env.sourcePickerCalls.length === 1, { label: 'the source picker opened' });
  release();
  await waitFor(() => app.body.querySelectorAll(':scope > .ev-file').length === 1,
    { label: 'the asset write finished and the file row landed' });
  return release;
}

/**
 * The arithmetic of a split, read however the add got there: the section body holds the front half,
 * the new row, and the back half; the front half is the row that was clicked, both halves carry the
 * row's own alignment and a full set of its chrome, and the pictures divide at the pressed one.
 */
function assertRowSplitInTwo(app, row, shots, index, add) {
  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', `.${add.rowClass}`, '.ev-shot-row'],
    `the body reads front half, the row ${add.label} made, back half`);
  const [head, tail] = app.rows();
  assert.equal(head, row, 'the front half is the row that was clicked, not a rebuilt one');
  assert.ok(app.body.children[1].classList.contains(add.rowClass),
    `the row standing in the gap is a ${add.rowClass} row`);
  assert.deepEqual(app.pictures(head), shots.slice(0, index + 1),
    `the front half keeps the pressed picture and every picture ahead of it`);
  assert.deepEqual(app.pictures(tail), shots.slice(index + 1),
    'and the pictures behind it carry on together in the row after the new row');
  assert.equal(tail.previousElementSibling, app.body.children[1],
    'the back half stands immediately after the new row');
  for (const [name, half] of [['front half', head], ['back half', tail]]) {
    for (const [axis, value] of [['data-valign', 'middle'], ['data-halign', 'right']]) {
      assert.equal(half.getAttribute(axis), value,
        `the ${name} keeps the row\u2019s ${axis} alignment`);
    }
    assert.equal(half.querySelectorAll(':scope > .ev-row-controls').length, 1,
      `the ${name} carries exactly one row strip, from the refresh path`);
    assert.equal(half.querySelectorAll(':scope > .ev-drag-handle').length, 1,
      `and exactly one row drag handle, so the ${name} is draggable like any other row`);
    assert.equal(half.querySelectorAll(':scope > .ev-screenshot > .ev-controls').length,
      app.pictures(half).length,
      `and every picture of the ${name} still has its own mounted control strip`);
  }
}

// ---------------------------------------------------------------------
// The toolbox itself: one new tool, from the shared add list.
// ---------------------------------------------------------------------

test('the toolbox over a picture offers all six content adds, in the order every other toolbox offers them', () => {
  const app = appWithRow({ fs: createFileSystemEnv() });
  const [picture] = app.pictures(app.rows()[0]);
  const panel = pictureToolbox(app, picture);
  const tools = [...panel.querySelectorAll(':scope > button')];

  // Ticket 06 (spec D1): the picture's toolbox is the app's existing content-add list followed by the
  // picture's own action list — the same two lists the screenshot row's toolbox already concatenates.
  // Nothing about this panel's tool list is written out by hand.
  assert.deepEqual(tools.map((button) => button.dataset.action),
    [...PICTURE_CONTENT_ADDS,
      'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
      'size-original', 'standalone', 'open-image', 'rename-file', 'paste-after', 'delete'],
    'the six adds lead the panel in the shared order, then the picture\u2019s own verbs');
  const adds = tools.slice(0, PICTURE_CONTENT_ADDS.length);
  assert.deepEqual(adds.map((button) => button.dataset.action), PICTURE_CONTENT_ADDS,
    'the six adds sit at the head of the panel, in the app\u2019s content-add order');
  assert.deepEqual(adds.map((button) => button.querySelector(':scope > .ev-action-label').textContent),
    ['+ comment', '+ code', '+ property', '+ screenshot', '+ file', '+ url'],
    'each labelled as every other toolbox labels it — the labels are not written out for this panel');
  for (const button of adds) {
    assert.equal(button.title, 'Add after the current element',
      `and ${button.dataset.action} carries the shared tooltip of a summoned toolbox's + tool`);
  }
  assert.ok(!adds.some((button, index) => index
    && button.previousElementSibling.matches('[data-palette-separator]')),
  'the six adds are drawn as one group, with no rule between any two of them');
  assert.ok(!adds[0].previousElementSibling.matches('[data-palette-separator]'),
    'and no rule falls above the first of them either');
});

test('the toolbox over a picture greys + file and + screenshot exactly as the row\u2019s toolbox greys them', () => {
  // Ticket 06: the disabled states of the adds a picture's toolbox now offers are the rest of the app's,
  // not new ones. In a document with no File System Access at all both file-backed adds are greyed, each
  // with the app's reason ahead of the shared sentence — and the picture's toolbox says it in the same
  // words as the toolbox over the row the picture sits in.
  const app = appWithRow({ noFileSystemAccess: true });
  const row = app.rows()[0];
  const [picture] = app.pictures(row);
  const addStates = (panel) => [...panel.querySelectorAll(':scope > button')]
    .slice(0, PICTURE_CONTENT_ADDS.length)
    .map((button) => ({ action: button.dataset.action, disabled: button.disabled, title: button.title }));
  const onPicture = addStates(pictureToolbox(app, picture));
  const onRow = addStates(toolboxOver(app.window, row, 'row'));

  assert.deepEqual(onPicture, onRow,
    'every one of the six adds is as available, and worded the same way, in either toolbox');
  assert.deepEqual(onPicture.filter((tool) => tool.disabled).map((tool) => tool.action),
    ['add-screenshot', 'add-file'],
    'the two file-backed adds are the greyed ones, and only they are');
  assert.deepEqual(
    onPicture.filter((tool) => tool.disabled).map((tool) => tool.title),
    ['Adding screenshots requires File System Access. Add after the current element',
      'File attachments require File System Access. Add after the current element'],
    'each greyed add leads with the app\u2019s reason, ahead of the sentence every summoned toolbox uses');
});

test('the picture\u2019s own mounted strip gains none of these tools, whatever the toolbox now offers', () => {
  // Ticket 06: the eighteen tools belong to the toolbox, not to the strip. The strip a mounted picture
  // carries is the picture's settings and its verbs, and no add joins it.
  const app = appWithRow();
  const row = app.rows()[0];
  const mounted = row.querySelectorAll(':scope > .ev-screenshot > .ev-controls')[0];
  assert.ok(mounted, 'the authored picture is mounted, so its hover strip is in the document');
  assert.deepEqual([...mounted.querySelectorAll(':scope > button')].map((button) => button.dataset.action),
    ['size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
      'size-original', 'standalone', 'open-image', 'rename-file', 'paste-after', 'delete'],
    'the strip holds the picture\u2019s settings and verbs and none of the six content adds');
});

// ---------------------------------------------------------------------
// The split: one rule, read the way paste-after-a-picture reads it.
// ---------------------------------------------------------------------

test('the third picture of five splits its row: the body reads 1 2 3, comment, 4 5', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);
  assert.equal(shots.length, 5, 'the authored row holds five pictures');

  pressPictureTool(app, shots[2], 'add-comment');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment', '.ev-shot-row'],
    'the section body reads front half, the new comment, tail half');
  const [head, tail] = app.rows();
  const comment = app.body.querySelector(':scope > .ev-comment');
  assert.equal(head, row, 'the pressed picture keeps its own row wrapper — the half ahead is not rebuilt');
  assert.deepEqual(app.pictures(head), [shots[0], shots[1], shots[2]],
    'the front half keeps the pressed picture and every picture ahead of it');
  assert.deepEqual(app.pictures(tail), [shots[3], shots[4]],
    'and the pictures behind it carry on together in a row of their own');
  assert.equal(comment.previousElementSibling, head, 'the new comment sits immediately after the front half');
  assert.equal(tail.previousElementSibling, comment, 'and the tail immediately after the comment');
  assert.equal(comment.querySelector(':scope > .ev-comment-text').textContent, '',
    'the comment is the empty one a + comment builds, text field and all');

  for (const [name, half] of [['front half', head], ['tail half', tail]]) {
    assert.equal(half.getAttribute('data-valign'), 'middle',
      `the ${name} keeps the row\u2019s vertical alignment`);
    assert.equal(half.getAttribute('data-halign'), 'right',
      `…and its horizontal one: both halves are aligned like the row they came from `
      + '(.scratch/image-add-tools/03)');
    assert.equal(half.querySelectorAll(':scope > .ev-row-controls').length, 1,
      `the ${name} carries exactly one row strip, and it came from the refresh path`);
    assert.equal(half.querySelectorAll(':scope > .ev-drag-handle').length, 1,
      `and exactly one row drag handle, so the ${name} is draggable like any other row`);
    assert.equal(half.querySelectorAll(':scope > .ev-screenshot > .ev-controls').length,
      app.pictures(half).length,
      `and every picture of the ${name} still has its own mounted control strip`);
  }
});

test('the first picture of five is left alone in its row and the other four move behind the comment', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  pressPictureTool(app, shots[0], 'add-comment');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment', '.ev-shot-row']);
  const [head, tail] = app.rows();
  assert.equal(head, row, 'the row is not replaced');
  assert.deepEqual(app.pictures(head), [shots[0]], 'the head is the pressed picture alone');
  assert.deepEqual(app.pictures(tail), [shots[1], shots[2], shots[3], shots[4]],
    'every picture behind it moves, in order');
  assert.deepEqual([head.getAttribute('data-valign'), head.getAttribute('data-halign')], ['middle', 'right'],
    'the head keeps the alignment');
  assert.deepEqual([tail.getAttribute('data-valign'), tail.getAttribute('data-halign')], ['middle', 'right'],
    'and so does a tail four pictures long');
});

test('the last picture of a row leaves the row whole: the comment simply follows it', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  pressPictureTool(app, shots[4], 'add-comment');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment'],
    'an empty tail produces no second row');
  assert.equal(app.rows()[0], row, 'and no row is created or rebuilt');
  assert.deepEqual(app.pictures(row), shots, 'the row keeps all five pictures');
});

// The rule is "aligned like the source", never "aligned by default": a row that carries neither
// attribute still produces two halves that carry neither.
test('a row that set no alignment splits into two halves that set none either', () => {
  const app = appWithRow({ count: 4, attributes: '' });
  const row = app.rows()[0];
  const shots = app.pictures(row);
  assert.ok(!row.hasAttribute('data-valign') && !row.hasAttribute('data-halign'),
    'the authored row sets no alignment at all');

  pressPictureTool(app, shots[1], 'add-comment');

  const [head, tail] = app.rows();
  assert.deepEqual(app.pictures(head), [shots[0], shots[1]], 'the row split anyway');
  assert.deepEqual(app.pictures(tail), [shots[2], shots[3]]);
  for (const [name, half] of [['front half', head], ['tail half', tail]]) {
    assert.ok(!half.hasAttribute('data-valign') && !half.hasAttribute('data-halign'),
      `the ${name} inherits the source\u2019s absence of alignment rather than gaining the defaults`);
  }
});

// ---------------------------------------------------------------------
// What counts as a picture: a placeholder is a live slot, not a picture.
// ---------------------------------------------------------------------

test('an unanswered + screenshot placeholder behind the pressed picture rides with the front half', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  // The placeholder is the app's own: `+ screenshot` on the second picture puts it inside that row,
  // immediately after the pressed picture.
  pressPictureTool(app, shots[1], 'add-screenshot');
  const pending = row.querySelector(':scope > .ev-screenshot-pending');
  assert.ok(pending, 'the unanswered placeholder sits inside the row, after the second picture');
  assert.equal(pending.previousElementSibling, shots[1], 'immediately after the pressed picture');

  pressPictureTool(app, shots[1], 'add-comment');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment', '.ev-shot-row']);
  const [head, tail] = app.rows();
  assert.deepEqual(
    [...head.querySelectorAll(':scope > .ev-screenshot, :scope > .ev-screenshot-pending')],
    [shots[0], shots[1], pending],
    'the front half keeps the pressed picture, the picture ahead of it, and the placeholder that was '
    + 'waiting behind it');
  assert.deepEqual(app.pictures(tail), [shots[2], shots[3], shots[4]],
    'the tail counts pictures, so the placeholder is not carried into it');
});

test('a tail of placeholders only produces no second row at all', () => {
  const app = appWithRow({ count: 2 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  pressPictureTool(app, shots[1], 'add-screenshot');
  const pending = row.querySelector(':scope > .ev-screenshot-pending');
  assert.ok(pending, 'the row\u2019s last picture is followed by an unanswered placeholder');

  pressPictureTool(app, shots[1], 'add-comment');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment'],
    'a row whose remaining members are placeholders leaves no second row behind the comment');
  assert.equal(pending.parentElement, row,
    'and the placeholder is not left stranded in a row of its own, or discarded with one');
});

// ---------------------------------------------------------------------
// Nothing to split: the answer every add had before this one, unchanged.
// ---------------------------------------------------------------------

test('a picture that is a direct child of a section body takes the body slot after itself', () => {
  const app = loadAppWithBody(
    '<div class="ev-screenshot"><img class="ev-img" src="assets/legacy.png">'
    + '<span class="ev-text ev-caption">legacy</span></div>'
    + '<div class="ev-code"><span class="ev-text ev-code-text">code below</span></div>',
  );
  const body = app.document.querySelector('#evidence > .ev-section > .ev-body');
  const shot = body.querySelector(':scope > .ev-screenshot');
  assert.equal(shot.parentElement, body, 'a legacy flat picture is a body child, with no row to split');

  pressPictureTool({ window: app.window, document: app.document }, shot, 'add-comment');

  assert.deepEqual(elementClasses(body), ['.ev-screenshot', '.ev-comment', '.ev-code'],
    'the comment lands in the body immediately after the picture — today\u2019s answer, no split, no crash');
  assert.equal(shot.querySelector('.ev-comment'), null,
    'and nothing was inserted inside the picture itself');
});

test('a picture whose row is not inside a section body places nothing and does not split anything', () => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  const main = BOOT_MAIN.replace('</main>',
    `${rowMarkup(3)}<div class="ev-comment"><span class="ev-text ev-comment-text">below</span></div></main>`);
  const app = loadApp(appSource().replace(BOOT_MAIN, main));
  const row = app.document.querySelector('#evidence > .ev-shot-row');
  const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
  assert.equal(row.parentElement, app.document.getElementById('evidence'),
    'hand-made markup put the row outside any section body');

  pressPictureTool(app, shots[1], 'add-comment');

  assert.deepEqual(app.document.querySelectorAll('#evidence .ev-comment').length, 1,
    'the add places nothing: there is no section body to place it in');
  assert.deepEqual([...row.querySelectorAll(':scope > .ev-screenshot')], shots,
    'and the row is left whole, exactly as it was');
});

// ---------------------------------------------------------------------
// What does not change: `+ screenshot`, and the row's own toolbox.
// ---------------------------------------------------------------------

test('+ screenshot on a picture still puts its placeholder inside the same row, after that picture', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  pressPictureTool(app, shots[2], 'add-screenshot');

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row'],
    'a picture add names the inside of a row and only ever grows it: no split, no second row');
  const pending = row.querySelector(':scope > .ev-screenshot-pending');
  assert.ok(pending, 'the placeholder joined the row the picture lives in');
  assert.equal(pending.previousElementSibling, shots[2], 'immediately after the pressed picture');
  assert.deepEqual(app.pictures(row), shots, 'and the row still holds all five pictures');
});

test('a screenshot row\u2019s own toolbox still adds after the whole row and never splits it', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  toolboxTool(app.window, row, 'add-comment', 'row').click();

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-comment'],
    'the row\u2019s toolbox lands after the row it was opened on — the difference between it and a '
    + 'picture\u2019s toolbox is the whole point of the feature');
  assert.deepEqual(app.pictures(row), shots, 'and the row is left whole');
  assert.equal(app.rows().length, 1, 'with no second row anywhere in the body');
});

// ---------------------------------------------------------------------
// The rest of the answer, unchanged.
// ---------------------------------------------------------------------

test('the split leaves the rest of the answer as it was: numbering, status line, toolbox, caret', () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);
  const numberBefore = app.section.querySelector(':scope > h2 > .ev-num').textContent;
  assert.deepEqual(operationLines(app.window), [], 'nothing has been reported to begin with');

  pressPictureTool(app, shots[2], 'add-comment');

  assert.equal(app.section.querySelector(':scope > h2 > .ev-num').textContent, numberBefore,
    'the section numbering is unchanged by the row that was cut');
  assert.deepEqual(operationLines(app.window), [
    'Operation started: Add comment',
    'Operation finished: Add comment — success — Add comment completed',
  ], 'and the status line is unchanged: the split reports nothing of its own, only the add every '
    + 'toolbox reports for its kind');
  assert.deepEqual([...app.document.querySelectorAll('#evidence [data-palette-active]')], [shots[2]],
    'the toolbox stays where it was: still hovering over the picture it was summoned on, not over '
    + 'either half of the row it just cut');
  const comment = app.body.querySelector(':scope > .ev-comment');
  const field = comment.querySelector(':scope > .ev-comment-text');
  assert.equal(app.document.activeElement, field, 'the new element\u2019s text field takes focus');
  assertCaretAtEnd(field);
});

test('the split runs the property alignment pass over the section whose row it cut', () => {
  const property = (key, value) => `<div class="ev-property"><span class="ev-text ev-prop-key">${key}</span>`
    + `<span class="ev-sep">:</span><span class="ev-text ev-prop-value">${value}</span></div>`;
  const app = appWithRow({ count: 5, extra: property('A', 'one') + property('Longest', 'two') });
  const shots = app.pictures(app.rows()[0]);
  app.window.__evidence.measureKeyWidth = (key) => key.textContent.length * 10;
  Object.defineProperty(app.body, 'clientWidth', { configurable: true, value: 500 });

  pressPictureTool(app, shots[2], 'add-comment');

  assert.deepEqual(
    [...app.body.querySelectorAll(':scope > .ev-property')].map((row) => row.getAttribute('data-key-w')),
    ['70', '70'],
    'the property rows behind the cut still share the one key column §18 gives them: the split did not '
    + 'skip the pass every other add runs',
  );
});

// ---------------------------------------------------------------------
// The other four content adds (ticket 06, spec D1, D4): `+ code`, `+ property`, `+ url` and the slow
// `+ file` are now offered by the toolbox over a picture, and each splits its row by the rule ticket 05
// established. One check per action for the split itself, and the row-level rules are read per add too —
// "the same way for every one of them" is the claim, so it is pinned per add rather than once.
// ---------------------------------------------------------------------

for (const add of TICKET_06_ADDS.filter((entry) => entry.action !== 'add-file')) {
  test(`the third picture of five splits its row for ${add.label}: 1 2 3, ${add.rowClass.slice(3)}, 4 5`, () => {
    const app = appWithRow({ count: 5 });
    const row = app.rows()[0];
    const shots = app.pictures(row);

    pressPictureTool(app, shots[2], add.action);

    assertRowSplitInTwo(app, row, shots, 2, add);
    assert.ok(app.body.children[1].contains(app.document.activeElement),
      `the caret went to work in the new ${add.rowClass} row, as it does from every other toolbox`);
  });
}

test('the picture’s + file cuts the row only once the asset write has finished, and its file row lands in the gap', async () => {
  // Spec D4: folder handle, permission check, picker, write — and only then is the destination read
  // again off the picture that was clicked. A destination worked out before the dialog opened is the
  // bug this ticket exists to prevent, so the check reads the document while the dialog is still up.
  const fs = createFileSystemEnv();
  const app = appWithRow({ count: 5, fs });
  const shots = app.pictures(app.rows()[0]);
  fs.env.sourceFile = new app.window.File(['a manifest'], 'evidence manifest.txt');
  const releasePicker = holdSourcePicker(fs.env);

  toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture').click();
  await waitFor(() => fs.env.sourcePickerCalls.length === 1, { label: 'the source picker opened' });

  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row'],
    'no row is cut, and no gap opened, while the asset write is still in the air');
  assert.deepEqual(app.pictures(app.rows()[0]), shots, 'the clicked picture is still in its row');
  assert.equal(app.body.querySelector('.ev-file'), null, 'and no file row has appeared anywhere');

  releasePicker();
  await waitFor(() => app.body.querySelectorAll('.ev-file').length === 1,
    { label: 'the write finished and the file row was inserted' });
  assertRowSplitInTwo(app, app.rows()[0], shots, 2, FILE_ADD);
  const link = app.body.children[1].querySelector(':scope > a');
  assert.equal(link.textContent, 'evidence manifest.txt', 'the file row names the asset it just copied');
  assert.equal(link.getAttribute('href'), 'assets/evidence%20manifest.txt', 'and links to it in assets/');
  assert.ok(fs.env.assetsFiles.has('evidence manifest.txt'), 'the asset itself is in the folder');
  assert.equal(latestOperationResult(app.document).message, 'File attached: evidence manifest.txt');
});

test('the + file round trip cancelled at the picker leaves the row whole, with the app’s cancellation report', async () => {
  const fs = createFileSystemEnv();
  fs.env.declineNextSourcePicker = true;
  const app = appWithRow({ count: 5, fs });
  const shots = app.pictures(app.rows()[0]);
  const authored = app.body.innerHTML;

  toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture').click();
  await waitFor(() => latestOperationResult(app.document)?.message === 'Attach file cancelled',
    { label: 'a cancelled picker is reported the way every other toolbox reports it' });

  assert.equal(latestOperationResult(app.document).outcome, 'information');
  assert.equal(app.body.innerHTML, authored, 'the row is not half-split and nothing was inserted');
  assert.deepEqual(app.pictures(app.rows()[0]), shots, 'the row is exactly as it was authored');
  assert.equal(fs.env.assetsFiles.size, 0, 'and no asset was written for an add the author called off');
});

test('a + file with no File System Access is greyed and leaves the document exactly as it was', async () => {
  const app = appWithRow({ noFileSystemAccess: true });
  const shots = app.pictures(app.rows()[0]);
  const tool = toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture');
  const authored = app.body.innerHTML;

  assert.equal(tool.disabled, true, 'the toolbox greys + file where the browser offers no file system');
  tool.click();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(app.body.innerHTML, authored, 'pressing the greyed tool changes nothing at all');
});

test('the + file round trip that fails on the write leaves the row whole, with the app’s failure report', async () => {
  const fs = createFileSystemEnv();
  const app = appWithRow({ count: 5, fs });
  const shots = app.pictures(app.rows()[0]);
  const authored = app.body.innerHTML;
  fs.env.sourceFile = new app.window.File(['bytes'], 'broken.dat');
  fs.env.failNextAssetClose = 'disk full';

  toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture').click();
  await waitFor(() => latestOperationResult(app.document)?.message.startsWith('File not added —'),
    { label: 'a failed write is reported the way every other toolbox reports it' });

  assert.equal(latestOperationResult(app.document).message, 'File not added — disk full');
  assert.equal(app.body.innerHTML, authored, 'a failed write cuts no row and inserts no row');
  assert.deepEqual(app.pictures(app.rows()[0]), shots);
});

test('a + file whose clicked picture was deleted while the dialog was open falls back to today’s settled answer', async () => {
  // Spec D4: the picture the placement was read from is gone by the time the write comes back. The row
  // it came out of has no gap to land in, so nothing is cut — the settled insert answers with the slot
  // the click resolved, after the row, rather than splitting a detached element or inserting nowhere.
  const fs = createFileSystemEnv();
  const app = appWithRow({ count: 5, fs });
  const shots = app.pictures(app.rows()[0]);
  fs.env.sourceFile = new app.window.File(['gone'], 'gone.txt');
  const releasePicker = holdSourcePicker(fs.env);

  toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture').click();
  await waitFor(() => fs.env.sourcePickerCalls.length === 1, { label: 'the source picker opened' });

  pictureToolbox(app, shots[2]).querySelector(':scope > button[data-action="delete"]').click();
  assert.equal(shots[2].isConnected, false, 'the clicked picture is gone from the document');
  assert.deepEqual(app.pictures(app.rows()[0]), [shots[0], shots[1], shots[3], shots[4]],
    'and its row survived with the rest of its pictures');

  releasePicker();
  await waitFor(() => app.body.querySelectorAll('.ev-file').length === 1, { label: 'the write finished' });
  assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', '.ev-file'],
    'the row was not split behind a picture that is no longer in it');
  assert.deepEqual(app.pictures(app.rows()[0]), [shots[0], shots[1], shots[3], shots[4]],
    'the half that is there is the row as it stands');
  assert.equal(latestOperationResult(app.document).message, 'File attached: gone.txt');
});

test('a + file whose clicked picture was moved out of its row while the dialog was open leaves that row whole', async () => {
  // The other half of spec D4's detached answer: the picture is still in the document, but it is no
  // longer in a row, so there is no pair of halves to make. The settled insert takes the slot the
  // click resolved — after the row the picture came out of — rather than building a row around a
  // picture that has since moved, or inserting the file inside the row it was cut out of.
  const fs = createFileSystemEnv();
  const app = appWithRow({ count: 4, fs });
  const row = app.rows()[0];
  const shots = app.pictures(row);
  fs.env.sourceFile = new app.window.File(['moved'], 'moved.txt');
  const releasePicker = holdSourcePicker(fs.env);

  toolboxTool(app.window, shots[2].querySelector(':scope > .ev-img'), 'add-file', 'picture').click();
  await waitFor(() => fs.env.sourcePickerCalls.length === 1, { label: 'the source picker opened' });

  app.body.insertBefore(shots[2], row);
  assert.equal(shots[2].parentElement, app.body, 'the picture now sits flat in the section body');

  releasePicker();
  await waitFor(() => app.body.querySelectorAll('.ev-file').length === 1, { label: 'the write finished' });

  assert.deepEqual(elementClasses(app.body), ['.ev-screenshot', '.ev-shot-row', '.ev-file'],
    'the file row lands where the click aimed, after the row it was read off; the row was not cut');
  assert.deepEqual(app.pictures(app.rows()[0]), [shots[0], shots[1], shots[3]],
    'the row keeps the three pictures still in it, in order');
  assert.equal(latestOperationResult(app.document).message, 'File attached: moved.txt');
});

// The row-level rules of ticket 05, read for each of the four adds.

for (const add of TICKET_06_ADDS) {
  test(`${add.label} on the last picture of a row leaves the row whole and puts its row after it`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 3, fs: fs ?? undefined });
    const shots = app.pictures(app.rows()[0]);

    await pressAdd(app, shots[2], add);

    assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', `.${add.rowClass}`],
      `the body holds the row and the row ${add.label} put after it`);
    assert.equal(app.rows().length, 1, 'no second row was created behind the last picture');
    assert.deepEqual(app.pictures(app.rows()[0]), shots, 'the row keeps every picture it was authored with');
    assert.deepEqual([app.rows()[0].getAttribute('data-valign'), app.rows()[0].getAttribute('data-halign')],
      ['middle', 'right'], 'and it keeps its alignment');
  });
}

for (const add of TICKET_06_ADDS) {
  test(`${add.label} splits a row that carries no alignment, and neither half gains one`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 4, attributes: '', fs: fs ?? undefined });
    const shots = app.pictures(app.rows()[0]);

    await pressAdd(app, shots[1], add);

    assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', `.${add.rowClass}`, '.ev-shot-row']);
    for (const [name, half] of [['front half', app.rows()[0]], ['back half', app.rows()[1]]]) {
      assert.ok(!half.hasAttribute('data-valign') && !half.hasAttribute('data-halign'),
        `the ${name} inherits the source’s absence of alignment rather than gaining defaults`);
    }
    assert.deepEqual(app.pictures(app.rows()[0]), shots.slice(0, 2), 'the front half is still the pictures up to the clicked one');
    assert.deepEqual(app.pictures(app.rows()[1]), shots.slice(2), 'and the back half the rest');
  });
}

for (const add of TICKET_06_ADDS) {
  test(`an unanswered placeholder behind the picture ${add.label} was pressed on rides with the front half`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 3, fs: fs ?? undefined });
    const row = app.rows()[0];
    const shots = app.pictures(row);
    // The placeholder is the app's own: `+ screenshot` puts it inside the row, after the pressed picture.
    pressPictureTool(app, shots[1], 'add-screenshot');
    const pending = row.querySelector(':scope > .ev-screenshot-pending');
    assert.ok(pending, 'the unanswered placeholder sits inside the row, behind the second picture');

    await pressAdd(app, shots[1], add);

    const [head, tail] = app.rows();
    assert.equal(head.contains(pending), true,
      `it rides in the front half with the picture ${add.label} was pressed on`);
    assert.equal(tail.contains(pending), false, 'and it is not carried into the back half');
  });
}


for (const add of TICKET_06_ADDS) {
  test(`a tail that is only an unanswered placeholder builds no second row for ${add.label}`, async () => {
    // §23's discard rule seen from the add's side: the pictures behind the pressed one are counted by
    // the same question that counts a row, and an unanswered placeholder is not one of them. A tail
    // with no picture in it builds no row at all — and the placeholder is not thrown away with it.
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 2, fs: fs ?? undefined });
    const row = app.rows()[0];
    const shots = app.pictures(row);

    pressPictureTool(app, shots[1], 'add-screenshot');
    const pending = row.querySelector(':scope > .ev-screenshot-pending');
    assert.ok(pending, `the row\u2019s last picture is followed by an unanswered placeholder`);

    await pressAdd(app, shots[1], add);

    assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', `.${add.rowClass}`],
      `${add.label} pressed on that last picture leaves the row and its own row after it, and no half-row`);
    assert.equal(pending.parentElement, row,
      'and the placeholder is not stranded in a row of its own, nor discarded with one');
  });
}

for (const add of TICKET_06_ADDS) {
  test(`a picture that sits flat in the section body takes ${add.label} in a body slot, and no row is made or cut`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = loadAppWithBody(
      '<div class="ev-screenshot"><img class="ev-img" src="assets/legacy.png">'
      + '<span class="ev-text ev-caption">legacy</span></div>'
      + '<div class="ev-comment"><span class="ev-text ev-comment-text">below</span></div>',
      fs ? { fs } : undefined,
    );
    app.fs = fs;
    app.body = app.document.querySelector('#evidence > .ev-section > .ev-body');
    const [flat] = app.body.querySelectorAll(':scope > .ev-screenshot');

    await pressAdd(app, flat, add);

    // A flat picture is in no row, so there is no row to cut and no half to make. Which body slot the
    // add takes is the app's existing answer for a flat picture and unchanged by this ticket; what is
    // pinned here is that the picture stays where it is and no row appears around it.
    assert.deepEqual(elementClasses(app.body), ['.ev-screenshot', `.${add.rowClass}`, '.ev-comment'],
      `the add went into the body beside the picture, exactly as ${add.label} did before this ticket`);
    assert.equal(app.body.querySelectorAll('.ev-shot-row').length, 0,
      'and no row was conjured around a picture that never was in one');
  });
}

for (const add of TICKET_06_ADDS) {
  test(`the same ${add.label} from the row’s own toolbox still never splits the row`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 3, fs: fs ?? undefined });
    const row = app.rows()[0];
    const shots = app.pictures(row);

    await pressAdd(app, row, add, 'row');

    assert.deepEqual(elementClasses(app.body), ['.ev-shot-row', `.${add.rowClass}`],
      `the body holds the row and the row ${add.label} put after it`);
    assert.deepEqual(app.pictures(app.rows()[0]), shots,
      'every picture is still in the row it was authored in: the row was not cut');
    assert.equal(app.rows().length, 1, 'and there is no second row anywhere in the body');
  });
}

/**
 * Save the document and hand back the bytes it wrote. With a file system in reach the app writes its
 * own `index.html` into the folder it picks; without one it hands over a download. The fs branch
 * clears the previous bytes first, so waiting for a file means waiting for this save.
 */
async function savedBytesOf(app) {
  const button = app.document.getElementById('save-btn');
  if (app.fs) {
    app.fs.env.files.delete('index.html');
    button.click();
    await waitFor(() => app.fs.env.files.has('index.html'),
      { label: 'the save click wrote the document into the picked folder' });
    return app.fs.env.files.get('index.html');
  }
  const before = app.downloads.length;
  button.click();
  await waitFor(() => app.downloads.length > before, { label: 'the save click handed over a file' });
  return downloadText(app.downloads.filter((entry) => entry.name).at(-1));
}

for (const add of TICKET_06_ADDS) {
  test(`a row split by ${add.label} saves as two aligned rows with no chrome, and saving the reopened file is byte-identical`, async () => {
    const fs = add.action === 'add-file' ? createFileSystemEnv() : null;
    const app = appWithRow({ count: 5, fs: fs ?? undefined });
    const shots = app.pictures(app.rows()[0]);

    await pressAdd(app, shots[2], add);
    // The file add's round trip can save on the way through, so the check waits for the save its own
    // click produces instead of trusting that the last download is the one it just asked for.
    const saved = await savedBytesOf(app);

    const wrappers = [...saved.matchAll(/<div class="ev-shot-row"([^>]*)>/g)];
    assert.equal(wrappers.length, 2, 'the file carries the two halves as authored row wrappers');
    assert.ok(wrappers.every(([, attributes]) => attributes.includes('data-valign="middle"')
      && attributes.includes('data-halign="right"')),
    'each with its alignment written on it, so the layout survives a save and a reload');
    const savedRows = [...new JSDOM(saved).window.document
      .querySelectorAll('#evidence > .ev-section > .ev-body > .ev-shot-row')];
    assert.equal(savedRows.length, 2, 'read back as a document, the two halves are still there');
    for (const savedRow of savedRows) {
      assert.equal(savedRow.querySelectorAll('[data-chrome]').length, 0,
        'and none of their chrome reaches the file');
    }

    const reopened = loadApp(saved, app.fs ? { fs: app.fs } : undefined);
    reopened.fs = app.fs;
    const resaved = await savedBytesOf(reopened);
    assert.equal(resaved, saved, 'save, reload, save again: the split is idempotent');
  });
}

// ---------------------------------------------------------------------
// Where the answer comes from. A synchronous add clicks and inserts in the same breath, so the document
// cannot tell a placement captured at click time from one re-derived at insert time, nor one decision
// point from two copies of it. Those two requirements are claims about the code, so this check reads the
// code — the same seam test/section-add-placement.test.js reads for the section add family.
// ---------------------------------------------------------------------

test('the split answers through the one placement decision point and re-derives its halves where it inserts', () => {
  const source = appSource();

  const placement = functionBody(source, 'clickedAddPlacement');
  assert.ok(placement.includes('PICTURE_SPLITTING_ADD_ACTIONS.includes(action)'),
    'a picture\u2019s splitting adds are answered inside the placement decision point every summoned toolbox '
    + 'already uses, not in the branch that builds the comment');
  assert.ok(placement.includes('parent: split.body') && placement.includes('splitsRow: true'),
    'the answer names the section body as its destination and says the slot it hands back splits a row');
  assert.ok(placement.includes('anchor: row'),
    'and it carries along the element the pointer was on — the picture the answer is re-derived from, the '
    + 'same convention the asynchronous file add already travelled with');
  for (const verb of ['add-comment', 'add-code', 'add-property', 'add-url', 'add-file']) {
    assert.ok(!placement.includes(`'${verb}'`),
      `the decision names ${verb} nowhere: one rule serves the whole family, so the four adds ticket 06 `
      + 'brought in cost no branch of their own here');
  }

  assert.ok(source.includes('var PICTURE_SPLITTING_ADD_ACTIONS = ROW_CONTENT_ADDS')
    && functionBody(source, 'paletteActionsForTarget').includes('ROW_CONTENT_ADDS.concat(screenshotActions('),
    'the family that one rule serves is derived from the app\u2019s content-add list rather than named verb by '
    + 'verb, and the picture\u2019s toolbox concatenates that same list \u2014 which is how the six tools arrived '
    + 'as a family, and why four new ones cost no code here')

  const insert = functionBody(source, 'insertAddSplittingRow');
  assert.ok(insert.includes('splitRowAround(placement.anchor)'),
    'the halves are read from that element when the insert runs, not remembered when the tool was pressed');
  assert.ok(insert.includes('insertAtPlacement(placement, node)') && insert.includes('return;'),
    'and an answer that turns out to have no row to split falls back to today\u2019s insert: it places the '
    + 'element and touches no row, which is what keeps a failed add from emptying a live one');
  assert.ok(insert.includes('buildRowHalf(split.tail, split.frontRow)'),
    'the tail row is built by the helper a drop or a paste already splits rows with, with the source row as '
    + 'its state source — never by hand');
  assert.ok(insert.includes('refreshChrome()') && !insert.includes("'ev-shot-row'"),
    'and its chrome arrives through the normal refresh path: the insert names no row class of its own');
  assert.ok(functionBody(source, 'splitRowAround').includes('rowShots(frontRow)'),
    'the pictures that travel are read with the question that counts pictures, so an unanswered '
    + 'placeholder is not among them');
  assert.ok(functionBody(source, 'splitRowAround').includes('if (!frontRow) return null;')
    && functionBody(source, 'splitRowAround').includes("!body.matches('.ev-body')"),
    'and a picture with no row, or a row that is not in a section body, answers no split at all');

  // Ticket 06 (spec D4): the split has one landing, and it is reached both from the one insert every
  // synchronous content add shares and from the settled insert + file takes after its write — never from a
  // verb that decided to split on its own.
  assert.ok(functionBody(source, 'insertAddedRow').includes('insertAddSplittingRow(placement, node)'),
    'every synchronous content add lands through one insert that knows about the split');
  assert.equal((source.match(/insertAddedRow\(/g) || []).length, 5,
    'declared once and used by all four synchronous add branches, so no add decides for itself whether a row is cut');
  const settled = functionBody(source, 'insertAtSettledPlacement');
  assert.ok(settled.includes('insertAddSplittingRow(placement, node)'),
    'the settled insert — the one route that waits for a folder handle, a picker and an asset write — hands '
    + 'its answer to that same insert, so the file row cannot be dropped inside the picture\u2019s row between '
    + 'two pictures');
  assert.ok(!settled.includes('splitRowAround') && !settled.includes('buildRowHalf'),
    'and it grows no half-row of its own: there is no second body of split code the two routes could drift apart in');
  assert.ok(settled.includes('var anchor = placement.anchor;'),
    'an answer with no row to cut still falls through to today\u2019s settled answer beside the anchor it travelled with');
  assert.ok(functionBody(source, 'addFile').includes('insertAtSettledPlacement(placement, fileRow)'),
    'and the file add still hands its row to the settled insert, the route its round trip has always taken');
});

// ---------------------------------------------------------------------
// The split is real content.
// ---------------------------------------------------------------------

test('a split row saves as two aligned rows with no chrome and reopens split', async () => {
  const app = appWithRow({ count: 5 });
  const row = app.rows()[0];
  const shots = app.pictures(row);

  pressPictureTool(app, shots[2], 'add-comment');
  app.document.getElementById('save-btn').click();
  const saved = await downloadText(app.downloads.filter((entry) => entry.name).at(-1));

  const savedDocument = new JSDOM(saved).window.document;
  const savedRows = [...savedDocument.querySelectorAll('#evidence > .ev-section > .ev-body > .ev-shot-row')];
  assert.equal(savedRows.length, 2, 'the file carries two screenshot-row wrappers');
  for (const savedRow of savedRows) {
    assert.equal(savedRow.getAttribute('data-valign'), 'middle', 'each carrying its alignment…');
    assert.equal(savedRow.getAttribute('data-halign'), 'right', '…on both axes');
    assert.equal(savedRow.querySelectorAll('[data-chrome]').length, 0,
      'and none of their chrome reaches the file');
  }
  assert.equal(savedDocument.querySelectorAll('#evidence .ev-body > .ev-comment').length, 1,
    'the comment between them is authored content too');

  const reopened = loadApp(saved);
  const reopenedBody = reopened.document.querySelector('#evidence > .ev-section > .ev-body');
  assert.deepEqual(elementClasses(reopenedBody), ['.ev-shot-row', '.ev-comment', '.ev-shot-row'],
    'reloading reproduces the same document');
  const [head, tail] = [...reopenedBody.querySelectorAll(':scope > .ev-shot-row')];
  assert.deepEqual([...head.querySelectorAll(':scope > .ev-screenshot img')].map((img) => img.getAttribute('src')),
    ['assets/shot1.png', 'assets/shot2.png', 'assets/shot3.png'], 'the front half\u2019s pictures, in order');
  assert.deepEqual([...tail.querySelectorAll(':scope > .ev-screenshot img')].map((img) => img.getAttribute('src')),
    ['assets/shot4.png', 'assets/shot5.png'], 'and the tail\u2019s');
});
