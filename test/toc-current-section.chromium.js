import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage, evaluate, evaluateExpression as evaluateExpr, wait } from './browser.js';

// .scratch/toc-current-section/02: a dependency-free Chromium check for the
// current-section mark — the end-to-end part no jsdom suite can reach, because
// this is the only place with real scrolling and real layout.
// Run with `npm run test:chromium:toc-current-section`.
//
// Blocks (one document, driven to real positions in this order):
//   1  deep inside nesting — the entry for the deepest section whose title has
//      passed the reference line carries aria-current="true", and it is the
//      only one; its ancestors' entries are not marked
//   2  further down — the mark moves with the content, one entry at a time
//   3  back at the top — nothing is marked at all
//   C1 a real pointer click on a real entry (blocks 03): the entry that was
//      clicked is the one marked when the smooth scroll settles, for a jump
//      down and for a jump up into nesting; the heading lands within a pixel of
//      the reference line and below the sticky toolbar
//   C2 a wheel nudge after that jump moves the mark with the content — the
//      click is never pinned, sticky, or overridden
//   C3 one value governs both: restating .ev-section scroll-margin-top moves
//      the jump landing and the mark's threshold together
//   E  the tail of the document (ticket 04): a short, UNTITLED final section
//      keeps the mark at the real bottom of the page, where its own heading has
//      scrolled above the window — and an "Untitled" entry is markable
//   4  the collapsed rail — the tree has no boxes, so the mark is never painted
//   5  a narrow viewport — #toc-panel is not rendered, so no work happens and
//      no entry is ever marked
//   L  the marked entry is kept inside the panel (ticket 05): a tree longer
//      than the panel is scrolled by the smallest amount that reveals the
//      marked row, at the nearest edge, immediately, and again after the
//      reader has scrolled the panel by hand; the near edge follows a header
//      that has been grown, and an update that does not move the mark reveals
//      from where the reader left it. Fresh page, own fixture: 60 sections, so
//      the tree really overflows its scrollport.
//   N  the reader widens the panel and the prose re-wraps (ticket 07), by both
//      of the reader's gestures — a pointer drag of the handle and a focused
//      handle pressed with End/Home: the document never scrolls and the window
//      never resizes, only the evidence area's box changes, and the mark moves
//      to whatever the re-measured rule says (and back when the width does)
//   O a screenshot row whose image finishes loading late pushes the document
//      down (ticket 07): the mark moves with the reflow with no scroll event of
//      any kind; a real window resize afterwards re-checks the rule at the new
//      column width
//   P reload at a deep scroll position (ticket 07): the reloaded page carries
//      the fixture itself, so the first mark write of the new document happens
//      without a single input, and it is already the deep entry
//   G  drags (ticket 08), driven with real pointer input on both drag surfaces:
//      a content drag held at the window's bottom edge scrolls the page and the
//      mark walks with the content, entry by entry, one at a time, while the row
//      under the pointer is the section the mark names; a tree drag held at the
//      panel's edge scrolls the panel's own list and leaves the page alone; a
//      same-depth drop across the reader restamps the marked entry's number and
//      moves it slot; a re-nest aimed at the marked row paints the band over a
//      row that stays marked — with the two signals read apart as computed
//      styles — and leaves one mark, on the parent, with the child numbered off
//      it; every drop's own task ends with the tree marked, watched by an
//      observer above the panel
//   M. Rebuild survival: on a real title keystroke the panel element and the
//      marked entry element are both re-created, the rebuild's own work is
//      destroy → build → mark with no frame boundary crossed, the mark inside
//      the entry carries the number the renumber pass settled, the panel keeps
//      the offset the reader had, and exactly one aria-current write happens
//      with nothing after it.
//   S  the mark's band (the mark read too faint): the marked row's COMPUTED
//      background — the rule-text seam cannot tell a shorthand the browser
//      parses from one it drops — in the light appearance, under a real pointer
//      hover (the wash layers over the band, the band stays), and after the real
//      theme toggle, where the dark panel's own, stronger value is the point. It
//      composites band and edge by hand, since an edge painted in the band's own
//      colour reads as nothing, and it measures where each entry's label starts
//      against the row's left edge, since that edge owns the row's first 2px and
//      must not land on a section number. It hands the page back in the appearance
//      it found it, so no later block reads a dark TOC. Its own fixture and its own
//      navigation, like block L's; the tree it builds overflows the panel, so the
//      marked entry is not trivially in view, and it nests to depth 3 so the depth
//      step is measured twice.

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// The reference line, stated here independently of the app: each block puts a
// section's title a known distance above this line and expects that section's
// entry to be marked. The app reads its line from its own CSS (.ev-section
// scroll-margin-top — the landing offset the entry click already uses), so if
// the two ever disagree, a title stops landing where the mark expects it and
// these blocks fail.
const REFERENCE_LINE_PX = 56;



// The reflow probe for the ticket-07 blocks (N/O/P). It is written as a plain
// page-side function so it can be installed two ways: into a live page, and as
// the source of Page.addScriptToEvaluateOnNewDocument — which is what lets the
// reload block watch the new document from the start of its parse, before the
// app's own script runs.
const reflowProbe = (line) => {
  window.__REFERENCE_LINE_PX = line;
  const state = {
    docScroll: 0, panelScroll: 0, resize: 0, writes: 0, firstWrite: null, maxMarked: 0,
    evidenceResizes: 0, dcl: false, loaded: false,
  };
  // Scroll events do not bubble, but they are seen in the capture phase — so
  // this counter separates the document's own scrolling from the panel
  // scrolling itself to keep the marked row in view. The first is the input the
  // mark must respond to; the second is the mark's consequence, never a cause.
  window.addEventListener('scroll', (event) => {
    if (event.target === document || event.target === document.documentElement) state.docScroll += 1;
    else state.panelScroll += 1;
  }, true);
  window.addEventListener('resize', () => { state.resize += 1; });
  document.addEventListener('DOMContentLoaded', () => { state.dcl = true; });
  window.addEventListener('load', () => { state.loaded = true; });
  // The probe's own watch on the evidence area, counting the box-change
  // deliveries the app's identical watch receives. It attaches as soon as the
  // element exists — at the start of a parse there is none — and only counts.
  const watchEvidence = () => {
    const root = document.getElementById('evidence');
    if (!root) return false;
    new ResizeObserver(() => { state.evidenceResizes += 1; }).observe(root);
    return true;
  };
  if (!watchEvidence()) {
    const found = new MutationObserver(() => {
      if (watchEvidence()) found.disconnect();
    });
    found.observe(document, { childList: true, subtree: true });
  }
  document.addEventListener('DOMContentLoaded', () => { watchEvidence(); });
  const markedCount = () => document.querySelectorAll('#toc-tree [aria-current]').length;
  // Watched on the document node: at the start of a new document there is no
  // <html> yet, and this observer has to see the first mark all the same.
  new MutationObserver((records) => {
    for (const record of records) {
      state.writes += 1;
      if (state.firstWrite) continue;
      state.firstWrite = {
        readyState: document.readyState,
        afterDOMContentLoaded: state.dcl,
        afterLoad: state.loaded,
        scrollEventsBefore: state.docScroll,
        resizeEventsBefore: state.resize,
        evidenceObserverDeliveriesBefore: state.evidenceResizes,
        scrollY: Math.round(window.scrollY),
        marks: [...document.querySelectorAll('#toc-tree [aria-current="true"]')].map((e) => e.textContent.trim()),
        markedEntries: document.querySelectorAll('#toc-tree [aria-current]').length,
        entries: document.querySelectorAll('#toc-tree [data-action="toc-goto"]').length,
      };
    }
    state.maxMarked = Math.max(state.maxMarked, markedCount());
  }).observe(document, { attributes: true, attributeFilter: ['aria-current'], subtree: true });
  const round = (n) => Math.round(n * 100) / 100;
  const tops = () => [...document.querySelectorAll('#evidence > .ev-section > .ev-title')]
    .map((el) => round(el.getBoundingClientRect().top));
  const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  window.__R = {
    state,
    wait: settle,
    view() {
      const titles = tops();
      const reference = window.__REFERENCE_LINE_PX;
      let expected = -1;
      for (let i = 0; i < titles.length; i += 1) if (titles[i] <= reference + 1) expected = i;
      const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
      const marked = entries.filter((e) => e.getAttribute('aria-current') === 'true');
      return {
        marks: marked.map((e) => e.textContent.trim()),
        markedIndex: marked.length ? entries.indexOf(marked[0]) : -1,
        markedTop: expected >= 0 ? titles[expected] : null,
        nextTop: expected + 1 < titles.length ? titles[expected + 1] : null,
        expectedIndex: expected,
        tops: titles,
        sections: titles.length,
        scrollY: round(window.scrollY),
        docHeight: round(document.documentElement.scrollHeight),
        panelWidth: round(document.getElementById('toc-panel').getBoundingClientRect().width),
        evidenceWidth: round(document.getElementById('evidence').getBoundingClientRect().width),
        docScroll: state.docScroll,
        panelScroll: state.panelScroll,
        resize: state.resize,
        evidenceResizes: state.evidenceResizes,
        writes: state.writes,
        maxMarked: state.maxMarked,
        readyState: document.readyState,
      };
    },
    park: async (index, above, after = 250) => {
      const title = [...document.querySelectorAll('#evidence > .ev-section > .ev-title')][index];
      const docTop = title.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.round(docTop - window.__REFERENCE_LINE_PX + above));
      await settle(after);
      return window.__R.view();
    },
  };
  return true;
};
const reflowProbeSource = `(${reflowProbe.toString()})(${REFERENCE_LINE_PX})`;

