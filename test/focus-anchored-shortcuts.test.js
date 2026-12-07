import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadApp, addFirstSection, sectionAction, sectionPalette, endAddAction, endAddShortcut,
  pressScreenshotTool, ADD_SHORTCUT_KEYS, createFileSystemEnv, dispatchContextMenu,
  screenshotRowAfterContent, stubImagePipeline, waitFor,
} from './helpers.js';

// .scratch/focus-anchored-adds/11 (spec Testing Decisions): the nine keyboard shortcuts
// are not a second, different API — each one puts content exactly where clicking its own
// button of the add toolbox would, from every kind of anchor, including paths where no
// pointer was involved at all. The key finds that button and clicks it, so there is one
// placement path; the anchor is read at insertion time, which is why nothing about the
// key itself carries a destination. `Ctrl+G` joined the table in
// .scratch/section-add-family/05, as the third verb of the section add family's key.
//
// Seam (the one the add-content, add-section-buttons and the row-after-add suites use):
// focus a content field, press the key (or click the button), and read the resulting
// document as children lists. Every container that could hold the new element is read:
// the evidence root, both section bodies, the row strip, and the sections nested in each
// body. Each cell pins an absolute expectation, so the two paths are compared against
// each other *and* against a place either of them could get wrong on its own — an add
// that went to the document end on both paths would fail twice, not cancel out.
//
// A jsdom click never moves focus, so each cell focuses its anchor field explicitly and
// never assumes the key or the click left focus where it started. What a real key and a
// real click do to focus belongs to
// test/focus-anchored-shortcuts.chromium.js.

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

const rowsIn = (parent, rowClass) => [...parent.querySelectorAll(`:scope > .${rowClass}`)];

const stripIn = (body) => rowsIn(body, 'ev-shot-row')[0];

const picturesIn = (strip) => [...strip.querySelectorAll(':scope > .ev-screenshot')];

const fieldOf = (row, selector) => row.querySelector(`:scope > ${selector}`);

/** The comment rows of a container, in document order, read as their text. */
const commentTexts = (parent) => rowsIn(parent, 'ev-comment')
  .map((row) => fieldOf(row, '.ev-comment-text').textContent);

const docTitle = (document) =>
  document.querySelector('#evidence h1.ev-doc-title > .ev-doc-title-text');

/**
 * Make the picture itself the focus target, exactly as spec A1 names it. No harness can
 * reach a picture by moving focus — it has no tabindex — so the check drives the app's
 * own document-level focus-in seam, the same way
 * test/focus-anchored-screenshot-adds.test.js does. What is under test is the placement
 * the app gives that focus, not whether a browser can focus an image.
 */
const focusPicture = (window, picture) =>
  picture.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }));

/**
 * One shape for every cell, built only through the app's own tools: two top-level
 * sections, the first holding a comment, a two-picture row strip, another comment and a
 * code row; the second ending the document with a single comment. "Immediately after the
 * focused row", "at the head of the focused section", "after the whole strip", "as a
 * top-level sibling" and "at the end of the ending section" are then five provably
 * different places.
 */
