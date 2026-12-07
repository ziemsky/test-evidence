import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPEN_IMAGE_REPORT, createFileSystemEnv, dispatchClick, dispatchMouse, documentHandleKey, downloadText,
  endAddAction, latestOperationResult, loadAppWithBody, operationLines, pasteImage, pressOpenImageTool,
  recordOpenWindows, resolvedSource, screenshotPictures, screenStyles, sectionAction, stylesheetRule,
  tick, toolboxOver, waitFor, stubImagePipeline,
} from './helpers.js';

// image-click-open: the screenshot picture's two entrances to one command.
//
// Ticket 02 pinned what opening a screenshot's picture asks the browser to do,
// in test/open-screenshot-picture.test.js, while the toolbox's open image tool
// was still the only entrance to it. This suite is ticket 03's: the shortcut — a
// plain left-click on the picture — held to the identical recorded request rather
// than to a similar one, on the same screenshot, against the same recorder. The
// toolbox entrance is pressed here only where the two have to be compared.
//
// Seam (spec, Testing Decisions): the live rendered document plus a dispatched
// click — the same seam the right-click screenshot toolbox suite uses — and,
// for the one presentation fact (the picture's cursor), the embedded
// stylesheet's own rule text, which is how the add-content suite pins the
// toolbox's block. jsdom resolves no cascade and lays out nothing, so the
// second seam is the only portable way to say what the pointer is. Nothing
// here reaches into the app: jsdom's own open-window function is a
// not-implemented stub, so every check replaces that browser surface with the
// shared recorder before dispatching anything and asserts only what was
// recorded. No check here needs layout, scrolling or pointer geometry, so none
// belongs in the Chromium suite (spec, Testing Decisions); the real-browser
// guard that the shortcut left focus alone is the existing focus-anchored
// screenshot add check, pressed at the centre of a real picture, which passes
// untouched.

// The screenshot's authored markup — its picture and its caption, plus the size
// preset that shrinks it on the page. `src: null` asks for a picture with no
// source at all, which is the only thing that can put the nothing-to-open case
// under test.
function shotMarkup({ src = 'assets/checkout-total.png', caption = 'Checkout total', size = 'medium' } = {}) {
  return '<div class="ev-screenshot" data-size="' + size + '">' +
    '<img class="ev-img"' + (src === null ? '' : ' src="' + src + '"') + ' alt="' + caption + '">' +
    '<span class="ev-text ev-caption">' + caption + '</span></div>';
}

// A browser-like plain left click: it bubbles, it is cancelable, it names the
// left button and a viewport point, and the app can be read afterwards to see
// whether it suppressed the browser's own default action.
const leftClick = (window, target) => dispatchClick(window, target);

test('a left-click on a screenshot picture opens that picture in a new window', () => {
  const { document, window } = loadAppWithBody(shotMarkup({ size: 'small' }));
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];
  assert.ok(picture, 'the authored screenshot keeps its picture');

  leftClick(window, picture);

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/checkout-total.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'the picture click asks for exactly what the open image tool asks for');
});

test('the picture click and the toolbox open image tool ask the browser identically, and only the pressed tool reports', () => {
  // The load-bearing assertion of the feature: one behaviour, two entrances.
  // Both are driven in the same booted document, on the same screenshot, under
  // the same recorder, so nothing but the entrance differs. The literal request
  // is restated from ticket 02 so the identity cannot be satisfied by two
  // copies of the same wrong call.
  const { document, window } = loadAppWithBody(shotMarkup({ size: 'small' }));
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];

  leftClick(window, picture);
  const fromClick = calls.slice();
  pressOpenImageTool(window, picture);

  assert.deepEqual(calls.slice(fromClick.length), fromClick,
    'the toolbox tool records exactly the request the picture click recorded');
  assert.deepEqual(calls, [
    { url: resolvedSource('assets/checkout-total.png'), target: '_blank', features: 'noopener,noreferrer' },
    { url: resolvedSource('assets/checkout-total.png'), target: '_blank', features: 'noopener,noreferrer' },
  ], 'and both entrances ask for the picture file itself, in a new window, with the app features');
  // One respect in which the two entrances differ, named rather than left to be
  // discovered: the operation report belongs to the pressed tool, so the toolbox
  // route writes "Open image" to the status line and the picture click writes
  // nothing. The ticket asks for the routine to be reused and the report to stay
  // as it is, so the shortcut invents no status line of its own.
  assert.deepEqual(operationLines(window), OPEN_IMAGE_REPORT,
    'and only the pressed tool reported: the picture click opens with no status line of its own');
});

