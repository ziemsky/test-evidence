import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, appSource, screenStyles, stylesheetRule } from './helpers.js';

// .scratch/toc-jump-heading-pulse/01: the heading a table-of-contents jump lands
// on glows a few times, so the reader sees where the page arrived without
// re-scanning it. The cue is armed by the click that asked for the jump —
// deliberately the opposite of the current-section mark, which is derived from
// scroll position and never from input: the mark says "you are reading this",
// the glow says "you asked to come here".
// Seams (pre-agreed in the spec's Testing section):
//   1. the live DOM through the app harness, on the stubbed-scroll seam the
//      sibling TOC suites already use (jsdom has no layout and no smooth
//      scroll): what a click arms, which heading ends up glowing, when the
//      glow starts, what a second click does, what the animation's end does.
//   2. the stylesheet rule text — the glow's shape, its cycle count, its
//      tokens, and the reduced-motion and print restatements.
//   3. the saved bytes.
//   4. real Chromium (test/toc-jump-pulse.chromium.js) — the running animation.

const TEMPLATE_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>';

function appWith(inner) {
  const source = appSource();
  assert.ok(source.includes(TEMPLATE_MAIN), 'the template main is the expected seam');
  return source.replace(TEMPLATE_MAIN, `<main id="evidence">${inner}</main>`);
}

const SECTION = (title) =>
  `<section class="ev-section">
    <h2 class="ev-title"><span class="ev-text ev-title-text">${title}</span></h2>
    <div class="ev-body"><p>${title} evidence</p></div>
  </section>`;

const withBody = (section, bodyInner) =>
  section.replace(/<p>.*?<\/p>/, bodyInner);

// 1 (A) / 1.1 (A1) / 1.2 (A2) / 1.2.1 (A21) / 2 (B) / 3 (C) — the same tree the
// sibling TOC suites use, so "the section's OWN heading" means something.
function deepMain() {
  const a = withBody(
    SECTION('A'),
    SECTION('A1') + withBody(SECTION('A2'), SECTION('A21')),
  );
  return appWith(a + SECTION('B') + SECTION('C'));
}

const sectionsOf = (document) => [...document.querySelectorAll('#evidence .ev-section')];
const sectionByTitle = (document, title) =>
  sectionsOf(document).find(
    (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === title,
  );
const tocEntries = (document) => [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
const entryFor = (document, title) =>
  tocEntries(document)[sectionsOf(document).indexOf(sectionByTitle(document, title))];

/** Every heading currently under the glow cue, by its title text. */
const glowingTitles = (document) =>
  [...document.querySelectorAll('h2.ev-title.ev-title-pulse')].map(
    (h2) => h2.querySelector(':scope > .ev-title-text').textContent,
  );

/** Stub the smooth jump the way the sibling TOC suites do: record the request. */
function stubScroll(window, calls = []) {
  window.HTMLElement.prototype.scrollIntoView = function (opts) {
    calls.push({ el: this, opts });
  };
  return calls;
}

/** The document's own scrolling ending, as the browser reports it. */
const scrollEnd = (window) =>
  window.document.dispatchEvent(new window.Event('scrollend', { bubbles: true }));

/** An animationend for a named animation (jsdom has no AnimationEvent). */
function endAnimation(target, name) {
  const ev = new target.ownerDocument.defaultView.Event('animationend', { bubbles: false });
  Object.defineProperty(ev, 'animationName', { value: name });
  target.dispatchEvent(ev);
  return ev;
}

function pointerEvent(window, type, x, y, button = 0) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  Object.defineProperty(ev, 'button', { value: button });
  return ev;
}

const dragStart = (window, document) =>
  document.dispatchEvent(pointerEvent(window, 'pointermove', 112, 103)); // >4px from (100,100)

// ---------------------------------------------------------------------
// 1. The wiring: what a click arms, and which heading glows
// ---------------------------------------------------------------------

test('click: the jump is asked for smoothly, and nothing glows while it is still scrolling', () => {
  const { document, window } = loadApp(deepMain());
  const calls = stubScroll(window);
  const [, A1] = sectionsOf(document);

  entryFor(document, 'A1').click();

  assert.equal(calls.length, 1, 'exactly one scroll request');
  assert.equal(calls[0].el, A1, 'the resolved element is the clicked entry\'s section');
  assert.equal(calls[0].opts.behavior, 'smooth', 'the jump is the smooth one');
  assert.deepEqual(
    glowingTitles(document),
    [],
    'the glow does not start at the click — the smooth scroll is still in flight, and a glow that runs while the heading is off-screen is a glow nobody sees',
  );
});

test('click: the document stopping is what lights the clicked section\'s OWN heading', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A').click();
  scrollEnd(window);

  // 1 (A) is the section that was asked for: its own heading glows, and neither
  // its children's headings (A1, A2, A21) nor any other heading does.
  assert.deepEqual(glowingTitles(document), ['A'], 'only the jumped-to section\'s own heading glows');
  assert.ok(
    sectionByTitle(document, 'A').querySelector(':scope > h2.ev-title').classList.contains('ev-title-pulse'),
    'the cue sits on the section\'s own h2.ev-title',
  );
});

