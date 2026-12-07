// .scratch/auto-save/06b — a write that comes due during a drag, in a real page.
//
// The portable suite (test/auto-save-drag-blocker.test.js) pins the whole rule — a due write held
// by a drag in progress is a *pending write*, it runs the instant the drag ends with no new delay,
// it runs once, a cancelled drag ends the block just as a drop does, a leaf row, a whole section
// and a TOC entry each hold, and an open toolbox, an open panel or a focused field hold nothing.
// What only a real page can say is the half jsdom has no part in: a drag through real layout.
//
//   A the drag is the app's own, over real geometry: the drop line is painted with a box of its
//     own in the body the pointer is over, the row is dimmed where it stands, and the app's own
//     "a drag owns the page" state is up — the state the blocker reads, not one written for a check;
//   B a write whose idle delay ran out while the pointer held a row mid-air never happened: no
//     writer opened, and the Save button still said the change was unwritten;
//   C the release writes — at once, once, and with the moved row in the new section's body in the
//     bytes it wrote, with none of the drag's marks among them;
//   D a quiet page after that is quiet: another idle delay of nothing and the file was not touched
//     again, so a released blocker earned no write of its own and the schedule is not a heartbeat;
//   E a TOC entry dragged through the real tree holds the same way and releases the same way, and
//     the bytes carry the section re-nested where the entry was dropped;
//   F a drag cancelled with a real Escape key ends the block too: nothing moved, and the held write
//     still ran.
//
// Timing is the page's own, through the two numbers the app publishes for being shortened (Seam 2).
// Each "at once" claim below is a bound measured in the page's clock from the instant it felt the
// release, and each bound is well under the idle delay that page was given. That is what makes it a
// claim rather than a stopwatch: the easy way to get this rule right is to start a fresh idle delay
// when a drag ends, and every bound here catches that — as does the wait in D, which is longer than
// the delay the page was holding and would report a late write as a second one. No native folder dialog is opened
// anywhere: the page is handed a folder stand-in before it boots, exactly as the Auto-save schedule's
// browser check hands it one, and that stand-in records the instant each writer opened and closed.
//
// Run with `npm run test:chromium:auto-save-drag-blocker`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// The idle delay the page is told to use for each block, and how long the drag is then held past
// it. `LATEST_AFTER_RELEASE` is what a released blocker has to produce the write within: it is far
// shorter than the delay the page was given, so a schedule that treated the end of the drag as the
// start of a new idle delay — the easy way to get this wrong — would miss it entirely.
const DROP = { idle: 3000, hold: 3600, latestAfterRelease: 1500 };
const TOC = { idle: 1500, hold: 2100, latestAfterRelease: 1200 };

// The folder-picker stand-in, installed before the app boots — the Auto-save schedule's browser
// check's, kept to what this one reads: the asks, the bytes of each file, and the instant every
// writer opened and closed, so "nothing was written while the hand was on the page" is a fact about
// the folder and not about a flag inside the app.
const FOLDER_STAND_IN = `(() => {
  const written = new Map();
  const asks = [];
  const writes = [];
  const reading = () => {
    const save = document.getElementById('save-btn');
    return save ? [save.textContent, save.classList.contains('has-unsaved-changes')] : null;
  };
  const fileHandle = (name) => ({
    name: name,
    kind: 'file',
    async createWritable() {
      const entry = { name: name, openedAt: Date.now(), page: reading(), text: '', closedAt: null };
      writes.push(entry);
      let text = '';
      return {
        async write(chunk) { text += String(chunk); written.set(name, text); entry.text = text; },
        async close() {
          written.set(name, text);
          entry.text = text;
          entry.closedAt = Date.now();
        },
      };
    },
  });
  const folderHandle = {
    name: 'chosen-by-the-author',
    kind: 'directory',
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(name) { return fileHandle(name); },
    async getDirectoryHandle(name) {
      return { name: name, kind: 'directory', async getFileHandle(n) { return fileHandle(n); } };
    },
  };
  const alerts = [];
  window.alert = (message) => { alerts.push(String(message)); };
  window.__folder = { asks: asks, written: written, writes: writes, alerts: alerts };
  window.showDirectoryPicker = (options) => {
    asks.push({
      options: options,
      fromAGesture: Boolean(navigator.userActivation && navigator.userActivation.isActive),
    });
    return Promise.resolve(folderHandle);
  };
  const store = new Map();
  let created = false;
  Object.defineProperty(window, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        const request = {};
        Promise.resolve().then(() => {
          request.result = {
            createObjectStore() { return {}; },
            close() {},
            transaction() {
              return {
                objectStore() {
                  return {
                    get(key) {
                      const r = {};
                      Promise.resolve().then(() => { r.result = store.get(key); r.onsuccess(); });
                      return r;
                    },
                    put(value, key) {
                      const r = {};
                      Promise.resolve().then(() => { store.set(key, value); r.onsuccess(); });
                      return r;
                    },
                  };
                },
              };
            },
          };
          if (!created) { created = true; request.onupgradeneeded(); }
          request.onsuccess();
        });
        return request;
      },
    },
  });
  window.__folder.store = store;
})()`;

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/** One real key, sent through the browser to whatever the page has focused. */
async function pressKey({ key, code, keyCode }) {
  const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'rawKeyDown' });
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  await wait(80);
}
const pressEscape = () => pressKey({ key: 'Escape', code: 'Escape', keyCode: 27 });