test('a picture click on a picture with no source is silent: no request, no error, nothing on the report', () => {
  // The whole of the tool's failure mode, inherited by the shortcut: the
  // authored picture carries no source attribute at all, which is the only thing
  // that can put the guard under test — with a source on the picture a request
  // would be recorded whether or not the app guarded.
  const { document, window } = loadAppWithBody(shotMarkup({ src: null, caption: 'Missing capture' }));
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];
  assert.ok(picture && !picture.hasAttribute('src'), 'the authored picture has no source at all');

  // An exception is not caught where the click is dispatched: a listener that
  // throws reports to the window, not to the code that dispatched the event, so
  // the errors are collected where the app's failure would actually surface.
  const errors = [];
  window.addEventListener('error', (event) => errors.push(`${event.message}`));

  const logged = operationLines(window).length;
  leftClick(window, picture);

  assert.deepEqual(errors, [], 'the click threw nothing');
  assert.deepEqual(calls, [], 'and asked nothing of the browser');
  // A picture click is no operation of the app's, so the nothing-to-open case
  // leaves not one line on the report: no failure, no warning, no message.
  assert.deepEqual(operationLines(window, logged), [], 'and wrote nothing to the status line');
});

test('a picture answers the same way in a shot row, standalone, and sitting in a section body', () => {
  // Placement and size preset are irrelevant to the shortcut: what each picture
  // hands the browser is its own source, a new window, and the app features.
  const placements = [
    ['in a shot row', `<div class="ev-shot-row">${shotMarkup({ src: 'assets/row.png' })}</div>`, 'assets/row.png'],
    ['alone in a shot row',
      '<div class="ev-shot-row"><div class="ev-screenshot" data-size="large" data-standalone="">' +
      '<img class="ev-img" src="assets/standalone.png" alt="Standalone">' +
      '<span class="ev-text ev-caption">Standalone</span></div></div>', 'assets/standalone.png'],
    ['directly in a section body', shotMarkup({ src: 'assets/body.png', size: 'page-width' }), 'assets/body.png'],
    ['with an inline picture', shotMarkup({ src: 'data:image/png;base64,iVBORw0KGgo=' }), 'data:image/png;base64,iVBORw0KGgo='],
  ];

  for (const [placement, bodyMarkup, expectedSource] of placements) {
    const { document, window } = loadAppWithBody(bodyMarkup);
    const calls = recordOpenWindows(window);
    const picture = screenshotPictures(document)[0];
    assert.ok(picture, `${placement}: the screenshot has a picture`);

    leftClick(window, picture);

    assert.deepEqual(calls, [{
      url: expectedSource.startsWith('data:') ? expectedSource : resolvedSource(expectedSource),
      target: '_blank',
      features: 'noopener,noreferrer',
    }], `${placement}: the same request as every other placement`);
  }
});

