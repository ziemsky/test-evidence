import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/section-palette-head-adds/12: a real pointer onto a section toolbox's `+` tool
// starts that section.
//
// Every portable check for this feature drives the toolbox with `element.click()` and reads the
// result from a jsdom DOM. .scratch/section-palette-head-adds/11 measured what that leaves
// unguarded: the one browser check that reaches a section toolbox at all
// (test/right-edge-palette.chromium.js) clicks its tools through `element.click()` and reads the
// outcome with `:scope > .ev-body > .ev-comment` — a selector that matches wherever in the body
// the element landed. Reverting the feature and dropping those adds back at the END of the body
// costs the browser suite nothing. This check closes that gap: the pointer really moves, the
// pressed point is the point the rendered button occupies, and the body is asserted as an ORDERED
// list of children, so the slot is pinned and not merely the element.
//
// What only real layout can answer, and what is pinned below:
//
//   1. a press on the toolbox's `+ comment` starts a body that already holds rows AND a child
//      section — ahead of both, and the new comment is identified as the fresh empty one, so a
//      landing at the end of the body cannot masquerade as a match;
//   2. a press on `+ screenshot` joins the strip that HEADS the body as that strip's first image,
//      with the strip's own chrome still its chrome and the strip still the body's first child;
//   3. the geometry jsdom has none of: a heading parked just above the pinned add-toolbox band, so
//      its toolbox is clamped inside the viewport (PALETTE_VIEWPORT_PADDING_PX) and the section's
//      body head — the place the add answers — lies on screen with the band drawn over it. The new
//      element still lands at that head, not at the pointer and not at the body's end, and the app
//      then brings it out from under the band with its caret ready;
//   4. the section toolbox's `+ section: sib` — the sibling verb of the section add family — is
//      offered under that name and, pressed with a real pointer, lands beside the section its toolbox
//      was opened on, at that section's own level and not inside it;
//   5. the three section tools are drawn as ONE group: three rows in an unbroken run, a rule above the
//      run and a rule below it and none inside, with the same pitch between their rows as between the
//      content-add rows above them. The DOM order of the buttons and separators is pinned in jsdom;
//      only a browser can say what that markup paints;
//   6. `+ section: top`, pressed with a real pointer on a toolbox opened three levels into the
//      document, puts its section at the document's top level — beside the top-level section that
//      holds the one it was read off, and inside neither of them;
//
// Run with `npm run test:chromium:section-head-adds`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtureAssets = join(projectRoot, 'test', 'fixtures', 'default-content', 'assets');

// An authored document, in the shape the portable suites already author (tickets 01–02): content
// markup only, no live chrome, which the app re-creates at boot. Three sections, one per claim.
const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'A section toolbox, pressed with a pointer</span></h1>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Rows and a child section</span></h2><div class="ev-body">'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">authored comment</span></div>'
  + '<div class="ev-property"><span class="ev-text ev-prop-key">Order</span>'
  + '<span class="ev-sep">:</span><span class="ev-text ev-prop-value">ORD-204</span></div>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Child</span></h2><div class="ev-body">'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">authored child comment</span>'
  + '</div></div></section>'
  + '</div></section>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'A body that starts with images</span></h2><div class="ev-body">'
  + '<div class="ev-shot-row">'
  + '<div class="ev-screenshot" data-size="small"><img class="ev-img" alt="Basket before the voucher" '
  + 'src="assets/example-shop-order-204-before.png">'
  + '<span class="ev-text ev-caption">Basket before the voucher</span></div>'
  + '<div class="ev-screenshot" data-size="small"><img class="ev-img" alt="Basket after the voucher" '
  + 'src="assets/example-shop-order-204-after.png">'
  + '<span class="ev-text ev-caption">Basket after the voucher</span></div>'
  + '</div>'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">authored caption note</span></div>'
  + '</div></section>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'A long section</span></h2><div class="ev-body">'
  + Array.from({ length: 10 }, (_, i) => '<div class="ev-comment"><span class="ev-text '
    + `ev-comment-text">step ${i + 1} of the long section</span></div>`).join('')
  + '</div></section>'
  + '</main>';

