import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, evaluate, evaluateExpression as evaluateExpr, wait } from './browser.js';

// .scratch/toc-jump-heading-pulse/01: a dependency-free Chromium check for the
// landing cue on a table-of-contents jump. The jsdom suite
// (test/toc-jump-pulse.test.js) proves which heading the cue is armed for, what
// ends it, and what the rule text says. Only here does the cue RUN: a real
// pointer click on a real entry, the browser's own smooth scroll, a real CSS
// animation painting a real box-shadow, and a real animationend that clears it.
// Run with `npm run test:chromium:toc-jump-pulse`.
//
// Blocks:
//   A the cue waits for the jump: while the document is still moving nothing
//     glows, and the class is written just after the jump's LAST scroll event —
//     which is the scroll ending, not the app's own cap, firing
//   B exactly one heading glows: the clicked entry's own, in view, running a
//     real animation (the keyframes' name, the duration, three iterations) and
//     painting a real halo + wash part-way through a cycle
//   C a second click mid-cue moves the cue: the heading that was glowing is
//     plain immediately and the new one lights when its own jump lands
//   D a save taken in the middle of the cue writes bytes with no cue in them
//   E the cue ends itself: once the animation is over the heading is plain
//     again, class and computed style both back to what they were authored
//   F reduced motion, through emulated media: the same click blooms ONCE, not
//     three times, and it still ends
//   G the halo is painted per appearance: the light page glows with a dark
//     halo, the dark page with a raised one, and both are really drawn (rule
//     text alone cannot tell a shorthand the browser dropped from one it kept)
//   H a long jump outlasts any stopwatch: on a 20000px scroll the cue is still
//     unlit well past a second, arrives after the jump's last scroll event, and
//     finds its heading inside the viewport
//   I the cue is not mouse-only: Enter on a focused entry lights its heading

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// The keyframes' cycle count and duration, restated here independently of the
// app: the blocks below fail if the shipped rule moves out from under them, and
// the jsdom style test pins the same numbers as rule text.
const CYCLES = 3;