async function buildDocument() {
  const fs = createFileSystemEnv();
  const app = loadApp(undefined, { fs });
  stubImagePipeline(app.window);
  const first = addFirstSection(app.document);
  sectionAction(first, 'add-comment').click();
  // The strip sits below that comment, where this shape wants it, through the shared seam that
  // anchors on the body's last row: a section toolbox's `+ screenshot` starts the body it is made
  // in (.scratch/section-palette-head-adds/06).
  await screenshotRowAfterContent(app.window, first, { count: 2 });
  // The second comment comes from the strip's own toolbox, which adds after the whole strip.
  // A section toolbox's `+ comment` starts the body it is made in
  // (.scratch/section-palette-head-adds/03), and this shape wants the comment below the strip.
  pressScreenshotTool(app.window, stripIn(bodyOf(first)), 'add-comment');
  // The code row comes from the second comment's own toolbox, which adds after the row it was
  // opened on. A section toolbox's `+ code` now starts the body it is made in
  // (.scratch/section-palette-head-adds/04), and this shape wants the code row below the strip.
  sectionAction(rowsIn(bodyOf(first), 'ev-comment')[1], 'add-code').click();
  endAddAction(app.document, 'add-section-top');
  const second = [...app.document.querySelectorAll('#evidence > .ev-section')][1];
  sectionAction(second, 'add-comment').click();
  const strip = stripIn(bodyOf(first));
  const [pictureA, pictureB] = picturesIn(strip);
  return {
    ...app,
    fs,
    first,
    second,
    anchored: rowsIn(bodyOf(first), 'ev-comment')[0],
    later: rowsIn(bodyOf(first), 'ev-comment')[1],
    code: rowsIn(bodyOf(first), 'ev-code')[0],
    strip,
    pictureA,
    pictureB,
    last: rowsIn(bodyOf(second), 'ev-comment')[0],
  };
}

// The children of a container are read as labels, and the elements the document was built
// with carry their own. The new element is therefore never confused with one that was
// already there: an add that landed beside the wrong row shows up in the list even when
// both rows have the same class.
const labelOf = (built) => (child) => {
  if (child === built.anchored) return 'anchored';
  if (child === built.later) return 'later';
  if (child === built.code) return 'code';
  if (child === built.strip) return 'strip';
  if (child === built.pictureA) return 'picture-a';
  if (child === built.pictureB) return 'picture-b';
  if (child === built.last) return 'last';
  if (child === built.first) return 'first';
  if (child === built.second) return 'second';
  if (child.matches('.ev-doc-title')) return 'doc-title';
  if (child.matches('[data-add-toolbox]')) return 'toolbox';
  if (child.matches('.ev-section-palette')) return 'palette';
  return child.className;
};

/** The whole document a cell could have changed, as children lists. */
const shape = (document, built) => {
  const label = labelOf(built);
  const children = (element) => [...element.children].map(label);
  const nested = (body) => [...body.querySelectorAll(':scope > .ev-section')]
    .map((section) => [...section.querySelector(':scope > .ev-body').children].map(label));
  return {
    root: children(document.getElementById('evidence')),
    firstBody: children(bodyOf(built.first)),
    secondBody: children(bodyOf(built.second)),
    strip: children(built.strip),
    firstNested: nested(bodyOf(built.first)),
    secondNested: nested(bodyOf(built.second)),
  };
};

const BUILT = {
  // The single shared right-click toolbox sits at the end of the evidence root once the
  // document has been built (the build opens it to reach a section's own add buttons), so
  // it is part of the shape: no add may land in it or past it.
  root: ['doc-title', 'first', 'second', 'toolbox', 'palette'],
  firstBody: ['anchored', 'strip', 'later', 'code'],
  secondBody: ['last'],
  strip: ['ev-drag-handle', 'ev-row-controls', 'picture-a', 'picture-b'],
  firstNested: [],
  secondNested: [],
};

const BUILT_TOP = ['doc-title', 'first', 'ev-section', 'second', 'toolbox', 'palette'];

// ---------------------------------------------------------------------------
// The shortcut × anchor matrix.
// ---------------------------------------------------------------------------

// The nine actions of the add toolbox, with the row class each one creates. The key for
// each action comes from the shared ADD_SHORTCUT_KEYS table rather than being restated
// here, so the surface is pinned once.
const SHORTCUTS = [
  { action: 'add-section-top', label: '+ section: top' },
  { action: 'add-section-sub', label: '+ section: sub' },
  { action: 'add-section-sib', label: '+ section: sib' },
  { action: 'add-comment', label: '+ comment', rowClass: 'ev-comment' },
  { action: 'add-code', label: '+ code', rowClass: 'ev-code' },
  { action: 'add-property', label: '+ property', rowClass: 'ev-property' },
  { action: 'add-file', label: '+ file', rowClass: 'ev-file', file: true },
  { action: 'add-url', label: '+ URL', rowClass: 'ev-url' },
  { action: 'add-screenshot', label: '+ screenshot', pending: true },
];