const fixtureDir = mkdtempSync(join(tmpdir(), 'test-evidence-head-adds-'));
mkdirSync(join(fixtureDir, 'assets'), { recursive: true });
for (const name of readdirSync(fixtureAssets)) {
  copyFileSync(join(fixtureAssets, name), join(fixtureDir, 'assets', name));
}
// The app shell with the empty document swapped for the authored one, under the one name every
// generated-fixture consumer uses (DOCUMENT_FILE) and with the fixture's pictures beside it.
const appSource = readFileSync(join(projectRoot, 'test-evidence.html'), 'utf8');
const mainStart = appSource.indexOf('<main id="evidence">');
const mainEnd = appSource.indexOf('</main>', mainStart);
if (mainStart === -1 || mainEnd === -1) throw new Error('no evidence document in test-evidence.html');
const docPath = join(fixtureDir, DOCUMENT_FILE);
writeFileSync(docPath, appSource.slice(0, mainStart) + AUTHORED_MAIN
  + appSource.slice(mainEnd + '</main>'.length));

const page = await openPage({ width: 1280, height: 700 });
const client = page.client;

// The three authored sections, named by their own titles.
const ROWS_AND_CHILD = 'Rows and a child section';
const LEADING_STRIP = 'A body that starts with images';
const LONG = 'A long section';

