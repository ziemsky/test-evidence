import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/sticky-add-toolbox/13 (spec D17, with D3): the add toolbox is chrome, not content, and
// nothing can be dropped on it.
//
// The band and the edge strips are drawn outside the content panel, and the top-level gap list has
// always been built from the top-level sections alone, leaving the toolbox out of it. What only a
// live browser can show is what that costs the author, and just as importantly what it does not:
//
//   1. A drag released over the band's own buttons does nothing at all. The drag is shown to be live
//      first — a drop line standing in a content seam — then the pointer walks onto each of the
//      nine tool buttons, a tool's own label, the placement group's controls and a patch of the
//      band's bare surface, and at every one of them there is no drop line anywhere: not inside the
//      band, not after the toolbox at the document end. Releasing over a tool button adds no element,
//      moves no row and leaves the bytes the app would save exactly as they were.
//   2. The same kind of drag, released at a top-level seam in the content, does move. Same handle,
//      same document, only the release point is content instead of chrome — so block 1's silence is a
//      decision and not a machine that never started. And the toolbox keeps its place after the last
//      top-level section through that move, the invariant the portable add-section-buttons suite
//      pins for every section-adding action.
//   3. The band is never a wall. The pointer sits inside the app's own bottom auto-scroll edge, which
//      lies inside the band's own box; the document travels under the pinned band, no edge of the
//      band moves, and the band still answers no gap the whole time.
//   4. At the foot of the document the band settles into its own place in the flow and the
//      document-end gap lies above it: the browser answers the content panel there, not the band, and
//      a release in that strip appends after the last top-level section exactly as it always did, with
//      the toolbox re-anchoring after the moved element. Move the pointer onto the band mid-drag and
//      any line there stops being drawn; move it back above the band and it is drawn again.
//   5. An edge strip is chrome in exactly the same way: over the strip no gap resolves and no drop
//      line is drawn, a release there leaves the document byte for byte as it was, and a seam clear of
//      the strip still takes the drop — so what is excluded is the toolbox's area, not the drag.
//
// Nothing here is a hand-built DOM: the document is the shipped fixture, the extra sections block 4
// needs are made by the band's own "+ section" tool and named from the keyboard, and every press is
// one real Input.dispatchMouseEvent on a revealed title grip. The geometry claims are read off live
// boxes — the band's own edges, the last section's bottom, the viewport — and the drag's own numbers
// (its auto-scroll edge, its step, its threshold) are read out of the page this check drives rather
// than invented here.
//
// Run with `npm run test:chromium:add-toolbox-drop`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// The app's own drag constants, read out of the page this check drives: where its edge auto-scroll
// starts, how far one qualifying pointer move takes it, and how far the pointer has to travel before
// a handle press becomes a drag. This file does not get to believe its own numbers.
const appSource = readFileSync(appPath, 'utf8');
const constant = (name) => {
  const found = new RegExp(`var ${name} = (\\d+);`).exec(appSource);
  if (!found) throw new Error(`the page it drives declares no ${name}`);
  return Number.parseInt(found[1], 10);
};
const AUTO_SCROLL_EDGE_PX = constant('AUTO_SCROLL_EDGE_PX');
const AUTO_SCROLL_STEP_PX = constant('AUTO_SCROLL_STEP_PX');
const DRAG_THRESHOLD_PX = constant('DRAG_THRESHOLD_PX');

// The shipped fixture's own last section runs to nearly a screen of its own, so at the foot of the
// document there is no room to see both a handle and the gap below it. Three short sections added
// through the band give the foot something reachable, and distinguishable titles to move.
const ADDED = ['Drop alpha', 'Drop beta', 'Drop gamma'];

// Scrolls to try when parking a section for a drag: low in the viewport first, because the fixture's
// sections are tall and the seam a drop aims at usually sits above the row being grabbed.
const PARK_ATTEMPTS = [560, 480, 400, 320, 240, 160, 100];

// Moves to hand the app with the pointer held inside its bottom auto-scroll edge. The room the page
// needs is stated in the app's own step, so the block cannot pass by running out of document.
const EDGE_MOVES = 10;

// Boxes come back from the browser as floats; this is how far two of the same edge may disagree
// before the check calls them different. It is handed to the page-side probe rather than repeated there.
const PIXEL_TOLERANCE = 0.5;

/**
 * The band's tools, in the order it holds them: the section add family leading — top, sub, sib — then
 * the six content adds (.scratch/section-add-family/04, spec D1's foot list). Every count of them in
 * this file reads this list: ticket 04 grew the toolbox from eight tools to nine, and a browser check
 * that laid out its own idea of how many tools the band holds is a check that has already stopped
 * measuring the band the author has.
 */
const TOOL_ACTIONS = [
  'add-section-top', 'add-section-sub', 'add-section-sib', 'add-comment', 'add-code', 'add-property',
  'add-screenshot', 'add-file', 'add-url',
];

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/* -------------------------------- the reader ------------------------------- */

