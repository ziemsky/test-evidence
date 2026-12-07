import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, screenStyles, createFileSystemEnv, tick } from './helpers.js';

// .scratch/auto-save/14 (spec D12): the help panel explains Auto-save inside the topic that
// already explains the folder and the first save. Two sentences, verbatim, and nothing else
// about the panel changes: no topic added, no topic renamed, no existing sentence reworded.
// D12's two strings, copied whole — the em dash and the curly quotes are part of them.
//
// Five checks, one per claim the ticket makes: the first-save topic holds both strings, in
// order, around the sentences it already had; what the strings claim agrees with the control's
// own tooltip and with the schedule's own numbers; the panel's topics are the three it shipped
// with and only the first one speaks of Auto-save; the sentences are chrome, so they reach no
// byte the document author owns — no panel, and neither sentence among the saved evidence (the
// saved file still carries the app's own script, which is where these words live and have to
// live); and the panel is still absent once the page is printed.

const AUTO_SAVE_FIRST = 'Turning on Auto-save asks for the folder exactly once, the same way the first Save does. '
  + 'After that the app writes the file by itself about 15 seconds after you stop changing it, '
  + 'and at least once a minute while anything is unsaved.';
const AUTO_SAVE_SECOND = 'Auto-save only ever writes into that folder — if “Save” is downloading copies, '
  + 'Auto-save is unavailable — and it is off again when the page reloads.';

/** The topic's blocks, tag and text, in the order the reader meets them. */
function topicBlocks(panel, topicId) {
  const topic = panel.querySelector(`.help-topic[data-topic="${topicId}"]`);
  assert.ok(topic, `the Help panel has a “${topicId}” topic`);
  return [...topic.children].map((block) => ({
    tag: block.tagName.toLowerCase(),
    text: block.textContent,
  }));
}

/**
 * The inside of the app's @media print block, brace-walked the way the other suites read it:
 * test/add-toolbox-placement.test.js:456, test/auto-save-appearance.test.js:43 and
 * test/code-snippet.test.js:157 each keep their own copy of this reader and helpers.js gains a
 * shared one only as those copies are migrated. This is another copy of that reader, not a
 * fourth mechanism.
 */
function printCss() {
  const source = screenStyles();
  const start = source.indexOf('@media print');
  assert.notEqual(start, -1, 'the app has a print-only media rule');
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(open + 1, i);
  }
  assert.fail('the print media rule is closed');
}

test('the first-save topic carries the two Auto-save sentences, verbatim and in order', () => {
  const { document } = loadApp();
  const blocks = topicBlocks(document.getElementById('help-panel'), 'first-save');

  // The whole topic is pinned, so a reworded existing sentence, a moved Auto-save sentence,
  // or a third sentence added alongside them all fail here. The four sentences that were
  // already there stand exactly as 0119 wrote them.
  assert.deepEqual(blocks, [
    { tag: 'h3', text: 'First save for each session copy' },
    { tag: 'p', text: 'Direct saving requires a Chromium-based browser such as Chrome or Edge. '
        + 'In browsers without the File System Access API, “Save” is unavailable.' },
    { tag: 'p', text: 'Click “Save” or press Ctrl/Cmd+S. The first save asks you to choose a folder. '
        + 'Select the folder containing the open HTML file, not a filename; the app writes this copy '
        + 'under its current filename.' },
    { tag: 'p', text: 'Later saves use that folder. After you close and reopen tabs for this file, '
        + 'Chrome or Edge may ask for permission again.' },
    { tag: 'p', text: AUTO_SAVE_FIRST },
    { tag: 'p', text: AUTO_SAVE_SECOND },
    { tag: 'h4', text: 'If you cancel the folder picker' },
    { tag: 'p', text: '“Save” switches to whole-file downloads for the rest of this page session. '
        + 'Reload the original file in Chrome or Edge to choose a folder again.' },
  ]);
});