test('a picture that arrived in the document\'s own markup answers like one created in this session', async () => {
  // The assertion that pins the single listener at the evidence root (D3): the
  // authored picture was never through the app's creation path at all, and the
  // pasted picture was. Neither is wired by hand, and both answer.
  const { document, window } = loadAppWithBody(`<div class="ev-shot-row">${shotMarkup()}</div>`);
  const calls = recordOpenWindows(window);

  // Create a screenshot the way an author does, and let its picture arrive in the
  // document through the paste path rather than by markup.
  stubImagePipeline(window);
  const section = document.querySelector('#evidence > .ev-section');
  sectionAction(section, 'add-screenshot').click();
  pasteImage(window, document.body);
  await waitFor(() => screenshotPictures(document).length === 2);

  // Read by where the source came from rather than by position in the strip: the picture created
  // this session joined the strip at the head of the body, ahead of the authored one
  // (.scratch/section-palette-head-adds/06).
  const authored = screenshotPictures(document).find((p) => p.getAttribute('src').startsWith('assets/'));
  const created = screenshotPictures(document)
    .find((p) => p.getAttribute('src').startsWith('data:image/png;base64,'));
  assert.ok(authored, 'a picture came from the document\'s own markup');
  assert.ok(created, 'a second arrived through the app\'s paste path');
  assert.equal(screenshotPictures(document)[0], created,
    'and the picture created this session leads the strip, ahead of the authored one '
    + '(.scratch/section-palette-head-adds/06)');

  leftClick(window, authored);
  leftClick(window, created);

  assert.deepEqual(calls.map((call) => call.target), ['_blank', '_blank'], 'both open a new window');
  assert.deepEqual(calls.map((call) => call.features), ['noopener,noreferrer', 'noopener,noreferrer'],
    'both with the app features');
  assert.equal(calls[0].url, resolvedSource('assets/checkout-total.png'), 'the authored picture opens its own file');
  assert.ok(calls[1].url.startsWith('data:image/png;base64,'), 'the created picture opens the data address it shows');
  assert.notEqual(calls[1].url, calls[0].url, 'and not the other picture\'s file');
});

test('a picture restored from a copy/paste snapshot answers to the click with no extra wiring', () => {
  // The pasted section's screenshot was rebuilt from the app's own snapshot, not
  // from markup and not by the creation flow, and nothing wires it up: the one
  // listener at the evidence root answers for it.
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/copied.png' })}</div>`,
  );
  const calls = recordOpenWindows(window);

  const section = document.querySelector('#evidence > .ev-section');
  sectionAction(section, 'copy-element').click();
  sectionAction(section, 'paste-after').click();

  const copies = [...document.querySelectorAll('#evidence > .ev-section')];
  assert.equal(copies.length, 2, 'the document now holds the pasted copy of the section');
  const [authored, pasted] = screenshotPictures(document);
  assert.ok(copies[1].contains(pasted), 'the copy carries a screenshot picture of its own');

  leftClick(window, pasted);

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/copied.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'and it opens exactly like the picture that arrived in the markup');
  assert.notEqual(pasted, authored, 'and it is a different picture from the one already in the document');
});

test('a picture whose source a rename rewrote answers to the click, and opens the new file', async () => {
  // A rename rewrites the picture's source in place; it does not recreate the
  // picture and wires nothing. The click that follows names the renamed asset.
  const fs = createFileSystemEnv();
  fs.env.idbStores.add('handles');
  fs.env.idbHandles.set(documentHandleKey(), fs.env.pickedDir);
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/shot.png' })}</div>`,
    { fs },
  );
  fs.env.assetsFiles.set('shot.png', new window.Blob(['px']));
  window.prompt = () => 'shot 2.png';
  await tick();

  document.querySelector('.ev-screenshot [data-action="rename-file"]').click();
  await waitFor(() => latestOperationResult(document)?.message?.startsWith('Renamed'));
  assert.equal(screenshotPictures(document)[0].getAttribute('src'), 'assets/shot%202.png', 'the rename rewrote the source');

  const calls = recordOpenWindows(window);
  leftClick(window, screenshotPictures(document)[0]);

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/shot%202.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'the click opens the file the picture now points at');
});