// The four anchors the ticket names, each with the element a browser would send the key
// at — which is the element that holds focus, or the picture the app was told is focused.
const ANCHORS = [
  {
    what: 'a row as the anchor',
    reach(built) {
      const field = fieldOf(built.anchored, '.ev-comment-text');
      field.focus();
      assert.equal(built.document.activeElement, field, 'the row\'s field really holds focus');
      return field;
    },
  },
  {
    what: 'a section title as the anchor',
    reach(built) {
      const field = built.first.querySelector(':scope > .ev-title > .ev-title-text');
      field.focus();
      assert.equal(built.document.activeElement, field, 'the section title really holds focus');
      return field;
    },
  },
  {
    what: 'a picture inside a row strip as the anchor',
    reach(built) {
      focusPicture(built.window, built.pictureA);
      return built.pictureA;
    },
  },
  {
    what: 'nothing focused at all',
    reach(built) {
      const field = docTitle(built.document);
      field.focus();
      assert.equal(built.document.activeElement, field,
        'the document title really holds focus, which holds nothing in the section tree');
      return field;
    },
  },
];

/**
 * Where each action lands for each anchor, spelled out as the children of every container
 * it could land in. `X` is the class of the element the action creates — a row for the
 * five body adds, a section for `+ section: sub`, a pending placeholder for `+ screenshot`,
 * a top-level section for `+ section: top` and `+ section: sib`.
 */
const EXPECTED = {
  'add-section-top': {
    'a row as the anchor': { ...BUILT, root: BUILT_TOP },
    'a section title as the anchor': { ...BUILT, root: BUILT_TOP },
    'a picture inside a row strip as the anchor': { ...BUILT, root: BUILT_TOP },
    'nothing focused at all': { ...BUILT, root: ['doc-title', 'first', 'second', 'ev-section', 'toolbox', 'palette'] },
  },
  'add-section-sub': {
    'a row as the anchor': { ...BUILT, firstBody: ['anchored', 'ev-section', 'strip', 'later', 'code'], firstNested: [[]] },
    'a section title as the anchor': { ...BUILT, firstBody: ['ev-section', 'anchored', 'strip', 'later', 'code'], firstNested: [[]] },
    'a picture inside a row strip as the anchor': { ...BUILT, firstBody: ['anchored', 'strip', 'ev-section', 'later', 'code'], firstNested: [[]] },
    'nothing focused at all': { ...BUILT, secondBody: ['last', 'ev-section'], secondNested: [[]] },
  },
  // `+ section: sib` takes the innermost section holding the anchor, and every anchored row,
  // title and picture in this shape sits directly inside a top-level section — so for these
  // anchors it coincides with `+ section: top`, the overlap the family accepts by design
  // (.scratch/section-add-family/spec.md, Further Notes). The nesting where the two verbs
  // disagree is pinned by name in test/add-toolbox-section-adds.test.js.
  'add-section-sib': {
    'a row as the anchor': { ...BUILT, root: BUILT_TOP },
    'a section title as the anchor': { ...BUILT, root: BUILT_TOP },
    'a picture inside a row strip as the anchor': { ...BUILT, root: BUILT_TOP },
    'nothing focused at all': { ...BUILT, root: ['doc-title', 'first', 'second', 'ev-section', 'toolbox', 'palette'] },
  },
  ...Object.fromEntries(
    ['add-comment', 'add-code', 'add-property', 'add-file', 'add-url'].map((action) => [
      action,
      {
        'a row as the anchor': {
          ...BUILT,
          firstBody: ['anchored', actionRowClass(action), 'strip', 'later', 'code'],
        },
        'a section title as the anchor': {
          ...BUILT,
          firstBody: [actionRowClass(action), 'anchored', 'strip', 'later', 'code'],
        },
        'a picture inside a row strip as the anchor': {
          ...BUILT,
          firstBody: ['anchored', 'strip', actionRowClass(action), 'later', 'code'],
        },
        'nothing focused at all': {
          ...BUILT,
          secondBody: ['last', actionRowClass(action)],
        },
      },
    ]),
  ),
  'add-screenshot': {
    'a row as the anchor': {
      ...BUILT,
      strip: ['ev-drag-handle', 'ev-row-controls', 'picture-a', 'picture-b', 'ev-screenshot-pending'],
    },
    'a section title as the anchor': {
      ...BUILT,
      firstBody: ['ev-screenshot-pending', 'anchored', 'strip', 'later', 'code'],
    },
    'a picture inside a row strip as the anchor': {
      ...BUILT,
      strip: ['ev-drag-handle', 'ev-row-controls', 'picture-a', 'ev-screenshot-pending', 'picture-b'],
    },
    'nothing focused at all': { ...BUILT, secondBody: ['last', 'ev-screenshot-pending'] },
  },
};