// Page-side. It is installed as one expression (browser.js serialises the function text), so it
// closes over nothing from this module and takes its only shared value as an argument.
function installProbe(PIXEL_TOLERANCE) {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  };
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };
  const overlaps = (a, b) => a.left < b.right - PIXEL_TOLERANCE && a.right > b.left + PIXEL_TOLERANCE && a.top < b.bottom - PIXEL_TOLERANCE && a.bottom > b.top + PIXEL_TOLERANCE;
  const inPage = (spot) => spot.top >= -PIXEL_TOLERANCE && spot.bottom <= window.innerHeight + PIXEL_TOLERANCE;
  const rootEl = () => document.getElementById('evidence');
  const bandEl = () => document.querySelector('#evidence > [data-add-toolbox]');
  const topSections = () => [...rootEl().querySelectorAll(':scope > .ev-section')];
  const titleOf = (section) => {
    const field = section.querySelector(':scope > .ev-title .ev-title-text');
    return field ? field.textContent.trim() : '';
  };

  // A name for an element in a failure message: sections by their title, because that is how this
  // file refers to them; the toolbox, the drop line and the right-click palette for what they are.
  const label = (el) => {
    if (!el) return 'nothing at all';
    if (el.matches('.ev-section')) return `section "${titleOf(el)}"`;
    if (el.matches('[data-add-toolbox]')) return 'the add toolbox';
    if (el.matches('.ev-drop-line')) return 'a drop line';
    if (el.matches('[data-section-palette]')) return 'the right-click toolbox';
    if (el.matches('.ev-doc-title')) return 'the document title';
    // The class a dragged row carries mid-drag is a state, not a name: without this an element would be
    // one thing before the press and another during it.
    const classes = [...el.classList].filter((name) => name !== 'ev-dragging');
    return `${el.tagName.toLowerCase()}.${classes.join('.')}`;
  };

  const answer = (point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    const band = bandEl();
    return {
      what: label(hit),
      isBand: Boolean(hit && band.contains(hit)),
      isRoot: hit === rootEl(),
    };
  };

  // The content column's own centre, from a section rather than from the toolbox: the column keeps
  // one measure in every placement, and a strip parked at the page edge must not move where a seam
  // is looked for.
  const columnX = () => {
    const sections = topSections();
    const spot = box(sections[sections.length - 1]);
    return Math.round(spot.left + spot.width / 2);
  };

  // The grip a real drag starts from: the section's own title handle and the point at its centre.
  // Un-hovered the grip is hidden (0026/0027: it reveals with its row), so this only says where it
  // sits; grab() asks the browser what it answers once the pointer is actually on the row.
  const gripOf = (title) => {
    const section = topSections().find((el) => titleOf(el) === title);
    if (!section) throw new Error(`the document has no top-level section titled "${title}"`);
    const handle = section.querySelector(':scope > .ev-title .ev-drag-handle');
    if (!handle) throw new Error(`the section "${title}" has no title handle`);
    const spot = box(handle);
    const bandBox = box(bandEl());
    return {
      title,
      point: { x: Math.round(spot.left + spot.width / 2), y: Math.round(spot.top + spot.height / 2) },
      handle: spot,
      band: bandBox,
      answer: answer({ x: Math.round(spot.left + spot.width / 2), y: Math.round(spot.top + spot.height / 2) }),
      clearOfBand: !overlaps(spot, bandBox),
      inViewport: inPage(spot),
    };
  };

  // The first seam between two adjacent top-level sections with somewhere on screen to point that is
  // the content panel itself (where a top-level gap lives) and outside the toolbox's box. Seams on
  // either side of `avoid` are skipped: dropping a row at the seam it already stands in is a no-op,
  // and a block that wants a move cannot use one.
  const seam = (avoid) => {
    const sections = topSections();
    const bandBox = box(bandEl());
    const x = columnX();
    for (let i = 0; i < sections.length - 1; i += 1) {
      const first = sections[i];
      const second = sections[i + 1];
      const firstTitle = titleOf(first);
      const secondTitle = titleOf(second);
      if (firstTitle === avoid || secondTitle === avoid) continue;
      const aBox = box(first);
      const bBox = box(second);
      let point = null;
      for (let y = Math.ceil(aBox.bottom) + 1; point === null && y < Math.min(bBox.top, window.innerHeight); y += 2) {
        if (y <= 0) continue;
        const here = { x, y };
        if (overlaps({ left: x - 1, right: x + 1, top: y - 1, bottom: y + 1 }, bandBox)) continue;
        if (answer(here).isRoot) point = here;
      }
      if (point === null) continue;
      return { first: firstTitle, second: secondTitle, point, answer: answer(point), band: bandBox };
    }
    return null;
  };

  // Only what this file calls from outside is handed back; box, centre, label, columnX and seam stay
  // inside the probe, where the readers that need them already are.
  window.__dp = {
    answer,
    gripOf,
    topSectionTitles: () => topSections().map(titleOf),

    park(title, wantY) {
      const section = topSections().find((el) => titleOf(el) === title);
      const handle = section.querySelector(':scope > .ev-title .ev-drag-handle');
      const docTop = handle.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, Math.round(docTop - wantY)));
      return gripOf(title);
    },

    /**
     * Park the section to drag at the first scroll of `attempts` where its grip is on screen clear of
     * the toolbox AND a usable top-level seam is on screen too. Both are read back, so a failure says
     * what the page looked like instead of blaming a scroll position this file guessed.
     */
    parkWithSeam(title, attempts) {
      for (const wantY of attempts) {
        this.park(title, wantY);
        const grip = gripOf(title);
        const found = seam(title);
        if (grip.inViewport && grip.clearOfBand && found) return { grip, seam: found, wantY };
      }
      const grip = gripOf(title);
      return { grip, seam: seam(title), wantY: null, failed: true };
    },

    /**
     * Park the section to drag at the first of `attempts` that puts its grip on screen and clear of
     * the toolbox — nothing is being dropped in this block, so it needs no seam, only a handle a real
     * pointer can press.
     */
    parkClearOfBand(title, attempts) {
      for (const wantY of attempts) {
        this.park(title, wantY);
        const grip = gripOf(title);
        if (grip.inViewport && grip.clearOfBand) return { ...grip, wantY };
      }
      return { ...gripOf(title), wantY: null, failed: true };
    },

    /** The live document as one read: band, scroll, the top-level order, and every drop line. */
    picture() {
      const band = bandEl();
      const sections = topSections();
      const last = sections[sections.length - 1];
      const kids = [...rootEl().children];
      return {
        scrollY: window.scrollY,
        // The invariant the whole drag model leans on, read as a relation rather than as a slice of
        // the child list: whatever else the document holds at the end, the element directly in front
        // of the toolbox is the last top-level section.
        toolboxFollowsLastSection: Boolean(last) && band.previousElementSibling === last,
        toolboxAfter: last ? label(band.previousElementSibling) : 'nothing',
        toolboxIndex: kids.indexOf(band),
        lastSectionIndex: last ? kids.indexOf(last) : -1,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
        innerHeight: window.innerHeight,
        band: { ...box(band), place: band.dataset.place, position: getComputedStyle(band).position },
        column: box(rootEl()),
        lastSection: last ? box(last) : null,
        order: [...rootEl().children].map(label),
        toolboxes: document.querySelectorAll('#evidence > [data-add-toolbox]').length,
        tools: band.querySelectorAll(':scope > button').length,
        children: rootEl().children.length,
        elements: rootEl().querySelectorAll('*').length,
        lines: this.lines(),
        dragActive: document.body.classList.contains('ev-dragging-active'),
        dragged: [...document.querySelectorAll('#evidence .ev-dragging')].map(label),
      };
    },

    /**
     * Every drop line the document holds, and where it stands: in which container, before which
     * element, whether that container's toolbox stands before it or after it, whether the band
     * contains it, and its box against the band and the viewport.
     */
    lines() {
      const band = bandEl();
      const root = rootEl();
      const bandBox = box(band);
      return [...document.querySelectorAll('#evidence .ev-drop-line')].map((line) => {
        const parent = line.parentElement;
        const kids = [...parent.children];
        const here = kids.indexOf(line);
        const toolboxIndex = kids.findIndex((kid) => kid.matches('[data-add-toolbox]'));
        const spot = box(line);
        return {
          parent: label(parent),
          inRoot: parent === root,
          before: line.nextElementSibling ? label(line.nextElementSibling) : 'the end of its container',
          index: here,
          toolboxIndex,
          afterToolbox: toolboxIndex >= 0 && here > toolboxIndex,
          insideBand: band.contains(line),
          box: spot,
          aboveBand: spot.bottom <= bandBox.top + PIXEL_TOLERANCE,
          belowBand: spot.top >= bandBox.bottom - PIXEL_TOLERANCE,
          inViewport: inPage(spot),
        };
      });
    },

    /**
     * The band's own area, point by point: the centre of each of its nine tool buttons, a tool's own
     * label, every control of the placement group, and a patch of its bare surface where no control
     * sits. Every one has to answer the toolbox, which is what makes "released over the band" mean the
     * band and not a gap beside it.
     */
    bandPoints() {
      const band = bandEl();
      const spot = box(band);
      const points = [];
      for (const tool of band.querySelectorAll(':scope > button')) {
        points.push({ what: `the "${tool.dataset.action}" tool button`, ...centre(tool) });
      }
      const labelEl = band.querySelector(':scope > button > .ev-action-label');
      if (labelEl) {
        points.push({ what: `the "${labelEl.textContent.trim()}" label inside a tool button`, ...centre(labelEl) });
      }
      for (const control of band.querySelectorAll('.ev-add-toolbox-group button')) {
        points.push({ what: `the "${control.dataset.action}" control`, ...centre(control) });
      }
      let bare = null;
      for (let y = Math.round(spot.top) + 3; y < spot.bottom - 3 && bare === null; y += 5) {
        for (let x = Math.round(spot.left) + 3; x < spot.right - 3; x += 5) {
          if (document.elementFromPoint(x, y) === band) bare = { x, y };
        }
      }
      if (bare) points.push({ what: "the band's bare surface", ...bare });
      return points.map((point) => ({ ...point, answer: answer(point) }));
    },

    /**
     * The first ordinary row — a comment, a property, a file, a code block — whose own drag handle
     * sits on screen clear of the toolbox, and the section it belongs to. A leaf row is the other
     * half of the drag model: it resolves gaps only INSIDE a section, never at the top level.
     */
    leafGrip() {
      const bandBox = box(bandEl());
      const rows = [...rootEl().querySelectorAll(
        '.ev-body > .ev-comment, .ev-body > .ev-property, .ev-body > .ev-file, .ev-body > .ev-code',
      )];
      const row = rows.find((el) => {
        const handle = el.querySelector(':scope > .ev-drag-handle');
        if (!handle) return false;
        const spot = box(handle);
        return inPage(spot) && !overlaps(spot, bandBox);
      });
      if (!row) return { found: false, rows: rows.length, band: bandBox };
      const handle = row.querySelector(':scope > .ev-drag-handle');
      const spot = box(handle);
      const point = { x: Math.round(spot.left + spot.width / 2), y: Math.round(spot.top + spot.height / 2) };
      const section = row.closest('.ev-section');
      return {
        found: true,
        row: label(row),
        sectionTitle: titleOf(section),
        section: label(section),
        point,
        handle: spot,
        band: bandBox,
        answer: answer(point),
      };
    },

    /**
     * A gap inside some other section's body — the ground a leaf row's drag does answer. Taken a few
     * pixels under a row that has room below it, clear of the toolbox and on screen.
     */
    leafGap(skipTitle) {
      const bandBox = box(bandEl());
      for (const body of rootEl().querySelectorAll('.ev-section > .ev-body')) {
        const section = body.closest('.ev-section');
        if (titleOf(section) === skipTitle) continue;
        const items = [...body.children].filter((el) => !el.matches('.ev-drop-line'));
        for (let i = 0; i < items.length; i += 1) {
          const spot = box(items[i]);
          const x = Math.round(spot.left + 40);
          for (let y = Math.floor(spot.bottom) + 2; y < Math.floor(spot.bottom) + 14; y += 2) {
            const here = { x, y };
            if (here.y <= 0 || here.y >= window.innerHeight) break;
            if (overlaps({ left: x - 1, right: x + 1, top: y - 1, bottom: y + 1 }, bandBox)) continue;
            const hit = document.elementFromPoint(x, y);
            if (!hit || !hit.closest || !hit.closest('.ev-section')) continue;
            return { point: here, answer: answer(here), section: label(section),
              before: label(items[i + 1] || null), band: bandBox };
          }
        }
      }
      return null;
    },

    /**
     * The document-end gap at the foot, where the band has settled into the flow: the deepest point
     * between the last top-level section's bottom and the band's own top edge that the browser answers
     * as the content panel, plus how it lies against both boxes.
     */
    endGap() {
      const sections = topSections();
      const last = box(sections[sections.length - 1]);
      const bandBox = box(bandEl());
      const x = columnX();
      let point = null;
      for (let y = Math.floor(bandBox.top) - 1; point === null && y > last.bottom; y -= 2) {
        const here = { x, y };
        if (overlaps({ left: x - 1, right: x + 1, top: y - 1, bottom: y + 1 }, bandBox)) continue;
        if (answer(here).isRoot) point = here;
      }
      if (point === null) point = { x, y: Math.round(bandBox.top - 4) };
      return {
        point,
        lastSection: last,
        band: bandBox,
        answer: answer(point),
        belowLastSection: point.y > last.bottom + PIXEL_TOLERANCE,
        aboveBand: point.y < bandBox.top - PIXEL_TOLERANCE,
        inViewport: point.y > 0 && point.y < window.innerHeight,
      };
    },

    /** The bytes the app's own Save would write, marked once and compared later. */
    mark() {
      window.__bytesBefore = window.__evidence.serialize();
      return { bytes: window.__bytesBefore.length };
    },
    /**
     * The same document again, against the marked one. Two documents the same length still differ, so
     * a change reports where they part company and what each side says there — a pair of byte counts
     * is not evidence of a difference.
     */
    bytes() {
      const before = window.__bytesBefore || '';
      const now = window.__evidence.serialize();
      const read = { before: before.length, now: now.length, identical: now === before };
      if (read.identical) return read;
      let at = 0;
      while (at < before.length && at < now.length && before[at] === now[at]) at += 1;
      const around = (text) => text.slice(Math.max(0, at - 30), at + 30).replace(/\s+/g, ' ');
      return { ...read, firstDiffAt: at, was: around(before), is: around(now) };
    },

    /** Any control in the toolbox by action, with the point a real click lands on. */
    control(action) {
      const button = document.querySelector(`#evidence > [data-add-toolbox] [data-action="${action}"]`);
      return button ? { action, ...centre(button), answer: answer(centre(button)) } : null;
    },
  };
}