test('clicking any other part of the screenshot opens nothing', () => {
  // The matcher is the picture and nothing wider (D4). Every one of these sits
  // against or above the picture — the filename label lies over its corner — and
  // each keeps the behaviour its click has today.
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/parts.png' })}</div>`,
  );
  const calls = recordOpenWindows(window);
  const screenshot = document.querySelector('.ev-screenshot');
  const row = document.querySelector('.ev-shot-row');

  // The empty "add a screenshot here" placeholder, as the app itself opens it.
  sectionAction(document.querySelector('#evidence > .ev-section'), 'add-screenshot').click();
  const placeholder = document.querySelector('#evidence .ev-screenshot-pending');
  assert.ok(placeholder, 'the section body now offers the empty add placeholder');

  const parts = [
    ['the screenshot box', screenshot],
    ['the caption', screenshot.querySelector(':scope > .ev-caption')],
    ['the filename label', screenshot.querySelector(':scope > .ev-filename')],
    ['the picture drag handle', screenshot.querySelector(':scope > .ev-drag-handle')],
    ['the row drag handle', row.querySelector(':scope > .ev-drag-handle')],
    ['a size control', screenshot.querySelector('.ev-controls [data-action="size-small"]')],
    ['the standalone control', screenshot.querySelector('.ev-controls [data-action="standalone"]')],
    ['a row control', row.querySelector('.ev-row-controls [data-action="row-halign-left"]')],
    ['the empty add placeholder', placeholder],
  ];
  for (const [part, element] of parts) {
    assert.ok(element, `the screenshot offers ${part}`);
    leftClick(window, element);
  }

  assert.deepEqual(calls, [], 'not one of them asked the browser for a window');
});