function actionRowClass(action) {
  return { 'add-comment': 'ev-comment', 'add-code': 'ev-code', 'add-property': 'ev-property',
    'add-file': 'ev-file', 'add-url': 'ev-url' }[action];
}

/** Focus one cell's anchor and trigger one action, by key or by button. */
async function run(built, anchor, { action, file }, { byKey }) {
  // The picker runs inside the action, so the file to pick is chosen before the trigger.
  if (file) built.fs.env.sourceFile = new built.window.File(['shortcut bytes'], `${action}.json`);
  const target = anchor.reach(built);
  if (byKey) endAddShortcut(built.window, action, target);
  else endAddAction(built.document, action);
  // `+ file` is the one action that lands after an asynchronous round trip; every other
  // action in the matrix is answered synchronously.
  if (file) await waitFor(() => built.document.querySelector('#evidence .ev-file'));
  return shape(built.document, built);
}

for (const shortcut of SHORTCUTS) {
  for (const anchor of ANCHORS) {
    const key = ADD_SHORTCUT_KEYS[shortcut.action];
    test(`Ctrl+${key} (${shortcut.label}) lands where clicking ${shortcut.label} lands, with ${anchor.what}`, async () => {
      const expected = EXPECTED[shortcut.action][anchor.what];
      assert.ok(expected, `${shortcut.action} has an expectation for ${anchor.what}`);

      const clicked = await buildDocument();
      const byClick = await run(clicked, anchor, shortcut,
        { byKey: false });

      const pressed = await buildDocument();
      const byKey = await run(pressed, anchor, shortcut,
        { byKey: true });

      assert.deepEqual(byKey, byClick,
        `Ctrl+${key} left the document in the same shape as its button — one placement path, not two`);
      assert.deepEqual(byKey, expected,
        `Ctrl+${key} placed ${shortcut.label} at ${anchor.what} — and that place is spelled out here, so both paths could be wrong`);
      assert.deepEqual(byClick, expected,
        `clicking ${shortcut.label} placed it in the same spelled-out place`);
    });
  }
}

// ---------------------------------------------------------------------------
// The key from app chrome, after the anchor is gone, and in a run.
// ---------------------------------------------------------------------------