/** A real pointer click at the centre of a viewport box. */
async function clickAt(box) {
  const x = Math.round((box.left + box.right) / 2);
  const y = Math.round((box.top + box.bottom) / 2);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await wait(150);
}

/** Page-side helpers, installed once the app is up. Each closes over nothing from this module. */
async function installHelpers() {
  await page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    window.__box = (selector) => {
      const el = document.querySelector(selector);
      return el ? box(el) : null;
    };
    window.__ab = {
      pointer: (type, target, x, y, pointerId) => target.dispatchEvent(new PointerEvent(type, {
        pointerId, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
        clientX: x, clientY: y, bubbles: true, cancelable: true,
      })),
      center: (rect) => ({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }),
      box,
      titleOf: (section) =>
        section.querySelector(':scope > .ev-title > .ev-title-text').textContent,
      sectionByTitle: (title) =>
        [...document.querySelectorAll('#evidence .ev-section')]
          .find((s) => window.__ab.titleOf(s) === title),
      bodyOf: (section) => section.querySelector(':scope > .ev-body'),
      // The app's own reading of whether a drag owns the page — the state the blocker is built on,
      // plus what the drag has painted: a dimmed thing, and the drop line's real box.
      dragState: () => {
        const line = document.querySelector('.ev-drop-line');
        const lineSection = line && line.closest('.ev-section')
          ? window.__ab.titleOf(line.closest('.ev-section')) : null;
        return {
          ownsPage: document.body.classList.contains('ev-dragging-active'),
          dimmed: document.querySelectorAll('.ev-dragging').length,
          line: line
            ? { box: window.__ab.box(line), inSection: lineSection, inTree: Boolean(line.closest('#toc-tree')) }
            : null,
        };
      },
    };
    // Shorten the page's own schedule from inside the page. The shared harness's evaluate calls the
    // function it is handed with no arguments, so every number below is written into the source.
    window.__setDelays = (idle, ceiling) => {
      window.__evidence.autoSaveIdleDelay = idle;
      window.__evidence.autoSaveCeilingDelay = ceiling;
      return { idle: window.__evidence.autoSaveIdleDelay, ceiling: window.__evidence.autoSaveCeilingDelay };
    };
    window.__saveState = () => {
      const button = document.getElementById('save-btn');
      return [button.textContent, button.classList.contains('has-unsaved-changes'), button.disabled];
    };
    window.__autoSave = () => {
      const controls = [...document.querySelectorAll('#auto-save-toggle')];
      const control = controls[0] || null;
      return {
        count: controls.length,
        checked: control ? control.checked : null,
        disabled: control ? control.disabled : null,
        box: control ? box(control) : null,
      };
    };
    window.__schedule = () => ({
      idle: window.__evidence.autoSaveIdleDelay,
      ceiling: window.__evidence.autoSaveCeilingDelay,
      file: location.pathname.split('/').pop(),
    });
    window.__writes = () => ({
      count: window.__folder.writes.length,
      names: [...window.__folder.written.keys()],
      bytes: window.__folder.written.get(location.pathname.split('/').pop()) || '',
      asks: window.__folder.asks.length,
    });
    // The starting document, in the app's own authored form, then moved through the app's own
    // move primitive twice — to the end and back — so the app stamps it with its chrome the same way
    // a hand's edit would (the same fixture trick the tree drag's browser check uses).
    window.__fixture = async () => {
      const section = (title, body) =>
        '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
        + title + '</span></h2><div class="ev-body">' + body + '</div></section>';
      const comment = (text) =>
        '<div class="ev-comment"><span class="ev-text ev-comment-text">' + text + '</span></div>';
      const evidence = document.getElementById('evidence');
      evidence.innerHTML =
        '<h1 class="ev-doc-title"><span class="ev-text ev-title-text">Checkout evidence</span></h1>'
        + section('Alpha', comment('Card declined'))
        + section('Beta', comment('Checkout worked'));
      evidence.querySelector(':scope > .ev-section');
      const first = evidence.querySelector(':scope > .ev-section');
      window.__evidence.moveElement(first, evidence, null);
      const last = [...evidence.querySelectorAll(':scope > .ev-section')].pop();
      window.__evidence.moveElement(last, evidence, evidence.querySelector(':scope > .ev-section'));
      await new Promise((r) => setTimeout(r, 80));
      return [...evidence.querySelectorAll(':scope > .ev-section')]
        .map((s) => window.__ab.titleOf(s));
    };
    // Press the last comment row's handle, cross the app's ~4px threshold, and keep the drag in
    // flight. The row is the one the author just added, wherever the toolbox put it.
    window.__pressLastComment = (pointerId) => {
      const rows = [...document.querySelectorAll('#evidence .ev-comment')];
      const handle = rows[rows.length - 1].querySelector('.ev-drag-handle');
      const start = window.__ab.center(window.__ab.box(handle));
      window.__ab.pointer('pointerdown', handle, start.x, start.y, pointerId);
      window.__ab.pointer('pointermove', document, start.x + 16, start.y + 16, pointerId);
      return start;
    };
    // Move the held pointer to the middle of a section's own body: hit-testing there is the app's,
    // and the gap it finds is the one the drop line is painted in.
    window.__hoverBodyOf = (title, pointerId) => {
      const rect = window.__ab.box(window.__ab.bodyOf(window.__ab.sectionByTitle(title)));
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      window.__ab.pointer('pointermove', document, x, y, pointerId);
      return { x, y };
    };
    // Move the held pointer onto an entry's right-hand band — the tree's "become a subsection" band.
    window.__hoverBandOf = (entryNumber, pointerId) => {
      const entry = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
        .find((e) => e.textContent.trim().startsWith(entryNumber + ' '));
      const rect = window.__ab.box(entry);
      const x = Math.round(rect.right - 20);
      const y = Math.round(rect.top + rect.height / 2);
      window.__ab.pointer('pointermove', document, x, y, pointerId);
      return { x, y };
    };
    // Let go, and mark the moment the page itself felt the release: every "at once" bound below is
    // measured from this, in the page's own clock.
    window.__release = (pointerId) => {
      window.__releasedAt = Date.now();
      window.__ab.pointer('pointerup', document, 0, 0, pointerId);
      return window.__releasedAt;
    };
    window.__mark = (name) => { window[name] = Date.now(); return window[name]; };
    return true;
  });
}