test('a picture nested inside the caption is caption content and opens nothing', () => {
  // The matcher names the screenshot's OWN picture, in the same place the routine
  // looks for it. A picture that arrived nested below the caption is not the
  // screenshot picture: clicking it opens nothing rather than the picture above
  // it, while the screenshot's own picture still answers.
  const { document, window } = loadAppWithBody(
    '<div class="ev-screenshot" data-size="medium">' +
    '<img class="ev-img" src="assets/own.png" alt="Own picture">' +
    '<span class="ev-text ev-caption">A caption with <img class="ev-img" src="assets/nested.png" alt="nested">' +
    ' inside it</span></div>',
  );
  const calls = recordOpenWindows(window);
  const nested = [...document.querySelectorAll('#evidence .ev-screenshot img.ev-img')]
    .find((picture) => picture.getAttribute('src') === 'assets/nested.png');
  const own = document.querySelector('#evidence .ev-screenshot > img.ev-img');
  assert.ok(nested && own && nested !== own, 'the screenshot holds its own picture and a nested one');

  leftClick(window, nested);
  assert.deepEqual(calls, [], 'the nested picture asks nothing of the browser');

  leftClick(window, own);
  assert.deepEqual(calls, [{
    url: resolvedSource('assets/own.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'while the screenshot picture beside it opens');
});

test('the app chrome, the add toolbox, and the summoned toolbox open nothing', () => {
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/chrome.png' })}</div>`,
  );
  const calls = recordOpenWindows(window);

  const chrome = [
    ['the document toolbar', document.getElementById('toolbar')],
    ['the table of contents', document.getElementById('toc-panel')],
    ['the help panel', document.getElementById('help-panel')],
    ['the add toolbox', document.querySelector('#evidence > [data-add-toolbox]')],
  ];
  for (const [surface, element] of chrome) {
    assert.ok(element, `the page carries ${surface}`);
    leftClick(window, element);
  }

  // The toolbox summoned over the screenshot: its own surface, its heading, and
  // one tool that is not the open image tool.
  const toolbox = toolboxOver(window, screenshotPictures(document)[0], 'screenshot');
  leftClick(window, toolbox);
  leftClick(window, toolbox.querySelector(':scope > .ev-section-palette-header'));
  toolbox.querySelector(':scope > button[data-action="standalone"]').click();

  assert.deepEqual(calls, [], 'the shortcut answers the picture, never the surfaces around it');
});

test('right-clicking a picture still summons the toolbox over that screenshot', () => {
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/right.png' })}</div>`,
  );
  const calls = recordOpenWindows(window);
  const screenshot = document.querySelector('.ev-screenshot');

  const toolbox = toolboxOver(window, screenshotPictures(document)[0], 'screenshot');

  assert.equal(toolbox.querySelector(':scope > .ev-section-palette-header').textContent, 'Screenshot',
    'the toolbox came up over the screenshot the picture belongs to');
  assert.ok(toolbox.querySelector(':scope > button[data-action="open-image"]'),
    'and it carries the open image tool the shortcut joins');
  assert.equal(screenshot.hasAttribute('data-palette-active'), true, 'that screenshot owns the toolbox');
  assert.deepEqual(calls, [], 'while the right-click itself opens nothing');
});

test('a picture click carries on through the evidence root into the app\'s own click handling', () => {
  // The shortcut is one listener on the evidence root, which a picture click
  // reaches before the document-wide click handling the whole app runs on. It
  // adds an opening and changes nothing else on the way: a toolbox opened over
  // another screenshot is dismissed by the same click, exactly as a click on any
  // other content dismisses it.
  const { document, window } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/one.png' })}</div>` +
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/two.png' })}</div>`,
  );
  const calls = recordOpenWindows(window);
  const [first, second] = screenshotPictures(document);

  const toolbox = toolboxOver(window, first, 'screenshot');
  assert.equal(toolbox.hasAttribute('data-palette-visible'), true, 'a toolbox stands open over the first screenshot');

  leftClick(window, second);

  assert.equal(toolbox.hasAttribute('data-palette-visible'), false, 'the picture click let the app handle it as usual');
  assert.deepEqual(calls, [{
    url: resolvedSource('assets/two.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'while still opening the picture it was pointed at');
});

// One screenshot in a shot row, for the checks that read what the document looks
// like afterwards rather than what a click asked for.
const SHOT_ROW = `<div class="ev-shot-row">${shotMarkup({ src: 'assets/anchor.png' })}</div>`;

const bodySequence = (document) =>
  [...document.querySelectorAll('#evidence > .ev-section > .ev-body > *')].map((element) => element.className);

test('a picture click leaves focus, the add anchor, and the browser default alone', () => {
  // D5: the listener is additive. Focus model untouched, focus-anchor
  // bookkeeping untouched — which is observable as the next add landing exactly
  // where it lands when the picture was never clicked.
  const without = loadAppWithBody(SHOT_ROW);
  const withClick = loadAppWithBody(SHOT_ROW);

  // The author points at the strip they are working on by editing its caption —
  // that focus is the anchor the shortcut must leave standing.
  for (const { document } of [without, withClick]) {
    document.querySelector('.ev-screenshot > .ev-caption').focus();
  }

  const picture = screenshotPictures(withClick.document)[0];
  assert.equal(picture.hasAttribute('tabindex'), false, 'the picture is not made focusable');
  const held = withClick.document.activeElement;
  const click = leftClick(withClick.window, picture);
  assert.equal(click.defaultPrevented, false, 'the click suppresses nothing the browser would do itself');
  assert.equal(withClick.document.activeElement, held, 'and the listener moves no focus of its own');

  endAddAction(without.document, 'add-comment');
  endAddAction(withClick.document, 'add-comment');

  assert.deepEqual(bodySequence(without.document), ['ev-shot-row', 'ev-comment'],
    'with no click at all, the comment lands beside the anchored screenshot');
  assert.deepEqual(bodySequence(withClick.document), bodySequence(without.document),
    'and the picture click moved that add nowhere');
});

test('the picture gains no keyboard handler and the app invents no gesture of its own', () => {
  // D5, D7: keys do nothing to a picture, and no part of the pointer gesture
  // opens it on its own — only the click a browser builds from the gesture.
  const { document, window } = loadAppWithBody(SHOT_ROW);
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];

  for (const key of ['Enter', ' ', 'o']) {
    picture.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  // A press and release, with no click.
  dispatchMouse(window, 'mousedown', picture);
  dispatchMouse(window, 'mouseup', picture);
  // A double-click, which the app does not treat as anything special.
  dispatchMouse(window, 'dblclick', picture);
  // A middle-button press: mousedown, mouseup and an auxclick — never a click.
  dispatchMouse(window, 'mousedown', picture, { button: 1 });
  dispatchMouse(window, 'mouseup', picture, { button: 1 });
  dispatchMouse(window, 'auxclick', picture, { button: 1 });

  assert.deepEqual(calls, [], 'none of them asked the browser for a window');
  assert.deepEqual(bodySequence(document), ['ev-shot-row'], 'and none of them changed the document');
});

test('a click whose pointer travelled across the picture still opens it', () => {
  // D7: the browser's own definition of a click, not an invented one — press on
  // the prose, release on the picture, and the click at the picture counts.
  const { document, window } = loadAppWithBody(
    '<div class="ev-comment"><span class="ev-text ev-comment-text">' +
    'selecting the prose across the picture</span></div>' + SHOT_ROW,
  );
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];
  const prose = document.querySelector('.ev-comment-text');

  dispatchMouse(window, 'mousedown', prose, { x: 40, y: 500 });
  dispatchMouse(window, 'mouseup', picture, { x: 640, y: 120 });
  dispatchClick(window, picture, { x: 640, y: 120 });

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/anchor.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }], 'the picture opens: no movement threshold and no press-and-hold rule');
});

test('a double-click is two ordinary clicks and no gesture of its own', () => {
  // D7 rules out a double-click variant, and the way to pin that is to hand over
  // exactly what a browser hands over for a double click — a click at count 1, a
  // click at count 2, and a dblclick — and require the app to answer every click
  // it is given rather than holding one back for a second press or waiting for a
  // gesture that never arrives.
  const { document, window } = loadAppWithBody(SHOT_ROW);
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];

  dispatchClick(window, picture, { detail: 1 });
  dispatchClick(window, picture, { detail: 2 });
  dispatchMouse(window, 'dblclick', picture);

  assert.deepEqual(calls.map((call) => call.url),
    [resolvedSource('assets/anchor.png'), resolvedSource('assets/anchor.png')],
    'both clicks open the picture');
  assert.equal(calls.length, 2, 'and the dblclick that follows asks for nothing more');
});