// Page-side readers. Each runs as its own expression (browser.js serialises the function text),
// so it closes over nothing from this module.
function installReadersInPage() {
  const PAD = 8; // PALETTE_VIEWPORT_PADDING_PX in test-evidence.html

  const token = (el) => (el.className || el.tagName.toLowerCase()).split(' ')[0];

  const titleOf = (section) => section.querySelector(':scope > .ev-title > .ev-title-text').textContent;

  const sectionByTitle = (title) => {
    const found = [...document.querySelectorAll('#evidence .ev-section')]
      .find((section) => titleOf(section) === title);
    if (!found) throw new Error(`no section titled ${title}`);
    return found;
  };

  const bodyOf = (section) => section.querySelector(':scope > .ev-body');

  // Identity without touching the document: each child gets a number in a WeakMap, and a later
  // read reports that number or 'new'. A class-name list alone cannot tell "the comment the
  // press just made" from "the comment the document already had", and the difference between
  // starting a body and ending one is exactly that.
  const ids = new WeakMap();
  let nextId = 1;

  window.__h = {
    /** Number every own child of one section's body, oldest first. */
    mark(title) {
      [...bodyOf(sectionByTitle(title)).children].forEach((child) => ids.set(child, nextId++));
      return nextId - 1;
    },

    /** One body as {cls, id, text} per own child — ordered, identified, and text-named. */
    body(title) {
      return [...bodyOf(sectionByTitle(title)).children].map((child) => {
        const field = child.querySelector(':scope > .ev-text');
        return {
          cls: token(child),
          id: ids.get(child) || 'new',
          text: field ? (field.textContent || '').trim().slice(0, 24) : '',
        };
      });
    },

    /** Every body in the document, as class-name lists keyed by section path. */
    snapshot() {
      const out = {};
      const walk = (section, path) => {
        out[path] = [...bodyOf(section).children].map(token);
        [...bodyOf(section).querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /** The leading strip of one body as its own children, plus where it sits. */
    strip(title) {
      const body = bodyOf(sectionByTitle(title));
      const strip = body.firstElementChild;
      if (!strip || !strip.matches('.ev-shot-row')) {
        return { firstChild: strip ? token(strip) : null };
      }
      return {
        firstChild: 'ev-shot-row',
        children: [...strip.children].map(token),
        pictures: [...strip.querySelectorAll(':scope > .ev-screenshot')].map((shot) => {
          const img = shot.querySelector(':scope > .ev-img');
          return { cls: token(shot), src: img ? img.getAttribute('src') : null };
        }),
      };
    },

    /** The document's top-level sections, in document order, by title. */
    roots() {
      return [...document.querySelectorAll('#evidence > .ev-section')].map(titleOf);
    },

    /**
     * The settled section toolbox as it is drawn, top to bottom: every tool by its action and every
     * separator as '-', each with the box it occupies. A group in this chrome is a run of rows with a
     * rule between runs and no rule inside one, and the pitch between two rows of one group is the
     * pitch between the rows of any other — a claim about painted geometry that no DOM-only read has.
     */
    toolboxRows() {
      const panel = document.querySelector('#evidence > .ev-section-palette');
      const panelBox = panel.getBoundingClientRect();
      return {
        panel: { top: panelBox.top, bottom: panelBox.bottom },
        rows: [...panel.children]
          .filter((slot) => slot.matches('hr, button[data-action]'))
          .map((slot) => {
            const box = slot.getBoundingClientRect();
            return {
              slot: slot.matches('hr') ? '-' : slot.dataset.action,
              top: Math.round(box.top * 10) / 10,
              bottom: Math.round(box.bottom * 10) / 10,
              height: Math.round(box.height * 10) / 10,
            };
          }),
      };
    },

    /** The summoned section toolbox: its phase, its box, and the point of one of its tools. */
    palette() {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      if (!palette) return { present: false };
      const box = palette.getBoundingClientRect();
      const tool = palette.querySelector('[data-action]');
      return {
        present: true,
        phase: palette.getAttribute('data-palette-phase'),
        owner: palette.getAttribute('data-palette-owner') || '',
        actions: [...palette.querySelectorAll('[data-action]')].map((b) => b.dataset.action),
        box: {
          left: box.left, top: box.top, right: box.right, bottom: box.bottom,
          width: box.width, height: box.height,
        },
        anyToolAction: tool ? tool.dataset.action : null,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        pad: PAD,
      };
    },

    /** Wait out the radiate-open animation, then report the settled toolbox. */
    async settle() {
      for (let attempt = 0; attempt < 80; attempt++) {
        const now = window.__h.palette();
        if (now.present && now.phase === 'settled') return now;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return window.__h.palette();
    },

    /** The viewport point at the centre of one toolbox tool — read, never scrolled. */
    toolPoint(action) {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      const button = palette && palette.querySelector(`[data-action="${action}"]`);
      if (!button) throw new Error(`no toolbox tool for ${action}`);
      const box = button.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        x,
        y,
        left: box.left, top: box.top, right: box.right, bottom: box.bottom,
        onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
        hitIsTheTool: !!(hit && button.contains(hit)),
        viewport: window.innerHeight,
      };
    },

    /** The point of a title's own text, brought into view first. */
    titlePoint(title) {
      const titleEl = sectionByTitle(title).querySelector(':scope > .ev-title > .ev-title-text');
      titleEl.scrollIntoView({ block: 'center' });
      const box = titleEl.getBoundingClientRect();
      return {
        x: Math.round(box.left + Math.min(box.width / 2, 120)),
        y: Math.round(box.top + box.height / 2),
      };
    },

    /** The pinned add-toolbox band, which owns the bottom of the viewport. */
    band() {
      const band = document.querySelector('#evidence > .ev-end-add-toolbox');
      if (!band) throw new Error('no pinned add-toolbox band');
      const box = band.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, viewport: window.innerHeight };
    },

    /**
     * Put a title low in the viewport the way a reader scrolled there, and report where its
     * body's head ended up. No scrolling happens after this except by the app itself.
     */
    park(title, wantTop) {
      const section = sectionByTitle(title);
      const titleEl = section.querySelector(':scope > .ev-title');
      const before = titleEl.getBoundingClientRect();
      window.scrollBy(0, before.top - wantTop); // scrolling down lifts the element's viewport top
      const after = titleEl.getBoundingClientRect();
      const body = bodyOf(section);
      const head = body.firstElementChild.getBoundingClientRect();
      const band = document.querySelector('#evidence > .ev-end-add-toolbox').getBoundingClientRect();
      const headPoint = {
        x: Math.round(head.left + Math.min(head.width / 2, 120)),
        y: Math.round((head.top + head.bottom) / 2),
      };
      const headHit = document.elementFromPoint(headPoint.x, headPoint.y);
      const titlePoint = {
        x: Math.round(after.left + Math.min(after.width / 2, 120)),
        y: Math.round(after.top + after.height / 2),
      };
      const titleHit = document.elementFromPoint(titlePoint.x, titlePoint.y);
      return {
        title: { top: after.top, bottom: after.bottom },
        titlePoint,
        titleHitInHeading: !!(titleHit && titleEl.contains(titleHit)),
        head: { top: head.top, bottom: head.bottom },
        headPoint,
        // Not "below the fold": the page can scroll further. Behind the band is the harder case —
        // the place is on screen, and something else is drawn over it.
        headBehindBand: !!(headHit && headHit.closest('.ev-end-add-toolbox')),
        headBelowBandTop: head.top > band.top,
        band: { top: band.top, bottom: band.bottom },
        bodyEnd: (() => {
          const last = body.lastElementChild.getBoundingClientRect();
          return { top: last.top, bottom: last.bottom };
        })(),
        scrollY: window.scrollY,
        viewport: window.innerHeight,
      };
    },

    /** Where a body's own children really are in the viewport right now, no scrolling. */
    views(title) {
      return [...bodyOf(sectionByTitle(title)).children].map((child, index) => {
        const box = child.getBoundingClientRect();
        const point = {
          x: Math.round(box.left + Math.min(box.width / 2, 120)),
          y: Math.round((box.top + box.bottom) / 2),
        };
        const hit = document.elementFromPoint(point.x, point.y);
        return {
          index,
          cls: token(child),
          top: Math.round(box.top),
          bottom: Math.round(box.bottom),
          inside: box.top >= 0 && box.bottom <= window.innerHeight,
          hittable: !!(hit && child.contains(hit)),
          viewport: window.innerHeight,
        };
      });
    },

    /** Everything about the one placeholder a screenshot add leaves: slot, parent, box. */
    placeholder() {
      const list = [...document.querySelectorAll('#evidence .ev-screenshot-pending')];
      if (!list.length) return { count: 0 };
      const pending = list[0];
      const parent = pending.parentElement;
      const stripEl = pending.closest('.ev-shot-row');
      const box = pending.getBoundingClientRect();
      const lane = (stripEl || parent).getBoundingClientRect();
      return {
        count: list.length,
        parent: token(parent),
        parentIsStrip: parent.matches('.ev-shot-row'),
        siblings: [...parent.children].map(token),
        slot: [...parent.children].indexOf(pending),
        next: pending.nextElementSibling ? token(pending.nextElementSibling) : null,
        box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) },
        insideStripBox: box.width > 40 && box.height > 20
          && box.left >= lane.left - 1 && box.right <= lane.right + 1
          && box.top >= lane.top - 1 && box.bottom <= lane.bottom + 1,
      };
    },

    /** Where the keyboard focus really is, and whether the caret is ready in it. */
    active() {
      const el = document.activeElement;
      const out = {
        tag: el.tagName,
        classes: el.className || '',
        action: el.dataset ? el.dataset.action || '' : '',
      };
      const title = el.closest ? el.closest('#evidence .ev-title') : null;
      if (title) {
        // Which of the document's top-level titles holds focus, counted in document order: the only
        // way to tell the empty title a press just made from any other title in the document.
        out.titleSlot = [...document.querySelectorAll('#evidence > .ev-section > .ev-title')]
          .indexOf(title);
        out.titleText = (title.querySelector(':scope > .ev-text') || {}).textContent || '';
      }
      const row = el.closest ? el.closest('#evidence .ev-comment') : null;
      if (row) {
        const body = row.parentElement;
        out.rowClass = token(row);
        out.rowIndex = [...body.children].indexOf(row);
        out.bodyOf = titleOf(row.closest('.ev-section'));
        out.rowText = (row.querySelector(':scope > .ev-text') || {}).textContent || '';
        const selection = window.getSelection();
        out.caretInRow = Boolean(selection && selection.anchorNode
          && row.contains(selection.anchorNode));
        out.caretCollapsed = Boolean(selection && selection.isCollapsed);
      }
      return out;
    },
  };
}

