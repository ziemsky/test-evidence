import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  latestOperationResult, loadApp, addFirstSection, sectionAction, appSource, operationLines,
  screenStyles, stylesheetRule, downloadText, recordTimers,
} from './helpers.js';

// .scratch/paste-rejection-feedback — a paste the app refuses speaks for itself in
// the sticky toolbar, because the placeholder that promised it is already gone by
// then and the armed target may be nowhere on screen.

function nativeClipboardData(values = {}) {
  const entries = new Map(Object.entries(values));
  return {
    types: [...entries.keys()],
    setData(type, value) {
      entries.set(type, value);
      if (!this.types.includes(type)) this.types.push(type);
    },
    getData(type) {
      return entries.get(type) || '';
    },
  };
}

function runNativePaste(window, clipboardData, target = window.document) {
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  target.dispatchEvent(event);
  return event;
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

// Re-play the types and values a native copy captured, as a fresh clipboard.
function fromCopy(clipboard) {
  return Object.fromEntries(clipboard.types.map((type) => [type, clipboard.getData(type)]));
}

// An armed target whose paste brings nothing placeable: the reported case, a `copy`
// (plain text) followed by `paste after` on a row.
function armTargetWithUnrelatedPaste(app) {
  const { document } = app;
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  const target = section.querySelector('.ev-comment');
  sectionAction(target, 'paste-after').click();
  runNativePaste(app.window, nativeClipboardData({ 'text/plain': 'a property value, copied as text' }));
  return { section, target };
}

// Escape reaches the app the way a real keypress does: one keydown bubbling and
// cancelable from wherever the author was, with no element of the app called directly.
function pressEscape(window, target = window.document) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
}

// The lifetime of a refusal is the behaviour under test in the checks below, so they
// wait in real time on purpose: the suite gets slower, and that is the point of the
// check rather than an accident to optimise away. Every wait is written against this
// mirror of the app's constant, so a longer window lengthens the checks with it instead
// of leaving them asserting inside a window they used to outrun.
const PASTE_STATUS_FLASH_MS = 12000; // mirrored from the app, pinned by a check below

// A refusal's own clock, in the checks that wait one out. A sentence this file watches for silence
// has to be given room to be noticed late — `npm test` fans every check file into its own process,
// one per core, next to whatever else the box is running, and that alone puts a second or more
// between a timer being due and the browser running it — so the wait below is several windows long
// and decides only *that* the strip went quiet. Every claim about *when* it went is read off the
// `clearPasteStatus` timer the refusal armed for itself, and the checkpoints that read the strip mid-
// window are armed against that timer's own owed moment rather than against a sleep counted from
// when the check happened to start: the box may land both late, but it lands them in the order they
// are due, and the app is never charged with the machine's lateness.
const SILENCE_BUDGET_MS = 3 * PASTE_STATUS_FLASH_MS;

// How far to one side of the app's owed moment a checkpoint is armed, rather than exactly on it: two
// timers due at the same instant would be the scheduler's to order, and this is far more than the
// clock's own granularity while being nothing the app is held to.
const CHECKPOINT_MARGIN_MS = 1000;

// The last stretch of its window a refusal is still read inside, counted back from the moment the
// app's own clear is owed.
const READ_INSIDE_WINDOW_MS = 1500;

// A declaration of the refusal's own colours with no selector, so it is not a style rule:
// nothing paints, and the checks that read the .textContent of a selector never see it. Only
// the app's behaviour — the block, the bloom, the sentence's contrast on it in the Chromium
// check — can be broken by what these values actually are.
const APP_TOKENS = `@supports (background: color-mix(in srgb, red, blue)) {
  --ev-paste-status-wash: rgba(255, 193, 7, 0.45);
  --ev-paste-status-wash-bloom: rgba(255, 176, 0, 0.72);
  --ev-paste-status-edge: rgba(150, 100, 0, 0.55);
}`;
const APP_CSS = screenStyles() + '\n' + APP_TOKENS;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntilSilent(region, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (region.textContent !== '' && Date.now() < deadline) await sleep(100);
}

/**
 * The refusals the toolbar has spoken, in order, read off the one timer the app arms for them: a
 * refusal arms `clearPasteStatus` for its window in the same turn it writes the sentence, so an entry
 * is that sentence's own clock — `armedAt` the instant it went up, `delay` the window it asked the
 * browser for, `firedAt` the instant that window ended, `cancelledAt` the instant the app took it
 * down early. It is where every “when” below is read, rather than from the moment a check happened
 * to look.
 */
function refusalClears(timers) {
  return timers.filter((timer) => timer.name === 'clearPasteStatus');
}

/**
 * A reading taken at an instant the app itself named rather than at the end of a sleep counted from
 * when the check got going. `at` is normally `armedAt + delay` of one of the app's own timers, plus
 * or minus a margin, so a loaded machine lands the app's timer and this one late by the same amount
 * and keeps their order. The instant the reading was taken is handed back, so the check can say which
 * side of the app's moment it fell on.
 */
async function restUntil(at) {
  await sleep(Math.max(0, at - Date.now()));
  return Date.now();
}

/** A refusal still showing: it armed its own clear for the whole window, and nothing has ended it. */
function assertWindowStillRunning(clear, label) {
  assert.ok(clear, `${label}: the refusal armed its own clear, the way every refusal does`);
  assert.equal(clear.delay, PASTE_STATUS_FLASH_MS,
    `${label}: armed for the whole window the app names, rather than a number spelled out at the call site`);
  assert.ok(clear.cancelledAt === null, `${label}: and nothing has taken it down`);
  assert.ok(clear.firedAt === null, `${label}: and its clear has not run yet — the sentence is showing on its own clock`);
  return clear;
}

/** A refusal whose window ended by itself: its own clear ran, nothing cancelled it, this check only noticed after. */
function assertWindowEnded(clear, label, noticedAt) {
  assert.ok(clear.cancelledAt === null,
    `${label}: nothing ended it early — the sentence was never dismissed and no newer refusal replaced it`);
  assert.ok(clear.firedAt !== null, `${label}: the clear the refusal armed ran on its own`);
  // The one millisecond of slack in this bound is the runtime's, not the app's: the timer list floors
  // the instant a timer is due to the millisecond, so a 12000ms window can close a millisecond early
  // on the wall clock. Everything past that belongs to the app.
  assert.ok(clear.firedAt >= clear.armedAt + clear.delay - 1,
    `${label}: and it ran no earlier than the ${clear.delay}ms window it was armed for`);
  assert.ok(clear.firedAt <= noticedAt,
    `${label}: and it ran before this check found the strip silent — the ${noticedAt - clear.firedAt}ms `
    + 'between them is the machine running late, which is the machine’s and not the app’s');
  return clear;
}