test('ctrl-click and cmd-click are no different from a plain click, and no picture is wrapped in a link', () => {
  // D7: no modifier branch, and no anchor element — the picture stays the plain
  // image the saved document already describes.
  const { document, window } = loadAppWithBody(SHOT_ROW);
  const calls = recordOpenWindows(window);
  const picture = screenshotPictures(document)[0];

  leftClick(window, picture);
  dispatchClick(window, picture, { ctrlKey: true });
  dispatchClick(window, picture, { metaKey: true });

  assert.equal(calls.length, 3, 'each of the three asked for one window');
  assert.deepEqual(calls.slice(1), [calls[0], calls[0]], 'and the modifiers changed nothing about the request');
  assert.equal(picture.tagName, 'IMG', 'the picture is still a plain image');
  assert.equal(picture.parentElement.classList.contains('ev-screenshot'), true,
    'sitting directly inside its screenshot');
  assert.equal(picture.closest('a'), null, 'and wrapped in no anchor');
});

test('picture clicks leave no mark on the screenshots and write the same bytes as before', async () => {
  // D8: nothing about the gesture is stored. The screenshot's own markup is
  // unchanged by the clicks and the saved file is byte-for-byte what it was.
  const clicked = loadAppWithBody(SHOT_ROW);
  recordOpenWindows(clicked.window);
  const screenshot = clicked.document.querySelector('.ev-screenshot');
  const screenshotMarkup = screenshot.outerHTML;

  leftClick(clicked.window, screenshotPictures(clicked.document)[0]);
  leftClick(clicked.window, screenshotPictures(clicked.document)[0]);

  assert.equal(screenshot.outerHTML, screenshotMarkup,
    'no attribute, class, element or marker reached the screenshot or its picture');

  clicked.document.getElementById('save-btn').click();
  const untouched = loadAppWithBody(SHOT_ROW);
  untouched.document.getElementById('save-btn').click();

  const [afterClicks, baseline] = await Promise.all([
    downloadText(clicked.downloads.find((entry) => entry.name)),
    downloadText(untouched.downloads.find((entry) => entry.name)),
  ]);
  assert.equal(afterClicks, baseline, 'the same document saves the same bytes after picture clicks');
});

// ---------------------------------------------------------------------------
// Ticket 04 — the affordance: the cursor over a screenshot picture is a
// pointer, and nothing else about a picture looks any different.
//
// The seam here is the embedded stylesheet read as text (spec, Testing
// Decisions): jsdom computes no layout and resolves no cascade, so no rendered
// page can be asked what cursor it would show. What the checks can pin is which
// rule carries the declaration, that it is the picture class rather than any
// wider selector, and that the picture's other rules still hold exactly the
// declarations they held before — which is what "no border, no overlay, no
// dimming, no change of size or position" means in a stylesheet. The geometry
// those rules produce stays the real-Chromium suite's, and the checks that
// measure the picture box and the filename label pass untouched.
// ---------------------------------------------------------------------------