test('a shortcut pressed in app chrome uses the anchor remembered from the last content focus', async () => {
  const built = await buildDocument();
  const { document, window, first } = built;

  const chromeStops = [
    ['the add toolbox itself', () => document.querySelector(
      '#evidence > [data-add-toolbox] > button[data-action="add-comment"]')],
    ['a table-of-contents entry', () => document.querySelector('#toc-tree .toc-entry')],
    ['the toolbar', () => document.getElementById('save-btn')],
    ['the help panel', () => document.querySelector('#help-panel .help-topic-link')],
    ['an opened section toolbox', () => sectionPalette(first).querySelector('[data-action="delete"]')],
    ['a row\'s own right-click toolbox', () => {
      dispatchContextMenu(window, fieldOf(built.later, '.ev-comment-text'));
      return document.querySelector(
        '#evidence > .ev-section-palette[data-section-palette] [data-action="add-comment"]');
    }],
  ];

  fieldOf(built.anchored, '.ev-comment-text').focus();
  chromeStops.forEach(([where, findControl], i) => {
    // Re-read the control each time: chrome is rebuilt around every add, so a control
    // found once would be a detached element by the second round.
    const control = findControl();
    assert.ok(control, `the check can find a control to focus in ${where}`);
    control.focus();
    assert.notEqual(document.activeElement, fieldOf(built.anchored, '.ev-comment-text'),
      `${where}: this focus really moved`);
    endAddShortcut(window, 'add-comment', control);
    // Name each comment as it appears — the app focuses the field it just created — so
    // the six of them can be told apart when the list of texts is read back: chrome
    // focus may drop the anchor without the run reversing itself, and an unlabelled run
    // of identical rows could not show that.
    document.activeElement.textContent = `chrome ${i}`;
  });

  assert.deepEqual(
    shape(document, built),
    { ...BUILT, firstBody: ['anchored', 'ev-comment', 'ev-comment', 'ev-comment', 'ev-comment',
      'ev-comment', 'ev-comment', 'strip', 'later', 'code'] },
    'six chrome stops, six comments, each one grown from the row the author left behind',
  );
  assert.deepEqual(commentTexts(bodyOf(first)),
    ['', 'chrome 0', 'chrome 1', 'chrome 2', 'chrome 3', 'chrome 4', 'chrome 5', ''],
    'the six comments read back in the order the shortcuts were pressed, in one run below '
    + 'the row the author left behind — chrome focus dropped the anchor of nothing');
  assert.deepEqual(shape(document, built).secondBody, ['last'],
    'and the document end gained nothing while the author never left their row');
});

test('the add toolbox advertises the key of every shortcut this suite presses', () => {
  const { document } = loadApp();
  const advertised = {};
  const buttons = document.querySelectorAll(
    '#evidence > [data-add-toolbox] > button[data-action]');
  for (const button of buttons) {
    const hint = button.querySelector(':scope > .ev-action-shortcut');
    if (hint) advertised[button.dataset.action] = hint.textContent;
  }

  // The app writes a hint on each of its own buttons, from a table of its own; this suite
  // presses the keys of ADD_SHORTCUT_KEYS. If the two tables disagree, every cell of the
  // matrix below presses a key the app does not answer to — and the button itself promises
  // a key that does nothing, which is the bug worth catching on its own.
  assert.deepEqual(
    Object.keys(advertised).sort(),
    Object.keys(ADD_SHORTCUT_KEYS).sort(),
    'the nine buttons of the add toolbox each advertise one shortcut key, and no more',
  );
  for (const [action, key] of Object.entries(ADD_SHORTCUT_KEYS)) {
    assert.equal(advertised[action], `Ctrl+${key}`,
      `the ${action} button advertises Ctrl+${key}, the key this suite presses for it`);
  }
});

test('a shortcut pressed after the anchored row was deleted takes the fallback', async () => {
  const built = await buildDocument();
  const { document, window } = built;

  fieldOf(built.anchored, '.ev-comment-text').focus();
  sectionAction(built.anchored, 'delete').click();
  assert.ok(!document.contains(built.anchored), 'the anchored row left the document');

  // Where a browser puts the focus when the element holding it is removed: nowhere, the
  // body. The key is sent from there, exactly as the app would receive it.
  endAddShortcut(window, 'add-comment', document.body);

  assert.deepEqual(
    shape(document, built),
    { ...BUILT, firstBody: ['strip', 'later', 'code'], secondBody: ['last', 'ev-comment'] },
    'the add fell back to the end of the ending section rather than failing or vanishing',
  );
});