/** Right-button press and release at a viewport point: a real context menu gesture. */
async function rightClickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await wait(120);
}

/** Press and release at a viewport point, reading focus in between the two halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => window.__h.active());
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(180);
  return during;
}

const palette = () => evaluate(client, () => window.__h.palette());
const settle = () => evaluate(client, () => window.__h.settle());
const snapshot = () => evaluate(client, () => window.__h.snapshot());
const readBody = (title) => evaluateExpression(client, `window.__h.body(${JSON.stringify(title)})`);
const mark = (title) => evaluateExpression(client, `window.__h.mark(${JSON.stringify(title)})`);
const strip = (title) => evaluateExpression(client, `window.__h.strip(${JSON.stringify(title)})`);
const placeholder = () => evaluate(client, () => window.__h.placeholder());
const views = (title) => evaluateExpression(client, `window.__h.views(${JSON.stringify(title)})`);
const band = () => evaluate(client, () => window.__h.band());
const roots = () => evaluate(client, () => window.__h.roots());
const toolboxRows = () => evaluate(client, () => window.__h.toolboxRows());
const focus = () => evaluate(client, () => window.__h.active());
const titlePoint = (title) =>
  evaluateExpression(client, `window.__h.titlePoint(${JSON.stringify(title)})`);
const toolPoint = (action) =>
  evaluateExpression(client, `window.__h.toolPoint(${JSON.stringify(action)})`);
const park = (title, wantTop) => evaluateExpression(client,
  `window.__h.park(${JSON.stringify(title)}, ${wantTop})`);

/** Back to the document as it was authored, with the readers bolted on again. */
async function reload() {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await page.evaluate(installReadersInPage);
}