test('click: a scrollend from a scroll container of its own does not light the cue', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A21').click();

  // The panel is its own scrollport, and keeping the clicked entry in view can
  // leave it scrolling just as the page does. Its scrolling ending is not the
  // PAGE stopping, and the cue is about where the page arrived.
  const panel = document.getElementById('toc-panel');
  assert.ok(panel, 'the TOC panel is there to be told apart from the document');
  panel.dispatchEvent(new window.Event('scrollend', { bubbles: true }));
  assert.deepEqual(
    glowingTitles(document),
    [],
    'the panel\'s scrolling ending is not the page\'s, so it does not light the cue',
  );

  document.dispatchEvent(new window.Event('scrollend', { bubbles: true }));

  assert.deepEqual(
    glowingTitles(document),
    ['A21'],
    'the document\'s own scrollend lit the cue — a cue started by the panel would arrive mid-jump, on a heading still off-screen',
  );
});

test('click: a nested entry lights the nested heading, not its parent\'s', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A21').click();
  scrollEnd(window);

  assert.deepEqual(glowingTitles(document), ['A21']);
});

test('settle: with no scrollend of any kind the cue still arrives', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  // A click on a section already at the landing offset scrolls nothing, so no
  // scrollend will ever come; and an older browser has no scrollend at all.
  entryFor(document, 'B').click();
  assert.deepEqual(glowingTitles(document), [], 'not yet — the still spell is what is waiting, not the scroll');

  return new Promise((resolve) => {
    const every = 50;
    let waited = 0;
    const poll = () => {
      const glowing = glowingTitles(document);
      if (glowing.length) {
        assert.deepEqual(glowing, ['B'], 'the still spell lights the heading of the section that was asked for');
        assert.ok(waited >= 100, `the cue waited for the jump (${waited}ms), it did not fire at the click`);
        resolve();
        return;
      }
      waited += every;
      if (waited > 3000) assert.fail('the still spell never arrived');
      setTimeout(poll, every);
    };
    setTimeout(poll, every);
  });
});

// A timer counted from the click is a deadline the jump has to beat, and a long
// jump beats it: a 23000px smooth scroll was still moving 1.5s after the click,
// which lit the cue with the heading 2200px below the viewport. So the spell
// counts only while the page is quiet, and the page's own scrolling restarts it.
test('scroll: the cue waits out a long jump instead of being timed against it', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'B').click();

  // The jump scrolling, event after event, for far longer than any settle spell.
  const scrolls = (n) => {
    for (let i = 0; i < n; i++) document.dispatchEvent(new window.Event('scroll', { bubbles: true }));
  };
  return new Promise((resolve, reject) => {
    let elapsed = 0;
    const step = () => {
      scrolls(12);
      elapsed += 120;
      if (elapsed < 1200) {
        setTimeout(step, 120);
        return;
      }
      assert.deepEqual(
        glowingTitles(document),
        [],
        `${elapsed}ms of continuous document scrolling and still nothing lit — the cue is not on a stopwatch`,
      );
      // The page stops moving: the cue follows promptly, with no scrollend in sight.
      let waited = 0;
      const watch = () => {
        const glowing = glowingTitles(document);
        if (glowing.length) {
          assert.deepEqual(glowing, ['B'], 'the heading that was jumped to glows once the page stops');
          resolve();
          return;
        }
        if (waited > 600) return reject(new Error('the cue never arrived after the scrolling stopped'));
        waited += 50;
        setTimeout(watch, 50);
      };
      setTimeout(watch, 50);
    };
    setTimeout(step, 120);
  });
});