/* ------------------------------- real input ------------------------------ */

const hover = (point) => client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
const dragMove = (point) => client.send('Input.dispatchMouseEvent', {
  type: 'mouseMoved', x: point.x, y: point.y, buttons: 1,
});
const press = (point) => client.send('Input.dispatchMouseEvent', {
  type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
});
const release = (point) => client.send('Input.dispatchMouseEvent', {
  type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
});
const clickAt = async (point) => {
  await hover(point);
  await wait(60);
  await press(point);
  await release(point);
  await wait(300);
};

/**
 * Hover the row so the app reveals its grip, press on it, cross the app's own drag threshold and
 * settle back on the handle. Hand back what the browser answers at the grip once the pointer is on
 * the row: unless that is the handle, no press here can be a drag.
 */
async function grab(point) {
  await hover(point);
  await wait(120);
  const here = await evaluateExpression(client, `window.__dp.answer(${JSON.stringify(point)})`);
  await press(point);
  await dragMove({ x: point.x + DRAG_THRESHOLD_PX + 6, y: point.y + DRAG_THRESHOLD_PX + 2 });
  await wait(60);
  await dragMove(point);
  await wait(60);
  return { ...here, isHandle: /drag-handle/.test(here.what) };
}

/** Move somewhere else with the button down, and let the app's pointer handling land. */
async function dragTo(point) {
  await dragMove(point);
  await wait(60);
}

