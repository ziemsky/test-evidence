import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPEN_IMAGE_REPORT, appSource, downloadText, loadAppWithBody, operationLines, pressOpenImageTool,
  recordOpenWindows, resolvedSource, screenshotPictures,
} from './helpers.js';

// image-click-open ticket 01: the screenshot toolbox's open image tool is one
// command that takes a screenshot and opens its picture. These checks pin what
// that command asks the browser to do, so the routine extracted behind the tool
// cannot quietly change the destination, the features, the picture it picks, or
// the silence that falls when there is nothing to open.
//
// Seam (spec, Testing Decisions): the live rendered document plus a dispatched
// click. jsdom's own open-window function is a not-implemented stub, so each
// check replaces that browser surface with a recorder before pressing the tool
// — the house pattern for stubbing a browser surface (the editing-command and
// image-decode helpers, the download capture) — and asserts only the recorded
// call.

// What the app resolves a picture's authored relative source against lives in
// helpers as resolvedSource, shared with the picture-click suite: the identity
// between the toolbox tool's request and the shortcut's is only assertable if
// both suites state the source the same way.

/**
 * A screenshot's authored markup: its picture and its caption. Passing
 * `src: null` asks for a picture with no source at all.
 */
function shotMarkup({ src = 'assets/shot.png', caption = 'The shot', size = 'medium', standalone = false } = {}) {
  const attributes = ['class="ev-screenshot"', `data-size="${size}"`];
  if (standalone) attributes.push('data-standalone=""');
  const pictureMarkup = `<img class="ev-img"${src === null ? '' : ` src="${src}"`} alt="${caption}">`;
  return `<div ${attributes.join(' ')}>${pictureMarkup}` +
    `<span class="ev-text ev-caption">${caption}</span></div>`;
}

// The pair the app's operation surface logs for every toolbox action, open
// image included (console only, since the toolbar status displays went away),
// shared as OPEN_IMAGE_REPORT. It is what makes "the guard writes nothing to the
// status line" testable: the guard itself must add no line — no failure, no
// warning, no extra report — on top of the pair a press that does open a window
// logs.

test('the open image tool opens a screenshot picture in a new window with the app features', () => {
  const { document, window } = loadAppWithBody(`<div class="ev-shot-row">${shotMarkup({ src: 'assets/row-shot.png' })}</div>`);
  const calls = recordOpenWindows(window);
  const logged = operationLines(window).length;

  pressOpenImageTool(window, screenshotPictures(document)[0]);

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/row-shot.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }]);
  assert.deepEqual(operationLines(window, logged), OPEN_IMAGE_REPORT, 'and reports through the usual pair');
});

test('the open image tool opens the screenshot\'s own picture, not a picture nested inside it', () => {
  // An authored screenshot whose caption happens to carry an earlier picture.
  // "The first picture anywhere below the screenshot" would be the nested one;
  // the command takes the screenshot, so it opens the screenshot's own picture.
  const { document, window } = loadAppWithBody(
    '<div class="ev-screenshot" data-size="medium">' +
    '<span class="ev-text ev-caption">Nested <img class="ev-img" src="assets/nested.png" alt="Nested"></span>' +
    '<img class="ev-img" src="assets/own.png" alt="Own">' +
    '</div>',
  );
  const calls = recordOpenWindows(window);

  pressOpenImageTool(window, document.querySelector('.ev-screenshot > img.ev-img'));

  assert.deepEqual(calls, [{
    url: resolvedSource('assets/own.png'),
    target: '_blank',
    features: 'noopener,noreferrer',
  }]);
});

test('a screenshot with no picture of its own opens nothing, even with a picture nested inside it', () => {
  const { document, window } = loadAppWithBody(
    '<div class="ev-screenshot" data-size="medium">' +
    '<span class="ev-text ev-caption">Nested <img class="ev-img" src="assets/nested.png" alt="Nested"></span>' +
    '</div>',
  );
  const calls = recordOpenWindows(window);

  pressOpenImageTool(window, document.querySelector('.ev-screenshot .ev-caption'));

  assert.deepEqual(calls, []);
});