test('scroll: a scrollport of its own neither lights the cue nor holds it off', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'B').click();
  const panel = document.getElementById('toc-panel');

  // The panel keeps the clicked entry in view, so it is still scrolling well
  // after the page has stopped. Its scrolling must not light the cue, and must
  // not hold it off either: the cue is about where the PAGE arrived.
  return new Promise((resolve, reject) => {
    let elapsed = 0;
    const step = () => {
      panel.dispatchEvent(new window.Event('scroll', { bubbles: true }));
      panel.dispatchEvent(new window.Event('scrollend', { bubbles: true }));
      elapsed += 60;
      if (elapsed < 720) return setTimeout(step, 60);
      const glowing = glowingTitles(document);
      if (glowing.length) {
        assert.deepEqual(glowing, ['B'], 'the cue arrived on the still spell, panel scrolling and all');
        return resolve();
      }
      reject(new Error('the panel\'s scrolling held the cue off — only the document\'s own scrolling counts'));
    };
    setTimeout(step, 60);
  });
});

// ---------------------------------------------------------------------
// 2. One cue at a time, and a repeat click answers the click just made
// ---------------------------------------------------------------------

test('re-arm: a new jump takes the cue off the heading that was glowing', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A').click();
  scrollEnd(window);
  assert.deepEqual(glowingTitles(document), ['A']);

  entryFor(document, 'C').click();
  assert.deepEqual(
    glowingTitles(document),
    [],
    'arming the new jump dims the old heading immediately — the page never holds two landing cues',
  );
  scrollEnd(window);
  assert.deepEqual(glowingTitles(document), ['C'], 'and the new heading lights when its own jump lands');
});

test('re-arm: a pending cue is dropped — only the newest jump glows', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A').click(); // armed, still scrolling
  entryFor(document, 'C').click(); // a second click before the first lands
  scrollEnd(window);

  assert.deepEqual(glowingTitles(document), ['C'], 'the first jump\'s pending cue is dropped, not queued');
});

test('re-arm: clicking the same entry again glows again', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'B').click();
  scrollEnd(window);
  const title = sectionByTitle(document, 'B').querySelector(':scope > h2.ev-title');
  assert.ok(title.classList.contains('ev-title-pulse'), 'the first click glows');

  entryFor(document, 'B').click();
  assert.ok(
    !title.classList.contains('ev-title-pulse'),
    'arming takes the cue off first, which is what lets the same animation run a second time',
  );
  scrollEnd(window);
  assert.ok(title.classList.contains('ev-title-pulse'), 'the repeat click glows again');
});

// ---------------------------------------------------------------------
// 3. The cue ends by itself
// ---------------------------------------------------------------------

test('end: the animation\'s own end clears the cue', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'A').click();
  scrollEnd(window);
  const title = sectionByTitle(document, 'A').querySelector(':scope > h2.ev-title');
  assert.ok(title.classList.contains('ev-title-pulse'));

  endAnimation(title, 'something-else');
  assert.ok(
    title.classList.contains('ev-title-pulse'),
    'an unrelated animation ending on the same element does not cut the glow short',
  );

  endAnimation(title, 'ev-title-pulse-glow');
  assert.ok(!title.classList.contains('ev-title-pulse'), 'the glow clears itself when its animation ends');
  assert.equal(
    title.getAttribute('class'),
    'ev-title',
    'the heading is left exactly as it was authored — no empty class residue',
  );
});