// One shared headless Chromium for every Chromium test — see ./browser.js.
const page = await openPage({ width: 1280, height: 500 });
const client = page.client;
try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  // ... and handed to the page, so the in-page helpers scroll to it too.
  await client.send('Runtime.evaluate', {
    expression: `window.__REFERENCE_LINE_PX = ${REFERENCE_LINE_PX};`,
  });

  // The fixture: nesting deep enough to make "deepest wins" mean something,
  // and 20 top-level sections with real bodies, so the document really
  // scrolls and a deep position really exists. Built through the app's own
  // renumber pass, which re-renders the tree.
  const fixture = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    // .ev-num is chrome the app normally stamps; the fixture carries the empty
    // span so the renumber pass below can fill it (the tree labels the entry
    // with the number, which is what the asserts read).
    const num = '<span class="ev-num"></span>';
    const paragraphs = (t, n) =>
      Array.from({ length: n }, (_, i) => `<p>${t} evidence line ${i + 1}</p>`).join('');
    const open = (t) =>
      `<section class="ev-section"><h2 class="ev-title">${num}<span class="ev-text ev-title-text">${t}</span>`;
    const section = (t, inner) =>
      open(t) + '</h2><div class="ev-body">' + (inner || paragraphs(t, 4)) + '</div></section>';
    const a =
      open('A') + '</h2><div class="ev-body">' + section('A1', paragraphs('A1', 3)) +
      open('A2') + '</h2><div class="ev-body">' + section('A21', paragraphs('A21', 3)) +
      paragraphs('A2', 3) + '</div></section></div></section>';
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Marked doc</span></h1>' + a;
    for (let i = 1; i <= 20; i++) inner += section('B' + i, paragraphs('B' + i, 5));
    // The tail (block E): short, and with no title text of its own, so the tree
    // labels its entry "Untitled" — the mark has to be able to land on it too.
    inner += section('', paragraphs('TAIL', 5));
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 80));
    return {
      entries: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')].map((e) => e.textContent.trim()),
      scrollable: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
  assert.deepEqual(
    fixture.entries.slice(0, 7),
    ['1 A', '1.1 A1', '1.2 A2', '1.2.1 A21', '2 B1', '3 B2', '4 B3'],
    'the tree is the fixture, nested and numbered',
  );
  assert.ok(fixture.scrollable > 3000, `the document really scrolls (${fixture.scrollable}px of overflow)`);

  // Shared in-page helpers: the app's mark, and a real scroll that leaves a
  // named section's title a known distance above the reference line.
  await evaluate(client, () => {
    window.__tm = {
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      marked: () =>
        [...document.querySelectorAll('#toc-tree [aria-current]')].map(
          (e) => `${e.getAttribute('aria-current')} ${e.textContent.trim()}`,
        ),
      titleOf: (name) =>
        [...document.querySelectorAll('#evidence .ev-section')].find(
          (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === name,
        ),
      // The document's last section — the one block E scrolls to the bottom of.
      tailSection: () => {
        const sections = [...document.querySelectorAll('#evidence .ev-section')];
        return sections[sections.length - 1];
      },
      // Its entry in the tree, and everything block E reads about the tail in
      // one place: the tail's own title and box, the title of the section
      // before it, how far the page could still scroll, and where the mark
      // sits as an index into the entry list — the join the entry click uses.
      tailEntry: () => {
        const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
        return entries[entries.length - 1];
      },
      tailView: () => {
        const sections = [...document.querySelectorAll('#evidence .ev-section')];
        const tail = sections[sections.length - 1];
        const round = (n) => Math.round(n * 100) / 100;
        return {
          marked: window.__tm.marked(),
          markedIndex: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
            .findIndex((e) => e.getAttribute('aria-current') === 'true'),
          entries: document.querySelectorAll('#toc-tree [data-action="toc-goto"]').length,
          untitled: window.__tm.tailEntry().querySelector('.toc-untitled') !== null,
          titleTop: round(tail.querySelector(':scope > .ev-title').getBoundingClientRect().top),
          height: round(tail.getBoundingClientRect().height),
          prevTitleTop: round(
            sections[sections.length - 2].querySelector(':scope > .ev-title').getBoundingClientRect().top,
          ),
          scrollY: window.scrollY,
          maxScroll: document.documentElement.scrollHeight - window.innerHeight,
          innerHeight: window.innerHeight,
        };
      },
      titleTops: (names) => Object.fromEntries(names.map((n) => [
        n,
        Math.round(window.__tm.titleOf(n).querySelector(':scope > .ev-title').getBoundingClientRect().top * 100) / 100,
      ])),
      scrollToTitle: (name, line, above) =>
        window.__tm.scrollSectionTo(window.__tm.titleOf(name), line, above),
      scrollSectionTo: async (section, line, above) => {
        const docTop = section.querySelector(':scope > .ev-title').getBoundingClientRect().top + window.scrollY;
        window.scrollTo(0, Math.round(docTop - line + above));
        await window.__tm.wait(150);
        const rect = section.querySelector(':scope > .ev-title').getBoundingClientRect();
        return { scrollY: window.scrollY, titleTop: rect.top };
      },
      entryBox: (label) => {
        const entry = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
          .find((e) => e.textContent.trim() === label);
        const r = entry.getBoundingClientRect();
        const slice = document.getElementById('toc-panel').getBoundingClientRect();
        return {
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          inSlice: r.top >= slice.top && r.bottom <= slice.bottom,
        };
      },
      // Where an entry click landed. The section the entry names is resolved
      // POSITIONALLY (entry index = live section index), which is the join the
      // mark uses as well; titleTop is the section's own title, and line is the
      // CSS value the jump landed against — the same one the mark measures.
      landing: (label) => {
        const index = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
          .findIndex((e) => e.textContent.trim() === label);
        const section = [...document.querySelectorAll('#evidence .ev-section')][index];
        const title = section.querySelector(':scope > .ev-title');
        return {
          scrollY: window.scrollY,
          titleTop: Math.round(title.getBoundingClientRect().top * 100) / 100,
          line: parseFloat(getComputedStyle(section).scrollMarginTop),
          toolbarBottom: Math.round(document.getElementById('toolbar').getBoundingClientRect().bottom * 100) / 100,
          marked: window.__tm.marked(),
        };
      },
      // The smooth scroll an entry click starts, followed until it stops moving.
      settle: () =>
        new Promise((resolve) => {
          let last = window.scrollY;
          let stable = 0;
          let frames = 0;
          (function tick() {
            if (window.scrollY === last) stable++;
            else { stable = 0; last = window.scrollY; }
            // Five frames without a moved pixel is a stopped scroll — a frame
            // apart is far shorter than a smooth-scroll gap; 300 frames (~5s) is
            // the ceiling past which the scroll counts as stuck, and every
            // caller asserts that scrollY really moved, so a scroll that never
            // happened fails loudly rather than settling quietly.
            if (stable >= 5 || ++frames > 300) return resolve(window.scrollY);
            window.requestAnimationFrame(tick);
          })();
        }),
    };
    return true;
  });

  // 1 — deep inside nesting: 1.2.1 A21's title is put 12px above the reference
  // line. Its three ancestors' titles are further above it still, and 2 B1 is
  // far below, so the only honest mark is the deepest passed title.
  const deep = await evaluate(client, async () => {
    const geometry = await window.__tm.scrollToTitle('A21', window.__REFERENCE_LINE_PX, 12);
    return { geometry, marked: window.__tm.marked() };
  });
  assert.ok(
    Math.abs(deep.geometry.titleTop - (REFERENCE_LINE_PX - 12)) < 2,
    `the target title really sits ${deep.geometry.titleTop}px down the viewport`,
  );
  assert.deepEqual(deep.marked, ['true 1.2.1 A21'], 'exactly one entry, the deepest passed title — no ancestor');

  // 2 — a real scroll further down: the mark follows the content, and the
  // nested tail is left behind.
  const further = await evaluate(client, async () => {
    const geometry = await window.__tm.scrollToTitle('B7', window.__REFERENCE_LINE_PX, 12);
    return { geometry, marked: window.__tm.marked() };
  });
  assert.ok(
    Math.abs(further.geometry.titleTop - (REFERENCE_LINE_PX - 12)) < 2,
    'the new target title is at the line',
  );
  assert.deepEqual(further.marked, ['true 8 B7'], 'one entry at a time, and this time a top-level one');

  // 3 — back at the top: the document title and empty space are showing, so
  // nothing is current.
  const top = await evaluate(client, async () => {
    window.scrollTo(0, 0);
    await window.__tm.wait(150);
    const firstTitle = document.querySelector('#evidence .ev-section > .ev-title').getBoundingClientRect();
    return { scrollY: window.scrollY, firstTitleTop: firstTitle.top, marked: window.__tm.marked() };
  });
  assert.equal(top.scrollY, 0, 'the document really is at the top');
  assert.ok(top.firstTitleTop > REFERENCE_LINE_PX, `the first section title is ${top.firstTitleTop}px down — below the line`);
  assert.deepEqual(top.marked, [], 'nothing is marked at the top of the document');

  // A real pointer click on a real entry: CDP mouse input, the app's own
  // toc-goto handler, the browser's own smooth scroll, then the settle.
  const clickEntry = async (label) => {
    const box = await evaluateExpr(client, `window.__tm.entryBox(${JSON.stringify(label)})`);
    assert.ok(box.inSlice, `the "${label}" entry is inside the panel's visible slice, so the pointer lands on the entry itself`);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    const scrollY = await evaluate(client, () => window.__tm.settle());
    return { scrollY, landing: await evaluateExpr(client, `window.__tm.landing(${JSON.stringify(label)})`) };
  };

  // The jump lands the clicked section's title within a fraction of a pixel of
  // the line the mark measures against — and the mark is the clicked entry. The
  // landing error is positive on both clicks (short of the line — the message
  // below prints it), which is what `CURRENT_SECTION_EPSILON_PX` absorbs: with
  // it at 0 the mark assert fails on both. The first assert pins the error to
  // less than a pixel, which is how far the epsilon reaches.
  const clickedIsMarked = (landing, label) => {
    const error = Math.round((landing.titleTop - landing.line) * 100) / 100;
    assert.ok(
      Math.abs(error) < 1,
      `the jump lands "${label}"'s title within a pixel of its own landing offset (${landing.titleTop} against ${landing.line})`,
    );
    assert.deepEqual(
      landing.marked,
      [`true ${label}`],
      `the entry that was clicked is the entry that is marked (landing error ${error}px${error > 0 ? ' — short of the line, so without the epsilon the section above would keep the mark' : ' — the title landed just past the line'})`,
    );
    assert.ok(
      landing.titleTop > landing.toolbarBottom,
      `the landed heading sits below the sticky toolbar (${landing.titleTop} > ${landing.toolbarBottom}) — the offset is sized to clear it`,
    );
  };

  // C1 — the entry that gets clicked ends up marked. A jump DOWN to a top-level
  // section, then a jump UP into nesting: both land the same sliver short of the
  // line (+0.22px, +0.33px), and nesting is where losing that sliver shows —
  // the mark would sit on the parent, not on the entry that was clicked.
  const jumpDown = await clickEntry('8 B7');
  assert.ok(jumpDown.scrollY > 1500, `the click really moved the document (${jumpDown.scrollY}px down from the top)`);
  clickedIsMarked(jumpDown.landing, '8 B7');

  const jumpUp = await clickEntry('1.2.1 A21');
  assert.ok(
    jumpUp.scrollY < jumpDown.scrollY - 1500,
    `the second click scrolled back up the document (${jumpDown.scrollY} → ${jumpUp.scrollY})`,
  );
  clickedIsMarked(jumpUp.landing, '1.2.1 A21');

  // C2 — and the click is not pinned. A wheel over the DOCUMENT (the pointer is
  // clear of the panel) a few lines back leaves the clicked entry unmarked: the
  // mark follows the content, exactly as it does for a scroll that was never a
  // click.
  const beforeNudge = jumpUp.scrollY;
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 250 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 250, deltaX: 0, deltaY: -120 });
  await wait(400);
  const nudgedUp = await evaluate(client, async () => ({
    ...window.__tm.landing('1.2.1 A21'),
    titles: window.__tm.titleTops(['A21', 'A2', 'A1']),
  }));
  assert.ok(
    nudgedUp.scrollY < beforeNudge - 40,
    `the wheel scrolled the document back up a few lines (${beforeNudge} → ${nudgedUp.scrollY})`,
  );
  assert.ok(
    nudgedUp.titles.A21 > nudgedUp.line &&
      nudgedUp.titles.A2 > nudgedUp.line &&
      nudgedUp.titles.A1 <= nudgedUp.line,
    `A21's heading (${nudgedUp.titles.A21}) and its parent's (${nudgedUp.titles.A2}) are both back below the line, while 1.1 A1's (${nudgedUp.titles.A1}) is at or above it`,
  );
  assert.deepEqual(
    nudgedUp.marked,
    ['true 1.1 A1'],
    'the mark left the clicked entry for the last heading still at or above the line — a click pins nothing',
  );
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 250, deltaX: 0, deltaY: 500 });
  await wait(400);
  const nudgedDown = await evaluate(client, async () => ({
    ...window.__tm.landing('1.2.1 A21'),
    titles: window.__tm.titleTops(['A21', 'B1', 'B2']),
  }));
  assert.ok(
    nudgedDown.scrollY > beforeNudge + 300,
    `the wheel scrolled the document past where the click landed (${beforeNudge} → ${nudgedDown.scrollY})`,
  );
  assert.ok(
    nudgedDown.titles.B1 <= nudgedDown.line && nudgedDown.titles.B2 > nudgedDown.line,
    `2 B1's heading (${nudgedDown.titles.B1}) is the one now at or above the line, 3 B2's (${nudgedDown.titles.B2}) is not`,
  );
  assert.deepEqual(
    nudgedDown.marked,
    ['true 2 B1'],
    'and the mark moved with the content in that direction too — the click pinned nothing',
  );

  // C3 — one value, both consumers. Restate the landing offset in the
  // stylesheet: the click lands on the new number AND the mark's threshold
  // moves to it. Then the same geometry with the offset removed marks the
  // section above, which is what a second, independent number in the script
  // would report in both cases.
  await client.send('Runtime.evaluate', {
    expression: `
      window.__restated = document.createElement('style');
      window.__restated.textContent = '#evidence .ev-section { scroll-margin-top: 120px; }';
      document.head.appendChild(window.__restated);
    `,
  });
  const restated = await clickEntry('8 B7');
  clickedIsMarked(restated.landing, '8 B7');
  assert.equal(restated.landing.line, 120, 'the section computes the restated offset — and the mark asserts follow that value, not the shipped one');
  const restatedHold = await evaluate(client, async () => {
    // Away and back: after the click the page already sits where B7's heading
    // meets the 120 line, and a scroll that never happens never fires the
    // update — the mark below has to be the one THIS position paints.
    window.scrollTo(0, 0);
    await window.__tm.wait(120);
    const geometry = await window.__tm.scrollToTitle('B7', 120, 30);
    return { geometry, marked: window.__tm.marked() };
  });
  assert.ok(
    Math.abs(restatedHold.geometry.titleTop - 90) < 2,
    `with the offset at 120 the heading is parked 30px above the line (${restatedHold.geometry.titleTop})`,
  );
  assert.ok(
    restatedHold.geometry.titleTop > REFERENCE_LINE_PX + 1,
    `the heading is ${restatedHold.geometry.titleTop - REFERENCE_LINE_PX}px below where the shipped line would sit — this is the position the two thresholds disagree on`,
  );
  assert.deepEqual(restatedHold.marked, ['true 8 B7'], 'and a heading 90px down the viewport is passed — the threshold moved with the offset');
  await client.send('Runtime.evaluate', { expression: 'window.__restated.remove();' });
  const shippedHold = await evaluate(client, async () => {
    // Away and back: the target offset is the one the page already sits at, and
    // a scroll that never happens never fires the update.
    window.scrollTo(0, 0);
    await window.__tm.wait(120);
    const geometry = await window.__tm.scrollToTitle('B7', 120, 30);
    return { geometry, marked: window.__tm.marked() };
  });
  assert.ok(
    Math.abs(shippedHold.geometry.titleTop - 90) < 2,
    `the same content position, with the offset back at its shipped value (${shippedHold.geometry.titleTop})`,
  );
  assert.deepEqual(
    shippedHold.marked,
    ['true 7 B6'],
    'the same geometry against the shipped line leaves the section above current — the mark reads the CSS value, never a copy',
  );

  // E — the tail of the document (ticket 04): a short, UNTITLED final section,
  // pinned in a real layout at 360px tall, where the tail's heading really does
  // scroll out of the window at the bottom of the page.
  //
  // The window height is what makes the geometry honest instead of staged: for
  // the tail's heading to be at or above the reference line at the document
  // bottom, the distance from that heading down to the end of the page — the
  // section's own ~245px plus the body's 80px bottom padding — has to exceed the
  // viewport. Measured at 1280px wide: at a 500px-tall window the heading stops
  // 138.78px down the viewport at max scroll and is never passed at all (so the
  // section above keeps the mark, which is what the rule says); at 360px it
  // reaches -1.22px, above the top edge. The block asserts the geometry it
  // relies on rather than assuming it.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 360,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await wait(250);

  // E1 — into the tail, its heading 12px above the line: the same position
  // blocks 1 and 2 use for a section that is not the last one. And it is the
  // entry the tree labels Untitled, which is markable like any other.
  const intoTail = await evaluate(client, async () => {
    const geometry = await window.__tm.scrollSectionTo(window.__tm.tailSection(), window.__REFERENCE_LINE_PX, 12);
    return { geometry, ...window.__tm.tailView() };
  });
  assert.ok(
    Math.abs(intoTail.geometry.titleTop - (REFERENCE_LINE_PX - 12)) < 2,
    `the tail's own title sits ${intoTail.geometry.titleTop}px down the viewport`,
  );
  assert.ok(intoTail.untitled, 'the last entry is the muted Untitled one');
  assert.deepEqual(
    intoTail.marked,
    ['true 22 Untitled'],
    'an unnamed final section is markable the moment its own heading is passed',
  );
  assert.equal(intoTail.markedIndex, intoTail.entries - 1, 'and it is that entry — the last in the tree, by the same index that joins an entry to a section');

  // E2 — the bottom of the page, with one real scroll. The heading is now off
  // the top edge of the window and there is nothing further to scroll to.
  const bottom = await evaluate(client, async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await window.__tm.wait(200);
    return window.__tm.tailView();
  });
  assert.ok(
    bottom.scrollY >= bottom.maxScroll,
    `the page really is at its bottom (scrollY ${bottom.scrollY}, max ${bottom.maxScroll}, window ${bottom.innerHeight}px)`,
  );
  assert.ok(bottom.height < 300, `the final section is short, not a multi-screen tail (${bottom.height}px tall)`);
  assert.ok(
    bottom.titleTop < 0,
    `the final section's heading has scrolled ${-bottom.titleTop}px above the top edge of the window — the tail is the blind spot this pins`,
  );
  assert.ok(
    bottom.prevTitleTop < bottom.titleTop,
    `the section above sits even higher (${bottom.prevTitleTop} < ${bottom.titleTop}), so the tail wins on the greatest passed position, not on a tie`,
  );
  assert.equal(bottom.marked.length, 1, 'still exactly one marked entry at the bottom of the document');
  assert.deepEqual(
    bottom.marked,
    ['true 22 Untitled'],
    'the final entry keeps the mark after its heading left the window — the tail of the document is not a blind spot',
  );
  assert.equal(bottom.markedIndex, bottom.entries - 1, 'marked by the same index that joins an entry to its section');

  // E3 — and the mark is not stuck to the end of the document: back up a few
  // lines and it leaves the tail with the content, exactly as it does elsewhere.
  const leftTail = await evaluate(client, async () => {
    window.scrollTo(0, window.scrollY - 120);
    await window.__tm.wait(200);
    return window.__tm.tailView();
  });
  assert.ok(
    leftTail.titleTop > REFERENCE_LINE_PX + 1,
    `the tail's heading is back below the line (${leftTail.titleTop}) after scrolling up 120px`,
  );
  assert.deepEqual(leftTail.marked, ['true 21 B20'], 'and the mark left the tail entry — nothing pins the last section to the end of the tree');

  // E4 — the other document extreme: a final section so short that even at the
  // bottom of the page its heading is still below the reference line. The
  // general rule leaves the mark on the section above, and that is what
  // happens — so nothing clamps the mark to the last entry for being last. The
  // body is edited directly: the mark reads positions at scroll time, and this
  // is a layout change, not an edit to the document.
  const tooShortTail = await evaluate(client, async () => {
    const body = window.__tm.tailSection().querySelector('.ev-body');
    const saved = body.innerHTML;
    body.textContent = 'one line';
    window.scrollTo(0, document.documentElement.scrollHeight);
    await window.__tm.wait(200);
    const view = window.__tm.tailView();
    body.innerHTML = saved;
    window.scrollTo(0, 0);
    await window.__tm.wait(200);
    return view;
  });
  assert.ok(
    tooShortTail.titleTop > REFERENCE_LINE_PX + 1,
    `a one-line final section leaves its heading below the line even at the bottom (${tooShortTail.titleTop}px)`,
  );
  assert.deepEqual(
    tooShortTail.marked,
    ['true 21 B20'],
    'so the section above is current: the last section is not current merely for being last',
  );

  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 500,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await wait(250);

  // 4 — the collapsed rail: the tree is display:none, so the mark is never
  // painted and the collapsed panel shows nothing new.
  const rail = await evaluate(client, async () => {
    await window.__tm.scrollToTitle('B7', window.__REFERENCE_LINE_PX, 12);
    document.getElementById('toc-toggle').click();
    await window.__tm.wait(80);
    const marked = document.querySelector('#toc-tree [aria-current="true"]');
    await window.__tm.scrollToTitle('B12', window.__REFERENCE_LINE_PX, 12); // a scroll with the rail up: no work
    return {
      collapsed: document.body.classList.contains('toc-collapsed'),
      treeBoxes: document.getElementById('toc-tree').getClientRects().length,
      markedEntryBoxes: marked ? marked.getClientRects().length : -1,
      marksWhileRailIsUp: window.__tm.marked(),
      railEntries: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')].filter(
        (e) => e.getClientRects().length > 0,
      ).length,
    };
  });
  assert.equal(rail.collapsed, true, 'the rail is up');
  assert.equal(rail.treeBoxes, 0, 'the tree is not painted in the rail');
  assert.equal(rail.railEntries, 0, 'no entry is painted there at all — so no mark can appear');
  assert.ok(rail.markedEntryBoxes === 0, 'the marked entry itself has no box');
  assert.ok(rail.marksWhileRailIsUp.length <= 1, 'scrolling with the rail up never marks a second entry');
  assert.deepEqual(
    rail.marksWhileRailIsUp,
    ['true 8 B7'],
    'the rail carries at most the mark the expanded panel already had — and paints none of it',
  );

  // 5 — a narrow viewport: #toc-panel is not rendered. A fresh load of the
  // same document, scrolled deep, marks nothing at all.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 600,
    height: 500,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  const narrow = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    const section = (t) =>
      `<section class="ev-section"><h2 class="ev-title">${num}<span class="ev-text ev-title-text">${t}</span>` +
      '</h2><div class="ev-body">' +
      Array.from({ length: 6 }, (_, i) => `<p>${t} line ${i + 1}</p>`).join('') +
      '</div></section>';
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Narrow doc</span></h1>';
    for (let i = 1; i <= 20; i++) inner += section('N' + i);
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 80));
    window.scrollTo(0, 2000);
    await new Promise((r) => setTimeout(r, 200));
    const panel = document.getElementById('toc-panel');
    return {
      display: getComputedStyle(panel).display,
      panelBoxes: panel.getClientRects().length,
      treeBoxes: document.getElementById('toc-tree').getClientRects().length,
      scrollY: window.scrollY,
      firstTitleTop: document.querySelector('#evidence .ev-section > .ev-title').getBoundingClientRect().top,
      marked: [...document.querySelectorAll('#toc-tree [aria-current]')].length,
    };
  });
  assert.equal(narrow.display, 'none', 'the panel is not rendered at a phone width');
  assert.equal(narrow.panelBoxes, 0, 'and has no boxes');
  assert.ok(narrow.scrollY > 1000 && narrow.firstTitleTop < REFERENCE_LINE_PX, `the document really is deep (scrollY ${narrow.scrollY})`);
  assert.equal(narrow.marked, 0, 'no work happens where the panel is not rendered');

  // 6 — print media: the print rules hide the whole panel, so a scrolled
  // document marks nothing where nothing renders (same rule as the rail and
  // the narrow viewport, reached by a different route).
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send('Emulation.setEmulatedMedia', { media: 'print' });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  const printView = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    const section = (t) =>
      `<section class="ev-section"><h2 class="ev-title">${num}<span class="ev-text ev-title-text">${t}</span>` +
      '</h2><div class="ev-body">' +
      Array.from({ length: 6 }, (_, i) => `<p>${t} line ${i + 1}</p>`).join('') +
      '</div></section>';
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Print doc</span></h1>';
    for (let i = 1; i <= 20; i++) inner += section('P' + i);
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 80));
    window.scrollTo(0, 3000);
    await new Promise((r) => setTimeout(r, 200));