test('a run of shortcuts grows downward from the anchor and leaves the document end alone', async () => {
  const built = await buildDocument();
  const { document, window } = built;

  fieldOf(built.anchored, '.ev-comment-text').focus();
  for (const word of ['one', 'two', 'three']) {
    endAddShortcut(window, 'add-comment', document.activeElement);
    document.activeElement.textContent = word;
  }

  assert.deepEqual(
    shape(document, built),
    { ...BUILT, firstBody: ['anchored', 'ev-comment', 'ev-comment', 'ev-comment',
      'strip', 'later', 'code'] },
    'each new comment became the anchor for the next, so the run grew down from the row',
  );
  assert.deepEqual(commentTexts(bodyOf(built.first)), ['', 'one', 'two', 'three', ''],
    'the run reads back in the order it was typed; a run that kept anchoring on the first '
    + 'row would come out as three, two, one');
  assert.deepEqual(shape(document, built).secondBody, ['last'],
    'the ending section is untouched at the end of the run');
});

// ---------------------------------------------------------------------------
// The keys the new shortcut must not take, and the auto-repeat of a held key.
// ---------------------------------------------------------------------------

// .scratch/section-add-family/05, spec D7: the family's three keys are Ctrl+E, Ctrl+U and Ctrl+G, all
// bare Ctrl+letter. Ctrl+I was rejected at the table itself because the add-shortcut branch of the key
// handler runs *ahead* of the guard that swallows Ctrl/Cmd+B, I and U inside any editable: a Ctrl+I add
// would fire while the author is typing and that guard would never see the key. These checks hold both
// halves of that decision — the editor keeps the keys the guard owns, and the family's keys answer the
// same way the two it already had do, inside a field and outside one.

/** Press one key at one element, through the app's own delegated key handler. */
function pressKey(window, target, key, modifiers = {}) {
  const event = new window.KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true, ...modifiers,
  });
  target.dispatchEvent(event);
  return event;
}

/**
 * A document with one section and one comment row, the caret sitting in that row's field, every rich-text
 * command the app could issue recorded, and a way to count what any key added.
 */
function typingIntoComment() {
  const { window, document } = loadApp();
  const commands = [];
  document.execCommand = (command, ui, value) => { commands.push([command, value]); return true; };
  const section = addFirstSection(document);
  endAddAction(document, 'add-comment');
  const field = document.querySelector('#evidence .ev-comment-text');
  assert.ok(field, 'the document has a comment field to type into');
  field.focus();
  assert.equal(document.activeElement, field, 'the caret really is in that field');
  return {
    window, document, commands, field, section,
    counts: () => ({
      sections: document.querySelectorAll('.ev-section').length,
      comments: document.querySelectorAll('.ev-comment').length,
    }),
  };
}

test('the no-rich-formatting guard keeps its keys: Ctrl+B and Ctrl+I inside a field still reach it', () => {
  // Every key here is one the add table does not answer, so the only thing in the app that can prevent it
  // inside a field is the formatting guard — and nothing prevents it outside one. A key this ticket had
  // stolen would show up either as an add or as a refusal that also happens outside a field.
  for (const [key, modifiers] of [
    ['b', { ctrlKey: true }], ['i', { ctrlKey: true }],
    ['b', { metaKey: true }], ['i', { metaKey: true }], ['u', { metaKey: true }],
  ]) {
    const held = `${modifiers.ctrlKey ? 'Ctrl' : 'Cmd'}+${key.toUpperCase()}`;

    const typed = typingIntoComment();
    const before = typed.counts();
    const inside = pressKey(typed.window, typed.field, key, modifiers);
    assert.equal(inside.defaultPrevented, true,
      `${held} inside a field is still swallowed — no rich formatting reaches the document`);
    assert.deepEqual(typed.commands, [], `${held} issued no editing command of any kind`);
    assert.deepEqual(typed.counts(), before, `${held} inside a field added no content either`);

    const outside = loadApp();
    const free = pressKey(outside.window, outside.document.body, key, modifiers);
    assert.equal(free.defaultPrevented, false,
      `${held} outside a field is left alone, which is what says the swallow above was the editable's guard`);
  }
});