// A pending clear lives in the window's own timer API, which is the seam a dismissal has
// to answer at. This watches which timeouts the app arms and cancels, counting only the
// ones whose delay is a refusal's window; every other timer in the app — palette, title
// pulse, TOC drag — is left untracked here.
function watchPasteStatusTimers(window) {
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);
  const pending = new Set();
  window.setTimeout = function (fn, ms) {
    const id = realSetTimeout(fn, ms);
    if (ms === PASTE_STATUS_FLASH_MS) pending.add(id);
    return id;
  };
  window.clearTimeout = function (id) {
    pending.delete(id);
    return realClearTimeout(id);
  };
  return {
    pending: () => pending.size,
    restore() {
      window.setTimeout = realSetTimeout;
      window.clearTimeout = realClearTimeout;
    },
  };
}

// How many nodes in the toolbar claim to be the refusal line. One, at every
// moment: a refusal writes into the region 02 created and never brings another,
// and an id that shows up twice is what stacking would look like here.
function refusalNodes(document) {
  return document.querySelectorAll('#paste-status').length;
}

test('the toolbar carries an empty paste-status region right after Save', () => {
  const { document } = loadApp();
  const region = document.getElementById('paste-status');

  assert.ok(region, 'the toolbar has a paste-status region');
  assert.equal(region.parentElement, document.querySelector('#toolbar .toolbar-actions'));
  assert.deepEqual(
    [...document.querySelectorAll('#toolbar .toolbar-actions > *')].map((node) => node.id),
    // .scratch/auto-save/02 put the Auto-save control between the two: the region still follows
    // the Save controls directly, and the one control that shares the group with it is the one
    // the spec seats there (D1). This list is the toolbar's action group read in order, so it
    // grows only when the author's toolbar really grows.
    ['save-btn', 'auto-save-toggle', 'paste-status'],
    'the region follows Save, and only the Auto-save control shares the actions group between them',
  );
  assert.equal(region.textContent, '', 'it says nothing at boot');
  assert.equal(region.getAttribute('role'), 'status');
  assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.getAttribute('aria-atomic'), 'true');
  assert.equal(region.hasAttribute('data-chrome'), false, 'the toolbar around it is already chrome');
});

test('a refused paste says so in the toolbar, where the vanished placeholder cannot', () => {
  const app = loadApp();
  const { document } = app;
  const { section, target } = armTargetWithUnrelatedPaste(app);

  assert.equal(document.querySelector('.ev-paste-target-pending'), null,
    'the armed placeholder is gone, exactly as 0088 requires');
  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — clipboard content is not a valid element');
  assert.equal(latestOperationResult(document).message,
    'Paste failed — clipboard content is not a valid element',
    'the console keeps its categorized completion (0098)');
  assert.equal(latestOperationResult(document).log,
    'Operation finished: Paste — error — Paste failed — clipboard content is not a valid element',
    'the completion line keeps its name and category, byte for byte');
  assert.equal(section.querySelectorAll('.ev-comment').length, 1, 'the refusal placed nothing');
  assert.equal(section.querySelector(':scope > .ev-body').children.length, 1,
    'and left the section body exactly as it was');
  void target;
});

test('copied content with nothing armed says what is missing', () => {
  const { document, window } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  const clipboard = runNativeCopy(window);
  sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
  runNativePaste(window, nativeClipboardData(fromCopy(clipboard)));

  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — select a paste target first');
  assert.equal(section.querySelectorAll('.ev-comment').length, 1, 'nothing was placed');
});

test('a structured payload the app cannot read says so even with nothing armed', () => {
  const { document, window } = loadApp();
  addFirstSection(document);
  runNativePaste(window, nativeClipboardData({
    'text/plain': 'test-evidence-element/v1:{"not":"valid"}',
  }));

  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — clipboard content is not a valid element');
  assert.equal(
    document.querySelectorAll('#evidence .ev-comment, #evidence .ev-code, #evidence .ev-property, #evidence .ev-url, #evidence .ev-file, #evidence .ev-screenshot').length,
    0,
    'the refusal placed nothing',
  );
});

test('a row aimed at a place only a section may take says so', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
  sectionAction(section, 'paste-after').click();

  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — rows can only paste after a row');
  assert.equal(section.querySelectorAll('.ev-comment').length, 1,
    'the refusal placed nothing');
  assert.equal(section.querySelectorAll(':scope > .ev-body > *').length, 1,
    'and left the section body exactly as it was');
});

test('an armed target that has been deleted says the target is gone', () => {
  const { document, window } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  const target = section.querySelector('.ev-comment');
  sectionAction(target, 'paste-after').click();
  sectionAction(target, 'delete').click();

  const source = loadApp();
  addFirstSection(source.document);
  sectionAction(source.document.querySelector('.ev-section'), 'add-comment').click();
  const clipboard = runNativeCopy(source.window);
  sectionAction(source.document.querySelector('.ev-comment'), 'copy-element').click();
  runNativePaste(window, nativeClipboardData(fromCopy(clipboard)));

  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — target is no longer available');
  assert.equal(section.querySelectorAll('.ev-comment').length, 0, 'the refusal placed nothing');
});

// Two refusals across a copy: the copy re-renders the toolbar, so this pair
// cannot show one message giving way to the next (the check below does). What it
// does hold is the ticket's own scenario — and it is where the console contract
// for a repeat refusal is pinned: twice refused, twice logged, one line shown.
test('two refusals in one session log twice and still leave one line in the toolbar', () => {
  const app = loadApp();
  const { document, window } = app;
  const { section } = armTargetWithUnrelatedPaste(app);

  assert.equal(refusalNodes(document), 1, 'the first refusal leaves one place for a refusal');

  sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
  sectionAction(section, 'paste-after').click();

  assert.equal(refusalNodes(document), 1, 'the second refusal takes that place, not a new one');
  assert.equal(document.getElementById('paste-status').textContent,
    'Paste failed — rows can only paste after a row', 'the newest refusal is what is showing');

  assert.deepEqual(operationLines(window).filter((line) => line.includes(' — error — ')), [
    'Operation finished: Paste — error — Paste failed — clipboard content is not a valid element',
    'Operation finished: Paste — error — Paste failed — rows can only paste after a row',
  ], 'both refusals are still logged, each as its own categorized completion');
});