async function main() {
  try {
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: FOLDER_STAND_IN });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await wait(500);
    await installHelpers();

    // ---- A: the real page, its own numbers, and a real drag over real geometry ----------------
    const schedule = await page.evaluate(() => window.__schedule());
    assert.equal(schedule.idle, 15000,
      'the page a real author gets holds a write for 15 seconds of quiet — and that is the delay '
      + 'this check shortens rather than waits on');
    assert.equal(schedule.ceiling, 60000, 'and 60 seconds after the document went unsaved');

    assert.deepEqual(await page.evaluate(() => window.__fixture()), ['Alpha', 'Beta'],
      'the page holds the two-section document this check drags through');

    // The Contents panel ships open, but a page that was last read collapsed is not much use for a
    // tree drag — so it is opened with a real click if it stands collapsed.
    if (await page.evaluate(() =>
      document.getElementById('toc-panel').classList.contains('toc-collapsed'))) {
      await clickAt(await page.evaluate(() => window.__box('#toc-toggle')));
      await wait(250);
    }
    const stamped = await page.evaluate(() => ({
      entries: [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
        .map((e) => e.textContent.trim()),
      handles: document.querySelectorAll('#evidence .ev-drag-handle').length,
      rows: document.querySelectorAll('#evidence .ev-comment').length,
      panel: (() => {
        const tree = document.getElementById('toc-tree');
        const b = tree.getBoundingClientRect();
        return { width: Math.round(b.width), height: Math.round(b.height) };
      })(),
    }));
    assert.deepEqual(stamped.entries.map((e) => e.replace(/^[\d.]+\s*/, '')), ['Alpha', 'Beta'],
      `the tree lists both sections — ${JSON.stringify(stamped.entries)}`);
    assert.ok(stamped.rows === 2 && stamped.handles >= stamped.rows,
      `and every one of the document's ${stamped.rows} comment rows has a drag handle to grab `
      + `(${stamped.handles})`);
    assert.ok(stamped.panel.width > 0 && stamped.panel.height > 0,
      `the tree is on screen, ${stamped.panel.width}×${stamped.panel.height}px — the entries block E `
      + 'drags have real geometry to be pressed at');

    // Shorten the schedule before anything is armed, then tick Auto-save with a real click: the
    // folder is chosen there and then, and the fixture the page was built from is written once.
    assert.deepEqual(await page.evaluate(() => window.__setDelays(3000, 600000)),
      { idle: 3000, ceiling: 600000 },
      'the page\'s own schedule is shortened to a 3000ms idle delay — through the two numbers the app '
      + 'publishes for exactly this, not by waiting on the real ones');
    const control = await page.evaluate(() => window.__autoSave());
    assert.equal(control.checked, false, 'the page loads with Auto-save off');
    await clickAt(control.box);
    await wait(400);
    assert.equal((await page.evaluate(() => window.__autoSave())).checked, true,
      'a real click on the control ticks it');
    const afterTick = await page.evaluate(() => window.__writes());
    assert.deepEqual([afterTick.count, afterTick.names, afterTick.asks],
      [1, [schedule.file], 1],
      'the tick chose the folder once and wrote the document once, so everything below is a write '
      + 'nobody asked for');
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Saved', false, false],
      'and the document starts clean');

    // The author adds a comment row — a real click on the end-of-document toolbox's + comment — and
    // that change arms the delay. Then they grab the new row's handle and take it towards Alpha.
    await clickAt(await page.evaluate(
      () => window.__box('#evidence > [data-add-toolbox] button[data-action="add-comment"]')));
    const added = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#evidence .ev-comment')];
      const fresh = rows[rows.length - 1];
      const text = fresh.querySelector('.ev-comment-text');
      text.textContent = 'Dragged row';
      return rows.length;
    });
    assert.equal(added, 3, 'the page has the new comment row to drag');
    await wait(60); // let the app's own unsaved-changes pass see the change before the drag starts
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Save!', true, false],
      'and the change stands unsaved as the author reaches for its handle');

    const start = await page.evaluate(() => window.__pressLastComment(41));
    const target = await page.evaluate(() => window.__hoverBodyOf('Alpha', 41));
    await wait(120);

    const held = await page.evaluate(() => window.__ab.dragState());
    assert.equal(held.ownsPage, true,
      'the app itself says a drag owns the page — the state the blocker reads is the app\'s own');
    assert.ok(held.dimmed >= 1, 'and the row is dimmed where it stands');
    assert.ok(held.line, 'the drag has painted a drop line');
    assert.equal(held.line.inSection, 'Alpha',
      'in the section the pointer is over — real hit-testing, not a stubbed gap');
    assert.ok(held.line.box.width > 0 && held.line.box.height > 0,
      `and it is painted: a box of its own, ${Math.round(held.line.box.width)}×`
      + `${Math.round(held.line.box.height)}px in the real page`);
    assert.ok(start.x > 0 && start.y > 0, 'the handle press landed on a real box');
    assert.ok(target.x > 0 && target.y > 0,
      `and the pointer was carried to ${target.x},${target.y} inside Alpha's body`);

    // ---- B: the delay runs out mid-air, and nothing is written -------------------------------
    await wait(DROP.hold);
    const midDrag = await page.evaluate(() => window.__writes());
    assert.equal(midDrag.count, 1,
      `the ${DROP.idle}ms idle delay ran out while the row was in the air and no writer opened: `
      + 'the app does not write while the author is holding something');
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Save!', true, false],
      'and the Save button is still telling the author the change is unwritten');
    assert.equal((await page.evaluate(() => window.__ab.dragState())).ownsPage, true,
      'the drag is still in flight, still holding the write');

    // ---- C: the release writes, at once, once, with the moved row in it ----------------------
    await page.evaluate(() => window.__release(41));
    const released = await page.evaluate(() => {
      const alpha = window.__ab.sectionByTitle('Alpha');
      const texts = [...window.__ab.bodyOf(alpha).querySelectorAll('.ev-comment-text')]
        .map((t) => t.textContent);
      return {
        inAlpha: texts.includes('Dragged row'),
        ownsPage: document.body.classList.contains('ev-dragging-active'),
        line: document.querySelector('.ev-drop-line'),
        dimmed: document.querySelectorAll('.ev-dragging').length,
      };
    });
    assert.equal(released.inAlpha, true, 'the drop moved the row into Alpha');
    assert.equal(released.ownsPage, false, 'and the page is the author\'s again');
    assert.equal(released.line, null, 'with no drop line left painted');
    assert.equal(released.dimmed, 0, 'and nothing left dimmed');

    let wrote = null;
    for (let attempt = 0; attempt < Math.ceil(DROP.latestAfterRelease / 100) && !wrote; attempt++) {
      await wait(100);
      const seen = await page.evaluate(() => window.__writes());
      if (seen.count > 1) wrote = seen;
    }
    assert.ok(wrote,
      `the held write ran within ${DROP.latestAfterRelease}ms of the release — with no new delay: the `
      + `page was given a ${DROP.idle}ms idle delay, so an Auto-save that treated the end of the drag `
      + 'as the start of a fresh one had written nothing at all by now');
    const late = await page.evaluate(() => window.__folder.writes[1].closedAt - window.__releasedAt);
    assert.ok(late >= 0 && late <= DROP.latestAfterRelease,
      `the write's own writer closed ${late}ms after the release: inside the bound above, and far `
      + `short of the ${DROP.idle}ms idle delay the page was still holding`);
    const write = await page.evaluate(() => window.__folder.writes[1]);
    assert.equal(write.name, schedule.file, 'and it is the document\'s own file, not a copy');
    assert.deepEqual(write.page, ['Saving...', true],
      'at the instant the writer opened the Save button read Saving…, as it does for a save the '
      + 'author asked for');

    const saved = await page.evaluate(() => {
      const doc = new DOMParser().parseFromString(
        window.__folder.written.get(location.pathname.split('/').pop()), 'text/html');
      doc.querySelectorAll('script, style').forEach((node) => node.remove());
      return doc.documentElement.outerHTML;
    });
    const savedAlpha = await page.evaluate(() => {
      const doc = new DOMParser().parseFromString(
        window.__folder.written.get(location.pathname.split('/').pop()), 'text/html');
      doc.querySelectorAll('script, style').forEach((node) => node.remove());
      const alpha = [...doc.querySelectorAll('#evidence .ev-section')].find(
        (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      return [...alpha.querySelectorAll('.ev-comment-text')].map((t) => t.textContent);
    });
    assert.ok(savedAlpha.includes('Dragged row'),
      'the bytes the held write produced carry the row in the section it was dropped into');
    assert.ok(savedAlpha.includes('Card declined'), 'and everything that was there already');
    assert.ok(!saved.includes('ev-dragging'), 'no dimmed-row mark of the drag in the file');
    assert.ok(!saved.includes('ev-drop-line'), 'no drop-line markup in the file');

    // ---- D: one write for the whole affair, and nothing after it ------------------------------
    await wait(DROP.idle + 600);
    const settled = await page.evaluate(() => window.__writes());
    assert.equal(settled.count, 2,
      'a whole idle delay of quiet past the drop and the file was not touched again: a released '
      + 'blocker earns no write of its own, and Auto-save is not a heartbeat');
    assert.deepEqual(settled.names, [schedule.file], 'the folder still holds only the document');
    assert.equal(settled.asks, 1,
      'and the session has opened one folder dialog in total — the author\'s click (D8)');

    // ---- E: a TOC entry dragged through the real tree holds and releases the same way ---------
    assert.deepEqual((await page.evaluate(() => window.__setDelays(1500, 600000))).idle, 1500,
      'and the idle delay is shortened again, to 1500ms, for the tree drag');
    await clickAt(await page.evaluate(
      () => window.__box('#evidence > [data-add-toolbox] button[data-action="add-comment"]')));
    await wait(60);
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Save!', true, false],
      'a new change, unsaved, with the schedule running from it');

    const tocRows = await page.evaluate(() => {
      const entry = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')]
        .find((e) => e.textContent.trim().startsWith('2 '));
      const start = window.__ab.center(window.__ab.box(entry));
      window.__ab.pointer('pointerdown', entry, start.x, start.y, 42);
      window.__ab.pointer('pointermove', document, start.x + 16, start.y + 16, 42);
      return window.__hoverBandOf('1', 42); // Alpha's right-hand band: become a subsection
    });
    await wait(120);
    const tocHeld = await page.evaluate(() => window.__ab.dragState());
    assert.equal(tocHeld.ownsPage, true, 'the tree drag owns the page in the app\'s own state');
    assert.ok(tocHeld.line && tocHeld.line.inTree,
      `and its drop line is painted in the tree (at ${tocRows.x},${tocRows.y})`);

    await wait(TOC.hold);
    assert.equal((await page.evaluate(() => window.__writes())).count, 2,
      `the ${TOC.idle}ms delay ran out with a TOC entry in the air, and nothing was written`);

    await page.evaluate(() => window.__release(42));
    const nested = await page.evaluate(() => {
      const beta = window.__ab.sectionByTitle('Beta');
      const alpha = window.__ab.sectionByTitle('Alpha');
      return beta.parentElement === window.__ab.bodyOf(alpha);
    });
    assert.equal(nested, true, 'the dropped entry re-nested Beta inside Alpha in the live document');

    let tocWrote = null;
    for (let attempt = 0; attempt < Math.ceil(TOC.latestAfterRelease / 100) && !tocWrote; attempt++) {
      await wait(100);
      const seen = await page.evaluate(() => window.__writes());
      if (seen.count > 2) tocWrote = seen;
    }
    assert.ok(tocWrote,
      `the tree drag's held write ran within ${TOC.latestAfterRelease}ms of the release — again no `
      + `fresh delay, against a page holding ${TOC.idle}ms of quiet`);
    const tocLate = await page.evaluate(() => window.__folder.writes[2].closedAt - window.__releasedAt);
    assert.ok(tocLate >= 0 && tocLate <= TOC.latestAfterRelease,
      `and its writer closed ${tocLate}ms after that release, inside the same kind of bound`);
    const nestedBytes = await page.evaluate(() => {
      const doc = new DOMParser().parseFromString(
        window.__folder.written.get(location.pathname.split('/').pop()), 'text/html');
      doc.querySelectorAll('script, style').forEach((node) => node.remove());
      const alpha = [...doc.querySelectorAll('#evidence .ev-section')].find(
        (s) => s.querySelector(':scope > .ev-title > .ev-title-text').textContent === 'Alpha');
      return [...alpha.querySelectorAll(':scope > .ev-body > .ev-section > .ev-title > .ev-title-text')]
        .map((t) => t.textContent);
    });
    assert.ok(nestedBytes.includes('Beta'),
      'and the bytes the held write produced carry Beta nested where the entry was dropped');

    // ---- F: a cancelled drag ends the block too ----------------------------------------------
    await clickAt(await page.evaluate(
      () => window.__box('#evidence > [data-add-toolbox] button[data-action="add-comment"]')));
    await wait(60);
    await page.evaluate(() => window.__pressLastComment(43));
    await wait(TOC.hold);
    assert.equal((await page.evaluate(() => window.__writes())).count, 3,
      'held again by this third drag, with its delay long run out');
    await page.evaluate(() => window.__mark('__escapedAt'));
    await pressEscape();
    assert.equal((await page.evaluate(() => window.__ab.dragState())).ownsPage, false,
      'a real Escape key let go of the drag');
    await wait(400);
    assert.equal((await page.evaluate(() => window.__writes())).count, 4,
      'and a drag dropped back where it started still ended the block: the held write ran');
    assert.ok(await page.evaluate(() => window.__folder.writes[3].closedAt - window.__escapedAt <= 500),
      'it ran inside the 400ms this check watched — at once, with no new delay, exactly as a drop '
      + 'does; a schedule re-armed at the end of the drag would still be holding it');
    assert.deepEqual(await page.evaluate(() => window.__saveState()), ['Saved', false, false],
      'and the Save button reads saved, exactly as after a save the author asked for');

    console.log('auto-save drag blocker: a drag holds a due write in a real page, and the release runs it at once');
  } finally {
    // Drops this check's tab and its throwaway browser context; the browser itself stays up.
    await page.close();
  }
}

await main();