const panel = document.getElementById('toc-panel');
    return {
      display: getComputedStyle(panel).display,
      panelBoxes: panel.getClientRects().length,
      scrollY: window.scrollY,
      firstTitleTop: document.querySelector('#evidence .ev-section > .ev-title').getBoundingClientRect().top,
      marked: [...document.querySelectorAll('#toc-tree [aria-current]')].length,
    };
  });
  assert.equal(printView.display, 'none', 'the panel is not rendered for print');
  assert.equal(printView.panelBoxes, 0, 'and has no boxes');
  assert.ok(printView.scrollY > 1000 && printView.firstTitleTop < REFERENCE_LINE_PX, `the printed document really is deep (scrollY ${printView.scrollY})`);
  assert.equal(printView.marked, 0, 'no work happens in the print view either');
  await client.send('Emulation.setEmulatedMedia', { media: '' });

  // ---------------------------------------------------------------------
  // S — the mark's band: the weight and the inset edge alone read too faint
  // ---------------------------------------------------------------------
  //
  // The jsdom suite reads the rule TEXT, and rule text cannot tell a background
  // shorthand the browser accepts from one it silently drops: the declaration
  // survives the text either way and simply never paints. Computed style is
  // where the band is real. What is read, in one place (`window.__S.paint`):
  // the marked row's own background colour, its background layers, and its inset
  // edge — plus an unmarked row to hold the band apart from an ordinary entry.
  // Then a real pointer hover over the marked row: the hover wash must layer
  // OVER the band, never erase it (the plain hover rule and the mark rule have
  // equal specificity, so only a hover rule of the mark's own can keep both
  // states), and the band must survive the real theme toggle, which is where the
  // dark panel's own value is the whole point. Computed style gives declarations,
  // not paint: the band sits on the panel's surface and the inset edge sits on the
  // band, so both are composited down to the two colours the reader sees, and the
  // step between them is what says whether the edge is an edge at all. The same row
  // geometry is then measured a second way: where the first glyph of each label
  // actually sits, because the mark paints its edge in the row's first 2px and a
  // label starting at 0 has that edge drawn across the section number.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 500,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);

  const band = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    const title = (t) => `<h2 class="ev-title">${num}<span class="ev-text ev-title-text">${t}</span></h2>`;
    const body = (t, n, kid = '') =>
      '<div class="ev-body">' +
      Array.from({ length: n }, (_, i) => `<p>${t} line ${i + 1}</p>`).join('') +
      kid +
      '</div>';
    // Flat depths, except one branch that runs down to depth 3: the inset has to sit
    // UNDER the depth indent rather than replace it, and one nested row would only
    // prove that once.
    const section = (t, kid = '') => `<section class="ev-section">${title(t)}${body(t, 8, kid)}</section>`;
    const leaf = (t) => `<section class="ev-section">${title(t)}${body(t, 1)}</section>`;
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-title-text">Band doc</span></h1>';
    for (let i = 1; i <= 8; i++) {
      inner += i === 3 ? section('D3', section('D31', leaf('D311'))) : section('D' + i);
    }
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 120));
    window.scrollTo(0, 1200);
    await new Promise((r) => setTimeout(r, 200));
    window.__S = {
      paint: () => {
        // Paint compositing, done by hand: the row's band sits on the panel's own
        // surface and its inset edge sits on top of the band, so whether that edge
        // reads at all is a question about the two RESULTING colours, which no
        // computed style answers. Alpha is dropped by walking the layers down.
        const paint = (text) => {
          const m = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(text);
          return m ? { level: Number(m[1]), alpha: m[4] === undefined ? 1 : Number(m[4]) } : null;
        };
        const over = (top, bottom) =>
          top === null || bottom === null
            ? null
            : { level: top.alpha * top.level + (1 - top.alpha) * bottom.level, alpha: 1 };
        const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
        // Where a label actually starts, measured from its row's own left edge.
        // The mark paints its inset edge in the row's first 2px, so a glyph inside
        // that strip is a number with an edge drawn across it.
        const labelStart = (row) => {
          const text = row.firstChild;
          if (!text || text.nodeType !== Node.TEXT_NODE || text.length === 0) return null;
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, 1);
          const px = range.getBoundingClientRect().left - row.getBoundingClientRect().left;
          const em = px / parseFloat(getComputedStyle(row).fontSize);
          return {
            label: row.textContent.trim().split(/\s+/)[0],
            px: Math.round(px * 100) / 100,
            em: Math.round(em * 100) / 100,
          };
        };
        const panel = paint(getComputedStyle(document.getElementById('toc-panel')).backgroundColor);
        const read = (row) => {
          if (!row) return null;
          const cs = getComputedStyle(row);
          const box = row.getBoundingClientRect();
          const band = over(paint(cs.backgroundColor), panel);
          const edge = paint((/^(rgba?\([^)]*\))/.exec(cs.boxShadow === 'none' ? '' : cs.boxShadow) || [])[1]);
          const edgePaint = over(edge, band);
          return {
            label: row.textContent.trim(),
            theme: document.documentElement.getAttribute('data-theme'),
            color: cs.backgroundColor,
            layers: cs.backgroundImage,
            edge: cs.boxShadow,
            // the two colours the reader actually sees, 0-255, and how far apart they are
            bandLevel: band === null ? null : Math.round(band.level),
            edgeLevel: edgePaint === null ? null : Math.round(edgePaint.level),
            step:
              band === null || edgePaint === null
                ? null
                : Math.abs(Math.round(edgePaint.level) - Math.round(band.level)),
            x: Math.round(box.left + box.width / 2),
            y: Math.round(box.top + box.height / 2),
          };
        };
        return {
          marked: read(entries.find((e) => e.getAttribute('aria-current') === 'true')),
          plain: read(entries.find((e) => !e.hasAttribute('aria-current'))),
          starts: entries.map(labelStart),
          marks: entries.filter((e) => e.hasAttribute('aria-current')).length,
        };
      },
    };
    return window.__S.paint();
  });
  assert.equal(band.marks, 1, 'one marked row to read');
  assert.ok(band.marked && band.plain, 'and a bare entry beside it');
  assert.equal(band.marked.theme, 'light', 'the light appearance, which is what a fresh page resolves to here');
  assert.equal(band.marked.color, 'rgba(128, 128, 128, 0.3)', 'the marked row really paints the neutral gray band');
  assert.equal(band.marked.layers, 'none', 'unpainted by anything else — the band is the row\u2019s own background');
  assert.ok(band.marked.edge !== 'none', 'and it carries an inset edge');
  // The edge on top of the band, in the colours that reach the eye: the mark used
  // to paint it with the shared divider, which in the light appearance is exactly
  // the band's colour — a declaration that survives and paints nothing distinct.
  assert.ok(band.marked.step >= 12, `the light edge reads apart from the light band: ${band.marked.bandLevel} against ${band.marked.edgeLevel}`);
  assert.equal(band.plain.color, 'rgba(0, 0, 0, 0)', 'an entry that is not current stays bare');

  // And the label has to clear the strip that edge is painted in, or the mark draws
  // a bar across the section number it is meant to stand beside.
  const edgeStripPx = 2; // keep in step with the mark's `inset 2px 0 0` in the stylesheet
  const minGapPx = 4;
  const labelStarts = band.starts;
  assert.ok(
    labelStarts.every((s) => s !== null),
    `every entry's first glyph was measurable: ${JSON.stringify(labelStarts)}`,
  );
  assert.ok(
    labelStarts.every((s) => s.px >= edgeStripPx + minGapPx),
    `every label starts clear of the ${edgeStripPx}px strip the mark's edge paints in: ` +
      labelStarts.map((s) => `${s.label} at ${s.px}px`).join(', '),
  );
  const topLabels = labelStarts.filter((s) => !s.label.includes('.'));
  assert.ok(
    topLabels.length > 0 && topLabels.every((s) => s.em > 0.25 && s.em < 1),
    `a little space, not a column: top-level labels start ${topLabels.map((s) => `${s.em}em`).join(', ')} in from the row edge`,
  );
  // The step at each of the two joins, so a ladder that is right once and wrong
  // below the first nesting level cannot pass.
  const startAt = (depth) => {
    const at = labelStarts.filter((s) => s.label.split('.').length === depth).map((s) => s.em);
    assert.ok(
      at.length > 0,
      `the fixture has an entry at depth ${depth}: ${labelStarts.map((s) => s.label).join(', ')}`,
    );
    return Math.min(...at);
  };
  const stepIntoDepth2 = startAt(2) - startAt(1);
  const stepIntoDepth3 = startAt(3) - startAt(2);
  for (const [join, step] of [['1 → 2', stepIntoDepth2], ['2 → 3', stepIntoDepth3]]) {
    assert.ok(
      step > 0.9 && step < 1.1,
      `depth still adds one em ON TOP of the inset at depth ${join}, instead of replacing it: ${step}em`,
    );
  }
  console.log(
    `  S geometry: labels start ${labelStarts.map((s) => `${s.label} ${s.px}px`).join(', ')} in from the row ` +
      `edge (the mark's edge owns its first ${edgeStripPx}px), and depth adds ` +
      `${stepIntoDepth2}em then ${stepIntoDepth3}em on top`,
  );

  // A real pointer over the marked row.
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: band.marked.x, y: band.marked.y });
  await wait(150);
  const hoveredBand = await evaluate(client, () => window.__S.paint());
  assert.ok(hoveredBand.marked.layers.startsWith('linear-gradient'), 'the hover wash paints as a layer over the marked row');
  assert.equal(hoveredBand.marked.color, band.marked.color, 'the band survives under the wash — a hovered row is still the current one');
  assert.equal(hoveredBand.marked.edge, band.marked.edge, 'and its inset edge is untouched');
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 250 });
  await wait(150);
  const unhovered = await evaluate(client, () => window.__S.paint());
  assert.equal(unhovered.marked.layers, 'none', 'the wash leaves with the pointer; the band does not');

  // The dark appearance, reached by the real toggle. The choice is remembered in the page's own
  // storage, so this block switches back on the way out: a later block that reads the TOC without
  // stating an appearance reads the light one, exactly as a fresh page would.
  const darkBand = await evaluate(client, async () => {
    document.getElementById('theme-toggle').click();
    await new Promise((r) => setTimeout(r, 150));
    return window.__S.paint();
  });
  assert.equal(darkBand.marked.theme, 'dark', 'the toggle, not an attribute poked by hand');
  assert.notEqual(
    darkBand.marked.color,
    band.marked.color,
    'the dark panel carries its own band value — the light value over the dark surface was the faint case again',
  );
  assert.equal(darkBand.marked.color, 'rgba(128, 128, 128, 0.42)', 'a stronger neutral gray wash on the dark surface');
  assert.ok(darkBand.marked.step >= 12, `and the dark edge reads apart from the dark band the other way: ${darkBand.marked.bandLevel} against ${darkBand.marked.edgeLevel}`);
  assert.equal(darkBand.plain.color, 'rgba(0, 0, 0, 0)', 'and an unmarked entry stays bare there too');
  // The label clearance is appearance-independent by construction, but it is read in
  // the dark panel too: a theme rule can move padding, and the complaint was about
  // what a reader sees.
  assert.ok(
    darkBand.starts.every((s) => s !== null && s.px >= edgeStripPx + minGapPx),
    `the labels clear the edge strip in the dark appearance too: ${darkBand.starts.map((s) => `${s.label} ${s.px}px`).join(', ')}`,
  );

  const lightAgain = await evaluate(client, async () => {
    document.getElementById('theme-toggle').click();
    await new Promise((r) => setTimeout(r, 150));
    return window.__S.paint();
  });
  assert.equal(lightAgain.marked.theme, 'light', 'the page is handed back as it was found');
  assert.equal(lightAgain.marked.color, band.marked.color, 'and the band is the light value again');

  console.log(`S (the mark\u2019s band): "${band.marked.label}" paints ${band.marked.color} on ${band.marked.theme} with an unmarked entry at ${band.plain.color}, its edge landing ${band.marked.edgeLevel} against the band\u2019s own ${band.marked.bandLevel}; ` +
    `under a real pointer the wash layers as ${hoveredBand.marked.layers.slice(0, 46)}\u2026 over the same ${hoveredBand.marked.color} and the same ${hoveredBand.marked.edge}, and the layers clear to ${unhovered.marked.layers} when the pointer leaves; ` +
    `the real toggle moves the page to ${darkBand.marked.theme}, the band to ${darkBand.marked.color} and its edge to ${darkBand.marked.bandLevel} against ${darkBand.marked.edgeLevel}, and toggling again brings back ${lightAgain.marked.color}`);

  // ---------------------------------------------------------------------
  // L — the marked entry is kept inside the panel (ticket 05)
  // ---------------------------------------------------------------------
  //
  // A fresh page with a tree long enough to overflow its own scrollport: the
  // only place any of this can be seen at all. jsdom reports
  // `scrollHeight - clientHeight === 0` for the panel, so the app's reveal
  // bails out before it moves anything and a jsdom "the panel scrolled" test
  // would pass whether the movement exists or not.
  //
  // What is read, in one place (`window.__L.state`): the panel's own scrollport
  // (scrollTop and its maximum) and real boxes — the marked row's top and
  // bottom, the pinned header's bottom edge, the panel's bottom edge. The mark
  // itself comes from the same [aria-current] reader every other block uses.
  //
  // What this harness cannot pin, recorded rather than worked around: the
  // panel's native scrollbar cannot be driven over CDP (a headless compositor
  // has no scrollbar to hit), so the reader's own panel scroll is dispatched as
  // a real wheel inside the panel's box — a stand-in for the gesture, not the
  // gesture. And there is no clamping branch of the app's to pin: the browser
  // clamps `scrollTop` on its own, and deleting the app's no-overflow bail
  // changes nothing observable in a real layout, so nothing in this file
  // pretends to cover it.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 500,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await client.send('Runtime.evaluate', {
    expression: `window.__REFERENCE_LINE_PX = ${REFERENCE_LINE_PX};`,
  });

  const L_FIXTURE = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Long doc</span></h1>';
    for (let i = 1; i <= 60; i++) {
      inner += `<section class="ev-section"><h2 class="ev-title">${num}` +
        // contenteditable is what the app's own chrome pass stamps on every
        // title (refreshChrome, test-evidence.html:4122-4125). This fixture injects raw
        // markup, so it stamps the same attribute by hand; block M types a real
        // keystroke into one of these titles, and a span without the attribute
        // cannot take a caret.
        `<span class="ev-text ev-title-text" contenteditable="true">S${i}</span></h2><div class="ev-body">` +
        Array.from({ length: 3 }, (_, k) => `<p>S${i} line ${k + 1}</p>`).join('') +
        '</div></section>';
    }
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 80));
    window.__L = {
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      // Marked entry, and everything the reveal is judged on, from real boxes.
      state: () => {
        const panel = document.getElementById('toc-panel');
        const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
        const marked = entries.filter((e) => e.getAttribute('aria-current') === 'true');
        const row = marked[0] || null;
        const round = (n) => Math.round(n * 100) / 100;
        const pb = panel.getBoundingClientRect();
        const hb = panel.querySelector('.toc-header').getBoundingClientRect();
        const rb = row ? row.getBoundingClientRect() : null;
        return {
          scrollTop: round(panel.scrollTop),
          max: round(panel.scrollHeight - panel.clientHeight),
          scrollBehavior: getComputedStyle(panel).scrollBehavior,
          marks: marked.map((e) => e.textContent.trim()),
          markedIndex: marked.length ? entries.indexOf(marked[0]) : -1,
          entries: entries.length,
          panelTop: round(pb.top),
          panelBottom: round(pb.bottom),
          headerBottom: round(hb.bottom),
          rowTop: rb ? round(rb.top) : null,
          rowBottom: rb ? round(rb.bottom) : null,
          rowHeight: rb ? round(rb.height) : null,
          scrollY: window.scrollY,
          active: document.activeElement ? document.activeElement.tagName : null,
        };
      },
      // Park section `index` (positional, the same join the mark and the click
      // use) with its title `above` px above the reference line. `wanted` is the
      // document offset that park asked for: a reveal that scrolled the page as
      // well as the panel would land somewhere else.
      scrollToSection: async (index, above) => {
        const section = [...document.querySelectorAll('#evidence .ev-section')][index];
        const docTop = section.querySelector(':scope > .ev-title').getBoundingClientRect().top + window.scrollY;
        const wanted = Math.round(docTop - window.__REFERENCE_LINE_PX + above);
        window.scrollTo(0, wanted);
        await window.__L.wait(150);
        return { wanted, ...window.__L.state() };
      },
    };
    const panel = document.getElementById('toc-panel');
    const first = document.querySelector('#toc-tree [data-action="toc-goto"]').getBoundingClientRect();
    const second = document.querySelectorAll('#toc-tree [data-action="toc-goto"]')[1].getBoundingClientRect();
    return {
      entries: document.querySelectorAll('#toc-tree [data-action="toc-goto"]').length,
      overflow: panel.scrollHeight - panel.clientHeight,
      pitch: Math.round((second.top - first.top) * 100) / 100,
      headerBottom: Math.round(panel.querySelector('.toc-header').getBoundingClientRect().bottom * 100) / 100,
      panelHeight: Math.round(panel.getBoundingClientRect().height * 100) / 100,
    };
  });
  assert.equal(L_FIXTURE.entries, 60, 'the tree lists all 60 sections');
  assert.ok(
    L_FIXTURE.overflow > 900,
    `the tree really overflows its scrollport (${L_FIXTURE.overflow}px of overflow in a ${L_FIXTURE.panelHeight}px slice)`,
  );
  assert.ok(L_FIXTURE.pitch > 20 && L_FIXTURE.pitch < 30, `one row pitch (${L_FIXTURE.pitch}px) is far smaller than the slice, so the list cannot all be visible`);

  // L1 — the marked entry is BELOW the visible slice: the panel moves to the
  // smallest offset that reveals the whole row, flush with its own bottom edge.
  //
  // Starting from the top of the document (nothing marked, so nothing revealed
  // and the panel at its own top) is what makes the premise measurable rather
  // than asserted: a row's place in the tree (`rowBottom + scrollTop`) does not
  // change when the panel scrolls, so where that row would have sat at the
  // pre-scroll offset comes from two independent reads, not from the reveal's
  // own arithmetic.
  const atTop = await evaluate(client, async () => {
    window.scrollTo(0, 0);
    await window.__L.wait(150);
    return window.__L.state();
  });
  assert.deepEqual(atTop.marks, [], 'at the top of the document nothing is marked, so the panel has no reason to move');
  assert.equal(atTop.scrollTop, 0, 'and it sits at its own top');
  const below = await evaluate(client, async () => window.__L.scrollToSection(32, 12));
  assert.deepEqual(below.marks, ['33 S33'], 'the marked entry is deep in a long tree');
  assert.ok(
    below.rowBottom + below.scrollTop - atTop.scrollTop > below.panelBottom,
    `without the reveal that row would sit ${Math.round((below.rowBottom + below.scrollTop - atTop.scrollTop - below.panelBottom) * 100) / 100}px past the bottom edge — below the slice, not in it`,
  );
  assert.ok(
    below.scrollTop > atTop.scrollTop && below.scrollTop < below.max - 300,
    `the panel moved (${atTop.scrollTop} → ${below.scrollTop}px) and stopped well short of its own limit — ${Math.round((below.max - below.scrollTop) * 100) / 100}px of overflow still to go, so this is not a clamp to the bottom`,
  );
  assert.ok(
    Math.abs(below.rowBottom - below.panelBottom) < 1,
    `the marked row ends flush with the panel's bottom edge (${below.rowBottom} against ${below.panelBottom}, ${(below.panelBottom - below.rowBottom).toFixed(2)}px off)`,
  );
  assert.ok(
    below.rowTop > below.headerBottom,
    `the whole row is clear of the pinned header (${below.rowTop} > ${below.headerBottom})`,
  );

  // L2 — one section up: the marked row is already fully inside the slice (and
  // clear of the pinned header), so the panel does nothing at all. This is the
  // assert that rules out centring: a reveal that re-centred an already-visible
  // row would move the panel by roughly half the slice and die here.
  const inside = await evaluate(client, async () => window.__L.scrollToSection(31, 12));
  assert.deepEqual(inside.marks, ['32 S32'], 'the mark moved to the row before it');
  assert.ok(
    inside.panelBottom - inside.rowBottom > inside.rowHeight / 2,
    `that row sits ${(inside.panelBottom - inside.rowBottom).toFixed(2)}px clear of the panel's bottom edge — more than half a row, so it is genuinely inside, not merely flush`,
  );
  assert.ok(inside.rowTop > inside.headerBottom, 'and it is clear of the pinned header too');
  assert.equal(
    inside.scrollTop, below.scrollTop,
    `the panel stayed exactly where it was (${below.scrollTop}px) — an already-visible row is left alone, never re-centred`,
  );

  // L3 — the mark jumps further up the tree than the slice can show, so the row
  // is above it: the panel pulls back by the least that reveals the whole row,
  // flush against the bottom edge of the pinned header, and the document is
  // left where the reader put it.
  const jumpRows = inside.markedIndex - 4;
  const sliceRows = (inside.panelBottom - inside.headerBottom) / L_FIXTURE.pitch;
  assert.ok(
    jumpRows > sliceRows,
    `the mark moves ${jumpRows} rows — more than the ${sliceRows.toFixed(2)} rows the slice can show — so the row cannot already be visible`,
  );
  const above = await evaluate(client, async () => window.__L.scrollToSection(4, 12));
  assert.deepEqual(above.marks, ['5 S5'], 'the mark jumped up the tree');
  assert.ok(
    Math.abs(above.rowTop - above.headerBottom) < 1,
    `the panel pulled back to put the row flush with the pinned header's bottom edge (${above.rowTop} against ${above.headerBottom}, ${(above.rowTop - above.headerBottom).toFixed(2)}px off)`,
  );
  assert.ok(
    above.scrollTop > 0 && above.scrollTop < inside.scrollTop,
    `the panel moved up the list (${inside.scrollTop} → ${above.scrollTop}px), not to its top`,
  );
  assert.ok(
    Math.abs(above.scrollY - above.wanted) < 1,
    `the document is exactly where that park put it — ${above.scrollY}px down, asked for ${above.wanted}px — so revealing a row never scrolls the page`,
  );
  assert.deepEqual(
    [above.panelTop, above.panelBottom, above.headerBottom],
    [inside.panelTop, inside.panelBottom, inside.headerBottom],
    `and the panel and its pinned header did not move at all (${above.panelTop} → ${above.panelBottom}, header at ${above.headerBottom}) — the row came into view on the panel's scroll offset alone`,
  );

  // L4 — one entry further up. The row that needs revealing is inside the
  // panel's border box but BEHIND the pinned header, which is what makes the
  // trigger "hidden", not "outside the box": a rule that only compared
  // row.top with the panel's own top edge would leave it here, its whole
  // row-height behind the header bar.
  const behind = await evaluate(client, async () => window.__L.scrollToSection(3, 12));
  assert.deepEqual(behind.marks, ['4 S4'], 'the mark walked one entry further up');
  assert.ok(
    Math.abs(behind.rowTop - behind.headerBottom) < 1,
    `so it is revealed flush with the header's bottom edge (${behind.rowTop} against ${behind.headerBottom}, ${(behind.rowTop - behind.headerBottom).toFixed(2)}px off)`,
  );
  assert.ok(
    behind.rowTop > behind.panelTop && behind.rowTop < behind.headerBottom + 1,
    `the row sits ${behind.rowTop}px below the panel's top edge — inside the border box, so only a header-aware trigger calls that hidden`,
  );

  // L5 — the movement is immediate. Deep in the document, three real PageDown
  // key events (the keyboard focus is on the page, not on a control in the
  // panel, so the keys scroll the DOCUMENT and the mark moves under them) each
  // find the row already revealed at the bottom edge, and a second read 250ms
  // later finds the same offset with the same row in the same place — there is
  // nothing easing in. The panel's computed `scroll-behavior` is the CSS half
  // of the same fact; the stylesheet guards in the jsdom suite pin it off the
  // rule text.
  const parked = await evaluate(client, async () => window.__L.scrollToSection(37, 12));
  assert.deepEqual(parked.marks, ['38 S38'], 'parked deep in the tree');
  assert.equal(parked.active, 'BODY', 'the page holds the keyboard focus — a focused control inside the panel would swallow the keys');
  assert.equal(parked.scrollBehavior, 'auto', 'the panel computes no smooth scrolling');

  const pageDowns = [];
  for (let i = 0; i < 3; i++) {
    await client.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34,
    });
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34,
    });
    await wait(120);
    pageDowns.push(await evaluate(client, () => window.__L.state()));
    assert.equal(pageDowns[i].marks.length, 1, `page-down ${i + 1}: still exactly one marked entry`);
    assert.ok(
      pageDowns[i].markedIndex > (i ? pageDowns[i - 1].markedIndex : parked.markedIndex),
      `page-down ${i + 1} moved the mark down the tree (entry ${pageDowns[i].markedIndex})`,
    );
    assert.ok(
      Math.abs(pageDowns[i].rowBottom - pageDowns[i].panelBottom) < 1,
      `page-down ${i + 1}: the row is flush with the panel's bottom edge the moment the key lands (${(pageDowns[i].panelBottom - pageDowns[i].rowBottom).toFixed(2)}px off) — it never trails outside the panel`,
    );
  }
  const held = pageDowns[2];
  assert.ok(
    held.scrollTop > parked.scrollTop && held.max - held.scrollTop > 300,
    `the panel kept up (${parked.scrollTop} → ${held.scrollTop}px) and is still ${Math.round((held.max - held.scrollTop) * 100) / 100}px short of its own limit — this is the reveal, not a clamp`,
  );
  const settled = await evaluate(client, async () => {
    await window.__L.wait(250);
    return window.__L.state();
  });
  assert.deepEqual(
    { scrollTop: settled.scrollTop, rowTop: settled.rowTop, rowBottom: settled.rowBottom, marks: settled.marks },
    { scrollTop: held.scrollTop, rowTop: held.rowTop, rowBottom: held.rowBottom, marks: held.marks },
    '250ms later the panel is at the same offset with the same row in the same place — nothing was still easing in',
  );

  // L6 — the reader scrolls the panel themselves, and the reveal comes back
  // from where they left it.
  //
  // The panel's native scrollbar cannot be driven over CDP here (there is no
  // scrollbar to hit in a headless compositor) and a wheel is not how a reader
  // scrolls the DOCUMENT, so the two wheels below are standing in for the two
  // gestures rather than reproducing them exactly; the probe record sits with
  // the block comment rather than being quietly worked around.
  // Park shallow first, so the deep park below is a reveal the panel has to
  // perform rather than a row it already happens to be showing.
  await evaluate(client, async () => window.__L.scrollToSection(5, 12));
  const beforeHand = await evaluate(client, async () => window.__L.scrollToSection(32, 12));
  assert.deepEqual(beforeHand.marks, ['33 S33'], 'back to a known deep position, row revealed at the bottom edge');
  assert.ok(
    Math.abs(beforeHand.rowBottom - beforeHand.panelBottom) < 1,
    `and flush there (${(beforeHand.panelBottom - beforeHand.rowBottom).toFixed(2)}px off)`,
  );
  const panelBox = await evaluate(client, () => {
    const r = document.getElementById('toc-panel').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panelBox.x, y: panelBox.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: panelBox.x, y: panelBox.y, deltaX: 0, deltaY: -150 });
  await wait(250);
  const hand = await evaluate(client, () => window.__L.state());
  assert.deepEqual(hand.marks, beforeHand.marks, 'the reader scrolled the TREE, not the document — nothing new is marked');
  assert.ok(
    Math.abs(hand.scrollTop - (beforeHand.scrollTop - 150)) <= 2,
    `the panel really moved under the hand (${beforeHand.scrollTop} → ${hand.scrollTop}px)`,
  );
  assert.ok(
    hand.rowBottom - hand.panelBottom > 100,
    `which left the marked row ${Math.round((hand.rowBottom - hand.panelBottom) * 100) / 100}px past the bottom edge — and no position update has run, so the panel is still the reader's`,
  );
  const leftAlone = await evaluate(client, async () => {
    await window.__L.wait(250);
    return window.__L.state();
  });
  assert.equal(leftAlone.scrollTop, hand.scrollTop, 'a moment later the panel is still where the hand left it');

  // Now a wheel over the DOCUMENT (pointer clear of the panel) moves the
  // content, the mark moves with it, and the reveal measures from the offset
  // the hand left — not from the offset the panel had been at. The end geometry
  // alone cannot show that: where the reveal STARTS is invisible in the position
  // it stops at, so the block watches the writes with a `scrollTop` setter
  // descriptor over the Element.prototype accessor, deleted again on the read
  // that collects them.
  await evaluate(client, () => {
    const panel = document.getElementById('toc-panel');
    const access = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop') ||
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop');
    window.__writes = [];
    Object.defineProperty(panel, 'scrollTop', {
      configurable: true,
      get() { return access.get.call(this); },
      set(value) {
        const round = (n) => Math.round(n * 100) / 100;
        window.__writes.push({
          from: round(access.get.call(this)),
          to: round(value),
          text: `${round(access.get.call(this))} → ${round(value)}`,
        });
        access.set.call(this, value);
      },
    });
    return true;
  });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 250 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 250, deltaX: 0, deltaY: 300 });
  await wait(300);
  const revealed = await evaluate(client, () => {
    const state = window.__L.state();
    const writes = window.__writes;
    delete document.getElementById('toc-panel').scrollTop; // back to the prototype accessor
    return { ...state, writes };
  });
  assert.ok(
    revealed.markedIndex > hand.markedIndex,
    `the document wheel moved the content and the mark with it (entry ${hand.markedIndex} → ${revealed.markedIndex})`,
  );
  assert.ok(
    Math.abs(revealed.rowBottom - revealed.panelBottom) < 1,
    `and the reveal pulled the panel to ${revealed.scrollTop}px, the row flush with the bottom edge (${(revealed.panelBottom - revealed.rowBottom).toFixed(2)}px off)`,
  );
  assert.ok(
    revealed.scrollTop > hand.scrollTop,
    `measuring from where the hand left the panel (${hand.scrollTop}px), not from the ${beforeHand.scrollTop}px it had been at`,
  );
  assert.equal(
    revealed.writes.length, 1,
    `exactly one scroll write brought the row back into view: ${revealed.writes.map((w) => w.text).join(', ')}`,
  );
  assert.equal(
    revealed.writes[0].from, hand.scrollTop,
    `and it started from the offset the hand left (${hand.scrollTop}px) — not from 0 and not from the ${beforeHand.scrollTop}px the panel had been at, which is what a reveal that restores its own position first would write`,
  );
  assert.ok(
    revealed.writes[0].to !== 0 && revealed.writes[0].to !== beforeHand.scrollTop,
    `the write went to ${revealed.writes[0].to} — neither the top of the list nor the pre-hand offset`,
  );

  // L7 — the near edge is measured on every reveal, not remembered from the
  // shipped stylesheet: grow the pinned header and the row lands flush with the
  // edge it now has, not the one it had.
  await client.send('Runtime.evaluate', {
    expression: `
      window.__grownHeader = document.createElement('style');
      window.__grownHeader.textContent = '.toc-header { padding: 26px 8px; }';
      document.head.appendChild(window.__grownHeader);
    `,
  });
  await evaluate(client, async () => window.__L.scrollToSection(32, 12));
  const grown = await evaluate(client, async () => window.__L.scrollToSection(3, 12));
  assert.ok(
    grown.headerBottom - L_FIXTURE.headerBottom > 10,
    `the pinned header is ${grown.headerBottom}px deep now, ${L_FIXTURE.headerBottom}px on the shipped sheet — so the two edges are far apart`,
  );
  assert.ok(
    Math.abs(grown.rowTop - grown.headerBottom) < 1,
    `the revealed row sits ${(grown.rowTop - grown.headerBottom).toFixed(2)}px off the header's NEW bottom edge (${grown.headerBottom})`,
  );
  assert.ok(
    Math.abs(grown.rowTop - L_FIXTURE.headerBottom) > 10,
    `and ${Math.round((grown.rowTop - L_FIXTURE.headerBottom) * 100) / 100}px from the shipped edge — a reveal that held its own number for the header would land there`,
  );
  await client.send('Runtime.evaluate', { expression: 'window.__grownHeader.remove();' });

  // L8 — keeping the entry in view is a state rule, not a one-shot per change
  // of the mark. A position update that leaves the mark exactly where it was
  // (here: a 10px document nudge inside the same section) still re-reveals the
  // row — and does it from where the reader left the panel, which is the offset
  // the reader's own scroll chose. The alternative reading of the ticket — only
  // a movement of the mark may move the panel — would leave a row hidden after
  // a resize or a re-render with the mark unchanged, so the wider rule is the
  // one pinned here; the reader's hand is honoured for as long as no update
  // runs (L6), and the reveal is measured from wherever it left the panel.
  const again = await evaluate(client, async () => window.__L.scrollToSection(32, 12));
  assert.deepEqual(again.marks, ['33 S33'], 'parked again again, row revealed at the bottom edge');
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panelBox.x, y: panelBox.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: panelBox.x, y: panelBox.y, deltaX: 0, deltaY: -150 });
  await wait(250);
  const handAgain = await evaluate(client, () => window.__L.state());
  assert.ok(
    handAgain.rowBottom - handAgain.panelBottom > 100,
    `the reader pulled the tree back under the hand (${again.scrollTop} → ${handAgain.scrollTop}px), leaving the row ${Math.round((handAgain.rowBottom - handAgain.panelBottom) * 100) / 100}px past the edge`,
  );
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 250 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 250, deltaX: 0, deltaY: 10 });
  await wait(300);
  const nudged = await evaluate(client, () => window.__L.state());
  assert.deepEqual(nudged.marks, handAgain.marks, 'a 10px document nudge stays inside the same section — the mark did not move');
  assert.ok(
    nudged.scrollTop > handAgain.scrollTop,
    `and the next update still brought the row back (${handAgain.scrollTop} → ${nudged.scrollTop}px) — from where the reader left it, not from where the panel had been`,
  );
  assert.ok(
    Math.abs(nudged.rowBottom - nudged.panelBottom) < 1,
    `and flush with the bottom edge again (${(nudged.panelBottom - nudged.rowBottom).toFixed(2)}px off)`,
  );

  console.log(`L (panel keeps the marked entry in view): 60 entries, ${L_FIXTURE.overflow}px of tree overflow in a ${L_FIXTURE.panelHeight}px slice, ${L_FIXTURE.pitch}px row pitch, header pinned ${L_FIXTURE.headerBottom}px over it; `
    + `below → panel at ${below.scrollTop}px with the row ${(below.panelBottom - below.rowBottom).toFixed(2)}px off the bottom edge and ${Math.round((below.max - below.scrollTop) * 100) / 100}px of overflow still to go; `
    + `already-inside → panel unmoved at ${inside.scrollTop}px; `
    + `above (a ${jumpRows}-row jump, ${sliceRows.toFixed(2)} rows fit) → ${above.scrollTop}px with the row ${(above.rowTop - above.headerBottom).toFixed(2)}px off the header edge and the page still ${above.scrollY}px down; `
    + `behind the pinned header → ${(behind.rowTop - behind.headerBottom).toFixed(2)}px off that edge with the row ${behind.rowTop}px inside the panel box; `
    + `three page-downs → ${parked.scrollTop} → ${held.scrollTop}px, flush ${(held.panelBottom - held.rowBottom).toFixed(2)}px off, ${Math.round((held.max - held.scrollTop) * 100) / 100}px short of the limit, unchanged after 250ms; `
    + `the reader's wheel ${beforeHand.scrollTop} → ${hand.scrollTop}px leaving the row ${Math.round((hand.rowBottom - hand.panelBottom) * 100) / 100}px past the edge, then ${revealed.writes.map((w) => w.text).join(', ')} to ${revealed.scrollTop}px; `
    + `a header grown to ${grown.headerBottom}px → the row ${(grown.rowTop - grown.headerBottom).toFixed(2)}px off the new edge, ${Math.round((grown.rowTop - L_FIXTURE.headerBottom) * 100) / 100}px from the shipped one; `
    + `and an update that leaves the mark on ${nudged.marks[0]} still reveals it: ${handAgain.scrollTop} → ${nudged.scrollTop}px`);

  // ------------------------------------------------------------------
  // M (ticket 06): the tree rebuild. Renumbering re-creates the whole panel —
  // the element that carried the mark and the element the reader had scrolled
  // go away and come back. On a real title keystroke in a 60-section document,
  // the mark and the panel's own scroll offset come back on the elements the
  // rebuild created, and the rebuild's own work is ordered: destroy → build →
  // mark, with no frame boundary crossed, the mark the last thing it does. A mark
  // applied before the new tree exists is a mark on an entry the same tick
  // throws away, and a position update left in the frame queue lands on a tree
  // this tick already replaced — so after the rebuild there is exactly one
  // aria-current write and nothing follows it. The frame numbers come from a rAF
  // counter that advances once per frame at the head of the frame's callback
  // list, while the rebuild lands as one task between two frames: so build and
  // mark share a number only if nothing frames apart sits between them. A title
  // keystroke reaches renderToc() directly, without renumber(); the structural
  // route (renumber → renderToc) is pinned in test/toc-current-section.test.js
  // by the delete, which asserts the same destroy → build → mark in one tick.
  // ------------------------------------------------------------------
  const parkedM = await evaluate(client, async () => window.__L.scrollToSection(32, 12));
  assert.deepEqual(parkedM.marks, ['33 S33'], 'M: parked on an entry near the bottom of a 60-row tree');
  assert.ok(
    parkedM.scrollTop > 200,
    `M: the reader is ${parkedM.scrollTop}px down the panel's own list — the offset has somewhere to come back to`,
  );

  const watchingM = await evaluate(client, () => {
    window.__M = {
      log: [],
      panel: document.getElementById('toc-panel'),
      entry: document.querySelector('#toc-tree [aria-current="true"]'),
    };
    let frames = 0;
    (function count() { frames += 1; window.requestAnimationFrame(count); })();
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') {
          window.__M.log.push({
            frame: frames,
            event: 'mark',
            text: record.target.textContent.trim(),
            inRebuiltPanel: document.getElementById('toc-panel').contains(record.target),
          });
        } else {
          for (const node of record.removedNodes) {
            if (node.nodeType === 1 && node.id === 'toc-panel') window.__M.log.push({ frame: frames, event: 'destroy' });
          }
          for (const node of record.addedNodes) {
            if (node.nodeType === 1 && node.id === 'toc-panel') window.__M.log.push({ frame: frames, event: 'build' });
          }
        }
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current'],
    });
    const title = [...document.querySelectorAll('#evidence .ev-section')][32]
      .querySelector(':scope > .ev-title > .ev-title-text');
    title.focus();
    // Caret at the end of the title, so the inserted character is predictable.
    const range = document.createRange();
    range.selectNodeContents(title);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { typed: title.textContent, caretIn: document.activeElement === title };
  });
  assert.ok(watchingM.caretIn, 'the caret is in the title of the section the mark is on');

  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, text: 'x' });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 });

  const typedM = await evaluate(client, () => {
    const panel = document.getElementById('toc-panel');
    const entry = document.querySelector('#toc-tree [aria-current="true"]');
    const view = window.__L.state(); // the L helper's reading of the mark and the real boxes
    return {
      log: window.__M.log,
      title: [...document.querySelectorAll('#evidence .ev-section')][32]
        .querySelector(':scope > .ev-title > .ev-title-text').textContent,
      rebuiltPanel: panel !== window.__M.panel,
      rebuiltEntry: entry !== null && entry !== window.__M.entry,
      marks: view.marks,
      markedIndex: view.markedIndex,
      scrollTop: view.scrollTop,
      offBottomEdge: view.rowBottom === null ? null : view.panelBottom - view.rowBottom,
      scrollY: Math.round(view.scrollY),
    };
  });

  assert.equal(
    typedM.title.length,
    watchingM.typed.length + 1,
    `the keystroke reached the section title: "${watchingM.typed}" → "${typedM.title}"`,
  );
  assert.equal(typedM.title.replace('x', ''), watchingM.typed, 'exactly one character, inserted into the existing title');
  const expectedLabel = `33 ${typedM.title}`;
  assert.ok(typedM.rebuiltPanel, 'the panel the mark sits on is a different element from the one the reader had scrolled');
  assert.ok(typedM.rebuiltEntry, 'and the marked entry is a different element from the one that carried it');
  assert.deepEqual(typedM.marks, [expectedLabel], 'the mark is on the entry the rebuild created, carrying the number the pass settled');
  assert.equal(typedM.markedIndex, 32, 'at the same place in the list as before the keystroke');
  assert.deepEqual(
    typedM.log.map((e) => e.event),
    ['destroy', 'build', 'mark'],
    'the rebuild destroys the panel, builds the new one, and marks it — in that order',
  );
  const builtM = typedM.log.find((e) => e.event === 'build');
  const markedM = typedM.log.find((e) => e.event === 'mark');
  assert.equal(markedM.frame, builtM.frame, `no frame boundary between the build (frame ${builtM.frame}) and the mark (frame ${markedM.frame}) — the mark is the rebuild's last act, not a later frame's`);
  assert.ok(markedM.inRebuiltPanel, 'the mark lands inside the panel the rebuild just created');
  assert.equal(markedM.text, expectedLabel, 'on an entry that already carries the settled number and the typed title');
  assert.ok(
    Math.abs(typedM.scrollTop - parkedM.scrollTop) <= 1,
    `the panel is at ${typedM.scrollTop}px, where the reader had it at ${parkedM.scrollTop}px — not at the top of the list`,
  );
  assert.ok(
    Math.abs(typedM.offBottomEdge) < 1,
    `and the marked row is still revealed, ${(typedM.offBottomEdge).toFixed(2)}px off the bottom edge`,
  );

  await wait(300);
  const afterM = await evaluate(client, () => ({
    log: window.__M.log,
    marks: window.__L.state().marks,
    scrollY: Math.round(window.scrollY),
  }));
  assert.equal(
    afterM.log.filter((e) => e.event === 'mark').length,
    1,
    'no position update writes the mark again after the rebuild — exactly one aria-current write, and the rebuild made it',
  );
  assert.deepEqual(afterM.log.map((e) => e.event), ['destroy', 'build', 'mark'], 'and nothing else happened in the 300ms since');
  assert.deepEqual(afterM.marks, [expectedLabel], 'the mark stands on that entry');

  console.log(`M (rebuild survives the mark): keystroke in "${watchingM.typed}" → "${typedM.title}" at panel offset ${parkedM.scrollTop} → ${typedM.scrollTop}px; ` +
    `panel and entry both re-created; log ${typedM.log.map((e) => `${e.event}@f${e.frame}`).join(' → ')} with the mark on "${markedM.text}" inside the rebuilt panel, ` +
    `row ${(typedM.offBottomEdge).toFixed(2)}px off the bottom edge; 1 aria-current write in 300ms`);

  // ------------------------------------------------------------------
  // N/O/P (ticket 07): the mark follows the layout, not the scrollbar. These
  // three blocks are the part only a real browser can answer — they need real
  // wrapping text, a real image decode, and a real reload.
  //
  // The probe below is deliberately independent of the app: it counts document
  // scroll and window resize events itself, watches aria-current on the tree
  // itself, and re-reads the geometry itself. Every block states the rule from
  // live title positions and compares it to what the app marked, so the claim
  // is "the app's mark is the entry this rule picks after the reflow", never
  // "the app agrees with itself".
  // ------------------------------------------------------------------

  // Prose, not empty paragraphs: the point of these blocks is that the text
  // re-wraps when the evidence column changes width, so the sections have to
  // hold lines of words. #evidence is min(100%, 72ch) inside a body whose left
  // padding is the panel width plus the page gutter, so widening the panel
  // narrows the column — at 900px wide the column is width-constrained, which
  // is what makes the re-wrap happen at all.
  const proseParagraphs = (n) =>
    Array.from({ length: n }, () => `<p>${'the quick brown fox jumps over the lazy dog '.repeat(6)}</p>`).join('');
  const reflowFixture = (count, prefix = 'S', { handle = false } = {}) =>
    Array.from(
      { length: count },
      (_, i) => `<section class="ev-section"><h2 class="ev-title">${handle ? '<span class="ev-drag-handle" data-chrome=""></span>' : ''}<span class="ev-num"></span><span class="ev-text ev-title-text">${prefix}${i + 1}</span></h2><div class="ev-body">${proseParagraphs(4)}</div></section>`,
    ).join('');
  const EMPTY_MAIN = '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>';

  // --- N: the reader widens the panel; the prose re-wraps; the mark moves ---
  await client.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 500, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await client.send('Runtime.evaluate', { expression: reflowProbeSource });
  await client.send('Runtime.evaluate', {
    expression: `(() => {
      document.getElementById('evidence').innerHTML = ${JSON.stringify(
        `<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Reflow</span></h1>${reflowFixture(14)}`,
      )};
      window.__evidence.renumber();
    })()`,
  });
  await wait(150);
  const handleBox = await evaluate(client, () => {
    const r = document.getElementById('toc-resize-handle').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  // Park with section 12's title 10px above the line, so a re-wrap that pushes
  // the content down by more than 10px has to move the mark off it.
  const parkedN = await evaluate(client, async () => window.__R.park(11, 10));
  assert.deepEqual(parkedN.marks, ['12 S12'], 'parked deep in the prose document');
  assert.ok(parkedN.markedTop <= REFERENCE_LINE_PX + 1 && parkedN.nextTop > REFERENCE_LINE_PX + 1,
    `and the rule agrees from live geometry: marked title at ${parkedN.markedTop}, next title at ${parkedN.nextTop}, line at ${REFERENCE_LINE_PX}`);

  // The reader drags the panel's edge to the right, well past the maximum; the
  // width clamps, the column narrows, and the text above the parked title
  // gains lines.
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handleBox.x, y: handleBox.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handleBox.x, y: handleBox.y, button: 'left', buttons: 1, clickCount: 1 });
  for (const x of [handleBox.x + 40, handleBox.x + 90, handleBox.x + 160]) {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: handleBox.y, button: 'left', buttons: 1 });
    await wait(60);
  }
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handleBox.x + 160, y: handleBox.y, button: 'left', buttons: 1, clickCount: 1 });
  await wait(300);
  const widened = await evaluate(client, () => window.__R.view());
  assert.ok(
    widened.panelWidth > parkedN.panelWidth + 60,
    `the panel really is wider (${parkedN.panelWidth} → ${widened.panelWidth}px)`,
  );
  assert.ok(
    widened.evidenceWidth < parkedN.evidenceWidth - 60 && widened.docHeight > parkedN.docHeight + 200,
    `the evidence area changed shape on its own: ${parkedN.evidenceWidth} → ${widened.evidenceWidth}px wide, ${parkedN.docHeight} → ${widened.docHeight}px tall — so the prose re-wrapped`,
  );
  assert.deepEqual(
    { scrollY: widened.scrollY, docScroll: widened.docScroll, resize: widened.resize },
    { scrollY: parkedN.scrollY, docScroll: parkedN.docScroll, resize: parkedN.resize },
    `nothing scrolled the document and nothing resized: still at ${widened.scrollY}px, with ${widened.docScroll} document scroll event(s) and ${widened.resize} resize event(s) counted by the probe (the panel scrolled itself ${widened.panelScroll} time(s) to keep its row in view — a consequence of the mark, never an input to it)`,
  );
  assert.notDeepEqual(widened.marks, parkedN.marks, `the mark moved with the re-wrapped text (${parkedN.marks} → ${widened.marks})`);
  assert.equal(widened.marks.length, 1, `still exactly one entry marked: ${widened.marks}`);
  assert.ok(
    parkedN.tops[11] <= REFERENCE_LINE_PX + 1 && widened.tops[11] > REFERENCE_LINE_PX + 1,
    `and it moved because the title the mark was on moved: section 12's title was ${parkedN.tops[11]}px, a hair above the line, and the narrower column put it at ${widened.tops[11]}px, below it`,
  );
  assert.ok(widened.markedIndex < parkedN.markedIndex,
    `the content moved down under a stationary scroll position, so the mark moved up the tree (${parkedN.markedIndex} → ${widened.markedIndex})`);
  assert.equal(widened.markedIndex, widened.expectedIndex,
    `and it is the entry the rule picks after the re-wrap: title ${widened.markedTop}, next title ${widened.nextTop}, line ${REFERENCE_LINE_PX}`);
  assert.ok(widened.writes > 0, `${widened.writes} aria-current writes did it, with no document scroll event between`);

  // And back: the reader drags the edge to where it started. The layout returns
  // to the layout it had, and the mark returns with it.
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handleBox.x + 160, y: handleBox.y });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handleBox.x + 160, y: handleBox.y, button: 'left', buttons: 1, clickCount: 1 });
  for (const x of [handleBox.x + 100, handleBox.x + 30, handleBox.x]) {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: handleBox.y, button: 'left', buttons: 1 });
    await wait(60);
  }
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handleBox.x, y: handleBox.y, button: 'left', buttons: 1, clickCount: 1 });
  await wait(300);
  const restored = await evaluate(client, () => window.__R.view());
  assert.ok(Math.abs(restored.evidenceWidth - parkedN.evidenceWidth) < 1,
    `the column is ${restored.evidenceWidth}px wide again (it was ${parkedN.evidenceWidth}px)`);
  assert.ok(
    Math.abs(restored.tops[11] - parkedN.tops[11]) < 2,
    `section 12's title is back at ${restored.tops[11]}px, where it stood at ${parkedN.tops[11]}px — the layout the mark read the first time is the layout it reads now`,
  );
  assert.deepEqual(restored.marks, parkedN.marks, `and the mark is back where the same layout put it: ${restored.marks}`);
  assert.equal(restored.docScroll, parkedN.docScroll, `the whole exchange happened with ${restored.docScroll} document scroll event(s) counted in total`);

  // The same re-layout from the keyboard: the reader focuses the handle and
  // presses End, the app's own “widest” gesture (onPanelResizeKeydown). No
  // pointer and no drag — only the box changes — and the mark is whatever the
  // rule gives at the new width. Home is the mirror: the narrowest panel the app
  // allows, so the column widens, the prose above the parked title loses lines,
  // and the mark walks back down the tree.
  const handleState = await evaluate(client, () => {
    const handle = document.getElementById('toc-resize-handle');
    handle.focus();
    return {
      focused: document.activeElement === handle,
      value: Number(handle.getAttribute('aria-valuenow')),
    };
  });
  assert.ok(handleState.focused, 'the resize handle takes focus, so a real key reaches it');
  const press = async (key, virtualKey) => {
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: virtualKey });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: virtualKey });
    await wait(300);
    return evaluate(client, () => window.__R.view());
  };
  const widestKey = await press('End', 35);
  assert.ok(widestKey.panelWidth > handleState.value + 40,
    `End took the panel from ${handleState.value}px to ${widestKey.panelWidth}px — a keyboard resize of the same handle`);
  assert.ok(
    widestKey.evidenceWidth < parkedN.evidenceWidth - 40 && widestKey.docHeight > parkedN.docHeight + 200,
    `the column re-wrapped: ${parkedN.evidenceWidth} → ${widestKey.evidenceWidth}px wide, ${parkedN.docHeight} → ${widestKey.docHeight}px tall`,
  );
  assert.deepEqual(
    { scrollY: widestKey.scrollY, docScroll: widestKey.docScroll, resize: widestKey.resize },
    { scrollY: parkedN.scrollY, docScroll: parkedN.docScroll, resize: parkedN.resize },
    `and the reader still has not scrolled (${widestKey.scrollY}px) or resized: ${widestKey.docScroll} document scroll event(s), ${widestKey.resize} resize event(s) for the whole block`,
  );
  assert.notDeepEqual(widestKey.marks, parkedN.marks,
    `the mark moved with the keyboard re-wrap too (${parkedN.marks} → ${widestKey.marks})`);
  assert.equal(widestKey.marks.length, 1, `one entry marked: ${widestKey.marks}`);
  assert.equal(widestKey.markedIndex, widestKey.expectedIndex,
    `the entry the rule picks at this width (title ${widestKey.markedTop}, next ${widestKey.nextTop}, line ${REFERENCE_LINE_PX})`);
  const narrowestKey = await press('Home', 36);
  assert.ok(narrowestKey.panelWidth < widestKey.panelWidth - 200,
    `Home took it the other way: ${widestKey.panelWidth} → ${narrowestKey.panelWidth}px, column back to ${narrowestKey.evidenceWidth}px`);
  assert.equal(narrowestKey.marks.length, 1, `still exactly one entry marked: ${narrowestKey.marks}`);
  assert.equal(narrowestKey.markedIndex, narrowestKey.expectedIndex,
    `and still the rule's entry at the widest column (title ${narrowestKey.markedTop}, next ${narrowestKey.nextTop}) — the mark never had to be corrected after the fact`);

  console.log(`N (mark follows the reflow): panel ${parkedN.panelWidth} → ${widened.panelWidth}px, column ${parkedN.evidenceWidth} → ${widened.evidenceWidth}px, document ${parkedN.docHeight} → ${widened.docHeight}px; ` +
    `mark "${parkedN.marks[0]}" → "${widened.marks[0]}" → "${restored.marks[0]}" at a scroll position that never left ${parkedN.scrollY}px, ` +
    `${widened.docScroll} document scroll events and ${widened.resize} resize events counted by the probe; ` +
    `keyboard: End ${handleState.value} → ${widestKey.panelWidth}px ("${widestKey.marks[0]}"), Home → ${narrowestKey.panelWidth}px ("${narrowestKey.marks[0]}")`);

  // --- O: a screenshot's image arrives late and pushes the document down ---
  // Scroll anchoring is the browser's own compensation: it would move the scroll
  // offset to keep the reader's content still, and then the mark would rightly
  // not move at all. To pin "the mark follows the reflow" the compensation is
  // switched off, so the layout genuinely moves under a stationary scroll
  // position. (What anchoring does with it on is browser behaviour, not the
  // mark's; the rule assertion at the end of this block holds either way.)
  await evaluateExpr(client, 'document.documentElement.style.overflowAnchor = "none"');
  // Park for this block with section 12's title 100px ABOVE the line. The
  // margin is chosen: an empty screenshot row is under 40px tall, so inserting
  // it cannot reach the line and cannot move the mark; the image that arrives
  // later takes a few hundred px, so it does. Without that gap the insertion
  // itself would move the mark and the image's reflow would be unobservable.
  const parkedO = await evaluate(client, async () => window.__R.park(11, 100));
  assert.deepEqual(parkedO.marks, ['12 S12'], 'O: parked deep in the prose document, on section 12');
  assert.ok(parkedO.tops[11] <= REFERENCE_LINE_PX + 1 && parkedO.nextTop > REFERENCE_LINE_PX + 1,
    `the rule agrees before anything changes: title ${parkedO.tops[11]}, next ${parkedO.nextTop}, line ${REFERENCE_LINE_PX}`);
  const shot = await evaluate(client, async () => {
    const body = document.querySelectorAll('#evidence > .ev-section > .ev-body')[2]; // well above the parked title
    const row = document.createElement('div');
    row.className = 'ev-shot-row';
    const screenshot = document.createElement('div');
    screenshot.className = 'ev-screenshot';
    const image = document.createElement('img');
    image.className = 'ev-img';
    image.alt = '';
    image.style.width = '100%';
    screenshot.appendChild(image);
    row.appendChild(screenshot);
    body.appendChild(row);
    await window.__R.wait(120);
    return {
      before: window.__R.view(),
      boxHeight: Math.round(image.getBoundingClientRect().height * 100) / 100,
    };
  });
  assert.ok(shot.boxHeight < 40, `the empty screenshot row is ${shot.boxHeight}px tall — the image has not arrived yet`);
  assert.deepEqual(shot.before.marks, parkedO.marks,
    `and that empty row is not enough to move anything: the mark is still ${shot.before.marks} (title at ${shot.before.tops[11]}, line at ${REFERENCE_LINE_PX}) — whatever moves it next moves it because the image arrived`);
  assert.equal(shot.before.scrollY, parkedO.scrollY, `and the reader has not moved: ${shot.before.scrollY}px`);
  const encoded = await evaluate(client, () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    context.fillStyle = '#888';
    context.fillRect(0, 0, 1200, 600);
    return canvas.toDataURL('image/png');
  });
  await client.send('Runtime.evaluate', {
    expression: `(() => {
      const image = document.querySelector('#evidence > .ev-section:nth-of-type(3) .ev-img');
      window.__loaded = new Promise((resolve) => { image.onload = () => resolve(true); });
      image.src = ${JSON.stringify(encoded)};
    })()`,
  });
  await evaluate(client, async () => {
    await window.__loaded;
    await window.__R.wait(300); // the observer's delivery and the app's one frame
    return window.__R.view();
  });
  const afterImage = await evaluate(client, () => {
    const box = document.querySelector('#evidence > .ev-section:nth-of-type(3) .ev-img').getBoundingClientRect();
    return { ...window.__R.view(), shotHeight: Math.round(box.height * 100) / 100 };
  });
  assert.ok(afterImage.shotHeight > shot.boxHeight + 120,
    `the screenshot is ${afterImage.shotHeight}px tall now, ${shot.boxHeight}px when the row was built — the image really did arrive and take page width`);
  assert.ok(afterImage.sections === shot.before.sections, 'the document is still the same 14 sections');
  assert.ok(
    afterImage.docHeight - shot.before.docHeight > afterImage.shotHeight - 5,
    `and the document grew with it: ${shot.before.docHeight} → ${afterImage.docHeight}px — everything below the image moved down`,
  );
  assert.equal(afterImage.scrollY, shot.before.scrollY, `the scroll position never moved: ${afterImage.scrollY}px before and after`);
  assert.ok(
    afterImage.markedTop !== shot.before.markedTop,
    `and the marked title is at ${shot.before.markedTop} → ${afterImage.markedTop}px — the very thing the mark reads moved`,
  );
  assert.notDeepEqual(afterImage.marks, shot.before.marks, `the mark moved with it: "${shot.before.marks}" → "${afterImage.marks}"`);
  assert.ok(
    shot.before.tops[11] <= REFERENCE_LINE_PX + 1 && afterImage.tops[11] > REFERENCE_LINE_PX + 1,
    `and it moved because the title it sat on moved: section 12's title was ${shot.before.tops[11]}px above the line and the image above it pushed it to ${afterImage.tops[11]}px, below the line`,
  );
  assert.ok(afterImage.markedIndex < shot.before.markedIndex,
    `so the mark went up the tree under a scroll position that never moved (${shot.before.markedIndex} → ${afterImage.markedIndex})`);
  assert.equal(afterImage.marks.length, 1, `one entry marked throughout: ${afterImage.marks}`);
  assert.equal(afterImage.markedIndex, afterImage.expectedIndex,
    `the entry the re-measured rule picks (title ${afterImage.markedTop}, next ${afterImage.nextTop}, line ${REFERENCE_LINE_PX})`);
  assert.ok(
    afterImage.docScroll - shot.before.docScroll === 0,
    `with ${afterImage.docScroll - shot.before.docScroll} document scroll event(s) during the whole reflow`,
  );
  assert.ok(afterImage.writes - shot.before.writes > 0, `${afterImage.writes - shot.before.writes} aria-current writes moved it`);

  // A real window resize is the other input, and it is applied to the mark
  // rather than only to the screenshot controls: at a narrower window the
  // column is narrower and taller, so the reader stands further into the
  // document by pixels and the marked entry changes while the scrollbar sits
  // still.
  await client.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 500, deviceScaleFactor: 1, mobile: false });
  await wait(300);
  const narrowWindow = await evaluate(client, () => window.__R.view());
  assert.ok(narrowWindow.evidenceWidth < afterImage.evidenceWidth - 20,
    `the window resize narrowed the column (${afterImage.evidenceWidth} → ${narrowWindow.evidenceWidth}px) and made the document ${afterImage.docHeight} → ${narrowWindow.docHeight}px`);
  assert.equal(narrowWindow.marks.length, 1, `the resize left exactly one entry marked: ${narrowWindow.marks}`);
  assert.equal(narrowWindow.markedIndex, narrowWindow.expectedIndex,
    `the mark is the entry the rule picks at the new layout (title ${narrowWindow.markedTop}, next ${narrowWindow.nextTop}, line ${REFERENCE_LINE_PX})`);
  assert.ok(narrowWindow.resize > 0, `${narrowWindow.resize} resize events counted — the window resize is the input, and the mark followed it`);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 500, deviceScaleFactor: 1, mobile: false });
  await wait(300);
  const widenedBack = await evaluate(client, () => window.__R.view());
  assert.ok(Math.abs(widenedBack.evidenceWidth - narrowWindow.evidenceWidth) > 20, 'the column widened again');
  assert.equal(widenedBack.marks.length, 1, `still one entry marked after the resize back: ${widenedBack.marks}`);
  assert.equal(widenedBack.markedIndex, widenedBack.expectedIndex,
    `and it is the re-measured rule's entry again (title ${widenedBack.markedTop}, next ${widenedBack.nextTop})`);

  console.log(`O (late image, then window resize): shot row ${shot.boxHeight}px → ${afterImage.docHeight - shot.before.docHeight}px of new height, ` +
    `mark "${shot.before.marks[0]}" → "${afterImage.marks[0]}" at scrollY ${afterImage.scrollY}px with ${afterImage.docScroll - shot.before.docScroll} document scroll event(s); ` +
    `resize ${afterImage.evidenceWidth} → ${narrowWindow.evidenceWidth} → ${widenedBack.evidenceWidth}px kept the mark on the rule's entry (${narrowWindow.marks[0]}, ${widenedBack.marks[0]})`);

  // --- P: reload deep in the document; the first write is already right ---
  //
  // The fixture has to survive the reload, so the document under test is a real
  // file on disk: index.html with the 40-section document in its <main> — which
  // is exactly the shape of a saved evidence document. No test-side scrolling
  // and no test-side input can be blamed for what the reloaded page marks.
  const deepDir = mkdtempSync(join(tmpdir(), 'toc-reflow-reload-'));
  const deepDocumentPath = join(deepDir, 'index.html');
  const appSource = readFileSync(appPath, 'utf8');
  if (appSource.split(EMPTY_MAIN).length !== 2) throw new Error('Expected one empty evidence document in test-evidence.html');
  writeFileSync(
    deepDocumentPath,
    appSource.replace(
      EMPTY_MAIN,
      `<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Deep document</span></h1>${reflowFixture(40, 'P')}</main>`,
    ),
  );
  await client.send('Page.navigate', { url: `file://${deepDocumentPath}` });
  await wait(500);
  await client.send('Runtime.evaluate', { expression: reflowProbeSource });
  const deepPark = await evaluate(client, async () => {
    const park = { sections: document.querySelectorAll('#evidence > .ev-section').length };
    park.before = await window.__R.park(22, 12); // deep, title 12px above the line
    return park;
  });
  assert.equal(deepPark.sections, 40, 'the document on disk carries its own 40 sections — a reload re-creates the fixture');
  assert.deepEqual(deepPark.before.marks, ['23 P23'], `parked deep: ${deepPark.before.marks}`);

  // Re-arm the probe for the document the reload is about to create: it runs at
  // the start of the parse, before the app's own script, so its firstWrite is
  // the first mark write the reloaded page ever makes. The Page domain has to be
  // enabled for the injection to take effect at all — with the domain off, CDP
  // accepts addScriptToEvaluateOnNewDocument, reloads, and injects nothing (a
  // probe-less page was the first version of this block, and its own instrument
  // was undefined). Nothing else in this file needed the domain: Page.navigate
  // and Page.reload work without it, only the injection does not.
  await client.send('Page.enable');
  const armed = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: reflowProbeSource });

  // Nothing happens between here and the assertions: the page reloads, the
  // browser puts the scroll position back, and the app has to mark without ever
  // being asked — no wheel, no click, no resize, no evaluate.
  await client.send('Page.reload', { ignoreCache: false });
  await wait(600);
  const reloaded = await evaluate(client, async () => {
    await window.__R.wait(200);
    return { ...window.__R.view(), firstWrite: window.__R.state.firstWrite };
  });
  await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: armed.identifier });
  assert.equal(reloaded.sections, 40, 'the reloaded page has the same 40 sections — the same layout at first paint, no images to wait for');
  assert.ok(
    reloaded.scrollY > 2000,
    `the browser put the scroll position back on its own (${reloaded.scrollY}px deep, ${reloaded.docScroll} document scroll event(s), ${reloaded.writes} mark write(s)) — without a restored position this block has nothing to check the mark against`,
  );
  assert.ok(reloaded.firstWrite, 'the reloaded page wrote a mark with no input at all');
  assert.equal(reloaded.firstWrite.readyState, 'loading',
    `the first write happened while the document was still parsing (readyState "${reloaded.firstWrite.readyState}") — no load event and nothing else was waited for`);
  assert.equal(reloaded.firstWrite.afterDOMContentLoaded, false,
    'before DOMContentLoaded — the app\u2019s own boot update is the only thing that had run');
  assert.equal(reloaded.firstWrite.afterLoad, false, 'and long before the page finished loading');
  assert.equal(reloaded.firstWrite.scrollEventsBefore, 0,
    `${reloaded.firstWrite.scrollEventsBefore} document scroll event(s) delivered before it — nothing scrolled the page to make that mark right`);
  assert.equal(reloaded.firstWrite.resizeEventsBefore, 0, 'and nothing resized it either');
  assert.equal(reloaded.firstWrite.markedEntries, 1,
    `the very first write left exactly one aria-current in the tree (${reloaded.firstWrite.markedEntries}) — never two marks at once, not even for a frame`);
  assert.deepEqual(reloaded.firstWrite.marks, deepPark.before.marks,
    `and that first write is already the deep entry the reader was on: ${reloaded.firstWrite.marks} (was ${deepPark.before.marks} before the reload) — the mark did not start at the top and get corrected afterwards`);
  // How the mark got there is reported rather than asserted: whether the boot
  // rAF or an earlier delivery of the probe's own watch on the evidence area
  // ran first is frame-internal ordering, and either one reading the restored
  // layout is the behaviour this block is about. What is fixed is that no
  // reader input was involved — no scroll, no resize, document still parsing.
  assert.ok(reloaded.firstWrite.evidenceObserverDeliveriesBefore <= 1,
    `the page had barely rendered before the first mark: ${reloaded.firstWrite.evidenceObserverDeliveriesBefore} delivery/firing(s) of the probe's own watch on the evidence area`);
  assert.equal(reloaded.maxMarked, 1,
    `and never more than one entry was marked at any point in the reload (peak ${reloaded.maxMarked} over ${reloaded.writes} write(s))`);
  assert.deepEqual(reloaded.marks, deepPark.before.marks, `still the same single mark once the page has settled: ${reloaded.marks}`);
  assert.equal(reloaded.markedIndex, reloaded.expectedIndex,
    `the settled page agrees with the rule read from its own geometry (title ${reloaded.markedTop}, next ${reloaded.nextTop}, line ${REFERENCE_LINE_PX})`);
  console.log(`P (reload deep): ${reloaded.sections} sections, first mark write at readyState "${reloaded.firstWrite.readyState}" ` +
    `(after DOMContentLoaded: ${reloaded.firstWrite.afterDOMContentLoaded}, after load: ${reloaded.firstWrite.afterLoad}), ` +
    `${reloaded.firstWrite.scrollEventsBefore} document scroll event(s) and ${reloaded.firstWrite.evidenceObserverDeliveriesBefore} evidence-box delivery/firing(s) before it, at scrollY ${reloaded.firstWrite.scrollY}px → "${reloaded.firstWrite.marks}" — ` +
    `peak ${reloaded.maxMarked} entry/entries marked across ${reloaded.writes} write(s), settled at ${reloaded.scrollY}px on "${reloaded.marks[0]}"`);
  rmSync(deepDir, { recursive: true, force: true });

  // --- G: drags (ticket 08) — the mark keeps up while a drag scrolls, and a drop
  //       lands it on the right entry of the settled tree ---
  //
  // The two kinds of drag pull in opposite directions: a content drag scrolls the
  // page hundreds of pixels while the tree does not change at all, and a tree drag
  // reorders the document by hundreds of pixels while the page does not move. At
  // every read the mark is checked against the rule recomputed here from the boxes
  // the page has at that instant, and against a label built from the settled number
  // and the authored title of the section at the line — so a mark left on the right
  // slot with a stale number fails just as loudly as one left on the wrong slot.
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 500, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await client.send('Runtime.evaluate', { expression: reflowProbeSource });
  // Sections written the way the app writes them, grip included: only a
  // .ev-drag-handle starts a content drag (§3), and renumber() does not add one to
  // markup that arrived without it.
  await client.send('Runtime.evaluate', {
    expression: `(() => {
      document.getElementById('evidence').innerHTML = ${JSON.stringify(
        `<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Drag</span></h1>${reflowFixture(30, 'D', { handle: true })}`,
      )};
      window.__evidence.renumber();
    })()`,
  });
  await wait(200);

  await evaluate(client, () => {
    const LINE = window.__REFERENCE_LINE_PX;
    const round = (n) => Math.round(n * 100) / 100;
    window.__G = {
      panel0: document.getElementById('toc-panel'),
      // Every task that rebuilt something in the page, with what the tree looked
      // like at the end of that same task — the state a later scheduled update
      // cannot paper over. The observer has to sit above the panel: a rebuild
      // tears the panel itself down and inserts a new one.
      buildLog: [],
      markLog: () => { window.__G.cut = window.__G.buildLog.length; return window.__G.cut; },
      buildsSince: () => window.__G.buildLog.slice(window.__G.cut),
      entries: () => [...document.querySelectorAll('#toc-tree .toc-entry')],
      sections: () => [...document.querySelectorAll('#evidence .ev-section')],
      entryByLabel: (label) => window.__G.entries().find((e) => e.textContent.trim() === label) || null,
      // Where a section's title stands in DOCUMENT coordinates — the honest way
      // to ask how much prose sits above the reader, since the viewport and the
      // scrollbar both move under a drop.
      docTop: (title) => {
        const section = window.__G.sections().find((s) => {
          const text = s.querySelector(':scope > .ev-title > .ev-title-text');
          return text && text.textContent.trim() === title;
        });
        return section ? Math.round(section.querySelector(':scope > .ev-title').getBoundingClientRect().top + window.scrollY) : null;
      },
      box: (el) => {
        const r = el.getBoundingClientRect();
        return { left: round(r.left), top: round(r.top), width: round(r.width), height: round(r.height), bottom: round(r.bottom) };
      },
      // The rule, read back off this page: the last section in document order whose
      // title has reached the line, named by the number the settled tree stamped on
      // it and the title the reader wrote.
      rule: () => {
        const all = window.__G.sections();
        const tops = all.map((s) => s.querySelector(':scope > .ev-title').getBoundingClientRect().top);
        let at = -1;
        tops.forEach((top, i) => { if (top <= LINE + 1) at = i; });
        if (at < 0) return { at, label: null, top: null, next: tops.length ? round(tops[0]) : null };
        const heading = all[at].querySelector(':scope > .ev-title');
        return {
          at,
          label: `${heading.querySelector(':scope > .ev-num').textContent} ${heading.querySelector(':scope > .ev-title-text').textContent.trim()}`,
          top: round(tops[at]),
          next: at + 1 < tops.length ? round(tops[at + 1]) : null,
        };
      },
      state: () => {
        const panel = document.getElementById('toc-panel');
        const dragged = document.querySelector('.ev-dragging');
        const washed = document.querySelector('#toc-tree .toc-drop-wash');
        const marked = window.__G.entries().find((e) => e.getAttribute('aria-current') === 'true') || null;
        const rule = window.__G.rule();
        // The row the drag has hold of and the row the mark names are the same row
        // in two different trees: for a tree drag both are TOC entries, for a
        // content drag the mark names a section and the drag holds that section.
        const currentSection = rule.at >= 0 ? window.__G.sections()[rule.at] : null;
        const slice = panel.getBoundingClientRect();
        const markedBox = marked ? window.__G.box(marked) : null;
        return {
          marks: window.__G.entries().filter((e) => e.getAttribute('aria-current') === 'true').map((e) => e.textContent.trim()),
          markedIndex: window.__G.entries().findIndex((e) => e.getAttribute('aria-current') === 'true'),
          entries: window.__G.entries().map((e) => e.textContent.trim()),
          rule: window.__G.rule(),
          scrollY: round(window.scrollY),
          panelScrollTop: round(panel.scrollTop),
          docScroll: window.__R.state.docScroll,
          dragActive: document.body.classList.contains('ev-dragging-active'),
          dragged: dragged ? (dragged.matches('#toc-tree .toc-entry') ? 'entry' : dragged.classList.contains('ev-section') ? 'section' : dragged.tagName.toLowerCase()) : null,
          markOnDraggedRow: !!(dragged && (dragged.matches('#toc-tree .toc-entry') ? dragged === marked : dragged === currentSection)),
          washedLabel: washed ? washed.textContent.trim() : null,
          markOnWashedRow: !!(washed && washed === marked),
          markedRowVisible: !!markedBox && markedBox.top >= round(slice.top) - 1 && markedBox.bottom <= round(slice.bottom) + 1,
          chrome: document.querySelectorAll('.ev-drop-line, .toc-drop-wash').length,
        };
      },
      // What the two states look like painted on one row. The position marker is
      // the row’s own weight and inset left edge; the drag target is a band drawn
      // by a pseudo-element over the right of the row. Computed styles cannot blur
      // the two the way a screenshot’s average colour can.
      paint: (label) => {
        const row = window.__G.entryByLabel(label);
        const cs = getComputedStyle(row);
        const band = getComputedStyle(row, '::after');
        return {
          weight: cs.fontWeight,
          rowShadow: cs.boxShadow,
          rowBackground: cs.backgroundColor,
          opacity: cs.opacity,
          bandContent: band.content,
          bandLeft: parseFloat(band.left) || 0,
          bandBackground: band.backgroundColor,
          bandShadow: band.boxShadow,
          bandPointerEvents: band.pointerEvents,
          rowWidth: round(row.getBoundingClientRect().width),
        };
      },
    };
    new MutationObserver((records) => {
      const builds = records.filter((r) => r.type === 'childList').length;
      if (!builds) return;
      window.__G.buildLog.push({
        builds,
        markWrites: records.length - builds,
        marks: document.querySelectorAll('#toc-tree [aria-current="true"]').length,
      });
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
    return window.__G.entries().length;
  });

  // A held pointer is a mouseMoved with button+buttons set; the release carries the
  // button with no buttons, the way Input.dispatchMouseEvent expects it.
  const pointerStep = (type, x, y, held = false, released = false) => client.send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(x),
    y: Math.round(y),
    button: held || released ? 'left' : 'none',
    buttons: held ? 1 : 0,
    clickCount: held || released ? 1 : 0,
  });
  const pressEscape = async () => {
    await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  };

  // G1 — a content drag held near the bottom edge scrolls the page; the mark walks
  // with the content, one entry at a time, while the row under the pointer is the
  // row the mark is on.
  const g1Start = await evaluate(client, async () => {
    await window.__R.park(6, 12); // "7 D7", its title 12px above the line
    const handle = window.__G.sections()[6].querySelector(':scope > .ev-title > .ev-drag-handle').getBoundingClientRect();
    return { handle: { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 }, state: window.__G.state() };
  });
  assert.deepEqual(g1Start.state.marks, ['7 D7'], `parked mid-document: ${g1Start.state.marks}`);

  await pointerStep('mouseMoved', g1Start.handle.x, g1Start.handle.y);
  await pointerStep('mousePressed', g1Start.handle.x, g1Start.handle.y, true);
  await pointerStep('mouseMoved', g1Start.handle.x + 10, g1Start.handle.y + 10, true);
  // 475px in a 500px-tall window: inside the 40px band that scrolls the page.
  const bottomEdge = 475;
  await pointerStep('mouseMoved', g1Start.handle.x + 10, bottomEdge, true);
  const g1Grabbed = await evaluate(client, () => window.__G.state());
  assert.equal(g1Grabbed.dragActive, true, 'the drag is live');
  assert.equal(g1Grabbed.dragged, 'section', 'the dragged row is a section box');
  assert.equal(g1Grabbed.markOnDraggedRow, true, 'and the section being dragged is the one the mark is on — a dimmed row keeps its mark');
  assert.deepEqual(g1Grabbed.marks, ['7 D7'], 'the mark did not move when the drag began');
  assert.deepEqual(g1Grabbed.marks, [g1Grabbed.rule.label], 'and it is where the rule puts it');

  // Enough held pointermoves to carry the next heading past the line. Each move
  // scrolls 12px, so the count comes from the measured gap; the reads between them
  // are plain state reads, not nudges.
  const cross = Math.ceil((g1Grabbed.rule.next - REFERENCE_LINE_PX - 1) / 12);
  const walk = [];
  for (let i = 0; i < cross; i++) {
    await pointerStep('mouseMoved', g1Start.handle.x + 10, bottomEdge, true);
    if (i === Math.floor(cross / 2) || i === cross - 1) walk.push(await evaluate(client, () => window.__G.state()));
  }
  const [g1Half, g1Walked] = walk;
  assert.ok(g1Walked.scrollY > g1Grabbed.scrollY + cross * 6, `the drag scrolled the page on its own (${g1Grabbed.scrollY} \u2192 ${g1Walked.scrollY}px over ${cross} moves)`);
  assert.ok(g1Walked.docScroll > g1Grabbed.docScroll, `${g1Grabbed.docScroll} \u2192 ${g1Walked.docScroll} document scroll event(s) — real scrolling, not a direct call`);
  assert.equal(g1Half.markedIndex, 6, `halfway through the scroll the mark is still on "7 D7" (${g1Half.marks})`);
  assert.equal(g1Walked.markedIndex, 7, 'and once the next heading has crossed the line it is on the entry below it');
  assert.deepEqual(g1Walked.marks, ['8 D8'], `walking mid-drag: ${g1Walked.marks}`);
  walk.forEach((s, i) => assert.deepEqual(s.marks, [s.rule.label], `mid-drag read ${i + 1}: the mark is on the section the rule points at (${s.marks}, rule ${s.rule.label})`));
  // And the reader still sees it: the panel moves its own scroll to keep the
  // marked row in its slice while the page scrolls under the drag. jsdom cannot
  // claim this at all — its panel reports no overflow, so the reveal bails out
  // before moving anything (§5 comment above).
  walk.forEach((s, i) => assert.ok(s.markedRowVisible, `mid-drag read ${i + 1}: the marked entry is inside the panel's visible slice, not scrolled out of it`));
  assert.equal(g1Walked.dragActive, true, 'the whole walk happened mid-drag — nothing suspended the mark while the pointer held the edge');
  assert.deepEqual(walk.map((s) => s.marks.length), [1, 1], 'one entry marked at every read, never none and never two');
  assert.equal(g1Walked.markOnDraggedRow, false, 'the dragged section has scrolled away from under the mark — the mark follows the reader, not the drag');

  // Escape drops the drag without moving anything: the page stays where the drag
  // left it and the mark stays where the page has it.
  await pressEscape();
  await wait(150);
  const g1Cancelled = await evaluate(client, () => window.__G.state());
  assert.equal(g1Cancelled.dragActive, false, 'the drag is over');
  assert.equal(g1Cancelled.chrome, 0, 'and it left no drop line or wash behind');
  assert.deepEqual(g1Cancelled.entries, g1Grabbed.entries, 'cancelling moved nothing — the tree is the same list of entries');
  assert.equal(g1Cancelled.scrollY, g1Walked.scrollY, 'the page stays where the drag scrolled it');
  assert.deepEqual(g1Cancelled.marks, g1Walked.marks, 'with the mark where the page has it');
  assert.deepEqual(g1Cancelled.marks, [g1Cancelled.rule.label], 'still the rule');

  // G2 — a tree drag held near the panel’s bottom edge scrolls the panel’s own
  // list; the mark is live and rule-correct throughout, and the offset it reached
  // outlives the cancel.
  const g2Start = await evaluate(client, async () => {
    await window.__R.park(3, 20); // back up: "4 D4", title 20px above the line
    const entry = window.__G.entryByLabel('12 D12');
    return { box: window.__G.box(entry), panelBottom: window.__G.box(document.getElementById('toc-panel')).bottom, state: window.__G.state() };
  });
  await pointerStep('mouseMoved', g2Start.box.left + 20, g2Start.box.top + 10);
  await pointerStep('mousePressed', g2Start.box.left + 20, g2Start.box.top + 10, true);
  await pointerStep('mouseMoved', g2Start.box.left + 20, g2Start.panelBottom - 12, true);
  const g2Held = await evaluate(client, () => window.__G.state());
  assert.equal(g2Held.dragActive, true, 'the tree drag is live');
  assert.equal(g2Held.dragged, 'entry', 'the dragged row is a TOC entry');
  for (let i = 0; i < 4; i++) await pointerStep('mouseMoved', g2Start.box.left + 20, g2Start.panelBottom - 12, true);
  const g2Scrolled = await evaluate(client, () => window.__G.state());
  assert.ok(g2Scrolled.panelScrollTop >= g2Held.panelScrollTop + 40, `the panel\u2019s list scrolled under the pointer (${g2Held.panelScrollTop} \u2192 ${g2Scrolled.panelScrollTop}px)`);
  assert.equal(g2Scrolled.scrollY, g2Start.state.scrollY, 'and the page did not move — a tree drag scrolls the list, not the document');
  assert.deepEqual(g2Scrolled.marks, ['4 D4'], `the mark held its ground mid-drag (${g2Scrolled.marks})`);
  assert.deepEqual(g2Scrolled.marks, [g2Scrolled.rule.label], 'still the rule, while the list under it scrolled');
  assert.equal(g2Scrolled.marks.length, 1, 'one entry marked');
  await pressEscape();
  await wait(150);
  const g2Cancelled = await evaluate(client, () => window.__G.state());
  assert.equal(g2Cancelled.chrome, 0, 'the cancelled tree drag left no wash or line');
  assert.ok(g2Cancelled.panelScrollTop >= 40, `the panel keeps the offset the drag reached (${g2Cancelled.panelScrollTop}px) — a cancel does not scroll the list back`);
  assert.deepEqual(g2Cancelled.entries, g2Start.state.entries, 'and nothing moved in the document');

  // G3 — the same-depth drop, across the reader. A section from above the line is
  // let go below it, so a full section of prose crosses the reference line while
  // the reader stays where they were: the entry under the mark moves slot, the
  // number on it changes, and the section it names is the one the line is on.
  const g3Start = await evaluate(client, async () => {
    await window.__R.park(12, 20); // "13 D13", title 20px above the line
    return {
      state: window.__G.state(),
      mover: window.__G.box(window.__G.entryByLabel('5 D5')),
      readerTop: window.__G.docTop('D13'),
      target: window.__G.box(window.__G.entryByLabel('15 D15')),
    };
  });
  assert.deepEqual(g3Start.state.marks, ['13 D13'], `parked twelve sections down: ${g3Start.state.marks}`);
  await pointerStep('mouseMoved', g3Start.mover.left + 20, g3Start.mover.top + 10);
  await pointerStep('mousePressed', g3Start.mover.left + 20, g3Start.mover.top + 10, true);
  await pointerStep('mouseMoved', g3Start.mover.left + 20, g3Start.mover.top - 30, true);
  // Below the middle of the target row, on its left: insert after that section.
  const g3DropY = g3Start.target.top + g3Start.target.height * 0.75;
  await pointerStep('mouseMoved', g3Start.target.left + 20, g3DropY, true);
  const g3Aimed = await evaluate(client, () => window.__G.state());
  assert.ok(g3Aimed.chrome > 0, 'the drop is aimed: the line is painted at the destination');
  assert.deepEqual(g3Aimed.marks, ['13 D13'], 'the mark is untouched by the aim');
  await evaluate(client, () => window.__G.markLog());
  await pointerStep('mouseReleased', g3Start.target.left + 20, g3DropY, false, true);
  const g3Read = await evaluate(client, () => ({ state: window.__G.state(), builds: window.__G.buildsSince(), readerTop: window.__G.docTop('D13') }));
  const g3Dropped = g3Read.state;
  assert.ok(g3Read.builds.length >= 1, `the release rebuilt the tree \u2014 the observer saw ${g3Read.builds.length} teardown(s)`);
  assert.equal(g3Read.builds[0].marks, 1, 'and that task ended with exactly one entry marked: the rebuild marked it, nothing later fixed it');
  assert.ok(g3Read.builds[0].markWrites >= 1, `${g3Read.builds[0].markWrites} aria-current write(s) in the rebuild\u2019s own task, alongside ${g3Read.builds[0].builds} structural change(s)`);
  assert.deepEqual(g3Read.builds.map((b) => b.marks), g3Read.builds.map(() => 1), 'and no later task left the rebuilt tree unmarked either');
  assert.deepEqual(
    g3Dropped.entries.slice(0, 16),
    ['1 D1', '2 D2', '3 D3', '4 D4', '5 D6', '6 D7', '7 D8', '8 D9', '9 D10', '10 D11', '11 D12', '12 D13', '13 D14', '14 D15', '15 D5', '16 D16'],
    'the dragged section let go below 14 D15, and every number in the tree is the settled one',
  );
  assert.equal(g3Dropped.marks.length, 1, 'exactly one entry marked, in the same tick as the drop');
  assert.notDeepEqual(g3Dropped.marks, ['13 D13'], 'the mark does not carry the number the outgoing tree stamped on it');
  assert.deepEqual(g3Dropped.marks, ['12 D13'], `the same section the reader was inside, by the number the settled tree gives it now — one section moved from above it to below it: ${g3Dropped.marks}`);
  assert.deepEqual(g3Dropped.marks, [g3Dropped.rule.label], `and that is the rule\u2019s own answer (its title ${g3Dropped.rule.top}px from the window top, the next section\u2019s at ${g3Dropped.rule.next}px)`);
  assert.equal(g3Dropped.markedIndex, 11, 'the marked entry sits one slot higher than it did before the drop — the reorder moved the list under the mark');
  assert.equal(g3Dropped.markedIndex, g3Dropped.rule.at, 'the entry that belongs to the section at the line, wherever that slot turns out to be');
  // Chrome keeps the reader in place when content above them moves (scroll
  // anchoring), so the scrollbar is not the fixed quantity here — the reader's
  // place in the prose is. The mark is checked against wherever the line stands
  // afterwards either way, which is the only thing it is allowed to read.
  const g3Shift = g3Start.state.scrollY - g3Dropped.scrollY;
  const g3Above = g3Start.readerTop - g3Read.readerTop;
  assert.ok(
    Math.abs(g3Shift - g3Above) <= 4,
    `the drop took ${g3Above}px of prose from above the reader to below them, and the scrollbar came up by the same ${g3Shift}px — scroll anchoring holding the prose still`,
  );
  assert.ok(
    Math.abs(g3Dropped.rule.top - 36) <= 2,
    `and the section at the line still stands at the offset the reader parked it at — 36px, within ${Math.abs(g3Dropped.rule.top - 36)}px of it`,
  );
  assert.equal(g3Dropped.chrome, 0, 'the drop cleared its own chrome');
  const g3After = await evaluate(client, () => ({
    rebuilt: document.getElementById('toc-panel') !== window.__G.panel0,
    state: window.__G.state(),
  }));
  assert.ok(g3After.rebuilt, 'the drop rebuilt the panel — the mark sits in a tree this test never touched');
  assert.ok(g3Start.state.panelScrollTop > 0, `the reader had scrolled the list before the drop (${g3Start.state.panelScrollTop}px) — the offset carried below is not just the top`);
  assert.equal(g3After.state.panelScrollTop, g3Start.state.panelScrollTop, `the rebuilt panel came back at the offset the reader had (${g3Start.state.panelScrollTop}px), not at the top`);
  assert.ok(g3After.state.markedRowVisible, 'and the marked entry is inside the rebuilt panel\u2019s window');
  await wait(300);
  const g3Settled = await evaluate(client, () => window.__G.state());
  assert.deepEqual(g3Settled.marks, g3Dropped.marks, 'a frame later the mark has not moved again — the drop wrote it once');
  assert.equal(g3Settled.markedIndex, g3Dropped.markedIndex, 'on the same entry');

  // G4 — the re-nest, aimed at the row the mark is on. Mid-drag that single row
  // carries both signals; after the drop the tree has a new number in it and the
  // mark is still one entry, on the section the reader is inside.
  const g4Aim = await evaluate(client, () => {
    const marked = window.__G.entries().find((e) => e.getAttribute('aria-current') === 'true');
    const markedIndex = window.__G.entries().indexOf(marked);
    const mover = window.__G.entries()[markedIndex + 1]; // the section just below the line
    return {
      markedLabel: marked.textContent.trim(),
      moverLabel: mover.textContent.trim(),
      markedBox: window.__G.box(marked),
      moverBox: window.__G.box(mover),
      state: window.__G.state(),
    };
  });
  await pointerStep('mouseMoved', g4Aim.moverBox.left + 20, g4Aim.moverBox.top + 10);
  await pointerStep('mousePressed', g4Aim.moverBox.left + 20, g4Aim.moverBox.top + 10, true);
  await pointerStep('mouseMoved', g4Aim.moverBox.left + 20, g4Aim.moverBox.top - 20, true);
  // 85% across the row: the right-hand band that means "make it a child of this
  // section" — painted over the row the mark is on.
  const insideX = g4Aim.markedBox.left + g4Aim.markedBox.width * 0.85;
  const insideY = g4Aim.markedBox.top + g4Aim.markedBox.height / 2;
  await pointerStep('mouseMoved', insideX, insideY, true);
  const g4Aimed = await evaluate(client, () => ({ state: window.__G.state(), paint: window.__G.paint(window.__G.state().washedLabel) }));
  assert.equal(g4Aimed.state.markOnWashedRow, true, `one row is both the reader\u2019s position and the drop target: ${g4Aimed.state.washedLabel}`);
  assert.deepEqual(g4Aimed.state.marks, [g4Aimed.state.washedLabel], 'the mark did not flinch as the band came over it');
  assert.deepEqual(g4Aimed.state.marks, [g4Aimed.state.rule.label], 'and it is still the rule mid-drag');
  assert.equal(g4Aimed.paint.weight, '600', 'the row is bold: the position marker is painted');
  assert.equal(g4Aimed.paint.bandContent, '""', 'and the drag band is painted on the same row, over it');
  assert.ok(
    Math.abs(g4Aimed.paint.bandLeft - 0.67 * g4Aimed.paint.rowWidth) <= 1,
    `they cannot cover each other: the band starts at the shipped 67% cut (${g4Aimed.paint.bandLeft}px of a ${g4Aimed.paint.rowWidth}px row) while the marker hangs off the row's left edge`,
  );
  assert.notEqual(g4Aimed.paint.rowShadow, 'none', 'the marker draws its own edge on the row');
  assert.notEqual(g4Aimed.paint.bandShadow, 'none', 'the band draws its own edge at its own boundary');
  assert.notEqual(g4Aimed.paint.rowShadow, g4Aimed.paint.bandShadow, 'and they are two different edges — a reader can tell which is which');
  assert.notEqual(g4Aimed.paint.rowBackground, g4Aimed.paint.bandBackground, 'the row itself stays unpainted under the band');
  assert.equal(g4Aimed.paint.bandPointerEvents, 'none', 'the band never takes the pointer that is aiming the drop');
  await evaluate(client, () => window.__G.markLog());
  await pointerStep('mouseReleased', insideX, insideY, false, true);
  const g4Read = await evaluate(client, () => ({ state: window.__G.state(), builds: window.__G.buildsSince() }));
  const g4Dropped = g4Read.state;
  assert.ok(g4Read.builds.length >= 1, `the re-nest rebuilt the tree \u2014 ${g4Read.builds.length} teardown(s) observed`);
  assert.equal(g4Read.builds[0].marks, 1, 'and the re-nest\u2019s own task ended with one entry marked');
  const childLabel = `${g4Aimed.state.marks[0].split(' ')[0]}.1 ${g4Aim.moverLabel.split(' ')[1]}`;
  assert.ok(g4Dropped.entries.includes(childLabel), `the dragged section is a child now, numbered off its new parent: ${g4Dropped.entries.slice(10, 16).join(', ')}`);
  assert.equal(g4Dropped.marks.length, 1, 'one entry marked after the re-nest, in the drop\u2019s own tick');
  assert.deepEqual(g4Dropped.marks, [g4Aimed.state.marks[0]], 'on the section the reader is inside — the new child sits below the line, so it does not take the mark');
  assert.deepEqual(g4Dropped.marks, [g4Dropped.rule.label], `which is what the settled geometry says too (${g4Dropped.rule.label})`);
  assert.equal(g4Dropped.markedIndex, g4Dropped.rule.at, 'the entry that belongs to that section');
  assert.notEqual(g4Dropped.entries[g4Dropped.markedIndex], childLabel, 'and the child\u2019s own entry is unmarked');
  assert.equal(g4Dropped.chrome, 0, 'the wash and the line are gone');
  await wait(300);
  const g4Settled = await evaluate(client, () => window.__G.state());
  assert.deepEqual(g4Settled.marks, g4Dropped.marks, 'and it stays there — the re-nest wrote the mark once');
  assert.deepEqual(g4Settled.entries, g4Dropped.entries, 'with the settled numbering unchanged');
  console.log(`G (drags): a content drag held at the bottom edge scrolled the page ${g1Grabbed.scrollY} → ${g1Walked.scrollY}px over ${cross} pointermove(s) with the mark walking "7 D7" → "8 D8" mid-drag; a tree drag scrolled the panel\u2019s list to ${g2Cancelled.panelScrollTop}px holding "4 D4"; a same-depth drop across the reader left one mark on "${g3Dropped.marks[0]}" (was "13 D13": same section, restamped, one slot up in the list); and a re-nest onto the marked row — one row bold, banded, and still marked mid-drag — left one mark on "${g4Dropped.marks[0]}" with "${childLabel}" as its child`);

  console.log('current-section mark: one entry marked deep in nesting ("1.2.1 A21"), moved with the content '
  + '("8 B7"), cleared at the top; a real entry click leaves the clicked entry marked (jump down "8 B7", '
  + 'jump up into "1.2.1 A21") and a wheel nudge after it moves the mark off the click; restating the one '
  + 'landing offset moves both the jump and the mark; at the bottom of a short window a short UNTITLED final '
  + 'section keeps the mark with its heading out of the window ("22 Untitled", '
  + `${bottom.titleTop.toFixed(2)}px from the window top), while a final section too short to reach the line `
  + 'leaves it on the section above ("21 B20"); painted nowhere in the rail, at a narrow viewport, or in the '
  + 'print view');

} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
}