// The screen half of the sheet: everything before the print block, comments
// removed, as the other stylesheet-reading suites take it.
const screenCss = () => screenStyles().split('@media print')[0];

// The sheet read as rules: the selector list as written, the declaration block,
// and whether a given selector is named outright in that list.
const rules = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((rule) => ({
  selectors: rule[1].replace(/\s+/g, ' ').trim(),
  body: rule[2].replace(/\s+/g, ' ').trim(),
  named: (selector) => rule[1].split(',').map((part) => part.trim()).includes(selector),
}));

// Every rule a stylesheet fragment holds for a picture, as "selector => declarations",
// including the placement- and size-preset rules that qualify the picture class.
const pictureRules = (css) => rules(css)
  .filter((rule) => rule.selectors.includes('.ev-img'))
  .map((rule) => `${rule.selectors} => ${rule.body}`);

// Rules that name one part of a screenshot outright and say something about its
// cursor — what the pointer could have leaked to by accident.
const cursorFor = (css, selector) => rules(css)
  .filter((rule) => rule.named(selector) && /cursor/.test(rule.body))
  .map((rule) => `${rule.selectors} => ${rule.body.match(/cursor:[^;]*/g).join('; ')}`);

// The text of every @media block with the given prelude, brace-matched: the
// reduced-motion blocks are short, and a picture rule hidden in one is exactly
// what the ticket says must not exist.
function mediaBlocks(css, prelude) {
  const blocks = [];
  for (let at = css.indexOf(prelude); at !== -1; at = css.indexOf(prelude, at + prelude.length)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      if (css[i] === '}') depth--;
      if (depth === 0) { blocks.push(css.slice(open + 1, i)); break; }
    }
  }
  return blocks;
}

test('the cursor over a screenshot picture is a pointer, from the picture class', () => {
  // One rule, on the picture class itself (D6). Because it is the unqualified
  // class, it answers wherever a picture sits and at whatever preset it is
  // shown: a shot row, a standalone shot, a section body, small or page-width,
  // at rest and under a pointer — the cursor is not a :hover rule.
  const css = screenCss();
  assert.match(stylesheetRule(css, '.ev-img'), /cursor:\s*pointer/,
    'the picture class declares the pointer cursor');
  assert.doesNotMatch(stylesheetRule(css, '.ev-img'), /cursor:\s*(?:default|auto|text|grab|move)/,
    'and names it, rather than leaving the picture to inherit some other cursor');
});

test('the picture\'s rules gain the pointer and nothing else changes shape', () => {
  // "No border, no overlay, no dimming, no change of size or position", read as
  // what it is in a stylesheet: every rule that speaks of a picture holds
  // exactly the declarations it held, in the same selectors, with the picture
  // class's own block one declaration longer than it was. Anything drawn on or
  // beside a picture, or any rule that could move it, fails this inventory — and
  // with it the geometry the real-Chromium picture-box and filename-overlay
  // checks measure.
  assert.deepEqual(pictureRules(screenCss()), [
    '.ev-screenshot > .ev-img => box-sizing: border-box;',
    '.ev-shot-row > .ev-screenshot > .ev-img => margin: 0 auto;',
    '.ev-shot-row[data-halign="left"] > .ev-screenshot > .ev-img => margin: 0;',
    '.ev-shot-row[data-halign="right"] > .ev-screenshot > .ev-img => margin-left: auto; margin-right: 0;',
    '.ev-shot-row > .ev-screenshot[data-standalone] > .ev-drag-handle, ' +
    '.ev-shot-row > .ev-screenshot[data-standalone] > .ev-img => grid-column: 1; grid-row: 1;',
    '.ev-img => max-width: 100%; display: block; cursor: pointer;',
    '.ev-screenshot[data-size] > .ev-img => height: auto;',
    '.ev-screenshot[data-size="small"] > .ev-img => width: min(320px, 100%);',
    '.ev-screenshot[data-size="medium"] > .ev-img => width: min(640px, 100%);',
    '.ev-screenshot[data-size="large"] > .ev-img => width: min(960px, 100%);',
    '.ev-screenshot[data-size="page-width"] > .ev-img => width: 100%;',
    '.ev-screenshot[data-size="original"] > .ev-img => width: auto;',
  ], 'a picture is styled by exactly these rules, and only the picture class declares a cursor');
});