// The two refusals here arrive back to back, nothing rebuilding the strip in
// between: the first is unrelated clipboard text at an armed target, the second
// is copied content with nothing armed — a different decline site, the same one
// writer. So the check sees the older sentence give way to the newer one in the
// one node the toolbar started with.
test('a second refusal replaces the first, so the toolbar never stacks messages', () => {
  const app = loadApp();
  const { document, window } = app;
  assert.equal(refusalNodes(document), 1, 'the toolbar starts with one node for a refusal');
  armTargetWithUnrelatedPaste(app);
  const region = document.getElementById('paste-status');

  assert.equal(region.textContent, 'Paste failed — clipboard content is not a valid element',
    'the first refusal is what is showing');
  assert.equal(refusalNodes(document), 1, 'and it occupies that one node');

  runNativePaste(window, nativeClipboardData({
    'text/plain': 'test-evidence-element/v1:{"app":"test-evidence","version":1,"payload":{"type":"comment","text":"copied in the other tab"}}',
  }));

  assert.equal(refusalNodes(document), 1,
    'the second refusal adds no message node of its own');
  assert.equal(document.getElementById('paste-status'), region,
    'the newer refusal is written into the node the older one already had');
  assert.equal(region.textContent, 'Paste failed — select a paste target first',
    'the newer sentence replaces the older one outright, never after it');
});

test('Escape dismisses the refusal', () => {
  const app = loadApp();
  armTargetWithUnrelatedPaste(app);

  assert.notEqual(app.document.getElementById('paste-status').textContent, '',
    'the refusal is showing first');
  pressEscape(app.window);
  assert.equal(app.document.getElementById('paste-status').textContent, '');
});

test('Escape dismisses the refusal alongside the clipboard action it cancels', () => {
  const app = loadApp();
  const { document, window } = app;
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  sectionAction(section.querySelector('.ev-comment'), 'paste-after').click();
  sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
  sectionAction(section, 'paste-after').click();
  assert.notEqual(document.getElementById('paste-status').textContent, '');

  pressEscape(window);

  assert.equal(document.getElementById('paste-status').textContent, '',
    'one press clears both');
  assert.equal(document.querySelector('.ev-paste-target-pending'), null,
    'the armed target is gone, as 0088 requires');
  assert.equal(latestOperationResult(document).message, 'Clipboard action canceled');
});

// Nothing to dismiss and nothing armed: the key must cost the toolbar nothing
// and, above all, must not report itself. 0098's started/finished lines belong
// to operations, and a lone Escape starts none — so the console stays empty.
test('Escape with the toolbar already silent is a no-op with no line of its own', () => {
  const { document, window } = loadApp();
  assert.equal(document.getElementById('paste-status').textContent, '',
    'the toolbar starts silent');

  pressEscape(window);

  assert.equal(document.getElementById('paste-status').textContent, '',
    'and one press leaves it silent');
  assert.deepEqual(operationLines(window), [],
    'no completion, no error, nothing logged for the dismissal itself');
});

// The first branch below the dismissal is a URL row being edited, and it returns.
// So this is the one Escape press where a dismissal that ran anywhere later would
// be swallowed: the refusal has to be gone even though the key ended in the URL editor.
test('Escape dismisses the refusal alongside a URL edit it cancels', () => {
  const app = loadApp();
  const { document, window } = app;
  const { section } = armTargetWithUnrelatedPaste(app);
  sectionAction(section, 'add-url').click();
  const row = section.querySelector('.ev-url');
  const urlField = row.querySelector('.ev-url-input');

  assert.ok(row.hasAttribute('data-editing'), 'the URL row is being edited');
  assert.notEqual(document.getElementById('paste-status').textContent, '',
    'opening the URL row did not already clear the refusal');
  const linesBefore = operationLines(window);

  pressEscape(window, urlField);

  assert.equal(document.getElementById('paste-status').textContent, '',
    'the refusal is gone, not left behind by the branch that took the key');
  assert.ok(row.isConnected && !row.hasAttribute('data-editing'),
    'the new URL row is kept and its edit cancelled, exactly as the url checks require');
  assert.deepEqual(operationLines(window), linesBefore,
    'cancelling the edit and dismissing the refusal log nothing');
});