// ---------------------------------------------------------------------
// 4. What does NOT light a heading
// ---------------------------------------------------------------------

test('a TOC drag suppresses the entry click, and the suppressed click lights nothing', () => {
  const { document, window } = loadApp(deepMain());
  const calls = stubScroll(window);
  const entry = tocEntries(document)[1]; // 1.1 A1

  entry.dispatchEvent(pointerEvent(window, 'pointerdown', 100, 100));
  dragStart(window, document); // >4px: a real drag
  document.dispatchEvent(pointerEvent(window, 'pointerup', 112, 103)); // canceled (no line in jsdom)

  entry.click(); // the browser's own click after the release
  scrollEnd(window);
  assert.equal(calls.length, 0, 'the post-drag click is suppressed — a real drag never navigates');
  assert.deepEqual(glowingTitles(document), [], 'and a click that never jumped never glows');
});

test('a section deleted between the click and the landing glows nothing and throws nothing', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  entryFor(document, 'C').click();
  sectionByTitle(document, 'C').remove();
  scrollEnd(window);

  assert.deepEqual(glowingTitles(document), [], 'the cue goes with the section it was armed for');
  assert.equal(document.querySelectorAll('#evidence .ev-section').length, 5, 'the document is untouched');
});

// ---------------------------------------------------------------------
// 5. The saved bytes: a save mid-glow carries no cue
// ---------------------------------------------------------------------

test('save: a save taken in the middle of the glow is byte-identical to an un-glowing save', () => {
  const { document, window } = loadApp(deepMain());
  stubScroll(window);

  const before = window.__evidence.serialize();
  entryFor(document, 'A1').click();
  scrollEnd(window);
  assert.deepEqual(glowingTitles(document), ['A1'], 'the heading really is glowing while the save runs');

  const during = window.__evidence.serialize();
  assert.equal(during, before, 'the saved bytes are unchanged by the cue');
  // The cue's NAME is in the saved file, of course — it is the stylesheet that
  // paints it. What must not be saved is the cue being switched on.
  assert.ok(
    !/<[a-z0-9]+[^>]*class="[^"]*ev-title-pulse/i.test(during),
    'no element in the saved document carries the cue',
  );
});

// ---------------------------------------------------------------------
// 6. The glow, as stylesheet rule text
// ---------------------------------------------------------------------

const css = screenStyles();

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

test('style: the cue hangs off the class, on the heading, and runs several cycles', () => {
  const rule = stylesheetRule(css, 'h2.ev-title.ev-title-pulse');
  const animation = /animation:\s*([^;]+)/.exec(rule);
  assert.ok(animation, `the pulsed heading declares an animation (${rule})`);
  const parts = animation[1].trim().split(/\s+/);
  assert.equal(parts[0], 'ev-title-pulse-glow', 'the named keyframes');
  assert.ok(
    parts.some((part) => /^\d+m?s$/.test(part)),
    `a duration (${animation[1]})`,
  );
  const counts = parts.filter((part) => /^\d+(\.\d+)?$/.test(part)).map(Number);
  assert.ok(counts.length, `an iteration count (${animation[1]})`);
  assert.ok(counts[0] > 1, `several cycles, not one (${counts[0]})`);
});

test('style: the keyframes brighten and clear — a pulse, not a static highlight', () => {
  const steps = [...atRule(css, '@keyframes ev-title-pulse-glow').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ at: m[1].trim().split(',')[0], decls: m[2].replace(/\s+/g, ' ').trim() }));
  const quiet = steps.find((step) => step.at === '0%' || step.at === '100%');
  const bright = steps.find((step) => step.at === '50%');
  assert.ok(quiet && bright, 'a quiet step and a bright step between the quiet ones');
  assert.ok(
    /background-color:\s*transparent/.test(quiet.decls) && /box-shadow:\s*0 0 0 0\b/.test(quiet.decls),
    `the quiet step paints nothing (${quiet.decls})`,
  );
  assert.ok(
    /box-shadow:\s*\S+\s+\S+\s+[1-9]\d*(px|em|rem)/.test(bright.decls),
    `the bright step blooms into a blurred halo, not a hard edge (${bright.decls})`,
  );
  assert.ok(/background-color:(?!\s*transparent)/.test(bright.decls), '…over a wash behind the heading');
});