test('Ctrl+U outside a field still adds a subsection, and Ctrl+G beside it adds a sibling section', () => {
  // The two verbs this ticket could have shadowed. Neither key belongs to the formatting guard — that
  // guard only ever sees B, I and U, and only inside an editable — so both still reach the add table, and
  // each lands the shape its verb names rather than the same place twice.
  for (const action of ['add-section-sub', 'add-section-sib']) {
    const { window, document } = loadApp();
    const section = addFirstSection(document);
    assert.equal(section.querySelector(':scope > .ev-title > .ev-title-text').textContent, '',
      'the document starts with one empty-titled top-level section');
    const before = {
      top: document.querySelectorAll('#evidence > .ev-section').length,
      all: document.querySelectorAll('.ev-section').length,
    };

    const event = pressKey(window, document.body, ADD_SHORTCUT_KEYS[action], { ctrlKey: true });

    assert.equal(event.defaultPrevented, true,
      `Ctrl+${ADD_SHORTCUT_KEYS[action].toUpperCase()} is answered by the add table`);
    assert.equal(document.querySelectorAll('#evidence > .ev-section').length,
      before.top + (action === 'add-section-sib' ? 1 : 0),
      `${action}: the new section joins the top level only where that verb says so`);
    assert.equal(document.querySelectorAll('.ev-section').length, before.all + 1,
      `and ${action} added exactly one section with the caret nowhere in the section tree`);
  }
});

test('Ctrl+U and Ctrl+G inside a field are claimed by the add table ahead of that guard, as they have been', () => {
  // The reason Ctrl+I stayed off the table, measured: these two keys already fire an add while the author
  // is typing, and the formatting guard never sees them. Ctrl+G joins them rather than moving the line,
  // and no formatting command is issued either way, which is the only part of the guard's job the add
  // table was ever able to take over.
  for (const action of ['add-section-sub', 'add-section-sib']) {
    const typed = typingIntoComment();
    const before = typed.counts();
    const held = pressKey(typed.window, typed.field, ADD_SHORTCUT_KEYS[action], { ctrlKey: true });
    assert.equal(held.defaultPrevented, true,
      `Ctrl+${ADD_SHORTCUT_KEYS[action].toUpperCase()} inside a field is still swallowed on its way through`);
    assert.deepEqual(typed.commands, [],
      `and ${action} issued no rich-formatting command from inside the field`);
    assert.equal(typed.counts().sections, before.sections + 1,
      `${action}: the add fired, which is exactly the behaviour that ruled Ctrl+I out`);
  }
});

test('holding a shortcut key down adds one element, not a run of them', () => {
  // The auto-repeat guard: the first keydown of a hold adds, every keydown the browser sends while the key
  // is held is ignored, and the author's focus moving onto what the add created does not turn one hold
  // into a run. Pinned for all three verbs of the family and for a content key beside them.
  for (const action of ['add-section-sib', 'add-section-top', 'add-section-sub', 'add-comment']) {
    const { window, document } = loadApp();
    const section = addFirstSection(document);
    const field = section.querySelector(':scope > .ev-title > .ev-title-text');
    field.focus();
    const before = document.querySelectorAll('.ev-section').length
      + document.querySelectorAll('.ev-comment').length;

    pressKey(window, field, ADD_SHORTCUT_KEYS[action], { ctrlKey: true });
    for (let held = 0; held < 4; held++) {
      endAddShortcut(window, action, document.activeElement, { repeat: true });
    }

    assert.equal(
      document.querySelectorAll('.ev-section').length + document.querySelectorAll('.ev-comment').length,
      before + 1,
      `Ctrl+${ADD_SHORTCUT_KEYS[action].toUpperCase()} held down left exactly one new element behind`,
    );
  }
});