const page = await openPage({ width: 1280, height: 500 });
const client = page.client;
try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);

  // The fixture: nesting, and enough top-level sections with real bodies that a
  // click on 8 B7 is a long scroll. Built through the app's own renumber pass so
  // the tree's labels are the numbers the entry click resolves.
  const fixture = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    const paragraphs = (t, n) =>
      Array.from({ length: n }, (_, i) => `<p>${t} evidence line ${i + 1}</p>`).join('');
    const open = (t) =>
      `<section class="ev-section"><h2 class="ev-title">${num}<span class="ev-text ev-title-text">${t}</span>`;
    const section = (t, inner) =>
      open(t) + '</h2><div class="ev-body">' + (inner || paragraphs(t, 6)) + '</div></section>';
    const a =
      open('A') + '</h2><div class="ev-body">' + section('A1', paragraphs('A1', 4)) +
      open('A2') + '</h2><div class="ev-body">' + section('A21', paragraphs('A21', 4)) +
      paragraphs('A2', 4) + '</div></section></div></section>';
    let inner = '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">Cued doc</span></h1>' + a;
    for (let i = 1; i <= 10; i++) inner += section('B' + i, paragraphs('B' + i, 6));
    evidence.innerHTML = inner;
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 80));
    window.scrollTo(0, 0);
    return {
      entries: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')].map((e) => e.textContent.trim()),
      overflow: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
  assert.deepEqual(
    fixture.entries,
    ['1 A', '1.1 A1', '1.2 A2', '1.2.1 A21', '2 B1', '3 B2', '4 B3', '5 B4', '6 B5', '7 B6', '8 B7', '9 B8', '10 B9', '11 B10'],
    'the tree is the fixture, nested and numbered',
  );
  assert.ok(fixture.overflow > 2000, `the document really scrolls (${fixture.overflow}px of overflow)`);

  // In-page helpers: what is glowing, how a heading is painted right now, the
  // entry's clickable centre, the smooth scroll followed until it stops, and a
  // class watcher that timestamps every cue write against the jump's last
  // scroll event.
  await evaluate(client, () => {
    window.__jp = {
      writes: [],
      lastScrollAt: null,
      scrollEvents: 0,
      t0: 0,
      wait: (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms))),
      // Restart the watch: one click, one timeline.
      watch: () => {
        window.__jp.writes = [];
        window.__jp.lastScrollAt = null;
        window.__jp.scrollEvents = 0;
        window.__jp.t0 = performance.now();
        if (window.__jp.observer) return true;
        window.__jp.observer = new MutationObserver((records) => {
          for (const record of records) {
            if (record.attributeName !== 'class') continue;
            const h2 = record.target;
            window.__jp.writes.push({
              at: Math.round(performance.now() - window.__jp.t0),
              title: h2.querySelector(':scope > .ev-title-text').textContent,
              on: h2.classList.contains('ev-title-pulse'),
            });
          }
        });
        // Attribute writes only, on the authored tree: the cue is the only thing
        // that writes a class there while this check is running.
        window.__jp.observer.observe(document.getElementById('evidence'), {
          subtree: true,
          attributeFilter: ['class'],
        });
        // Scroll events do not bubble; the capture phase is how the document's
        // own scrolling is told apart from a panel scrolling itself.
        window.addEventListener('scroll', () => {
          window.__jp.scrollEvents += 1;
          window.__jp.lastScrollAt = Math.round(performance.now() - window.__jp.t0);
        }, true);
        return true;
      },
      glowing: () =>
        [...document.querySelectorAll('h2.ev-title.ev-title-pulse')].map(
          (h2) => h2.querySelector(':scope > .ev-title-text').textContent,
        ),
      heading: (title) =>
        [...document.querySelectorAll('#evidence .ev-section')]
          .find((s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === title)
          .querySelector(':scope > h2.ev-title'),
      // How a heading is painted, and the animation behind that painting.
      look: (title) => {
        const h2 = window.__jp.heading(title);
        const style = getComputedStyle(h2);
        const rect = h2.getBoundingClientRect();
        return {
          classed: h2.classList.contains('ev-title-pulse'),
          animationName: style.animationName,
          animationDuration: style.animationDuration,
          animationIterationCount: style.animationIterationCount,
          boxShadow: style.boxShadow,
          backgroundColor: style.backgroundColor,
          top: Math.round(rect.top),
          inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          animations: h2.getAnimations().map((a) => ({
            name: a.animationName,
            playState: a.playState,
            currentTime: Math.round(a.currentTime),
            iterations: a.effect.getComputedTiming().iterations,
            active: a.effect.getComputedTiming().activeIterations ?? null,
          })),
        };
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
      // The smooth scroll an entry click starts, followed until it stops moving.
      settle: () =>
        new Promise((resolve) => {
          let last = window.scrollY;
          let stable = 0;
          let frames = 0;
          (function tick() {
            if (window.scrollY === last) stable++;
            else { stable = 0; last = window.scrollY; }
            if (stable >= 5 || ++frames > 300) {
              return resolve({
                scrollY: window.scrollY,
                scrollEvents: window.__jp.scrollEvents,
                lastScrollAt: window.__jp.lastScrollAt,
              });
            }
            window.requestAnimationFrame(tick);
          })();
        }),
    };
    return true;
  });

  // A real pointer click on a real entry, then the samples taken while the
  // document is still moving.
  const click = async (label) => {
    const box = await evaluateExpr(client, `window.__jp.entryBox(${JSON.stringify(label)})`);
    assert.ok(box.inSlice, `the "${label}" entry is inside the panel's visible slice, so the pointer lands on the entry itself`);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  };

  // A — the cue waits for the jump to land. Two samples taken while the page is
  // still scrolling show nothing glowing and a scroll offset that is still
  // moving; the class is then written just after the jump's last scroll event.
  await evaluate(client, () => window.__jp.watch());
  await click('8 B7');
  const flight = await evaluate(client, async () => {
    const samples = [];
    for (const at of [80, 180]) {
      await window.__jp.wait(at - (performance.now() - window.__jp.t0));
      samples.push({
        at,
        scrollY: window.scrollY,
        glowing: window.__jp.glowing(),
        animation: window.__jp.look('B7').animationName,
      });
    }
    const settled = await window.__jp.settle();
    return { samples, settled, writes: window.__jp.writes };
  });
  assert.ok(
    flight.samples.every((s) => s.glowing.length === 0),
    `nothing glows while the page is still moving (${JSON.stringify(flight.samples.map((s) => [s.at, s.scrollY, s.glowing.length]))})`,
  );
  assert.ok(
    flight.samples[1].scrollY > flight.samples[0].scrollY + 20,
    `the jump really was still in flight between the samples (${flight.samples[0].scrollY} → ${flight.samples[1].scrollY})`,
  );
  assert.ok(
    flight.settled.scrollY - flight.samples[1].scrollY > 300,
    `…and nowhere near landed when the second sample was taken (${flight.samples[1].scrollY} of ${flight.settled.scrollY})`,
  );
  assert.ok(flight.settled.scrollY > 1500, `the click moved the document a long way (${flight.settled.scrollY}px down)`);
  assert.ok(flight.settled.scrollEvents > 5, `the smooth scroll was a run of scroll events (${flight.settled.scrollEvents})`);
  const firstWrite = flight.writes[0];
  assert.ok(firstWrite && firstWrite.on, 'the cue write is the first class write of the jump');
  assert.equal(firstWrite.title, 'B7', 'and it is the clicked entry\'s own heading');
  assert.ok(
    firstWrite.at >= flight.settled.lastScrollAt,
    `the cue is written after the jump's last scroll event (${firstWrite.at}ms ≥ ${flight.settled.lastScrollAt}ms), not at the click`,
  );
  assert.ok(
    firstWrite.at - flight.settled.lastScrollAt < 150,
    `…and it follows the scrolling within ${firstWrite.at - flight.settled.lastScrollAt}ms — the scroll ending triggers it, not the app's cap`,
  );

  // B — exactly one heading glows, in view, and it is a real animation whose
  // paint is sampled part-way through a cycle.
  const cue = await evaluate(client, async () => {
    const start = window.__jp.look('B7');
    // Sample the paint across the first cycle and keep the most haloed frame:
    // at a cycle's edges the halo is at zero by design.
    let best = null;
    for (let i = 0; i < 12; i++) {
      await window.__jp.wait(45);
      const look = window.__jp.look('B7');
      if (look.boxShadow !== 'none' && (!best || best.boxShadow === 'none')) best = look;
      if (look.animationName === 'none') break;
    }
    return { start, best, glowing: window.__jp.glowing(), cycles: start.animations[0]?.iterations };
  });
  assert.equal(cue.start.classed, true, 'the heading carries the cue');
  assert.equal(cue.start.animationName, 'ev-title-pulse-glow', 'the keyframes named in the stylesheet are running');
  assert.deepEqual(
    cue.glowing,
    ['B7'],
    'exactly one heading glows — and it is the one the entry named, with its own children untouched',
  );
  assert.ok(cue.start.inViewport, `the glowing heading is on screen (${cue.start.top}px from the top of the window)`);
  assert.equal(cue.start.animationDuration, '0.8s', 'the cycle length the rule text declares');
  assert.equal(cue.cycles, CYCLES, `the animation runs ${CYCLES} cycles`);
  assert.ok(
    cue.start.animations.length === 1 && cue.start.animations[0].playState === 'running',
    `a real running animation (${JSON.stringify(cue.start.animations)})`,
  );
  assert.ok(cue.best, 'the halo is really painted part-way through a cycle');
  assert.notEqual(cue.best.boxShadow, 'none');
  assert.notEqual(cue.best.backgroundColor, 'rgba(0, 0, 0, 0)');

  // C — a second click mid-cue moves the cue, while the first one is still
  // running: the heading that was glowing is plain again the moment the new jump
  // is armed, and the new heading lights only when its own jump lands.
  const moved = await evaluate(client, () => ({ still: window.__jp.glowing() }));
  assert.deepEqual(moved.still, ['B7'], 'the first cue is still running when the next entry is clicked');
  await click('1.2.1 A21');
  const during = await evaluate(client, () => ({
    glowing: window.__jp.glowing(),
    was: window.__jp.look('B7'),
    next: window.__jp.look('A21'),
    scrollY: window.scrollY,
  }));
  assert.deepEqual(
    during.glowing,
    [],
    'the old heading stopped glowing at once, and the new one has not started yet',
  );
  assert.equal(during.was.animationName, 'none', 'the heading that was glowing is running nothing any more');
  assert.equal(during.next.classed, false, 'the jumped-to heading is not lit while its page is still moving');
  assert.ok(during.scrollY > 1000, `the jump back up is still in flight (${during.scrollY}px)`);
  const landed = await evaluate(client, async () => {
    const settled = await window.__jp.settle();
    return { settled, glowing: window.__jp.glowing(), look: window.__jp.look('A21'), was: window.__jp.look('B7') };
  });
  assert.deepEqual(landed.glowing, ['A21'], 'the new heading glows when its own jump lands');
  assert.ok(landed.look.inViewport, 'and it is on screen');
  assert.deepEqual(landed.was.classed, false, 'the heading of the jump that was abandoned stayed plain');

  // D — a save taken in the middle of the cue carries no cue.
  const saving = await evaluate(client, async () => {
    const saved = window.__evidence.serialize();
    const doc = new DOMParser().parseFromString(saved, 'text/html');
    return {
      glowing: window.__jp.glowing(),
      cued: [...doc.querySelectorAll('h2.ev-title')].filter((h2) => h2.classList.contains('ev-title-pulse')).length,
      classes: [...doc.querySelectorAll('#evidence h2')].map((h2) => h2.getAttribute('class')),
    };
  });
  assert.deepEqual(saving.glowing, ['A21'], 'the cue really is running while the save happens');
  assert.equal(saving.cued, 0, 'the saved document carries no cue');
  assert.deepEqual(
    [...new Set(saving.classes)],
    ['ev-title'],
    'and every saved heading is exactly as authored',
  );

  // E — the cue ends by itself: no JS timer, just the animation's own end.
  const after = await evaluate(client, async () => {
    const atStart = { look: window.__jp.look('A21'), scrollY: window.scrollY };
    for (let i = 0; i < 60; i++) {
      if (window.__jp.look('A21').animationName === 'none') break;
      await window.__jp.wait(100);
    }
    return { start: atStart, look: window.__jp.look('A21'), glowing: window.__jp.glowing(), scrollY: window.scrollY };
  });
  assert.deepEqual(after.glowing, [], 'the glow is over without the reader doing anything');
  assert.equal(after.look.classed, false, 'the trigger class is gone');
  assert.equal(after.look.animationName, 'none', 'and the heading is running nothing');
  assert.equal(after.look.boxShadow, 'none', 'no halo left');
  assert.equal(after.look.backgroundColor, 'rgba(0, 0, 0, 0)', 'no wash left');
  assert.equal(after.scrollY, after.start.scrollY, 'the document did not move while the cue ran');

  // F — reduced motion: one bloom, not three, and it still ends (which is what
  // removes the trigger — `animation: none` would leave the class stuck on).
  await client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await evaluate(client, () => window.__jp.watch());
  await click('3 B2');
  const reduced = await evaluate(client, async () => {
    const settled = await window.__jp.settle();
    const look = window.__jp.look('B2');
    for (let i = 0; i < 40; i++) {
      if (window.__jp.look('B2').animationName === 'none') break;
      await window.__jp.wait(100);
    }
    return { settled, look, ended: window.__jp.look('B2'), glowing: window.__jp.glowing() };
  });
  assert.deepEqual(reduced.glowing, [], 'the single bloom ends on its own too');
  assert.equal(reduced.look.classed, true, 'the cue ran under reduced motion');
  assert.equal(
    reduced.look.animationIterationCount,
    '1',
    `once, not ${CYCLES} times (${reduced.look.animationIterationCount}) — the flash is what reduced motion asks away, not the cue`,
  );
  assert.equal(reduced.ended.animationName, 'none', 'and it cleared itself');
  await client.send('Emulation.setEmulatedMedia', { features: [] });

  // G — the halo per appearance: the light page glows with a dark halo, the dark
  // page with a raised one, and both are really drawn. Rule text cannot tell a
  // shorthand the browser dropped from one it kept, and a token pointed at the
  // wrong appearance still reads as valid CSS — so the painted colour is read
  // back, at the fullest point of a cycle.
  const framesOf = async (label, title) => {
    await click(label);
    await evaluate(client, () => window.__jp.settle());
    return evaluateExpr(
      client,
      `(async () => {
        const frames = [];
        for (let i = 0; i < 16; i++) {
          const look = window.__jp.look(${JSON.stringify(title)});
          if (look.animationName === 'none') break;
          frames.push({ boxShadow: look.boxShadow, backgroundColor: look.backgroundColor });
          await window.__jp.wait(40);
        }
        return frames;
      })()`,
    );
  };
  // The colour of a painted box-shadow shorthand: "rgba(r, g, b, a) 0px 0px …".
  const colourOf = (shorthand) => {
    const m = /^(?:[a-z]+\s+)?rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(shorthand);
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  // The frame where the halo is widest — a cycle's edges are transparent by
  // design, so the peak is what says whether the glow is painted at all.
  const peakOf = (frames) => {
    let peak = null;
    for (const frame of frames) {
      const colour = colourOf(frame.boxShadow);
      const wash = colourOf(frame.backgroundColor);
      if (!colour || colour.a === 0) continue;
      if (!peak || colour.a > peak.colour.a) peak = { ...frame, colour, wash };
    }
    return peak;
  };
  const halos = {
    light: peakOf(await framesOf('5 B4', 'B4')),
    dark: null,
  };
  await evaluate(client, () => document.getElementById('theme-toggle').click());
  await wait(120);
  halos.dark = peakOf(await framesOf('6 B5', 'B5'));

  for (const [appearance, limit] of [['light', 128], ['dark', 128]]) {
    const halo = halos[appearance];
    assert.ok(halo, `the ${appearance} appearance paints a halo at some point in a cycle`);
    assert.notEqual(halo.boxShadow, 'none', `the ${appearance} box-shadow is not dropped`);
    assert.ok(halo.colour.a > 0.1, `the ${appearance} halo is opaque enough to see (${halo.colour.a})`);
    assert.ok(
      halo.colour.r === halo.colour.g && halo.colour.g === halo.colour.b,
      `the ${appearance} halo is a neutral grey, not an accent colour (${halo.boxShadow})`,
    );
    assert.ok(
      (appearance === 'light' ? halo.colour.r < limit : halo.colour.r > limit),
      `the ${appearance} page glows against its own surface (${halo.colour.r} vs a limit of ${limit})`,
    );
    assert.ok(halo.wash && halo.wash.a > 0.02, `the ${appearance} wash is painted (${halo.backgroundColor})`);
    assert.ok(
      halo.wash.r === halo.wash.g && halo.wash.g === halo.wash.b,
      `the ${appearance} wash is neutral too (${halo.backgroundColor})`,
    );
  }
  assert.ok(
    halos.dark.colour.r > halos.light.colour.r,
    `the dark page's halo is the raised one, not the light page's shade (${halos.light.colour.r} → ${halos.dark.colour.r})`,
  );
  await evaluate(client, () => document.getElementById('theme-toggle').click());

  // H — the long jump. A wait counted from the click is a deadline the jump has
  // to beat, and this one beats it: measured here, a smooth scroll this long is
  // still moving a second and a half on, so a fixed cap would have lit the cue
  // with the heading far below the viewport — the glow nobody sees. The wait is
  // restarted by the page's own scrolling, so the cue arrives when the page
  // stops, on a heading that is actually on screen.
  const deep = await evaluate(client, async () => {
    const evidence = document.getElementById('evidence');
    const num = '<span class="ev-num"></span>';
    const paragraphs = (t) =>
      Array.from({ length: 8 }, (_, i) => `<p>${t} evidence line ${i + 1}</p>`).join('');
    let extra = '';
    for (let i = 20; i < 60; i++) {
      extra += `<section class="ev-section"><h2 class="ev-title">${num}` +
        `<span class="ev-text ev-title-text">L${i}</span></h2>` +
        `<div class="ev-body">${paragraphs('L' + i)}</div></section>`;
    }
    evidence.insertAdjacentHTML('beforeend', extra);
    window.__evidence.renumber();
    await new Promise((r) => setTimeout(r, 200));
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 200));
    // The panel is its own scrollport: bring the last entry into its slice so a
    // real pointer can land on it.
    const panel = document.getElementById('toc-panel');
    panel.scrollTop = panel.scrollHeight;
    await new Promise((r) => setTimeout(r, 200));
    return {
      overflow: document.documentElement.scrollHeight - window.innerHeight,
      label: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')].pop().textContent.trim(),
      title: 'L59',
    };
  });
  assert.ok(deep.overflow > 12000, `the document is long enough to outrun any plausible cap (${deep.overflow}px)`);

  await evaluate(client, () => window.__jp.watch());
  await click(deep.label);
  const long = await evaluateExpr(
    client,
    `(async () => {
      const samples = [];
      for (const at of [300, 700, 1100]) {
        await window.__jp.wait(at - (performance.now() - window.__jp.t0));
        samples.push({ at, scrollY: window.scrollY, glowing: window.__jp.glowing() });
      }
      const settled = await window.__jp.settle();
      return {
        samples,
        settled,
        writes: window.__jp.writes,
        look: window.__jp.look(${JSON.stringify(deep.title)}),
      };
    })()`,
  );

  const midflight = long.samples.map((s) => `${s.at}ms:${s.scrollY}px:${s.glowing.length}`).join(' ');
  assert.ok(
    long.samples.every((s) => s.glowing.length === 0),
    `still nothing glowing part-way through the jump (${midflight})`,
  );
  assert.ok(
    long.samples[2].scrollY > long.samples[0].scrollY + 1000,
    `and the page was still travelling the whole time (${long.samples[0].scrollY} → ${long.samples[2].scrollY})`,
  );
  assert.ok(
    long.settled.lastScrollAt > 1100,
    `the jump outlasted a second stopwatch (${long.settled.lastScrollAt}ms to its last scroll event)`,
  );
  assert.deepEqual(
    long.writes.filter((w) => w.title === deep.title).map((w) => [w.title, w.on]),
    [[deep.title, true]],
    'one class write on the jumped-to heading, and it turns the cue on',
  );
  assert.deepEqual(
    long.writes.filter((w) => w.on && w.title !== deep.title),
    [],
    `and nothing else was lit on the way (${JSON.stringify(long.writes)})`,
  );
  const landingWrite = long.writes.find((w) => w.title === deep.title && w.on);
  assert.ok(
    landingWrite.at >= long.settled.lastScrollAt,
    `the cue was written after the scrolling stopped (${landingWrite.at}ms ≥ ${long.settled.lastScrollAt}ms) — not on a deadline counted from the click`,
  );
  assert.ok(
    landingWrite.at - long.settled.lastScrollAt < 250,
    `and it arrived as the page stopped, not long after (${landingWrite.at - long.settled.lastScrollAt}ms later)`,
  );
  assert.ok(long.look.classed, 'the heading is glowing where the jump landed');
  assert.ok(
    long.look.top >= 0 && long.look.top < 500,
    `inside the viewport, so a reader sees it (heading top at ${long.look.top}px)`,
  );

  // I — the keyboard. The entries are buttons, so Enter activates one and the
  // same branch runs; the affordance must not need a pointer. The panel scrolls
  // to reveal the focused entry, which is a scrollport that is not the document.
  const focused = await evaluate(client, () => {
    const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
    const index = entries.length - 2; // near where the page already is
    const entry = entries[index];
    entry.focus();
    // The entry the panel lists for a section, and that section's own heading,
    // are the same item in document order — that is how the jump resolves it.
    const section = [...document.querySelectorAll('#evidence .ev-section')][index];
    return {
      label: entry.textContent.trim(),
      title: section.querySelector(':scope > .ev-title > .ev-title-text').textContent,
      isFocused: document.activeElement === entry,
    };
  });
  assert.ok(focused.isFocused, `the "${focused.label}" entry really has keyboard focus`);
  await evaluate(client, () => window.__jp.watch());
  for (const type of ['keyDown', 'keyUp']) {
    await client.send('Input.dispatchKeyEvent', {
      type,
      key: 'Enter',
      code: 'Enter',
      text: type === 'keyDown' ? '\r' : '',
      unmodifiedText: type === 'keyDown' ? '\r' : '',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  }
  const keyed = await evaluateExpr(
    client,
    `(async () => {
      const title = ${JSON.stringify(focused.title)};
      const settled = await window.__jp.settle();
      return {
        settled,
        glowing: window.__jp.glowing(),
        writes: window.__jp.writes.filter((w) => w.title === title),
        look: window.__jp.look(title),
      };
    })()`,
  );
  assert.deepEqual(
    keyed.glowing,
    [focused.title],
    `Enter on the focused "${focused.label}" entry lit its own heading (${JSON.stringify(keyed.glowing)})`,
  );
  assert.deepEqual(
    keyed.writes.map((w) => w.on),
    [true],
    'written once, on — and after the panel finished revealing the focused entry',
  );
  assert.ok(keyed.look.classed, 'the cue is running under a keyboard jump');

  console.log('Chromium TOC jump landing-cue check passed');
} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
}