const picture = () => evaluate(client, () => window.__dp.picture());
const mark = () => evaluateExpression(client, 'window.__dp.mark()');
const bytes = () => evaluateExpression(client, 'window.__dp.bytes()');
const parkWithSeam = (title) =>
  evaluateExpression(client, `window.__dp.parkWithSeam(${JSON.stringify(title)}, ${JSON.stringify(PARK_ATTEMPTS)})`);
const bandPoints = () => evaluateExpression(client, 'window.__dp.bandPoints()');
const endGap = () => evaluateExpression(client, 'window.__dp.endGap()');
const gripOf = (title) => evaluateExpression(client, `window.__dp.gripOf(${JSON.stringify(title)})`);
const parkClearOfBand = (title) =>
  evaluateExpression(client, `window.__dp.parkClearOfBand(${JSON.stringify(title)}, ${JSON.stringify(PARK_ATTEMPTS)})`);
const leafGrip = () => evaluateExpression(client, 'window.__dp.leafGrip()');
const leafGap = (title) => evaluateExpression(client, `window.__dp.leafGap(${JSON.stringify(title)})`);
const control = (action) =>
  evaluateExpression(client, `window.__dp.control(${JSON.stringify(action)})`);
const titles = () => evaluateExpression(client, 'window.__dp.topSectionTitles()');
const answerAt = (point) => evaluateExpression(client, `window.__dp.answer(${JSON.stringify(point)})`);