test('no paste path is left logging a refusal the author cannot see', () => {
  const source = appSource();
  assert.equal(
    /completeOperation\(operation, 'Paste failed/.test(source),
    false,
    'no paste refusal is console-only any more',
  );
  assert.equal(
    (source.match(/pasteRejected\(operation, 'Paste failed/g) || []).length,
    8,
    'all eight paste refusals — five reachable and three guards — report through one helper',
  );
});

test('the refusal clears itself, so the toolbar goes back to being silent', async () => {
  const app = loadApp();
  const timers = recordTimers(app.window);
  armTargetWithUnrelatedPaste(app);
  const region = app.document.getElementById('paste-status');

  assert.notEqual(region.textContent, '', 'the refusal appeared');
  const [clear] = refusalClears(timers);
  assertWindowStillRunning(clear, 'the refusal');
  await sleep(500);
  assert.equal(region.textContent, 'Paste failed — clipboard content is not a valid element',
    'it stays up long enough to be read twice');

  // The window is pinned from the inside: a sentence that had already gone at half its
  // claimed lifetime would still satisfy a check that only waits out loud for silence.
  // 11 took 06's four seconds to twelve — the toolbar is a place the eye visits rarely,
  // so a refusal has to survive being looked away from and back at.
  //
  // The checkpoint is armed inside the moment the app's own clear is owed — `armedAt + delay` —
  // rather than at the end of a sleep counted from whenever this check got going. A loaded box lands
  // that timer and this one late together and in that order, so the reading falls in the last second
  // and a half of the window the app armed however busy the machine is.
  const readAt = await restUntil(clear.armedAt + clear.delay - READ_INSIDE_WINDOW_MS);
  assert.equal(region.textContent, 'Paste failed — clipboard content is not a valid element',
    'and it is still up with the last half-second of its window to run');
  assert.ok(clear.firedAt === null,
    `and the app had not run its own clear at the moment it was read — the sentence was standing `
    + `${readAt - clear.armedAt}ms into the ${clear.delay}ms window it had armed for itself`);

  await waitUntilSilent(region, SILENCE_BUDGET_MS);
  assert.equal(region.textContent, '', 'and it went away by itself');
  // And it went when its own clock ran out, not when this check happened to look: the clear the
  // refusal armed ran, and nothing took it down first.
  assertWindowEnded(clear, 'the refusal', Date.now());
});

// The window a refusal stays up is one decision in the app rather than a number repeated
// where a refusal is put up and taken down. The constant above is a mirror of it: this
// check reads the app's own source, so changing the window is a decision, not a slip.
test('the lifetime of a refusal is one named constant', () => {
  const source = appSource();

  assert.match(source, /var PASTE_STATUS_FLASH_MS = 12000;/,
    'the window is named, and matches what this file waits on');
  assert.match(source, /window\.setTimeout\(clearPasteStatus, PASTE_STATUS_FLASH_MS\)/,
    'the one timer reads that constant, rather than a number spelled out at the call site');
});

// 04 pinned that a newer refusal takes the older one's node; this pins that it also
// takes its own clock. The first refusal arrives, most of its window passes, a second one
// replaces it — and the older refusal's timer must not be left to cut the newer
// sentence short at what would have been the first window's end.
test('a second refusal gets its own full window', async () => {
  const app = loadApp();
  const timers = recordTimers(app.window);
  const { section } = armTargetWithUnrelatedPaste(app);   // its clear is due one window in
  const older = refusalClears(timers)[0];
  assertWindowStillRunning(older, 'the first refusal');

  // The second refusal has to land while the first refusal's clear is still waiting. A sleep of "the
  // window less a second" cannot promise that on a loaded box — the sleep lands late and the clear
  // has already run — so the checkpoint is armed inside the app's own owed moment instead, and the
  // box moves the two together.
  await restUntil(older.armedAt + older.delay - CHECKPOINT_MARGIN_MS);

  sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
  sectionAction(section, 'paste-after').click();
  const region = app.document.getElementById('paste-status');
  assert.equal(region.textContent, 'Paste failed — rows can only paste after a row');
  const newer = refusalClears(timers).at(-1);
  assert.notEqual(newer, older, 'the newer refusal armed a clear of its own');
  assertWindowStillRunning(newer, 'the newer refusal');
  assert.ok(older.firedAt === null && older.cancelledAt !== null,
    'and it took the older clear down as it wrote: the second refusal landed while that clear was '
    + 'still waiting, and the older one never ran');
  assert.ok(older.cancelledAt <= newer.armedAt,
    'and the older clear came down before the newer one went up — the replacement does not leave two clocks');
  assert.ok(newer.armedAt + newer.delay > older.armedAt + older.delay,
    'and its window ends later than the moment the older one was owed to, rather than at it');

  // A checkpoint armed strictly after the moment the first refusal's clear was owed: on a loaded
  // machine that timer and this one land late together and keep their order, which a further sleep of
  // two seconds does not. A clear left running by the replacement would have taken the newer sentence
  // away at exactly that moment.
  const readAt = await restUntil(older.armedAt + older.delay + CHECKPOINT_MARGIN_MS);
  assert.equal(region.textContent, 'Paste failed — rows can only paste after a row',
    'the window restarted with the second refusal, it did not inherit the first');
  assert.ok(readAt >= older.armedAt + older.delay,
    `the reading fell ${readAt - older.armedAt}ms into the older refusal’s window — past the moment its `
    + 'cancelled clear was owed, which is exactly where a clear left running would have shown up red');
  assert.ok(readAt <= newer.armedAt + newer.delay,
    'and inside the newer refusal’s own window, which is what a sentence still standing there is claiming');

  await waitUntilSilent(region, SILENCE_BUDGET_MS);
  assert.equal(region.textContent, '');
  assertWindowEnded(newer, 'the second refusal', Date.now());
});

// 02 and 05 both noted that a successful paste re-renders the toolbar, so the next
// refusal arrives in a fresh empty node while an older refusal's clear is still waiting
// on it. That clear must not cut the newer sentence short in the node the paste left.
test('a refusal after a paste that rebuilt the toolbar keeps its full window', async () => {
  const app = loadApp();
  const { document, window } = app;
  const timers = recordTimers(window);
  const { section } = armTargetWithUnrelatedPaste(app);   // a clear starts running at t=0
  const older = refusalClears(timers)[0];
  assertWindowStillRunning(older, 'the first refusal');

  const source = loadApp();
  addFirstSection(source.document);
  sectionAction(source.document.querySelector('.ev-section'), 'add-comment').click();
  const clipboard = runNativeCopy(source.window);
  sectionAction(source.document.querySelector('.ev-comment'), 'copy-element').click();

  // Most of the first refusal's window, and no more: the checkpoint is armed inside the moment the
  // app's own clear is owed, so however late the box runs that timer the older clear is still waiting
  // where the paste arrives — which is the whole premise of the check.
  await restUntil(older.armedAt + older.delay - CHECKPOINT_MARGIN_MS);
  sectionAction(section.querySelector('.ev-comment'), 'paste-after').click();
  runNativePaste(window, nativeClipboardData(fromCopy(clipboard)));
  assert.equal(section.querySelectorAll('.ev-comment').length, 2, 'the paste succeeded');
  assert.ok(older.firedAt === null && older.cancelledAt !== null,
    'and the content that arrived ended the first refusal’s clear before it ever ran, leaving the '
    + 'clear that was waiting on the node the paste rebuilt');

  runNativePaste(window, nativeClipboardData({
    'text/plain': 'test-evidence-element/v1:{"app":"test-evidence","version":1,"payload":{"type":"comment","text":"a sentence from elsewhere"}}',
  }));
  const region = document.getElementById('paste-status');
  assert.equal(region.textContent, 'Paste failed — select a paste target first',
    'the later refusal is written into the region the paste left behind');
  const newer = refusalClears(timers).at(-1);
  assertWindowStillRunning(newer, 'the newer refusal');

  // A checkpoint armed strictly past the moment the first refusal's clear was owed, which the box
  // reaches before it reaches that timer however late it runs: that is where a clear left over by the
  // rebuild would have taken this sentence away, a third of the way into its own window.
  const readAt = await restUntil(older.armedAt + older.delay + CHECKPOINT_MARGIN_MS);
  assert.ok(readAt >= older.armedAt + older.delay,
    `the reading fell ${readAt - older.armedAt}ms in — past where the first refusal’s clear was owed`);
  assert.ok(readAt <= newer.armedAt + newer.delay,
    'and inside the newer refusal’s own window');
  assert.equal(region.textContent, 'Paste failed — select a paste target first',
    'and it keeps a window of its own, not what was left of the first');
  await waitUntilSilent(region, SILENCE_BUDGET_MS);
  assert.equal(region.textContent, '', 'until its own window ends it');
  assertWindowEnded(newer, 'the newer refusal', Date.now());
});

// 05 cleared the sentence; this pins that it also cancels the same clock, or the toolbar's
// silence is only skin-deep and a later refusal is cut short by a dismissal it never saw.
test('dismissing a refusal cancels the clear it interrupts', async () => {
  const app = loadApp();
  const { document, window } = app;
  // Installed before the watcher below, so the watcher hands the recording wrapper back when it is
  // restored rather than un-wrapping it, and the refusal's own clock survives the check either way.
  const clocks = recordTimers(window);
  const timers = watchPasteStatusTimers(window);
  try {
    armTargetWithUnrelatedPaste(app);
    const region = document.getElementById('paste-status');
    assert.equal(timers.pending(), 1, 'a refusal leaves exactly one clear waiting');
    const [dismissed] = refusalClears(clocks);
    assertWindowStillRunning(dismissed, 'the first refusal');

    pressEscape(window);
    assert.equal(region.textContent, '', 'Escape takes the sentence away at once');
    assert.equal(timers.pending(), 0, 'and cancels the clear that was waiting for it');
    assert.ok(dismissed.firedAt === null && dismissed.cancelledAt !== null,
      'pinned on that clock itself: it was taken down, and never ran');

    // A third of the way into the window the dismissal ended — well inside the window the newer
    // refusal is about to arm for itself. The checkpoint is armed off the dismissed clear's own owed
    // moment rather than off a sleep of a third of the window: on a loaded box the sleep lands late
    // and the window the dismissal ended has closed under it, which would leave the newer refusal
    // arriving somewhere this check cannot describe.
    await restUntil(dismissed.armedAt + dismissed.delay / 3);
    runNativePaste(window, nativeClipboardData({
      'text/plain': 'test-evidence-element/v1:{"app":"test-evidence","version":1,"payload":{"type":"comment","text":"copied in the other tab"}}',
    }));
    assert.equal(region.textContent, 'Paste failed — select a paste target first',
      'a newer refusal appears inside the window the dismissal ended');
    assert.equal(timers.pending(), 1, 'with exactly one clear waiting for it');
    const newer = refusalClears(clocks).at(-1);
    assertWindowStillRunning(newer, 'the newer refusal');

    // A checkpoint armed strictly past the moment the dismissed clear was owed — 14s on from the
    // first refusal, and still inside the newer refusal's own window, which is armed from later and
    // so ends later. A clear the dismissal forgot would have emptied the strip at the earlier moment.
    const readAt = await restUntil(dismissed.armedAt + dismissed.delay + CHECKPOINT_MARGIN_MS);
    assert.equal(region.textContent, 'Paste failed — select a paste target first',
      'and nothing dismissed earlier is left to wipe this one short of its own window');
    assert.ok(readAt >= dismissed.armedAt + dismissed.delay,
      `the reading fell ${readAt - dismissed.armedAt}ms after the first refusal — past the moment its `
      + 'cancelled clear was owed');
    assert.ok(readAt <= newer.armedAt + newer.delay,
      'and still inside the newer refusal’s own window, so what stands there is a refusal with a '
      + 'window of its own');
    assert.equal(timers.pending(), 1, 'still exactly one clear waiting');

    await waitUntilSilent(region, SILENCE_BUDGET_MS);
    assert.equal(region.textContent, '', 'until its own window ends it');
    assertWindowEnded(newer, 'the newer refusal', Date.now());
  } finally {
    timers.restore();
  }
});

// 07: the refusal line is part of the toolbar's furniture — the same size and quietness as
// its controls, dressed by the stylesheet rather than by a script, and never wearing the
// colours that already mean "unsaved changes" or "keyboard focus".
test('the refusal line is dressed by the stylesheet, not by an inline style', () => {
  const css = screenStyles();
  const rule = stylesheetRule(css, '#paste-status');

  assert.match(rule, /min-width:\s*0/, 'it can shrink instead of pushing the utilities away');
  assert.match(rule, /flex:\s*0 1 auto/, 'it takes only the room its sentence needs');
  assert.match(rule, /font-size:\s*0\.78em/, 'the size the toolbar controls already use');
  assert.match(rule, /color:\s*var\(--ev-muted-text-strong\)/, 'and the toolbar quiet text colour');
});

// The guard above can only name colours it thought of. This one reads what the two rules
// actually paint with — colour properties only, since `border-radius` sets a radius and not a
// colour. Every one has to name a token of the refusal's own, or its quiet text colour, so a
// cue borrowed from elsewhere in the toolbar cannot slip in unguessably — an edge handed the
// focus accent is the mistake this feature keeps coming back to.
test('a refusal paints only from its own colours', () => {
  const rules = [
    stylesheetRule(APP_CSS, '#paste-status'),
    stylesheetRule(APP_CSS, '#paste-status:not(:empty)'),
  ];
  const COLOUR_PROPERTIES = /\s(background|background-color|border(?:-top|-right|-bottom|-left)?(?:-color)?|outline-color|color):\s*([^;]+);/g;
  let painted = 0;
  for (const rule of rules) {
    for (const match of rule.matchAll(COLOUR_PROPERTIES)) {
      painted += 1;
      assert.match(
        match[2],
        /var\(--ev-paste-status-[a-z-]*\)|var\(--ev-muted-text-strong\)|transparent|none/,
        `a refusal's ${match[1]} paints from ${match[2].trim()} — its own token, not another cue's`,
      );
    }
  }
  assert.equal(painted, 3,
    `edge, wash and text colour — three, and no more: ${painted} declarations`);
});

// Everything that paints moved to `#paste-status:not(:empty)` with 11, so this guard reads
// both halves of the line's dressing: the layout rule and the warning block.
test('the refusal never borrows the unsaved-changes warning or the focus accent', () => {
  const css = APP_CSS;
  const rules = [
    stylesheetRule(css, '#paste-status'),
    stylesheetRule(css, '#paste-status:not(:empty)'),
  ].join(' ');

  assert.ok(
    !/220,\s*40,\s*40|190,\s*35,\s*35|ev-save-background-pulse/.test(rules),
    `not the Save button's warning (${rules})`,
  );
  assert.ok(
    !/--ev-focus-edge|--ev-focus-surface|#0078d7|#125b8e|rgba\(0,\s*120,\s*215/.test(rules),
    'not the colour keyboard focus and drag targeting already own',
  );
});

// 11: dressed like the toolbar's furniture, the line was easy to walk past — the bloom of
// 08 lasts two seconds and the sentence lasts far longer than that. So the sentence now
// sits ON a warning wash of its own, in both appearances, and the bloom opens out of that
// same wash rather than out of thin air. Amber: red already means "unsaved changes" one
// button over, and the accent blue already means keyboard focus and drag target.
test('the refusal sits on a warning wash the rest of the toolbar has no use for', () => {
  const css = screenStyles();
  const rule = stylesheetRule(css, '#paste-status:not(:empty)');

  assert.match(rule, /background:\s*var\(--ev-paste-status-wash\)/,
    'a block of colour behind the words, not just colour on them');
  assert.match(rule, /border:\s*1px solid var\(--ev-paste-status-edge\)/,
    'an edge, so the wash has a shape against the strip rather than a feathered haze');
  assert.match(rule, /border-radius:\s*3px/, 'on the same corner radius the toolbar controls use');
  assert.match(rule, /padding:\s*2px 8px/, 'and room inside it for the sentence to breathe');
  assert.match(rule, /font-weight:\s*600/, 'the weight a toolbar message carries');
});

// The wash must exist only while the region says something: an empty span wearing a
// border and a block of amber would leave a chip under the Save button for the whole
// life of the document, which is the toolbar noise 0104 and 09 exist to prevent.
test('the warning wash belongs to the sentence, not to the empty region', () => {
  const css = screenStyles();

  // Everything that paints sits under `:not(:empty)`, so between refusals the region
  // paints nothing — the toolbar noise 0104 and 09 exist to prevent.
  const resting = stylesheetRule(css, '#paste-status');
  assert.ok(
    !/background|border|padding|font-weight/.test(resting),
    `the bare region paints nothing of its own (${resting})`,
  );
  assert.match(resting, /min-width:\s*0/, 'and keeps the shrink behaviour 07 gave it');
});

test('the warning wash is amber, in both appearances, and never the grey it was born with', () => {
  const source = appSource();

  for (const token of [
    'ev-paste-status-wash', 'ev-paste-status-wash-bloom', 'ev-paste-status-edge',
  ]) {
    const declarations = [...source.matchAll(new RegExp(`--${token}:\\s*([^;]+);`, 'g'))]
      .map((match) => match[1].trim());
    assert.equal(declarations.length, 2,
      `${token} is declared once for the light appearance and once for the dark`);
    for (const declaration of declarations) {
      const channels = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(declaration);
      assert.ok(channels, `${token} is spelled as an rgb colour (${declaration})`);
      const [red, green, blue] = channels.slice(1).map(Number);
      assert.ok(
        red > blue + 90 && green > blue + 40 && blue < 100,
        `${token} reads as amber rather than grey or white (${declaration})`,
      );
      assert.ok(
        !(red > 180 && green < 90 && blue < 90),
        `${token} is not the unsaved-changes red the Save button owns (${declaration})`,
      );
    }
  }
});

test('the dark appearance restates the refusal wash', () => {
  const source = appSource();
  const dark = /:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/.exec(source);
  assert.ok(dark, 'the stylesheet carries a dark appearance block');
  for (const token of [
    'ev-paste-status-wash', 'ev-paste-status-wash-bloom', 'ev-paste-status-edge',
  ]) {
    assert.match(dark[1], new RegExp(`--${token}:`),
      `every colour a refusal paints from — ${token} — is restated for dark, as the title pulse wash is`);
  }
});

test('the narrow window wraps the actions group and needs no rule of its own', () => {
  const source = appSource();
  const narrowStart = source.indexOf('@media (max-width: 720px)');
  const printStart = source.indexOf('@media print');
  const narrow = source.slice(narrowStart, printStart);

  assert.match(narrow, /#toolbar \.toolbar-actions\s*\{[^}]*flex:\s*1 1 100%[^}]*flex-wrap:\s*wrap/,
    'the wrap that puts a long refusal on its own line already exists');
  assert.equal(
    /#paste-status/.test(narrow),
    false,
    'this ticket adds nothing inside the narrow block, whose selector inventory is pinned elsewhere',
  );
});

// 08: the refusal opens with a bloom. The eye has to be dragged to a line the author was not
// looking at, and the bloom is a stylesheet cue: the app only puts a class on the region and
// takes it off with the sentence.
/** The inside of every at-rule block with this header (`@media …`, `@keyframes …`). */
function atRule(source, at) {
  let body = '';
  let found = 0;
  for (let start = source.indexOf(at); start >= 0; start = source.indexOf(at, start + at.length)) {
    found += 1;
    let i = source.indexOf('{', start);
    const open = i;
    let depth = 0;
    for (; i < source.length; i++) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    body += ` ${source.slice(open + 1, i)}`;
  }
  assert.ok(found, `${at} exists in the stylesheet`);
  return body;
}

test('a refusal blooms for the eye, twice, and the count lives in the stylesheet', () => {
  const css = APP_CSS;
  const rule = stylesheetRule(css, '#paste-status.ev-paste-status-flash');
  const cycles = rule.match(/animation:\s*ev-paste-status-flash\s+([\d.]+)(m?s)\s+ease-in-out\s+(\d+)/);
  assert.ok(cycles, `two blooms, timed in CSS (${rule})`);

  const keyframes = atRule(css, '@keyframes ev-paste-status-flash');
  assert.match(keyframes, /var\(--ev-paste-status-wash\)/,
    'the bloom paints from the refusal wash token');
  assert.ok(
    !/220,\s*40,\s*40|ev-save-background-pulse|--ev-focus-edge|#0078d7/.test(keyframes),
    'and borrows neither the unsaved-changes warning nor the focus accent',
  );

  // 06 hands this ticket "the animation's own timing" and warns that it "must not shorten
  // this window". The bloom is the opening of the sentence's life, so it has to end inside
  // it: stretch the cycle or the count past the window and the cue keeps flashing behind a
  // line that is already blank, which no other check in this file would notice.
  const bloom = parseFloat(cycles[1]) * (cycles[2] === 's' ? 1000 : 1) * Number(cycles[3]);
  assert.ok(bloom < PASTE_STATUS_FLASH_MS,
    `the bloom must end inside the refusal's window, and it does not: ${bloom}ms of cue in a ` +
    `${PASTE_STATUS_FLASH_MS}ms sentence`);
});

// The bloom now runs over an amber block instead of over nothing, so its floor has to be
// the block's own resting wash: keyframes that open and close on `transparent` would
// punch a hole in the warning for two seconds and read as a flicker.
test('the bloom opens and closes on the resting wash, and peaks on a brighter one', () => {
  const css = screenStyles();
  const keyframes = atRule(css, '@keyframes ev-paste-status-flash');

  assert.match(
    keyframes,
    /0%,\s*100%\s*\{\s*background-color:\s*var\(--ev-paste-status-wash\)\s*;\s*\}/,
    'each cycle starts and ends on the wash the sentence rests on',
  );
  assert.match(
    keyframes,
    /40%\s*\{\s*background-color:\s*var\(--ev-paste-status-wash-bloom\)/,
    'and reaches a brighter amber at the top of the cycle',
  );
  assert.ok(!/transparent/.test(keyframes),
    'a transparent cycle stop would blank the warning block mid-flash');
});

test('reduced motion blooms once, and still blooms', () => {
  const css = screenStyles();
  // atRule joins the body of every at-rule with this header, and the app carries more than
  // one `@media (prefers-reduced-motion: reduce)` block — the one below is not the first.
  const rule = stylesheetRule(
    atRule(css, '@media (prefers-reduced-motion: reduce)'),
    '#paste-status.ev-paste-status-flash',
  );
  assert.match(rule, /animation-iteration-count:\s*1\b/, `one bloom (${rule})`);
  assert.ok(!/animation:\s*none/.test(rule),
    'switching the animation off would leave a cue that never ran and never ended');
});

test('the app only toggles the class: on with the refusal, off with it', () => {
  const app = loadApp();
  armTargetWithUnrelatedPaste(app);
  const region = app.document.getElementById('paste-status');

  assert.ok(region.classList.contains('ev-paste-status-flash'), 'the refusal wears its cue');
  pressEscape(app.window);
  assert.equal(region.textContent, '');
  assert.equal(region.classList.contains('ev-paste-status-flash'), false,
    'and takes it off again when the line goes');
});

// 06 pins the sentence leaving on its own; this pins that the cue leaves with it, so the
// region a later refusal finds is the one boot left behind — no class waiting to be
// re-added, no cue left painting a wash behind empty text.
test('a refusal that clears itself takes its cue with it', async () => {
  const app = loadApp();
  const timers = recordTimers(app.window);
  armTargetWithUnrelatedPaste(app);
  const region = app.document.getElementById('paste-status');
  assert.ok(region.classList.contains('ev-paste-status-flash'), 'the refusal is blooming');

  await waitUntilSilent(region, SILENCE_BUDGET_MS);
  assert.equal(region.classList.length, 0, 'and the region is left with no cue of its own');
  // The cue left with the sentence because the same run of the app's own timer empties the region and
  // takes the class off. When that run happened is the timer's; how long this check took to notice is
  // the machine's.
  const [clear] = refusalClears(timers);
  assertWindowEnded(clear, 'the refusal', Date.now());
});

// A CSS animation restarts only when the class genuinely comes off and goes back on, so a
// second refusal has to bloom from the top rather than resume a cycle already half spent.
// jsdom runs no animations, so what this seam can see is the hand-off itself: every value
// the region's class attribute held across the second refusal, in order, and the one it is
// left holding. The pair of refusals is the one 04 already uses — both arrive through the
// paste event, so nothing re-renders the strip and the hand-off is visible on one node.
test('a second refusal starts the bloom again instead of continuing it', () => {
  const app = loadApp();
  const { document, window } = app;
  armTargetWithUnrelatedPaste(app);
  const region = document.getElementById('paste-status');

  const observer = new window.MutationObserver(() => {});
  observer.observe(region, { attributes: true, attributeOldValue: true, attributeFilter: ['class'] });

  runNativePaste(window, nativeClipboardData({
    'text/plain': 'test-evidence-element/v1:{"app":"test-evidence","version":1,"payload":{"type":"comment","text":"copied in the other tab"}}',
  }));
  const records = observer.takeRecords();
  observer.disconnect();

  assert.equal(region.textContent, 'Paste failed — select a paste target first',
    'the second refusal arrived, in the same node');

  const states = records.map((record) => record.oldValue ?? '');
  states.push(region.getAttribute('class') ?? '');
  assert.ok(
    states.some((state) => !/\bev-paste-status-flash\b/.test(state)),
    `the cue is taken off before it goes back on (${states.join(' | ')})`,
  );
  assert.ok(
    /\bev-paste-status-flash\b/.test(states.at(-1)),
    `and the newer refusal wears it again (${states.at(-1)})`,
  );
});

// The class hand-off above is only half of a restart. Two writes to the same attribute in one
// turn are coalesced into one computed style, so with nothing between them the browser never
// sees the removal and the bloom simply carries on mid-cycle — the failure `fadeAddToolboxIn`
// names for the add toolbox's fade. jsdom does no style recalculation at all, so this half is
// read from the app's own writer.
test('the restart is a restart: a style recalculation sits between the two writes', () => {
  const writer = /function showPasteStatus\(message\) \{([\s\S]*?)\n  \}/.exec(appSource());
  assert.ok(writer, 'showPasteStatus is the one writer of the refusal line');

  const body = writer[1];
  const off = body.indexOf("classList.remove('ev-paste-status-flash')");
  const reflow = body.indexOf('void region.offsetWidth');
  const on = body.indexOf("classList.add('ev-paste-status-flash')");

  assert.ok(
    off >= 0 && reflow >= 0 && on >= 0,
    `the cue is taken off, a layout property is read, and the cue goes back on (${body.trim()})`,
  );
  assert.ok(
    off < reflow && reflow < on,
    'and the read sits between the two writes — that is what lets the browser see a fresh cycle',
  );
});

// 09: the line means one thing. Everything that works stays silent, and a success takes
// with it any refusal still showing from an earlier attempt.
test('a paste that works says nothing', () => {
  const source = loadApp();
  const sourceSection = addFirstSection(source.document);
  sectionAction(sourceSection, 'add-comment').click();
  const copied = sourceSection.querySelector('.ev-comment');
  copied.querySelector('.ev-comment-text').textContent = 'external content';
  const clipboard = runNativeCopy(source.window);
  sectionAction(copied, 'copy-element').click();

  const app = loadApp();
  const targetSection = addFirstSection(app.document);
  sectionAction(targetSection, 'paste-here').click();
  runNativePaste(app.window, nativeClipboardData(fromCopy(clipboard)));

  assert.equal(targetSection.querySelectorAll('.ev-comment').length, 1, 'the paste worked');
  const region = app.document.getElementById('paste-status');
  assert.ok(region, 'the refusal line is still the one node it was');
  assert.equal(region.textContent, '', 'and it stayed silent through the success');
  assert.equal(region.classList.contains('ev-chrome-flash'), false,
    'and it did not even flash: a working paste gives the toolbar nothing to mark');
});

// One refusal and then one success, at each of the two sites the ticket names.
// A success rebuilds the chrome — the copy re-renders the toolbar and placing a
// row runs refreshChrome — so by the time the success speaks, the sentence it ends
// has already gone out of the toolbar with the node that held it. What the visible
// half cannot show, the timer seam can: a refusal leaves one clear waiting at the
// end of its window, and only ending the refusal early cancels it. That cancellation
// is what these two checks are built on, exactly as the dismissal checks in 06 use
// the same seam for the same reason.
test('a successful paste clears the refusal that came before it', () => {
  const app = loadApp();
  const { document, window } = app;
  const timers = watchPasteStatusTimers(window);
  try {
    const { section } = armTargetWithUnrelatedPaste(app);
    assert.notEqual(document.getElementById('paste-status').textContent, '', 'a refusal is showing');
    assert.equal(timers.pending(), 1, 'with one clear waiting for it');

    sectionAction(section.querySelector('.ev-comment'), 'copy-element').click();
    sectionAction(section.querySelector('.ev-comment'), 'paste-after').click();

    assert.equal(section.querySelectorAll('.ev-comment').length, 2, 'the second attempt placed content');
    assert.equal(document.getElementById('paste-status').textContent, '',
      'and the live toolbar line is empty at the end of it');
    assert.equal(timers.pending(), 0,
      'and the refusal has been ended early, not left to expire on its own');
  } finally {
    timers.restore();
  }
});

// The other half of the ticket's first sentence: a paste from another document,
// arriving at a target armed by a click. Same pin, other success path.
test('a paste from another document clears the refusal that came before it', () => {
  const source = loadApp();
  const sourceSection = addFirstSection(source.document);
  sectionAction(sourceSection, 'add-comment').click();
  const copied = sourceSection.querySelector('.ev-comment');
  copied.querySelector('.ev-comment-text').textContent = 'content from the other document';
  const clipboard = runNativeCopy(source.window);
  sectionAction(copied, 'copy-element').click();

  const app = loadApp();
  const { document, window } = app;
  const timers = watchPasteStatusTimers(window);
  try {
    const { section, target } = armTargetWithUnrelatedPaste(app);
    assert.notEqual(document.getElementById('paste-status').textContent, '', 'a refusal is showing');
    assert.equal(timers.pending(), 1, 'with one clear waiting for it');

    sectionAction(target, 'paste-after').click();
    runNativePaste(window, nativeClipboardData(fromCopy(clipboard)));

    assert.equal(section.querySelectorAll('.ev-comment').length, 2, 'the external paste placed content');
    assert.equal(document.getElementById('paste-status').textContent, '',
      'and the live toolbar line is empty at the end of it');
    assert.equal(timers.pending(), 0,
      'and this success ended the earlier refusal too');
  } finally {
    timers.restore();
  }
});

test('ordinary operations leave the toolbar line empty', () => {
  const app = loadApp();
  const { document } = app;
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  sectionAction(section, 'add-code').click();
  sectionAction(section.querySelector('.ev-comment'), 'copy').click();
  sectionAction(section.querySelector('.ev-code'), 'delete').click();
  document.getElementById('theme-toggle').click();
  document.getElementById('save-btn').click();

  assert.equal(document.getElementById('paste-status').textContent, '',
    'nothing but a refused paste writes here');
});

test('the toolbar still carries no general status display (0104)', () => {
  const { document } = loadApp();
  assert.equal(document.getElementById('operation-status'), null);
  assert.equal(document.getElementById('mode-indicator'), null);
  assert.equal(document.getElementById('save-status'), null);
  assert.ok(document.getElementById('paste-status'),
    'the single exception this feature added');
});

// "Nothing else clears the toolbar line" is a claim about who may touch it, and at this seam
// the call sites are what an addition would change — so they are counted here, by the
// function each sits in. Two helpers may hold the region at all: the one writer (05) and the
// one clearer. Four clearers are allowed: the two paste successes this ticket names, Escape
// (06), and the end of the refusal's own window (06). A fifth, in any operation of its own,
// is what the rule rules out.
test('the refusal line has one writer and the clearers the feature names', () => {
  const lines = appSource().split('\n');
  const ownerOf = (index) => {
    for (let j = index - 1; j >= 0; j -= 1) {
      const owner = /^\s*function\s+([A-Za-z0-9_$]+)/.exec(lines[j]);
      if (owner) return owner[1];
    }
    return '<top level>';
  };
  const holders = [];
  const callers = [];
  lines.forEach((line, i) => {
    if (/getElementById\('paste-status'\)/.test(line)) holders.push(ownerOf(i));
    if (/(?<![.\w])clearPasteStatus\b/.test(line) && !/^\s*function\s+clearPasteStatus\b/.test(line)) {
      callers.push(ownerOf(i));
    }
  });
  assert.deepEqual(holders.sort(), ['clearPasteStatus', 'showPasteStatus'],
    'only the writer and the clearer hold the region, so no operation empties it by hand');
  assert.deepEqual(callers.sort(), [
    'dispatchDocumentPaste',            // a paste from another document that placed content
    'onDocumentKeydown',                // Escape dismisses it (06)
    'pasteWithLocalSnapshotOrArm',      // a paste from this document that placed content
    'showPasteStatus',                  // the end of its own window (06)
  ], 'these four, and no operation of its own, is all that ends a refusal');
});

// 10: a refusal is a session event, never document state. The line hangs off `header#toolbar`,
// which is chrome, so `serialize()` drops the whole header — message, node and flash class
// together — and `@media print` hides that same header. Nothing here asks the serializer to
// know about the region; it inherits the guarantee from where it was put.
//
// So the saved file is read as the document it holds, not as a byte string: `serialize()`
// clones the whole document element, which means every saved evidence file carries this app's
// one inline <style> and <script> — and their source names the region by id and quotes every
// refusal sentence, because that is what makes the file boot at all. The two checks below set
// that program aside and look at everything else.
test('a refusal is gone from the evidence saved a moment later', async () => {
  const app = loadApp();
  armTargetWithUnrelatedPaste(app);
  const region = app.document.getElementById('paste-status');

  assert.match(region.textContent, /^Paste failed/, 'a refusal is showing as the author saves');
  assert.equal(app.document.getElementById('evidence').contains(region), false,
    'the line is not part of the document being saved');

  app.document.getElementById('save-btn').click();
  const saved = await downloadText(app.downloads.find((entry) => entry.name));

  const savedDom = new JSDOM(saved).window.document;
  savedDom.querySelectorAll('script, style').forEach((node) => node.remove());
  const markup = savedDom.documentElement.outerHTML;

  assert.equal(markup.includes('Paste failed'), false, 'no refusal text in the file');
  assert.equal(markup.includes('paste-status'), false,
    'and no message node, id or flash class at all');
  assert.equal(savedDom.querySelectorAll('[data-chrome]').length, 0,
    'the toolbar and everything in it is stripped on save, as before');

  // The reopened file is the author's proof: the region comes back because the app makes it,
  // and it comes back with nothing to say.
  const reopened = loadApp(saved);
  const revived = reopened.document.getElementById('paste-status');
  assert.ok(revived, 'the reopened document re-creates the region');
  assert.equal(revived.parentElement, reopened.document.querySelector('#toolbar .toolbar-actions'));
  assert.equal(revived.textContent, '', 'and it says nothing');
  assert.equal(revived.classList.length, 0, 'wears no cue');
  assert.equal(revived.hasAttribute('data-chrome'), false,
    'and never grew a chrome marker of its own — its parent is the chrome');
});

// Only the print block itself, not everything that happens to follow it: `atRule` closes the
// at-rule, so "the print block says nothing about the line" means what it says instead of
// sweeping the ~7,000 lines of app script below it.
test('a print never shows the refusal', () => {
  const print = atRule(appSource(), '@media print');

  assert.match(print, /#toolbar,[\s\S]*?\{[^}]*display:\s*none\s*!important/,
    'the whole toolbar — the refusal line included — is print-hidden');
  assert.equal(/#paste-status/.test(print), false,
    'and the print block itself says nothing about the line specifically');
});