try {
  await reload();

  const start = await snapshot();
  assert.deepEqual(start[ROWS_AND_CHILD], ['ev-comment', 'ev-property', 'ev-section'],
    'the section these adds land in holds two rows AND a child section, so a slot ahead of both is provable');
  assert.deepEqual(start[LEADING_STRIP], ['ev-shot-row', 'ev-comment'],
    'the imagery section\'s body begins with its strip, and the strip is the body\'s first child');

  // 1 — a real right-click on a heading, and a real press on the toolbox's `+ comment`.
  await rightClickAt(await titlePoint(ROWS_AND_CHILD));
  const open = await settle();
  assert.ok(open.present, 'a real right-button gesture opens the section toolbox');
  assert.equal(open.phase, 'settled', '…and it is read only once its radiate-open animation settles');
  assert.ok(open.actions.includes('add-comment'),
    `the section toolbox offers + comment: ${open.actions.join(' ')}`);

  const commentTool = await toolPoint('add-comment');
  assert.ok(commentTool.top >= 0 && commentTool.bottom <= commentTool.viewport,
    `the pressed point is inside the viewport, because it is the rendered button's own box `
    + `(${commentTool.top}–${commentTool.bottom} in a ${commentTool.viewport}px viewport)`);
  const marked = await mark(ROWS_AND_CHILD);
  assert.ok(marked > 0, 'the body\'s existing children are numbered, so the fresh one is identifiable');

  const during = await pressAt(commentTool);
  assert.equal(during.action, 'add-comment',
    'the press lands on the tool it is pointing at — focus moves onto the button between press and release');

  const afterComment = await readBody(ROWS_AND_CHILD);
  assert.equal(afterComment[0].cls, 'ev-comment', 'the new comment is the body\'s FIRST child');
  assert.equal(afterComment[0].id, 'new', '…and it is the element the press made, not the authored one');
  assert.equal(afterComment[0].text, '', '…an empty comment, ready to type into');
  assert.deepEqual(afterComment.slice(1), [
    { cls: 'ev-comment', id: 1, text: 'authored comment' },
    { cls: 'ev-property', id: 2, text: 'Order' },
    { cls: 'ev-section', id: 3, text: '' },
  ], '…ahead of both the rows it found there and the child section that followed them');
  assert.equal((await focus()).caretInRow, true, 'the caret is in that new comment');

  // The rest of the document is untouched by the add.
  const afterStart = await snapshot();
  assert.deepEqual(afterStart[`${ROWS_AND_CHILD} / Child`], start[`${ROWS_AND_CHILD} / Child`],
    'the child section holds what it held');
  assert.deepEqual(afterStart[LEADING_STRIP], start[LEADING_STRIP], 'the imagery section gained nothing');
  assert.deepEqual(afterStart[LONG], start[LONG], 'the long section gained nothing');

  // 2 — `+ screenshot` over a body that already starts with a strip of images. The rule is that
  // the new image joins THAT strip as its first image, and only real layout can show what joined:
  // the placeholder has to be a real box inside the real strip, not a second strip beside it.
  await reload();
  await rightClickAt(await titlePoint(LEADING_STRIP));
  await settle();
  const beforeStrip = await strip(LEADING_STRIP);
  assert.equal(beforeStrip.firstChild, 'ev-shot-row', 'the body begins with its strip');

  const screenshotTool = await toolPoint('add-screenshot');
  await pressAt(screenshotTool);

  const pending = await placeholder();
  assert.equal(pending.count, 1, 'exactly one pending placeholder');
  assert.ok(pending.parentIsStrip, 'the placeholder joined the strip — no strip was opened beside it');
  assert.deepEqual(pending.siblings,
    ['ev-drag-handle', 'ev-row-controls', 'ev-screenshot-pending', 'ev-screenshot', 'ev-screenshot'],
    'it sits behind the strip\'s own chrome and ahead of its first picture');
  assert.ok(pending.insideStripBox,
    `and in real layout it is a ${pending.box.w}x${pending.box.h} box drawn inside the strip's own box`);
  const afterStrip = await strip(LEADING_STRIP);
  assert.equal(afterStrip.firstChild, 'ev-shot-row', 'the body still begins with the same strip');
  assert.deepEqual(afterStrip.pictures.map((shot) => shot.src),
    beforeStrip.pictures.map((shot) => shot.src),
    'the strip\'s two authored pictures are the two it started with, in the same order');
  const bodyAfterShot = await readBody(LEADING_STRIP);
  assert.deepEqual(bodyAfterShot.map((row) => row.cls), ['ev-shot-row', 'ev-comment'],
    'the body gained nothing of its own — the imagery is still one strip at its head');

  // 3 — the geometry jsdom has none of. Park the heading so it is the last thing above the pinned
  // add-toolbox band: its toolbox is then clamped inside the viewport by PALETTE_VIEWPORT_PADDING_PX,
  // and the body's head — the place this add answers — is on screen with the band drawn over it. The
  // press has to reach that head anyway, then bring it out from under the band with its caret ready.
  await reload();
  const bandBox = await band();
  const parked = await park(LONG, bandBox.top - 46);
  assert.ok(parked.titleHitInHeading,
    `the heading is the last thing the pointer can reach above the band (heading `
    + `${Math.round(parked.title.top)}–${Math.round(parked.title.bottom)}, band from `
    + `${Math.round(bandBox.top)} of a ${parked.viewport}px viewport)`);
  assert.ok(parked.headBehindBand && parked.headBelowBandTop,
    `and this section's body head is on screen with the band drawn over it (head `
    + `${Math.round(parked.head.top)}–${Math.round(parked.head.bottom)}; the point at `
    + `${parked.headPoint.x},${parked.headPoint.y} hits the band, not the head)`);

  await rightClickAt(parked.titlePoint);
  const clamped = await settle();
  const centreY = clamped.box.top + clamped.box.height / 2;
  const lowestCentre = parked.viewport - clamped.pad - clamped.box.height / 2;
  assert.ok(clamped.box.top >= clamped.pad - 1 && clamped.box.bottom <= clamped.viewport.height + 1,
    `the toolbox is clamped wholly inside the viewport (${clamped.box.top.toFixed(1)}–`
    + `${clamped.box.bottom.toFixed(1)} of ${clamped.viewport.height})`);
  assert.ok(parked.titlePoint.y > lowestCentre,
    `the pointer sits past the lowest centre that panel may take (y ${parked.titlePoint.y}, lowest `
    + `centre ${lowestCentre.toFixed(1)})`);
  assert.ok(Math.abs(centreY - lowestCentre) < 1,
    `so it stops short of the pointer rather than overflowing: centre held at the padding, `
    + `${centreY.toFixed(1)} against ${lowestCentre.toFixed(1)}, not at the pointer's `
    + `${parked.titlePoint.y}`);

  const deepTool = await toolPoint('add-comment');
  assert.ok(deepTool.onScreen && deepTool.hitIsTheTool,
    `the pressed tool is on screen and unobstructed even though the landing place is not `
    + `(${Math.round(deepTool.top)}–${Math.round(deepTool.bottom)} of ${deepTool.viewport})`);
  const atPress = await views(LONG);
  assert.ok(!atPress[0].hittable, 'and the place it answers is covered at the moment of the press');
  await mark(LONG);

  await pressAt(deepTool);

  const deepBody = await readBody(LONG);
  assert.equal(deepBody.length, 11, 'the long section gained exactly one comment');
  assert.deepEqual([deepBody[0].cls, deepBody[0].id, deepBody[0].text],
    ['ev-comment', 'new', ''], 'and it is the body\'s first child, at a head the pointer never reached');
  assert.equal(deepBody.at(-1).id, 10,
    'the body\'s end is the tenth authored comment it always ended with — the add did not take the '
    + 'old end-of-body slot');

  const onNew = await focus();
  assert.equal(onNew.rowClass, 'ev-comment', 'focus is in a comment');
  assert.equal(onNew.bodyOf, LONG, 'in the section whose heading was right-clicked');
  assert.equal(onNew.rowIndex, 0, 'the first of its body');
  assert.equal(onNew.rowText, '', 'the empty one the press made');
  assert.ok(onNew.caretInRow && onNew.caretCollapsed, 'with the caret sitting ready in it');

  const afterViews = await views(LONG);
  assert.ok(afterViews[0].inside && afterViews[0].bottom < bandBox.top,
    `and the app brought that head up out from under the pinned band to be typed in `
    + `(${afterViews[0].top}–${afterViews[0].bottom}, band from ${Math.round(bandBox.top)}, of a `
    + `${afterViews[0].viewport}px viewport)`);

  // 4 — the sibling verb of the section add family. The toolbox summoned on a top-level heading offers
  // `+ section: sib`; a real press on it puts the new section beside the section the toolbox was opened
  // on, at that section's own level — the slot only an ordered read of the document's top level can pin.
  await reload();
  await rightClickAt(await titlePoint(ROWS_AND_CHILD));
  const sibOpen = await settle();
  assert.ok(sibOpen.actions.includes('add-section-sib'),
    `the section toolbox offers + section: sib under its family name: ${sibOpen.actions.join(' ')}`);
  assert.deepEqual(await roots(), [ROWS_AND_CHILD, LEADING_STRIP, LONG],
    'three top-level sections to start with, so a fourth beside the first has a slot of its own');
  const sibTool = await toolPoint('add-section-sib');
  assert.ok(sibTool.onScreen && sibTool.hitIsTheTool,
    `the sibling tool sits where a pointer can reach it `
    + `(${Math.round(sibTool.top)}–${Math.round(sibTool.bottom)} of ${sibTool.viewport})`);
  await pressAt(sibTool);
  assert.deepEqual(await roots(), [ROWS_AND_CHILD, '', LEADING_STRIP, LONG],
    'a fourth top-level section immediately after the one the toolbox was opened on, '
    + 'with the other two still in front of and behind it');
  const afterSib = await snapshot();
  assert.deepEqual(afterSib[ROWS_AND_CHILD], start[ROWS_AND_CHILD],
    'and the pressed section holds exactly what it held — the new section is beside it, not inside it');
  const onSib = await focus();
  assert.ok(onSib.classes.includes('ev-title-text'),
    `focus sits in a section title (${onSib.classes})`);
  assert.equal(onSib.titleSlot, 1,
    'in the title of the second top-level section — the one the press made, not the section it was '
    + `opened on (top-level title slot ${onSib.titleSlot})`);
  assert.equal(onSib.titleText, '', 'and that title is the empty one a new section starts with');

  // 5 — the three section tools as ONE group, in the geometry only a browser has. The portable suites
  // pin the order of the toolbox's buttons and where its separators sit in the DOM; what they cannot
  // say is how the panel is drawn: the three tools painted as one unbroken run at the head of the
  // panel, a rule below the run and no rule inside, and the space between two rows of this group the
  // same as the space between two rows of the content adds below it. A separator between
  // `+ section: top` and `+ section: sub` would show up here as an extra box and a changed pitch, not
  // merely as markup.
  await reload();
  await rightClickAt(await titlePoint(ROWS_AND_CHILD));
  await settle();
  const { panel, rows } = await toolboxRows();
  assert.deepEqual(rows.map((row) => row.slot), [
    'add-section-top', 'add-section-sub', 'add-section-sib', '-',
    'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url', '-',
    'copy', 'copy-element', 'paste-after', 'paste-here', '-', 'delete',
  ], 'the panel holds the section add family, the content adds, the clipboard tools and delete, in that order');
  const drawn = (action) => rows.find((row) => row.slot === action);
  const familyRows = ['add-section-top', 'add-section-sub', 'add-section-sib'].map(drawn);
  assert.ok(familyRows.every((row) => row.height > 12),
    'each of the three tools is drawn as a row of its own, tall enough to be pressed');
  assert.ok(familyRows.every((row) => row.top >= panel.top - 1 && row.bottom <= panel.bottom + 1),
    'and all three are drawn inside the panel');
  for (let i = 0; i < familyRows.length - 1; i += 1) {
    assert.ok(familyRows[i].bottom <= familyRows[i + 1].top + 0.5,
      'one under the next, with nothing drawn between them');
  }
  const gapBelow = (action) => {
    const index = rows.findIndex((row) => row.slot === action);
    return +(rows[index + 1].top - rows[index].bottom).toFixed(1);
  };
  const familyGaps = ['add-section-top', 'add-section-sub'].map(gapBelow);
  const contentGaps = ['add-comment', 'add-code', 'add-property'].map(gapBelow);
  assert.ok(familyGaps.every((gap) => contentGaps.every((other) => Math.abs(gap - other) < 0.2)),
    `the space between two rows of the family (${familyGaps.join(', ')}px) is the space between two `
    + `rows of the content adds (${contentGaps.join(', ')}px) — one group of rows, not three blocks`);
  const ruleHeights = rows.filter((row) => row.slot === '-').map((row) => row.height);
  assert.equal(ruleHeights.length, 3, 'and the panel draws exactly three rules: '
    + 'the section add family, the content adds, the clipboard tools, delete');
  const firstRule = rows[rows.findIndex((row) => row.slot === '-')];
  assert.ok(firstRule.height > 0 && firstRule.top >= drawn('add-section-sib').bottom
    && firstRule.bottom <= drawn('add-comment').top,
    'the rule under the family is drawn between + section: sib and the first content add');
  const ruleIndex = rows.findIndex((row) => row.slot === '-' && rows.indexOf(row) > 3);
  const secondRule = rows[ruleIndex];
  assert.ok(secondRule.top >= drawn('add-url').bottom && secondRule.bottom <= drawn('copy').top,
    'and the rule under the content adds is drawn between + url and copy');

  // 6 — `+ section: top`, read off a section that is NOT at the top level, pressed with a real
  // pointer. This is the ticket's placement rule, and the case that separates it from its two
  // siblings: the toolbox is opened on the heading of a subsection three levels into the document,
  // and the section it makes belongs to the document's top level, beside the top-level section that
  // holds the one it was read off — not beside the subsection, and nowhere inside it.
  await reload();
  await rightClickAt(await titlePoint('Child'));
  await settle();
  assert.deepEqual(await roots(), [ROWS_AND_CHILD, LEADING_STRIP, LONG],
    'three top-level sections to start with, and the toolbox is opened inside the first of them');
  const topTool = await toolPoint('add-section-top');
  assert.ok(topTool.onScreen && topTool.hitIsTheTool,
    `the top-level tool sits where a pointer can reach it `
    + `(${Math.round(topTool.top)}–${Math.round(topTool.bottom)} of ${topTool.viewport})`);
  await pressAt(topTool);
  assert.deepEqual(await roots(), [ROWS_AND_CHILD, '', LEADING_STRIP, LONG],
    'the new section is a top-level one, immediately after the section that holds the subsection the '
    + 'toolbox was opened on — not after that subsection, and not at the end of the document');
  const afterTop = await snapshot();
  assert.deepEqual(afterTop[ROWS_AND_CHILD], start[ROWS_AND_CHILD],
    `the section the toolbox was opened inside holds exactly what it held: ${afterTop[ROWS_AND_CHILD]}`);
  assert.deepEqual(afterTop[`${ROWS_AND_CHILD} / Child`], start[`${ROWS_AND_CHILD} / Child`],
    'and the subsection it was read off holds exactly what it held — nothing was placed in either');
  const onTop = await focus();
  assert.ok(onTop.classes.includes('ev-title-text'), `focus sits in a section title (${onTop.classes})`);
  assert.equal(onTop.titleSlot, 1,
    'in the title of the second top-level section — the one the press made, at the level it made it '
    + `(top-level title slot ${onTop.titleSlot})`);

  // 7 — and the third verb of the family from the same heading: `+ section: sub` puts its section
  // inside the section the toolbox was opened on, one level below the two that grow the document.
  await reload();
  await rightClickAt(await titlePoint('Child'));
  await settle();
  mark('Child');
  const subTool = await toolPoint('add-section-sub');
  assert.ok(subTool.onScreen && subTool.hitIsTheTool,
    `the subsection tool sits where a pointer can reach it `
    + `(${Math.round(subTool.top)}–${Math.round(subTool.bottom)} of ${subTool.viewport})`);
  await pressAt(subTool);
  assert.deepEqual(await roots(), [ROWS_AND_CHILD, LEADING_STRIP, LONG],
    'no top-level section appeared at all');
  assert.deepEqual((await readBody('Child')).map((row) => [row.cls, row.id]),
    [['ev-section', 'new'], ['ev-comment', 1]],
    'the subsection gained a section of its own, at the head of its body, above the row it authored');

  console.log('ok — a real pointer press on a section toolbox\'s + comment starts that section, '
    + 'ahead of its rows and its child section, + screenshot joins the strip that heads its body, '
    + 'a clamped toolbox over a band-covered body head still starts that body, and the section add '
    + 'family is drawn as one group of three rows — + section: sib beside the section it was read '
    + 'off, + section: top at the document\'s top level beside its top-level ancestor, and '
    + '+ section: sub inside it — in view');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