test('style: the glow is its own neutral token per appearance, never the accent', () => {
  const light = stylesheetRule(css, ':root');
  const dark = stylesheetRule(css, ':root[data-theme="dark"]');
  assert.ok(/--ev-title-pulse-glow:/.test(light), 'the glow colour is a token of its own');
  assert.ok(/--ev-title-pulse-wash:/.test(light), 'and so is the wash behind the heading');
  assert.ok(/--ev-title-pulse-glow:/.test(dark), 'the dark appearance restates the glow');
  assert.ok(/--ev-title-pulse-wash:/.test(dark), '…and the wash');

  const keyframes = atRule(css, '@keyframes ev-title-pulse-glow');
  for (const declaration of [...keyframes.matchAll(/[^;{}]+;/g)].map((m) => m[0])) {
    if (!/box-shadow|background-color/.test(declaration)) continue;
    assert.ok(
      /var\(--ev-title-pulse-|rgba?\(128,\s*128,\s*128|transparent/.test(declaration),
      `the cue paints from the neutral tokens (${declaration.trim()})`,
    );
  }
  // The accent already names keyboard focus and drag targeting.
  assert.ok(
    !/--ev-focus-edge|--ev-focus-surface|#0078d7|#125b8e|rgba\(0,\s*120,\s*215/.test(keyframes),
    'the glow never borrows the accent or the focus treatment',
  );
});

test('style: reduced motion glows once, and print runs nothing', () => {
  const reduce = atRule(css, '@media (prefers-reduced-motion: reduce)');
  const rule = stylesheetRule(reduce, 'h2.ev-title.ev-title-pulse');
  assert.match(rule, /animation-iteration-count:\s*1\b/, `one cycle under reduced motion (${rule})`);
  assert.ok(
    !/animation:\s*none/.test(rule),
    'the cue stays: turning the animation off would also stop it ever ending, and it clears itself at the end',
  );

  const print = atRule(css, '@media print');
  assert.match(
    stylesheetRule(print, 'h2.ev-title.ev-title-pulse'),
    /animation:\s*none/,
    'paper sees no cue at all',
  );
});

// ---------------------------------------------------------------------
// 7. The embedded source, for the one thing behaviour cannot separate.
// ---------------------------------------------------------------------

test('source: the cue names the section\'s OWN heading, and only a jump arms it', () => {
  const source = appSource();

  // A scoped lookup and a bare one pick the same element in every document this
  // app can produce — a section's own h2 is always its first h2 descendant — so
  // no click can tell them apart. The scope is pinned as text because the two
  // stop agreeing the moment a heading-less section is possible, and the bare
  // form would then light one of its children's headings.
  const cue = /function startTitlePulse\(\) \{[\s\S]*?\n  \}/.exec(source);
  assert.ok(cue, 'the heading the cue lights is resolved in one place');
  assert.ok(
    cue[0].includes(':scope > h2.ev-title'),
    'as the section\'s own child heading, never a descendant\'s',
  );

  // The cue answers "you asked to come here". Only the entry branch may arm it:
  // a definition plus one call site, and that site inside the toc-goto branch.
  const armed = source.match(/armTitlePulse\(/g) || [];
  assert.equal(armed.length, 2, 'one definition and exactly one call site — no scroll path arms it');
  const branch = source.slice(
    source.indexOf("if (action === 'toc-goto') {"),
    source.indexOf('armTitlePulse(tocTarget)'),
  );
  assert.ok(
    branch.length > 0 && branch.length < 2000,
    'and that call site is the TOC entry branch, where the jump is asked for',
  );
});