test('the pointer stops at the picture: nothing else in or around a screenshot is given one', () => {
  // The caption, the filename label, the picture's controls, the drag handle and
  // the empty add placeholder keep the cursor they have today. The only cursor
  // any of these rules declares is the one each of them had before: the handle's
  // grab, and the pointer the picture's own control buttons already carried —
  // which is the hover grammar the pointer cursor joins (ticket notes).
  const css = screenCss();
  for (const part of ['.ev-screenshot', '.ev-screenshot > .ev-img', '.ev-caption',
    '.ev-screenshot > .ev-caption', '.ev-screenshot > .ev-filename', '.ev-screenshot-pending',
    '.ev-body > .ev-screenshot-pending']) {
    assert.deepEqual(cursorFor(css, part), [], `${part} says nothing about the cursor`);
  }
  assert.deepEqual(cursorFor(css, '.ev-drag-handle'), ['.ev-drag-handle => cursor: grab'],
    'the drag handle keeps its grab rather than gaining the picture\'s pointer');
  assert.deepEqual(cursorFor(css, '.ev-controls button'), ['.ev-controls button => cursor: pointer'],
    'the picture\'s control buttons keep the pointer they already had');
});

test('the pointer is screen-only: print and reduced motion say nothing about it', () => {
  // A cursor is not ink. The print sheet gains no cursor rule of any kind and its
  // picture rule still only caps the width and keeps the aspect ratio, and no
  // reduced-motion block speaks of a picture at all: the affordance is neither
  // motion nor a printed mark.
  const sheet = screenStyles();
  const print = sheet.split('@media print')[1];
  assert.ok(print, 'the sheet has a print block');
  assert.doesNotMatch(print, /cursor/,
    'the print stylesheet declares no cursor for anything');
  assert.deepEqual(pictureRules(print), [
    '.ev-img => max-width: 100%; height: auto;',
  ], 'and the picture\'s print rule is the one it always was');

  const motion = mediaBlocks(sheet, '@media (prefers-reduced-motion: reduce)');
  assert.ok(motion.length, 'the sheet carries its reduced-motion blocks');
  for (const block of motion) {
    assert.doesNotMatch(block, /ev-img/, 'no reduced-motion rule speaks of a picture');
    assert.doesNotMatch(block, /cursor/, 'and none declares a cursor');
  }
});

test('a picture gains no attribute, tooltip, or element from the affordance', () => {
  // The rule is the whole affordance (D6, D8): the rendered picture is the same
  // element it was, with the same three attributes, sitting among the same parts
  // of its screenshot — no title text, no focusability, no badge, no overlay
  // button, nothing new drawn on or beside it.
  const { document } = loadAppWithBody(
    `<div class="ev-shot-row">${shotMarkup({ src: 'assets/affordance.png' })}</div>`,
  );
  const picture = screenshotPictures(document)[0];
  const shot = document.querySelector('.ev-screenshot');

  assert.deepEqual([...picture.attributes].map((attr) => attr.name).sort(), ['alt', 'class', 'src'],
    'the picture carries its source, its name and its class, and nothing else');
  assert.equal(picture.hasAttribute('title'), false, 'no tooltip text on the picture');
  assert.equal(picture.hasAttribute('tabindex'), false, 'no focusability on the picture');
  assert.deepEqual([...shot.children].map((child) => `${child.tagName.toLowerCase()}.${child.className}`), [
    'span.ev-drag-handle', 'img.ev-img', 'span.ev-filename',
    'span.ev-text ev-caption', 'span.ev-controls',
  ], 'the screenshot holds exactly the parts it always held, the picture among them');
});