test('the two sentences agree with the control’s tooltip, add the ceiling, and differ in one word on purpose', async () => {
  // A folder-capable session, so the control carries D1's sentence rather than a D6 reason.
  const { window, document } = loadApp(undefined, { fs: createFileSystemEnv() });
  const control = document.getElementById('auto-save-toggle');
  const tooltip = control.getAttribute('title');
  assert.ok(tooltip, 'the Auto-save control carries its D1 tooltip');

  // The two sentences as the panel renders them, not as this file spells them: the check above
  // owns the exact wording, and this one owns what that wording claims.
  const sentences = [...document.querySelectorAll('.help-topic[data-topic="first-save"] p')]
    .map((paragraph) => paragraph.textContent);
  const [first, second] = sentences.filter((text) => /Auto-save/.test(text));
  assert.equal(sentences.filter((text) => /Auto-save/.test(text)).length, 2,
    'the topic renders exactly two Auto-save sentences');

  // The delay, in the same words and the same number, read off the app's own schedule number.
  const helpDelay = first.match(/about (\d+) seconds/);
  const tooltipDelay = tooltip.match(/about (\d+) seconds/);
  assert.ok(helpDelay && tooltipDelay, 'both state a delay in seconds');
  assert.equal(helpDelay[1], tooltipDelay[1], 'the panel and the tooltip name the same delay');
  assert.equal(Number(helpDelay[1]) * 1000, window.__evidence.autoSaveIdleDelay,
    'and that delay is the schedule’s own idle number');

  // The two texts differ in one word, on purpose and by the plan's own hand: the tooltip (D1)
  // speaks to someone typing, the panel (D12) to anyone changing anything. Pinning the pair keeps
  // that a decision rather than an accident a later reword could drift either way from.
  assert.match(first, /after you stop changing it/, 'the panel’s word');
  assert.match(tooltip, /after you stop typing/, 'the tooltip’s word');

  // The ceiling: the tooltip is silent about it, the panel says it in the unit the number is in.
  assert.match(first, /at least once a minute while anything is unsaved/, 'the ceiling sentence');
  assert.equal(window.__evidence.autoSaveCeilingDelay, 60000, 'a minute is the app’s ceiling');

  // One folder ask, said once, the same way in both places.
  assert.match(first, /asks for the folder exactly once, the same way the first Save does/);
  assert.match(tooltip, /Turning this on asks you for that folder/);

  // Where it writes and what it never does, and the rule that it does not survive a reload.
  assert.match(second, /only ever writes into that folder/);
  assert.match(second, /if “Save” is downloading copies, Auto-save is unavailable/);
  assert.match(second, /it is off again when the page reloads/);
  assert.match(tooltip, /Auto-save turns itself off when the page reloads/);
  await tick();
  window.close();
});

test('the panel gains no topic and renames none', () => {
  const { document } = loadApp();
  const panel = document.getElementById('help-panel');
  assert.deepEqual(
    [...panel.querySelectorAll('.help-topic-link')].map((link) => link.textContent),
    [
      'First save for each session copy',
      'Copy between open document instances',
      'Move sections and subsections',
    ],
    'the topic list is the one 0119 shipped',
  );
  assert.deepEqual(
    [...panel.querySelectorAll('.help-topic')].map((topic) => topic.dataset.topic),
    ['first-save', 'copy', 'move-sections'],
  );
  // And Auto-save is explained in the first topic only: no new topic carries it, and no other
  // existing topic starts talking about it.
  for (const topic of panel.querySelectorAll('.help-topic')) {
    const mentions = topic.textContent.includes('Auto-save');
    assert.equal(mentions, topic.dataset.topic === 'first-save',
      `“${topic.dataset.topic}” ${mentions ? 'is the only topic that mentions Auto-save' : 'says nothing about it'}`);
  }
});

test('the Auto-save sentences are chrome: they reach no saved byte', () => {
  const { document, window } = loadApp();
  const panel = document.getElementById('help-panel');
  panel.querySelector('.help-topic-link[data-help-topic="first-save"]').click();
  assert.deepEqual(
    topicBlocks(panel, 'first-save').map((block) => block.text).filter((text) => text === AUTO_SAVE_FIRST),
    [AUTO_SAVE_FIRST],
    'the sentences are on the live page, once each, before anything is saved',
  );

  const savedHtml = window.__evidence.serialize();
  const saved = new window.DOMParser().parseFromString(savedHtml, 'text/html');
  assert.equal(saved.getElementById('help-panel'), null, 'the panel itself is not in the file');
  // The authored canvas, not the whole file: this app saves the document and the app into one
  // file, so the sentences are present in that file exactly where the app's own script is —
  // which is the only place help text can live. What must stay empty of them is the document.
  const authored = saved.querySelector('#evidence').textContent;
  assert.doesNotMatch(authored, /Turning on Auto-save/, 'the first sentence reaches no authored byte');
  assert.doesNotMatch(authored, /Auto-save only ever writes into that folder/, 'nor the second');

  // Reopening the saved file still explains Auto-save: the words come from the app, so they
  // cannot be edited into or out of the document.
  const reopened = loadApp(savedHtml);
  assert.deepEqual(
    topicBlocks(reopened.document.getElementById('help-panel'), 'first-save')
      .map((block) => block.text)
      .filter((text) => text === AUTO_SAVE_FIRST || text === AUTO_SAVE_SECOND),
    [AUTO_SAVE_FIRST, AUTO_SAVE_SECOND],
  );
});

test('the Help panel, sentences and all, is absent from a printed page', () => {
  const print = printCss();
  const rule = print.match(/([^{}]*#help-panel[^{}]*)\{([^{}]*)\}/);
  assert.ok(rule, 'the print rule names the help panel by id');
  assert.match(rule[2], /display:\s*none/, 'and hides it');
});