const pressEscape = async () => {
  const key = { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await client.send('Input.dispatchKeyEvent', key);
  await client.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  await wait(80);
};

/* ------------------------------- phrasing ------------------------------- */

const describeBox = (spot) =>
  `x ${Math.round(spot.left)}–${Math.round(spot.right)}, y ${Math.round(spot.top)}–${Math.round(spot.bottom)}`;
const describePoint = (point) => `(${point.x}, ${point.y})`;
const lineSays = (lines) => lines.map((line) =>
  `${line.parent} at ${describeBox(line.box)}, before ${line.before}`
  + `${line.insideBand ? ', inside the band' : ''}${line.afterToolbox ? ', after the toolbox' : ''}`).join('; ')
  || 'none';
const pointsSaid = (points) => points.map((p) => `"${p.what}" answered ${p.answer.what}`).join('; ');

/**
 * Hold the drag over every point of chrome the toolbox offers, in turn. The browser has to answer the
 * toolbox at each one — which is what makes "released over the toolbox" mean the toolbox and not a gap
 * beside it — and while the pointer sits there no drop line may stand anywhere in the document.
 */
async function chromeHoldsNoGap(points, where) {
  const answeredElsewhere = points.filter((point) => !point.answer.isBand);
  assert.deepEqual(answeredElsewhere, [],
    `every point of ${where} answers the toolbox, so each is its own area and not a gap beside it `
    + `(${pointsSaid(answeredElsewhere) || 'none'})`);
  for (const point of points) {
    await dragTo(point);
    const here = await picture();
    assert.ok(here.dragActive, `the drag is still in flight over ${point.what}`);
    assert.deepEqual(here.lines, [],
      `with the pointer over ${point.what} at ${describePoint(point)} of ${where} no drop line is drawn `
      + `anywhere — not inside the toolbox and not after it at the document end (${lineSays(here.lines)})`);
  }
}

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await evaluateExpression(client, `(${installProbe.toString()})(${PIXEL_TOLERANCE})`);

  const open = await picture();
  assert.equal(open.band.place, 'bottom', 'the document opens with the add toolbox on the bottom band');
  assert.equal(open.toolboxes, 1, 'one add toolbox in the document');
  assert.equal(open.lines.length, 0, 'and no drop line, because no drag is in flight');

  // Give the foot of the document three short, named top-level sections, through the band's own tool.
  for (const title of ADDED) {
    const addButton = await control('add-section-top');
    assert.ok(addButton && addButton.answer.isBand, `the band's "+ section" tool answers the toolbox (${addButton.action})`);
    await clickAt(addButton);
    await client.send('Input.insertText', { text: title });
    await wait(150);
  }
  const grown = await titles();
  assert.deepEqual(grown.slice(-ADDED.length), ADDED,
    `the band's own "+ section" left three named sections at the end of the document (${grown.join(', ')})`);

  // -----------------------------------------------------------------------
  // 1 — a real drag released over the band's own buttons does nothing at all
  // -----------------------------------------------------------------------

  const parked = await parkWithSeam('Preconditions');
  assert.ok(!parked.failed,
    `the page can be parked with the "Preconditions" grip and a top-level seam both on screen and clear `
    + `of the band (grip ${describeBox(parked.grip.handle)} clear of band ${describeBox(parked.grip.band)}; `
    + `seam: ${parked.seam ? `${parked.seam.first}/${parked.seam.second}` : 'none'})`);
  const grip = parked.grip;
  assert.ok(grip.inViewport && grip.clearOfBand,
    `the "Preconditions" grip is on screen clear of the pinned band (handle ${describeBox(grip.handle)}, `
    + `band ${describeBox(grip.band)})`);
  const live = parked.seam;
  assert.ok(!live.answer.isBand && live.answer.isRoot,
    `the seam between "${live.first}" and "${live.second}" is content-panel ground at ${describePoint(live.point)} `
    + `(${live.answer.what})`);

  const start = await picture();
  const baseline = await mark();
  assert.ok(baseline.bytes > 1000, `the document the drag starts from is ${baseline.bytes} bytes of file`);

  const grabbed = await grab(grip.point);
  assert.ok(grabbed.isHandle,
    `hovering the row reveals its grip and the browser answers it there, so the press is a grab `
    + `(${grabbed.what})`);
  await dragTo(live.point);
  const started = await picture();
  assert.ok(started.dragActive, 'a real handle press and move started a drag');
  assert.deepEqual(started.dragged, ['section "Preconditions"'],
    `and the row it picked up is the one grabbed (${started.dragged.join(', ')})`);
  assert.equal(started.lines.length, 1,
    `with the pointer over a content seam one drop line stands in the document (${lineSays(started.lines)})`);
  assert.ok(started.lines[0].inRoot && started.lines[0].before === `section "${live.second}"`,
    `marking the top-level gap before "${live.second}" — the machine is live (${lineSays(started.lines)})`);

  const over = await bandPoints();
  assert.ok(over.length >= 11,
    `the band offers ${over.length} points to drop onto: nine tool buttons, a tool's own label, the `
    + 'placement group\'s controls and a patch of its bare surface');
  await chromeHoldsNoGap(over, 'the pinned band');

  const toolButton = over.find((point) => /"add-comment" tool button/.test(point.what));
  await release(toolButton);
  await wait(250);
  const after = await picture();
  assert.equal(after.dragActive, false, 'releasing over a tool button ends the drag');
  assert.deepEqual(after.lines, [], `and leaves no drop line behind (${lineSays(after.lines)})`);
  assert.equal(after.order.join(' | '), start.order.join(' | '),
    `nothing moved: the document still runs ${after.order.join(' | ')}`);
  assert.equal(after.children, start.children, `the content panel gained no child (${after.children})`);
  assert.equal(after.elements, start.elements, `and no element anywhere inside it (${after.elements})`);
  assert.equal(after.tools, TOOL_ACTIONS.length,
    `the band still holds its nine tools and gained none (${after.tools})`);
  const held = await bytes();
  assert.equal(held.identical, true,
    `the document is byte-identical to before the drag: ${held.now} bytes now, the same ${held.before} `
    + 'bytes the app would have saved before the handle was ever pressed');

  // -------------------------------------------------------------------
  // 2 — the same drag, released at a seam in the content, really does move
  // -------------------------------------------------------------------

  const parked2 = await parkWithSeam('Test steps');
  assert.ok(!parked2.failed,
    `the "Test steps" grip and a seam it is not already standing beside are both on screen `
    + `(grip ${describeBox(parked2.grip.handle)}, seam: ${parked2.seam ? `${parked2.seam.first}/${parked2.seam.second}` : 'none'})`);
  const grabbed2 = await grab(parked2.grip.point);
  assert.ok(grabbed2.isHandle, `and the drag starts from its revealed grip (${grabbed2.what})`);
  const target = parked2.seam;
  await dragTo(target.point);
  const preview = await picture();
  assert.equal(preview.lines.length, 1, `held over that seam, one drop line stands there (${lineSays(preview.lines)})`);
  assert.equal(preview.lines[0].before, `section "${target.second}"`,
    `marking the gap before "${target.second}" — the destination the release performs`);
  await release(target.point);
  await wait(300);
  const afterMove = await titles();
  assert.deepEqual([...afterMove].sort(), [...grown].sort(),
    'the release moved a section; it neither added one nor lost one');
  assert.equal(afterMove.indexOf('Test steps'), afterMove.indexOf(target.second) - 1,
    `and "Test steps" now stands immediately before "${target.second}", exactly where the line was `
    + `(${afterMove.join(', ')})`);
  const moved = await picture();
  assert.deepEqual(moved.lines, [], 'the drop line went away with the drop');
  const changed = await bytes();
  assert.equal(changed.identical, false,
    `a drag released in the content does change the saved file: the document it writes now parts company `
    + `with the one marked before any drag at byte ${changed.firstDiffAt} — was "${changed.was}", now `
    + `"${changed.is}"`);
  assert.equal(moved.toolboxFollowsLastSection, true,
    `and through that top-level move the element directly in front of the toolbox is still the last `
    + `top-level section (${moved.toolboxAfter}, at child ${moved.lastSectionIndex} of ${moved.children} with the `
    + `toolbox at ${moved.toolboxIndex})`);

  // -------------------------------------------------------------
  // 3 — the band is never a wall: auto-scroll runs at the bottom edge
  // -------------------------------------------------------------

  const grip3 = await parkClearOfBand('Test objective');
  assert.ok(!grip3.failed && grip3.inViewport && grip3.clearOfBand,
    `the "Test objective" grip can be parked on screen clear of the band, at the first scroll that does `
    + `it (${describeBox(grip3.handle)} against band ${describeBox(grip3.band)}, wantY ${grip3.wantY})`);
  const beforeScroll = await picture();
  assert.ok(beforeScroll.scrollY + EDGE_MOVES * AUTO_SCROLL_STEP_PX <= beforeScroll.maxScroll,
    `and the page has room to scroll for every move it is about to be given, measured in the app's own `
    + `step: at ${beforeScroll.scrollY} of ${beforeScroll.maxScroll}, with ${EDGE_MOVES} moves of `
    + `${AUTO_SCROLL_STEP_PX}px in hand`);
  assert.ok(Math.abs(beforeScroll.band.bottom - beforeScroll.innerHeight) <= PIXEL_TOLERANCE,
    `the band is pinned to the bottom edge before the drag (${describeBox(beforeScroll.band)})`);
  const grabbed3 = await grab(grip3.point);
  assert.ok(grabbed3.isHandle, `and this drag too starts from its revealed grip (${grabbed3.what})`);

  const edgePoint = {
    x: Math.round((beforeScroll.band.left + beforeScroll.band.right) / 2),
    y: beforeScroll.innerHeight - Math.round(AUTO_SCROLL_EDGE_PX / 2),
  };
  assert.ok(edgePoint.y >= beforeScroll.innerHeight - AUTO_SCROLL_EDGE_PX,
    `the point sits inside the app's own bottom auto-scroll edge: y ${edgePoint.y}, and that edge starts `
    + `at ${beforeScroll.innerHeight - AUTO_SCROLL_EDGE_PX} in a ${beforeScroll.innerHeight}px window`);
  const overEdge = await answerAt(edgePoint);
  assert.ok(overEdge.isBand,
    `and it lies inside the pinned band's own box, so the author is dragging over the band throughout `
    + `(${overEdge.what})`);
  await dragTo(edgePoint);
  for (let step = 0; step < EDGE_MOVES; step += 1) await dragMove({ x: edgePoint.x + step, y: edgePoint.y });
  await wait(150);
  const scrolled = await picture();
  const travelled = scrolled.scrollY - beforeScroll.scrollY;
  assert.ok(travelled > 0,
    `the page auto-scrolled while the pointer sat over the band at the bottom edge `
    + `(${beforeScroll.scrollY} → ${scrolled.scrollY}, ${travelled}px)`);
  assert.equal(travelled % AUTO_SCROLL_STEP_PX, 0,
    `in the app's own steps of ${AUTO_SCROLL_STEP_PX}px (${travelled}px over the moves it was given)`);
  assert.ok(Math.abs(scrolled.band.bottom - scrolled.innerHeight) <= PIXEL_TOLERANCE,
    `and the band stayed pinned where it was: ${describeBox(scrolled.band)} in a ${scrolled.innerHeight}px window`);
  const bandEdgesThatMoved = ['left', 'right', 'top', 'bottom'].filter(
    (edge) => Math.abs(scrolled.band[edge] - beforeScroll.band[edge]) > PIXEL_TOLERANCE,
  );
  assert.deepEqual(bandEdgesThatMoved, [],
    `not one of its edges moved — the content travelled under it and the band did not `
    + `(${Math.round(beforeScroll.band.top)}–${Math.round(beforeScroll.band.bottom)} → `
    + `${Math.round(scrolled.band.top)}–${Math.round(scrolled.band.bottom)})`);
  const sectionTravel = scrolled.lastSection.top - beforeScroll.lastSection.top;
  assert.ok(Math.abs(sectionTravel + travelled) <= PIXEL_TOLERANCE,
    `the content moved by exactly the scroll it was given: ${Math.round(sectionTravel)}px across the `
    + `viewport against ${travelled}px of document scroll`);
  assert.deepEqual(scrolled.lines, [],
    `and the band never became a target while it scrolled (${lineSays(scrolled.lines)})`);
  const beforeCancel = await titles();
  await pressEscape();
  const cancelled = await picture();
  assert.equal(cancelled.dragActive, false, 'Escape let go of the drag');
  assert.deepEqual(cancelled.lines, [], 'and left no drop line behind');
  assert.deepEqual(await titles(), beforeCancel, 'with nothing moved on the way');

  // -------------------------------------------------------
  // 4 — at the foot, the document-end gap lies above the band
  // -------------------------------------------------------

  await evaluateExpression(client, 'window.scrollTo(0, document.documentElement.scrollHeight)');
  await wait(200);
  const atFoot = await picture();
  assert.ok(Math.abs(atFoot.scrollY - atFoot.maxScroll) < 2, 'the document is scrolled to its end');
  assert.ok(atFoot.band.bottom < atFoot.innerHeight - PIXEL_TOLERANCE,
    `where the band has settled into its own place in the flow, clear of the viewport edge `
    + `(${describeBox(atFoot.band)} in a ${atFoot.innerHeight}px window)`);
  assert.ok(atFoot.band.top > atFoot.lastSection.bottom,
    `and below the last top-level section (band top ${Math.round(atFoot.band.top)}, last section bottom `
    + `${Math.round(atFoot.lastSection.bottom)})`);

  const gap = await endGap();
  assert.ok(gap.inViewport && gap.belowLastSection && gap.aboveBand,
    `the strip of page between them is reachable: ${describePoint(gap.point)} lies below the last `
    + `section's bottom ${Math.round(gap.lastSection.bottom)} and above the band's top `
    + `${Math.round(gap.band.top)}, inside the ${atFoot.innerHeight}px viewport`);
  assert.ok(gap.answer.isRoot,
    `and the browser answers the content panel there, not the band (${gap.answer.what})`);

  const grip4 = await gripOf('Drop beta');
  assert.ok(grip4.inViewport && grip4.clearOfBand,
    `the "Drop beta" grip is on screen and clear of the settled band (${describeBox(grip4.handle)})`);
  await mark();
  const grabbed4 = await grab(grip4.point);
  assert.ok(grabbed4.isHandle, `and the drag there starts from its revealed grip (${grabbed4.what})`);
  await dragTo(gap.point);
  const atEnd = await picture();
  assert.equal(atEnd.lines.length, 1,
    `held in the gap above the band, one drop line stands in the document (${lineSays(atEnd.lines)})`);
  const footLine = atEnd.lines[0];
  assert.ok(!footLine.insideBand,
    `it is not a line inside the band (${lineSays(atEnd.lines)})`);
  assert.equal(footLine.before, 'the end of its container',
    `and it marks the document end itself, not a slot beside the toolbox: the line is the last child of `
    + `${footLine.parent}, standing after child ${footLine.toolboxIndex} — the toolbox itself `
    + `(${lineSays(atEnd.lines)})`);
  assert.ok(footLine.toolboxIndex >= 0 && footLine.index > footLine.toolboxIndex,
    `so the top-level gap list resolves to a slot after the toolbox rather than to one between the last `
    + `section and it: line at child ${footLine.index}, toolbox at ${footLine.toolboxIndex}`);
  assert.ok(footLine.inViewport,
    `and it is drawn somewhere the author can see while the pointer is in that gap: ${describeBox(footLine.box)} `
    + `inside a ${atFoot.innerHeight}px viewport, ${Math.round(footLine.box.top - atFoot.band.bottom)}px past the `
    + 'settled band\'s bottom edge, in the page\'s own bottom padding');

  const ontoBand = (await bandPoints()).find((point) => /"add-comment" tool button/.test(point.what));
  await dragTo(ontoBand);
  const overBandAtFoot = await picture();
  assert.deepEqual(overBandAtFoot.lines, [],
    `move the pointer onto the band there and the line stops being drawn: nothing inside the band and `
    + `nothing after the toolbox at the document end (${lineSays(overBandAtFoot.lines)})`);
  await dragTo(gap.point);
  const backAbove = await picture();
  assert.equal(backAbove.lines.length, 1, 'move it back above the band and the line is drawn again');
  assert.ok(!backAbove.lines[0].insideBand, `still outside the band (${lineSays(backAbove.lines)})`);

  await release(gap.point);
  await wait(300);
  const droppedTitles = await titles();
  assert.deepEqual(droppedTitles.slice(-3), ['Drop alpha', 'Drop gamma', 'Drop beta'],
    `releasing in the gap above the band appends after the last top-level section, exactly as it always `
    + `did (${droppedTitles.join(', ')})`);
  const dropped = await picture();
  assert.equal(dropped.toolboxFollowsLastSection, true,
    `and the toolbox re-anchors after the moved element: the child in front of it at ${dropped.toolboxIndex} is `
    + `${dropped.toolboxAfter} (child ${dropped.lastSectionIndex})`);
  assert.deepEqual(dropped.lines, [], 'with the drop line taken away');
  assert.equal(dropped.toolboxes, 1, 'and still exactly one add toolbox in the document');
  const droppedBytes = await bytes();
  assert.equal(droppedBytes.identical, false,
    `the drop is a real change to the document: ${droppedBytes.now} bytes against the ${droppedBytes.before} `
    + 'marked at the foot before the handle was pressed');

  // --------------------------------------------
  // 5 — an edge strip is chrome in the same way
  // --------------------------------------------

  const toRight = await control('arrow-right');
  assert.ok(toRight && toRight.answer.isBand,
    `the placement group's arrow to the right edge sits in the band (${toRight.answer.what})`);
  await clickAt(toRight);
  const onEdge = await picture();
  assert.equal(onEdge.band.place, 'right', `the toolbox moved to the right edge (${onEdge.band.place})`);

  const parked5 = await parkWithSeam('Expected result');
  assert.ok(!parked5.failed,
    `with the toolbox on the edge there is still a grip and a seam to work with (grip `
    + `${describeBox(parked5.grip.handle)}, seam: ${parked5.seam ? `${parked5.seam.first}/${parked5.seam.second}` : 'none'})`);
  // Marked before the press: a row dimmed mid-drag carries its .ev-dragging class into serialize(),
  // and a baseline taken after the grip went down would be twelve bytes of class name bigger than the
  // document the release leaves behind.
  const stripBaseline = await mark();
  const stripOrder = (await picture()).order.join(' | ');
  assert.ok(stripBaseline.bytes > 1000, `the strip block starts from ${stripBaseline.bytes} bytes of file`);
  const grabbed5 = await grab(parked5.grip.point);
  assert.ok(grabbed5.isHandle, `and this drag starts from its revealed grip (${grabbed5.what})`);

  const stripPoints = await bandPoints();
  await chromeHoldsNoGap(stripPoints, 'the right-edge strip');
  const freeSeam = parked5.seam;
  await dragTo(freeSeam.point);
  const freeLine = await picture();
  assert.equal(freeLine.lines.length, 1,
    `while a seam clear of the strip is under the pointer the drop line is back (${lineSays(freeLine.lines)})`);
  await dragTo(stripPoints[0]);
  const backOnStrip = await picture();
  assert.deepEqual(backOnStrip.lines, [],
    `and moving back onto the strip takes it away again, so the release that follows is over chrome `
    + `(${lineSays(backOnStrip.lines)})`);
  await release(stripPoints[0]);
  await wait(250);
  const stripAfter = await picture();
  assert.deepEqual(stripAfter.lines, [], 'releasing over the strip draws nothing and leaves nothing');
  assert.equal(stripAfter.order.join(' | '), stripOrder, `and moves nothing (${stripAfter.order.join(' | ')})`);
  const stripBytes = await bytes();
  assert.equal(stripBytes.identical, true,
    `leaving the document's ${stripBytes.now} bytes byte-identical (${stripBytes.before} before the drag)`);

  const backToBand = await control('arrow-down');
  assert.ok(backToBand, 'the group offers the arrow back to the bottom band');
  await clickAt(backToBand);
  const home = await picture();
  assert.equal(home.band.place, 'bottom', `and the band is back where it started (${home.band.place})`);

  // ------------------------------------------------------------------
  // 6 — the other kind of drag: a leaf row finds no gap over the band either
  // ------------------------------------------------------------------

  const leaf = await leafGrip();
  assert.ok(leaf.found,
    `the fixture holds an ordinary row whose own grip is on screen clear of the band to drag at all `
    + `(${leaf.rows} such rows in the document)`);
  const leafAim = await leafGap(leaf.sectionTitle);
  assert.ok(leafAim,
    `and another section's body offers a gap that kind of row can aim at (${leaf.section}, `
    + `${leafAim ? describePoint(leafAim.point) : 'none'})`);
  const leafRelease = (await bandPoints()).find((point) => /"add-comment" tool button/.test(point.what));
  const leafBaseline = await mark();
  const grabbed6 = await grab(leaf.point);
  assert.ok(grabbed6.isHandle,
    `an ordinary row's grip reveals with its row and is what the browser answers under the press `
    + `(${grabbed6.what})`);
  await dragTo(leafAim.point);
  const leafLive = await picture();
  assert.ok(leafLive.dragActive, 'the leaf row is in flight');
  assert.deepEqual(leafLive.dragged, [leaf.row],
    `and the row picked up is that row, not a section (${leafLive.dragged.join(', ')})`);
  assert.equal(leafLive.lines.length, 1,
    `held inside another section's body it does draw its line, so what stops it below is the band and not a `
    + `drag that never started (${lineSays(leafLive.lines)})`);
  await chromeHoldsNoGap(await bandPoints(), 'the pinned band, under a leaf row');

  // The exclusion sits *before* the rule that leaf rows resolve gaps only inside a section, so pin that
  // ordering too: a leaf drag held outside every section must still find no gap at all, rather than
  // falling back to the top level it has no business landing in.
  const gutter = { x: Math.round(home.column.left) - 30, y: Math.round(home.innerHeight / 2) };
  const gutterAnswer = await answerAt(gutter);
  assert.ok(!gutterAnswer.inContent && !gutterAnswer.isBand,
    `the point beside the content column belongs to neither the content nor the band (${gutterAnswer.what} at `
    + `${describePoint(gutter)})`);
  await dragTo(gutter);
  const gutterHold = await picture();
  assert.ok(gutterHold.dragActive, 'the leaf drag is still live over it');
  assert.deepEqual(gutterHold.lines, [],
    `and a leaf row held outside every section finds no gap there either — the top level is not a fallback `
    + `for it (${lineSays(gutterHold.lines)})`);
  await release(leafRelease);
  await wait(250);
  const leafAfter = await picture();
  assert.equal(leafAfter.dragActive, false, 'releasing over the band lets go of a leaf drag too');
  assert.deepEqual(leafAfter.lines, [], `and leaves no drop line behind (${lineSays(leafAfter.lines)})`);
  assert.equal(leafAfter.order.join(' | '), home.order.join(' | '),
    `with the row still standing where it was (${leafAfter.order.join(' | ')})`);
  const leafHeld = await bytes();
  assert.equal(leafHeld.identical, true,
    `and the saved file is byte-identical to the ${leafBaseline.bytes} bytes marked before its grip was `
    + `pressed (${leafHeld.now} bytes now)`);

  // And the same ground under a whole section: the exclusion returns no gap where the content panel does
  // not answer the pointer, so holding a section out in the page gutter must be just as empty as
  // holding it over the band — the area outside the content never falls through to the top level.
  const grip7 = await parkClearOfBand('Test objective');
  assert.ok(!grip7.failed && grip7.inViewport && grip7.clearOfBand,
    `a whole section can be parked with its grip on screen clear of the band (${describeBox(grip7.handle)})`);
  const sectionBaseline = await mark();
  const grabbed7 = await grab(grip7.point);
  assert.ok(grabbed7.isHandle, `and its grip takes the press (${grabbed7.what})`);
  await dragTo(gutter);
  const sectionGutterHold = await picture();
  assert.ok(sectionGutterHold.dragActive, 'the section is in flight over the gutter');
  assert.deepEqual(sectionGutterHold.lines, [],
    `held at ${describePoint(gutter)}, outside the content panel, it finds no gap — the way it finds none `
    + `over the band, so neither area resolves to a top-level drop (${lineSays(sectionGutterHold.lines)})`);
  await chromeHoldsNoGap(await bandPoints(), 'the pinned band, under a whole section');
  await release(leafRelease);
  await wait(250);
  const sectionAfter = await picture();
  assert.equal(sectionAfter.dragActive, false, 'and releasing it over the band lets go');
  const sectionHeld = await bytes();
  assert.equal(sectionHeld.identical, true,
    `with the section still in its place and the file byte-identical to the ${sectionBaseline.bytes} bytes `
    + `marked before its grip was pressed (${sectionHeld.now} bytes now)`);

  // One line per thing the ticket claims, each carrying the numbers this run measured.
  const said = [
    // 1 and 2 — the band's own area answers nothing, and a release there commits nothing
    `a real drag released over the band answers nothing: all ${over.length} points the band offers — its eight tool `
    + `buttons, a tool's own label, the placement group's controls and its bare surface — were answered by the toolbox, `
    + `none of them held a gap or drew a drop line, and releasing over ${describePoint(toolButton)} — ${toolButton.what} — `
    + `left the document's ${held.now} bytes byte-identical with all ${start.children} children of the content panel in the `
    + `same order`,
    // the contrast that makes the block above mean anything
    `while the same drag, released at the seam before section "${target.second}", moved "Test steps" there and `
    + `left a different document behind: its bytes part company with the document marked before any drag at `
    + `byte ${changed.firstDiffAt}`,
    // 3 — auto-scroll keeps running with the band in the way
    `at the bottom edge the page kept auto-scrolling with the band in the way: ${travelled}px in steps of `
    + `${AUTO_SCROLL_STEP_PX}px with the pointer at ${describePoint(edgePoint)} inside the band's own box, the content `
    + `travelling ${Math.round(Math.abs(sectionTravel))}px under it while the band held ${describeBox(scrolled.band)} and `
    + `answered no gap`,
    // 4 — at the document foot the end gap lies above the settled band
    `at the foot the band settles into the flow (${describeBox(atFoot.band)}, its top ${Math.round(atFoot.band.top)} `
    + `against the last section's bottom ${Math.round(atFoot.lastSection.bottom)}) and the document-end gap lies above it: `
    + `${describePoint(gap.point)} was answered by the content panel, a line held there stood outside the band at `
    + `${describeBox(footLine.box)} — on screen, in the page's bottom padding past the band's bottom edge, and after `
    + `the toolbox in the child list rather than in a slot beside it — while moving the pointer onto the band stopped `
    + `the line being drawn at all, and releasing in that gap appended "Drop beta" after the last top-level section `
    + `(${dropped.toolboxAfter}, with the toolbox re-anchored behind it) and changed the file`,
    // and the same holds for an edge strip
    `over a right-edge strip (${stripPoints.length} points) the same drag answered no gap at all and left the document's `
    + `${stripBytes.now} bytes untouched, while a seam clear of the strip took the drop line back`,
    // and for the other kind of drag, a leaf row rather than a whole section
    `a leaf row's drag behaved the same way over the band: it drew its line inside another section's body at `
    + `${describePoint(leafAim.point)} and none at any of the ${over.length} points of the band, and none held over `
    + `${describePoint(gutter)} outside every section, and releasing there left its ${leafHeld.now} bytes and its `
    + `${leafAfter.order.length} children of the content panel untouched`,
    // and neither area falls through to the top level under a whole section either
    `a whole section held at that same gutter point (${describePoint(gutter)}, answered by `
    + `${gutterAnswer.what}) found no gap either, exactly as over the ${over.length} points of the band, and `
    + `releasing it there left the file at ${sectionHeld.now} bytes, byte-identical to before the press`,
  ];
  const sentence = said.map((part) => part[0].toUpperCase() + part.slice(1)).join('. ');
  console.log(`ok — ${sentence}.`);

} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