test('a picture with no source opens nothing, throws nothing, and writes nothing to the status line', () => {
  const { document, window } = loadAppWithBody(`<div class="ev-shot-row">${shotMarkup({ src: null })}</div>`);
  const calls = recordOpenWindows(window);

  // The authored screenshot's picture carries no src attribute at all, which is
  // the only thing that can put the guard under test here: with a source on it,
  // the request below would be recorded whether or not the guard exists.
  const picture = screenshotPictures(document)[0];
  assert.ok(picture, 'the authored screenshot keeps its picture');

  const logged = operationLines(window).length;
  pressOpenImageTool(window, picture);

  assert.deepEqual(calls, [], 'no window was asked for');
  assert.deepEqual(
    operationLines(window, logged),
    OPEN_IMAGE_REPORT,
    'the guard adds no line of its own to the pair every toolbox action logs',
  );
});

test('every screenshot placement opens the same way: shot row, standalone, section body, inline picture', () => {
  // What each placement hands the browser, not what a browser then does with
  // it: an inline (data:) source is handed over exactly as an asset-backed one
  // is, and the refusal Chromium makes of that request is the separate no-op
  // tracked under .scratch/inline-screenshot-open/.
  const placements = [
    ['in a shot row', `<div class="ev-shot-row">${shotMarkup({ src: 'assets/row.png' })}</div>`, resolvedSource('assets/row.png')],
    ['standalone in a shot row', `<div class="ev-shot-row">${shotMarkup({ src: 'assets/standalone.png', standalone: true })}</div>`, resolvedSource('assets/standalone.png')],
    ['directly in a section body', shotMarkup({ src: 'assets/body.png', size: 'large' }), resolvedSource('assets/body.png')],
    ['with an inline picture', shotMarkup({ src: 'data:image/png;base64,iVBORw0KGgo=' }), 'data:image/png;base64,iVBORw0KGgo='],
  ];

  for (const [placement, bodyMarkup, expectedSource] of placements) {
    const { document, window } = loadAppWithBody(bodyMarkup);
    const calls = recordOpenWindows(window);
    const picture = screenshotPictures(document)[0];
    assert.ok(picture, `${placement}: the screenshot has a picture`);

    pressOpenImageTool(window, picture);

    assert.equal(calls.length, 1, `${placement}: one open request`);
    assert.equal(calls[0].target, '_blank', `${placement}: a new window`);
    assert.equal(calls[0].features, 'noopener,noreferrer', `${placement}: the same features`);
    assert.equal(calls[0].url, expectedSource, `${placement}: the picture's own source`);
  }
});

test('pressing the open image tool writes nothing to the saved document', async () => {
  const bodyMarkup = `<div class="ev-shot-row">${shotMarkup({ src: 'assets/saved.png' })}</div>`;

  const pressed = loadAppWithBody(bodyMarkup);
  recordOpenWindows(pressed.window);
  pressOpenImageTool(pressed.window, screenshotPictures(pressed.document)[0]);
  pressed.document.getElementById('save-btn').click();

  const untouched = loadAppWithBody(bodyMarkup);
  untouched.document.getElementById('save-btn').click();

  const [afterPress, baseline] = await Promise.all([
    downloadText(pressed.downloads.find((entry) => entry.name)),
    downloadText(untouched.downloads.find((entry) => entry.name)),
  ]);
  assert.equal(afterPress, baseline, 'the same document saves the same bytes after the tool is used');
});

test('the app asks the browser to open a picture in exactly one place', () => {
  // The one place a source-text check is justified for this ticket: "exactly
  // one place" is a claim about the shape of the code, and until the picture
  // itself can be clicked (ticket 03) no second entrance exists whose
  // behaviour could reveal a drift. It asserts no routine's name and no
  // listener — only that the app asks the browser once, and not from the
  // toolbox action that hands a screenshot over.
  const source = appSource();
  const openWindowCalls = source.match(/window\.open\(/g) || [];
  assert.equal(openWindowCalls.length, 1, 'one open-window call in the whole app');

  // And that call does not sit in the toolbox's open image action, which
  // resolves its screenshot and hands it over: that is what stops a second
  // entrance drifting away from the first. The action runs from the split's
  // first piece to the next action's, so no indentation is assumed.
  const [, actionBranch] = source.split("if (action === 'open-image')");
  assert.ok(actionBranch, 'the toolbox keeps an open image action');
  assert.ok(!/window\.open\(/.test(actionBranch.split('if (action ===')[0]),
    'the open image action opens no window itself');
});
