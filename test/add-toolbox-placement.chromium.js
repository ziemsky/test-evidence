import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/sticky-add-toolbox/03 (spec D1, D2, D4, D5): the bottom band, where layout
// exists. The portable suite can read what the stylesheet *says* about the band; only a
// real browser can show that the nine tools stay put at the bottom edge of the page while
// a long document scrolls *under* them — and that the band is the thing on top there.
//
// Three blocks, all of them measurements of the live fixture in the shared browser:
//
//  1. mid-document, after a real scroll: the band's bottom edge is on the viewport bottom;
//     a row that started below the band has scrolled to lie wholly inside it; the browser's
//     own elementFromPoint at that row's centre answers the band and not the row, which is
//     what "covered, not ghosted" means in pixels; the band's computed background is the
//     same opaque surface the sticky document toolbar paints with; and the band is the
//     content column wide and lines up with its edges, not the viewport's.
//  2. at the very foot of the document: the band settles into its own place in the flow,
//     lifting off the viewport edge by exactly the page's bottom padding plus its own
//     bottom margin. This is the one measurement that separates sticky from fixed, and it
//     is why the toolbox was never re-parented to the page root (D1).
//  3. an add started from the band mid-document: the toolbox is rebuilt from scratch by the
//     add, and the rebuilt element is sticky at the bottom edge again — the failure mode the
//     spec calls the most likely one, seen where the band actually is.
//
// And a fourth, for the clearance of .scratch/sticky-add-toolbox/04 (spec D3): the space the
// band reserves at the end of the document scroll is one property on the root scroller, so it
// can only be seen spent — a sweep of widths where the reservation tracks the band's own
// height as the band re-wraps, a TOC jump near the end of the document that lands its heading
// clear of the band, and a comment row created from the band mid-document and revealed above
// it. Nothing about the app's own scrolling is touched to make that happen; the check is what
// proves it happened anyway.
//
// And a fifth, for the fold of .scratch/sticky-add-toolbox/05 (spec D6, D8, D13, D14): one real
// click on the fold control leaves a band that is one control. That the marker moved and the
// tools are `display: none` is the portable suite's business; what only layout can say is that
// the box has really shrunk to the control it now holds, that the control still answers the
// pointer across its whole box and not just its 16px of icon, that the nine tools have gone
// from the page, the tab order and the pointer alike, that the single icon is still pinned to
// the page's bottom edge at the outer end of the content column, and that it reserves nothing
// at the end of the scroll. The group is measured inside the band's own box while the band is
// open, because D6 says the tools keep a gutter clear of it.
//
// And a thirteenth, for the keyboard of .scratch/sticky-add-toolbox/14 (spec D8, D13, D14): that the
// browser's own sequential focus navigation walks the toolbox in the order it is read — nine tools,
// then the placement group's arrows and fold — in the band and down either edge strip, with the folded
// tools gone from the walk rather than merely invisible; that Enter and Space each activate a placement
// control as a click does; that a press which removes the control it was pressed on leaves the author
// on the way back rather than at the top of the document; and that Escape is still only Escape.
//
// And a fourteenth, for the centring of .scratch/sticky-add-toolbox/15 (spec D9): that an edge strip sits
// in the middle of the box its two gutter insets describe — read on both edges at four windows, against the
// region and the gutter as the browser resolves those tokens — with free space to spare above and below when
// the nine tools fit, and the box filled from inset to inset and scrolled inside itself when they do not,
// never a tool above the top inset; that a narrow window's re-tuned gutter re-centres it with no rule of
// its own; and that the band the down control brings back is still pinned to the bottom of the page.
//
// Run with `npm run test:chromium:add-toolbox-placement`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

/**
 * The band's tools, in the order it holds them: the section add family leading — top, sub, sib — then
 * the six content adds (.scratch/section-add-family/04, spec D1's foot list). Every count of them in
 * this file reads this list: ticket 04 grew the toolbox from nine tools to nine, and a browser check
 * that laid out its own idea of how many tools the band holds is a check that has already stopped
 * measuring the band the author has. It is also the list of shortcut chips: ticket 05
 * (.scratch/section-add-family/05) put a key on the last unkeyed tool of the family, so the chip
 * geometry has to hold for all nine — in the two edge strips too, where one more drawn word is one
 * more thing that can be clipped.
 */
const TOOL_ACTIONS = [
  'add-section-top', 'add-section-sub', 'add-section-sib', 'add-comment', 'add-code', 'add-property',
  'add-screenshot', 'add-file', 'add-url',
];

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// Geometry in this check is compared with a sub-pixel tolerance; every measurement it is
// compared *against* is a live page box — viewport, content column, the band's own height and
// margin, the page's bottom padding — never a pixel count this file guessed at.
const AT = 0.5;

// Page-side reader. Each function runs as its own expression (browser.js serialises the
// function text), so it closes over nothing from this module.
function installHelpersInPage() {
  // The tolerance every geometry comparison in this reader uses, in CSS pixels.
  const AT = 0.5;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  };
  // The viewport point a real click lands on: the centre of an element's box.
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };

  // What the browser's own hit test puts on top at a viewport point: a label for the element it
  // finds there, and whether that element is the live band. The element itself comes back too, for a
  // reader that has to ask it a question of its own - such a reader keeps it out of what it returns.
  const hitAt = (point, band) => {
    const answer = document.elementFromPoint(point.x, point.y);
    return {
      answer,
      hitWhat: answer ? `${answer.tagName}.${answer.className}` : null,
      hitIsBand: Boolean(answer && band && band.contains(answer)),
    };
  };

  // The live band: the add toolbox in bottom placement, wherever the app keeps it — a
  // direct child of the evidence root. Reading it through the placement marker is what
  // makes "the band" and "the toolbox" the same element in these measurements.
  const bandEl = () => document.querySelector('#evidence > .ev-end-add-toolbox[data-place="bottom"]');

  // Leaf rows are the content the band can cover: comments, code, properties and URLs.
  // A whole section is too tall to lie entirely inside the band, and a picture may be.
  const LEAF = '#evidence .ev-comment, #evidence .ev-code, #evidence .ev-property, #evidence .ev-url';

  // What counts as content in a subtree, by the name each add tool's answer moves. Counted by class
  // because that is what the row is: the tag a row happens to use is the app's business.
  const CONTENT = {
    comments: '.ev-comment',
    codes: '.ev-code',
    properties: '.ev-property',
    urls: '.ev-url',
    sections: '.ev-section',
  };
  const countContent = (root) => {
    const counts = {};
    for (const [name, selector] of Object.entries(CONTENT)) {
      counts[name] = root.querySelectorAll(selector).length;
    }
    return counts;
  };

  window.__bp = {
    box,
    bandBox: () => box(bandEl()),

    /** Scroll the document for real, then read the whole page's state at that scroll. */
    at(scrollY) {
      window.scrollTo(0, scrollY);
      return this.read();
    },

    /** The page as it stands: band, content column, toolbar, and the page's own boxes. */
    read() {
      const band = bandEl();
      const toolbar = document.getElementById('toolbar');
      const style = getComputedStyle(band);
      return {
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        band: {
          ...box(band),
          place: band.getAttribute('data-place'),
          position: style.position,
          background: style.backgroundColor,
          zIndex: style.zIndex,
          marginBottom: parseFloat(style.marginBottom),
        },
        evidence: box(document.getElementById('evidence')),
        toolbar: {
          ...box(toolbar),
          background: getComputedStyle(toolbar).backgroundColor,
          zIndex: getComputedStyle(toolbar).zIndex,
        },
        pagePaddingBottom: parseFloat(getComputedStyle(document.body).paddingBottom),
        toolboxes: document.querySelectorAll('#evidence > .ev-end-add-toolbox').length,
        sections: document.querySelectorAll('#evidence > .ev-section').length,
      };
    },

    /**
     * The row this check watches, and the scroll that buries it under the band: the first
     * leaf row that starts below the band's bottom edge (the fold, at this top-of-document
     * scroll) and is short enough to fit inside the band. `scrollY` puts its centre on the
     * band's centre, so the row ends up wholly inside the band rather than straddling it.
     */
    target() {
      const band = this.bandBox();
      const fold = band.bottom;
      const bandTop = window.innerHeight - band.height;
      const rows = [...document.querySelectorAll(LEAF)];
      for (let index = 0; index < rows.length; index += 1) {
        const box = this.box(rows[index]);
        const docTop = box.top + window.scrollY;
        if (docTop <= fold) continue;
        if (box.height >= band.height) continue;
        const scrollY = Math.round(docTop + box.height / 2 - band.height / 2 - bandTop);
        // The scroll has to leave the band pinned: short of the last screen, where the band
        // settles into its own place in the flow (block 2 below measures exactly that).
        const room = document.documentElement.scrollHeight - window.innerHeight - band.height;
        if (scrollY < 0 || scrollY > room) continue;
        return { index, docTop, height: box.height, scrollY };
      }
      return null;
    },

    /** Where the watched row sits against the band now, and what the browser puts on top. */
    underBand(index) {
      const band = this.bandBox();
      const row = [...document.querySelectorAll(LEAF)][index];
      const box = this.box(row);
      const hit = document.elementFromPoint(
        Math.round(box.left + box.width / 2),
        Math.round(box.top + box.height / 2),
      );
      return {
        row: box,
        band,
        underBand: box.top >= band.top - AT && box.bottom <= band.bottom + AT,
        withinBandEdges: box.left >= band.left - AT && box.right <= band.right + AT,
        hitIsBand: Boolean(hit && bandEl().contains(hit)),
        hitIsRow: Boolean(hit && (hit === row || row.contains(hit))),
        hitWhat: hit ? `${hit.tagName}.${hit.className}` : null,
      };
    },

    /** The viewport point at the centre of one toolbox button — read without scrolling. */
    toolPoint(action) {
      const button = document.querySelector(
        `#evidence > .ev-end-add-toolbox > button[data-action="${action}"]`,
      );
      if (!button) throw new Error(`no toolbox button for ${action}`);
      const box = this.box(button);
      return {
        x: Math.round(box.left + box.width / 2),
        y: Math.round(box.top + box.height / 2),
        top: box.top,
        bottom: box.bottom,
        scrollY: window.scrollY,
        viewport: window.innerHeight,
      };
    },

    // --- clearance (ticket 04, spec D3) ------------------------------------------------

    /**
     * What the root scroller reserves at the end of the scroll, read as the browser
     * computed it, against the band's own box. `reservedTop` is read alongside because
     * the reservation is an end-edge decision only: the top edge belongs to the section's
     * own scroll-margin-top and the current-section reference line that reads it.
     */
    clearance() {
      const root = getComputedStyle(document.documentElement);
      const band = this.bandBox();
      return {
        bandHeight: band.height,
        reserved: parseFloat(root.scrollPaddingBlockEnd) || 0,
        reservedTop: parseFloat(root.scrollPaddingTop) || 0,
        reservedRaw: root.scrollPaddingBlockEnd,
        bandTop: band.top,
        viewport: window.innerHeight,
      };
    },

    /**
     * A late table-of-contents entry: one of the last sections of the document, but one
     * whose landing is not clamped by the scroll limit, so "where it lands" is the
     * stylesheet's answer and not the end of the page's. Entries index the same
     * depth-first section list the panel marks.
     */
    lateEntry() {
      const entries = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')];
      const sections = [...document.querySelectorAll('#evidence .ev-section')];
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const section = sections[Number(entries[i].dataset.target)];
        if (!section) continue;
        const heading = section.querySelector(':scope > h2.ev-title');
        const offset = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
        const docTop = heading.getBoundingClientRect().top + window.scrollY;
        const depth = document.documentElement.scrollHeight;
        // Near the end: this heading sits in the last third of the document.
        if (docTop < depth * 0.66) continue;
        // …and it can still land where it means to: the scroll has room to put it there.
        if (docTop - offset > maxScroll - AT) continue;
        const label = entries[i].textContent.trim();
        return {
          index: i, label, offset, docTop, depth, maxScroll,
          entries: entries.length,
          sections: sections.length,
        };
      }
      return null;
    },

    /** The entry's viewport point, with the panel scrolled to it and the page left alone. */
    entryPoint(index) {
      const entry = [...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')][index];
      const before = window.scrollY;
      entry.scrollIntoView({ block: 'center' });
      const box = this.box(entry);
      const slice = this.box(document.getElementById('toc-panel'));
      return {
        x: Math.round(box.left + box.width / 2),
        y: Math.round(box.top + box.height / 2),
        inSlice: box.top >= slice.top - AT && box.bottom <= slice.bottom + AT,
        pageMoved: window.scrollY - before,
      };
    },

    /** Where the jumped-to heading landed, against the toolbar above it and the band below. */
    landing(index) {
      const section = [...document.querySelectorAll('#evidence .ev-section')]
        [Number([...document.querySelectorAll('#toc-tree [data-action="toc-goto"]')][index].dataset.target)];
      const heading = section.querySelector(':scope > h2.ev-title');
      return {
        offset: parseFloat(getComputedStyle(section).scrollMarginTop) || 0,
        heading: this.box(heading),
        toolbar: this.box(document.getElementById('toolbar')),
        band: this.bandBox(),
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
      };
    },

    /**
     * Park the caret in a row the author is working on at `scrollY`, chosen so the row the
     * next `+ comment` creates would fall under the band if nothing reserved the space:
     * the focus-anchored add puts the new row immediately after the focused one, so the
     * anchor is fully visible above the band and a row of its own height below it would
     * reach past the band's top edge. There must also be scroll left to give, or the
     * reveal has nowhere to move the page.
     */
    parkAt(scrollY) {
      window.scrollTo(0, Math.round(scrollY));
      const band = this.bandBox();
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      if (window.scrollY > maxScroll - band.height) return null;
      const fields = [...document.querySelectorAll(
        '#evidence .ev-comment .ev-comment-text, #evidence .ev-property .ev-prop-value',
      )];
      for (const field of fields) {
        const row = field.parentElement;
        const rowBox = this.box(row);
        if (rowBox.top < 0 || rowBox.bottom >= band.top) continue; // the caret must be clear of the band
        if (rowBox.bottom + rowBox.height <= band.top) continue; // …and close enough that the next row lands under it
        return {
          kind: row.className,
          row: rowBox,
          bandTop: band.top,
          scrollY: window.scrollY,
          maxScroll,
          field: centre(field),
        };
      }
      return null;
    },

    /** The row the add created — the one focus moved into — and where the band is now. */
    revealed() {
      const focused = document.activeElement;
      const row = focused && focused.closest ? focused.closest('#evidence .ev-comment') : null;
      const band = this.bandBox();
      const box = row ? this.box(row) : null;
      return {
        focused: focused ? `${focused.tagName}.${focused.className}` : null,
        row: box,
        band,
        viewport: window.innerHeight,
        aboveBand: box ? box.bottom <= band.top + AT : false,
        inViewport: box ? box.top >= -AT && box.bottom <= window.innerHeight + AT : false,
        scrollY: window.scrollY,
        comments: document.querySelectorAll('#evidence .ev-comment').length,
      };
    },
    /** The band in whatever placement it is in: `bandEl()` above is deliberately the open one. */
    anyBand() {
      return document.querySelector('#evidence > .ev-end-add-toolbox');
    },

    /**
     * The band, its placement group and that group's one control, measured against each other
     * (ticket 05, spec D6, D8, D13, D14). Read the same way open or folded, because every claim
     * about a fold is a claim about what changed from one state to the other.
     */
    fold() {
      const band = this.anyBand();
      const group = band.querySelector(':scope > .ev-add-toolbox-group');
      // The fold control specifically, not the group's first control: a placement group holds a
      // travel arrow in front of the fold (ticket 06, D6), and every claim this reader makes is
      // about the control that folds.
      const control = group.querySelector('button[data-action="collapse"], button[data-action="expand"]');
      const tools = [...band.querySelectorAll(':scope > button')];
      const style = getComputedStyle(band);
      const drawn = (el) => {
        const box = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && box.width > 0 && box.height > 0;
      };
      const iconEl = control.querySelector(':scope > .ev-action-icon');
      const bandBox = this.box(band);
      const controlBox = this.box(control);
      const iconBox = this.box(iconEl);
      // The band's own content edge: what an absolutely positioned group pinned at `right: 8px`
      // lands on, and what a box that hugs its one control has to stop at. Read from the
      // stylesheet, never from a number this file believes.
      const border = parseFloat(style.borderRightWidth);
      const padding = {
        left: parseFloat(style.paddingLeft),
        right: parseFloat(style.paddingRight),
        top: parseFloat(style.paddingTop),
        bottom: parseFloat(style.paddingBottom),
      };
      return {
        place: band.getAttribute('data-place'),
        position: style.position,
        zIndex: style.zIndex,
        border,
        padding,
        band: bandBox,
        group: { ...this.box(group), shown: drawn(group) },
        focusIsControl: document.activeElement === control,
        control: {
          ...controlBox,
          shown: drawn(control),
          action: control.dataset.action,
          title: control.title,
          label: control.getAttribute('aria-label'),
          text: control.textContent.trim(),
          expanded: control.getAttribute('aria-expanded'),
          focusable: control.tabIndex,
        },
        icon: { ...iconBox, shown: drawn(iconEl) },
        // Every control of the group, in the order the toolbox holds them (ticket 06, D6): the
        // group's set is what a placement changes, and the order is what says the fold sits at the
        // outer end with the arrows between it and the content.
        controls: [...group.querySelectorAll(':scope > button')].map((button) => ({
          action: button.dataset.action,
          title: button.title,
          label: button.getAttribute('aria-label'),
          text: button.textContent.trim(),
          shown: drawn(button),
          ...this.box(button),
        })),
        tools: (() => {
          const laid = tools.filter(drawn).map((tool) => tool.getBoundingClientRect());
          const groupBox = this.box(group);
          // A tool's box that overlaps the group's column is D6's failure in pixels: a wrapped row
          // sliding under the control the author is aiming at, or the pinned group having taken a
          // line of its own.
          const overlaps = laid.filter((b) => b.left < groupBox.right && b.right > groupBox.left
            && b.top < groupBox.bottom && b.bottom > groupBox.top).length;
          return {
            actions: tools.map((tool) => tool.dataset.action),
            drawn: laid.length,
            overlaps,
            displays: [...new Set(tools.map((tool) => getComputedStyle(tool).display))],
            // The box the laid-out tools occupy: their widest extent, so the gutter the band keeps
            // clear of the group is measured against it; and their own rows, so a band that grew a
            // row for the group could not pass for one that only holds tools. Null once the fold
            // has taken every tool off the page.
            box: laid.length
              ? {
                left: Math.min(...laid.map((b) => b.left)),
                right: Math.max(...laid.map((b) => b.right)),
                top: Math.min(...laid.map((b) => b.top)),
                bottom: Math.max(...laid.map((b) => b.bottom)),
              }
              : null,
          };
        })(),
        // What the browser answers at the middle of the control and just inside each of its
        // four corners — the difference between a hit area and a drawn icon. Stepped a pixel
        // past the corner radius, which is the one thing that is not the box.
        aims: (() => {
          const in2 = parseFloat(getComputedStyle(control).borderRadius) + 1;
          return [
            ['middle', controlBox.left + controlBox.width / 2, controlBox.top + controlBox.height / 2],
            ['top-left', controlBox.left + in2, controlBox.top + in2],
            ['top-right', controlBox.right - in2, controlBox.top + in2],
            ['bottom-left', controlBox.left + in2, controlBox.bottom - in2],
            ['bottom-right', controlBox.right - in2, controlBox.bottom - in2],
          ].map(([where, x, y]) => {
            const hit = document.elementFromPoint(Math.round(x), Math.round(y));
            const button = hit && hit.closest ? hit.closest('button') : null;
            return { where, x: Math.round(x), y: Math.round(y), action: button ? button.dataset.action : null };
          });
        })(),
        point: centre(control),
        column: this.box(document.getElementById('evidence')),
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
        reserved: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockEnd) || 0,
        sections: document.querySelectorAll('#evidence > .ev-section').length,
        viewport: window.innerHeight,
      };
    },

    /**
     * The toolbox read as a strip: its box against the viewport, the page gutter as the browser
     * resolves the token, whether it scrolls inside itself, the controls and tools it lays down the
     * edge, and where it sits in the document (ticket 06, spec D6, D9, D18). Read the same way in
     * every placement, because the strongest claims about the strip are comparisons with the band
     * it was a moment ago — same element, same tools, same content column, nothing reflowed.
     */
    strip() {
      const band = this.anyBand();
      const style = getComputedStyle(band);
      const group = band.querySelector(':scope > .ev-add-toolbox-group');
      const sections = [...document.querySelectorAll('#evidence > .ev-section')];
      const control = (button) => ({
        action: button.dataset.action,
        title: button.title,
        label: button.getAttribute('aria-label'),
        text: button.textContent.trim(),
        shown: this.shown(button),
        ...this.box(button),
      });
      return {
        place: band.dataset.place,
        // Whatever this element was before the click: stamped by the check, read back here, so
        // "the strip is the toolbox the band was" is a measurement and not an assumption.
        probe: band.dataset.probe || null,
        parent: band.parentElement ? band.parentElement.id : null,
        afterLastSection: sections.length
          ? sections[sections.length - 1].nextElementSibling === band
          : null,
        position: style.position,
        overflowY: style.overflowY,
        zIndex: style.zIndex,
        background: style.backgroundColor,
        // D12 (ticket 08): the fade as the browser sees it — the toolbox's own opacity, and the
        // animations running on it. A placement change has to leave an opacity transition on the
        // element and nothing else, and "the fade never leaves it invisible and nothing travelled"
        // is answered by reading this twice: once straight after the click, once after a settle.
        opacity: parseFloat(style.opacity),
        animations: band.getAnimations().map((animation) => ({
          kind: animation.constructor.name,
          property: animation.transitionProperty || null,
          playState: animation.playState,
        })),
        band: this.box(band),
        padding: (({ paddingTop, paddingRight, paddingBottom, paddingLeft }) => ({
          top: parseFloat(paddingTop),
          right: parseFloat(paddingRight),
          bottom: parseFloat(paddingBottom),
          left: parseFloat(paddingLeft),
        }))(style),
        border: parseFloat(style.borderTopWidth) || 0,
        scrollTop: band.scrollTop,
        scrollHeight: band.scrollHeight,
        clientHeight: band.clientHeight,
        gutter: this.gutter(),
        group: { ...this.box(group), shown: this.shown(group) },
        controls: [...group.querySelectorAll(':scope > button')].map(control),
        tools: [...band.querySelectorAll(':scope > button')].map((tool) => ({
          action: tool.dataset.action,
          // D9: the strip keeps the toolbox's words. Label, shortcut hint and tooltip, read out
          // exactly as the band presents them — and as boxes, because whether the words are *drawn*
          // inside the button or clipped by it is a layout fact only a browser can answer (ticket 07).
          label: tool.querySelector(':scope > .ev-action-label')?.textContent.trim() ?? '',
          hint: tool.querySelector(':scope > .ev-action-shortcut')?.textContent.trim() ?? '',
          tip: tool.title,
          labelBox: (() => {
            const el = tool.querySelector(':scope > .ev-action-label');
            return el ? { ...this.box(el), shown: this.shown(el) } : null;
          })(),
          hintBox: (() => {
            const el = tool.querySelector(':scope > .ev-action-shortcut');
            return el ? { ...this.box(el), shown: this.shown(el) } : null;
          })(),
          shown: this.shown(tool),
          ...this.box(tool),
        })),
        column: this.box(document.getElementById('evidence')),
        toolbar: this.box(document.getElementById('toolbar')),
        // The table-of-contents panel the left strip shares the top of the page with (ticket 07, D9):
        // its own box, the width the page lays it out from, and whether it is drawn at this width. Read
        // in every placement, so the right strip can say the panel is untouched there too and a resize
        // or a TOC collapse can be watched moving the strip's inset.
        panel: (() => {
          const panel = document.getElementById('toc-panel');
          if (!panel) return null;
          const toggle = document.getElementById('toc-toggle');
          return {
            ...this.box(panel),
            shown: this.shown(panel),
            width: parseFloat(getComputedStyle(panel).width) || 0,
            // The panel's own right border, which sits outside its width variable and inside its box.
            border: parseFloat(getComputedStyle(panel).borderRightWidth) || 0,
            zIndex: getComputedStyle(panel).zIndex,
            toggle: toggle ? { ...this.box(toggle), shown: this.shown(toggle) } : null,
          };
        })(),
        // The width variable itself, resolved by the browser rather than quoted from the stylesheet —
        // read off the strip's own element, which is where the inset's var() is resolved.
        tocWidth: parseFloat(getComputedStyle(band).getPropertyValue('--ev-toc-width')) || 0,
        // The icon-only control size, likewise: the box every travel arrow has to fill at minimum. Read
        // inside the toolbox, because that is the scope the token is declared in.
        controlSize: this.cssLength('--ev-add-toolbox-control-size', band),
        // The box an edge strip is centred in and capped to (ticket 15, D9), resolved the same way from its
        // own token — so "it sits in the middle of the region" is measured against the region the browser
        // computed, never against a height this file worked out for itself.
        edgeRegion: this.cssLength('--ev-add-toolbox-edge-region', band),
        // Where the pointer lands, in the strip's own box and in the panel's. "The panel's stacking is
        // untouched" is a hit-test fact, not a reading of two z-index numbers.
        hit: (() => {
          const strip = this.box(this.anyBand());
          const panel = document.getElementById('toc-panel');
          const inStrip = document.elementFromPoint(
            Math.round((strip.left + strip.right) / 2),
            Math.round((strip.top + strip.bottom) / 2),
          );
          const panelBox = panel ? panel.getBoundingClientRect() : null;
          const inPanel = panelBox
            ? document.elementFromPoint(
              Math.round((panelBox.left + panelBox.right) / 2),
              Math.round((panelBox.top + panelBox.bottom) / 2),
            )
            : null;
          return {
            stripWhat: inStrip ? `${inStrip.tagName}.${inStrip.className}` : null,
            stripIsStrip: Boolean(inStrip && this.anyBand().contains(inStrip)),
            panelWhat: inPanel ? `${inPanel.tagName}.${inPanel.className}` : null,
            panelIsPanel: Boolean(inPanel && panel && panel.contains(inPanel)),
          };
        })(),
        // The frame a fixed box is measured against: the layout viewport, which is what CSS
        // `position: fixed` and `100vh` are sized from, and which excludes a classic scrollbar —
        // `window.innerWidth` does not, and would put the gutter 15px wider than the page has.
        viewport: {
          width: document.documentElement.clientWidth,
          height: document.documentElement.clientHeight,
        },
        innerHeight: window.innerHeight,
        // The clearance the placement reserves at the end of the document scroll. Read on every
        // placement because ticket 06 claims the strip reserves nothing.
        reserved: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockEnd) || 0,
        // The line the page reserves for the content area to start: the body's own left padding, which
        // is the same sum of panel width and page gutter the left strip's inset is written as (D9, ticket
        // 07). Read from the browser, so the two can be compared without quoting a length from the CSS.
        bodyPaddingLeft: parseFloat(getComputedStyle(document.body).paddingLeft) || 0,
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
        sections: sections.length,
      };
    },

    /**
     * The toolbox, both panels, and what the browser puts on top, in one read (ticket 10, spec D5, D9,
     * D15): `strip()`’s picture of the toolbox, plus what lies over every tool and control the toolbox
     * shows and at its own centre, plus the help panel’s box, level, pointer-events and answer at its own
     * centre, plus the table-of-contents panel’s box and level and the page-corner help toggle’s box.
     * Read identically with a panel open and with it closed, so “closing the panel brings the strip back,
     * at the same inset” is a comparison of two reads of the same fields and not an assumption about one.
     */
    panels() {
      const state = this.strip();
      const strip = this.anyBand();
      const help = document.getElementById('help-panel');
      const toggle = document.getElementById('help-toggle');
      const helpStyle = getComputedStyle(help);
      const centreOf = (box) => ({
        x: Math.round(box.left + box.width / 2),
        y: Math.round(box.top + box.height / 2),
      });
      const answerAt = (point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return {
          point,
          what: hit ? `${hit.tagName}.${String(hit.className).split(/\s+/).join('.')}` : null,
          isStrip: Boolean(hit && strip.contains(hit)),
          isHelp: Boolean(hit && help.contains(hit)),
          isToggle: hit === toggle,
        };
      };
      const helpBox = this.box(help);
      return {
        ...state,
        open: document.body.classList.contains('help-open'),
        collapsed: document.body.classList.contains('toc-collapsed'),
        centreAnswer: answerAt(centreOf(state.band)),
        toolAnswers: state.tools
          .filter((tool) => tool.shown)
          .map((tool) => ({ action: tool.action, ...answerAt(centreOf(tool)) })),
        controlAnswers: state.controls
          .map((control) => ({ action: control.action, ...answerAt(centreOf(control)) })),
        help: {
          ...helpBox,
          zIndex: Number.parseInt(helpStyle.zIndex, 10),
          pointerEvents: helpStyle.pointerEvents,
          opacity: Math.round(Number.parseFloat(helpStyle.opacity) * 1000) / 1000,
          answer: answerAt(centreOf(helpBox)),
        },
        helpToggle: {
          ...this.box(toggle),
          shown: this.shown(toggle),
          zIndex: getComputedStyle(toggle).zIndex,
          answer: answerAt(centreOf(this.box(toggle))),
        },
      };
    },

    /** The page gutter as the browser resolves the token, measured through a probe box. */
    gutter() {
      return this.cssLength('--ev-page-gutter');
    },

    /** A CSS length variable as the browser resolves it, measured through a probe box. The host
     * element matters: this app declares some of its tokens on body and others on the toolbox. */
    cssLength(name, host = document.body) {
      const probe = document.createElement('span');
      probe.style.cssText = `position: absolute; left: -9999px; width: var(${name}); height: 0;`;
      host.appendChild(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    },

    /**
     * Record every transition the toolbox itself starts from this moment on — transitionrun,
     * transitionend and transitioncancel, each with the property it names (ticket 08, D12). This is
     * how the fade is pinned without racing it: sampling the element mid-fade is a race with the
     * fade's own duration and with how long a read takes, while the events say what really started,
     * what really ended, and what never ran at all, whenever they are read back.
     */
    watchFade() {
      const toolbox = this.anyBand();
      window.__fadeLog = [];
      // Re-arming the watch clears the log but never adds a second set of listeners to the same
      // element, or the next placement change would be logged twice.
      if (toolbox.dataset.fadeWatched) return true;
      toolbox.dataset.fadeWatched = '';
      for (const state of ['transitionrun', 'transitionend', 'transitioncancel']) {
        toolbox.addEventListener(state, (event) => {
          if (event.target === toolbox) window.__fadeLog.push({ property: event.propertyName, state });
        });
      }
      return true;
    },
    fadeLog: () => window.__fadeLog || null,

    /** Scroll the document for real and read the strip again: a fixed box must not move (ticket 07). */
    scrolledTo(scrollY) {
      window.scrollTo(0, scrollY);
      return this.strip();
    },

    /**
     * Enter a placement change through its own control and read the toolbox back in the same task, so
     * the sample lands inside the fade instead of after it. This is measured, not assumed: a real-input
     * click costs a driver round trip that outlives the fade's 200ms, so a mid-fade read taken over the
     * driver is a race the check loses more often than it wins. Here the control's own click handler
     * runs, the style recalculation it forces is what starts the transition, and every statement after
     * it runs before the browser has moved the clock on. What is read back is still the browser's own
     * answer: its transition list, its hit test at a point, and its focus (ticket 08, spec D12).
     */
    fadeProbe(action) {
      const band = this.anyBand();
      const group = band.querySelector(':scope > .ev-add-toolbox-group');
      const control = [...(group || band).querySelectorAll(':scope > button')]
        .find((button) => button.dataset.action === action);
      if (!control) return { error: `no ${action} control on the ${band.dataset.place} toolbox` };
      const probe = { action, placeBefore: band.dataset.place };
      control.click();
      const style = getComputedStyle(band);
      probe.place = band.dataset.place;
      probe.position = style.position;
      // The fade start is meant to be written and cleared inside one turn of the event loop; reading
      // the element's own inline declarations says whether it really was handed back to the stylesheet.
      probe.inline = {
        declarations: band.style.length,
        transition: band.style.transition,
        opacity: band.style.opacity,
      };
      probe.innerHeight = window.innerHeight;
      probe.viewport = { width: window.innerWidth, height: window.innerHeight };
      probe.gutter = this.gutter();
      probe.band = this.box(band);
      probe.opacity = Number.parseFloat(style.opacity);
      probe.animations = band.getAnimations().map((animation) => ({
        kind: animation.constructor.name,
        property: animation.transitionProperty || null,
        playState: animation.playState,
      }));
      // What the browser's own hit test answers at the centre of every tool and every control, at the
      // instant the fade is running: opacity costs the author no clicks, and this is the only way that
      // is measurable — a hit test, not a reading of the rule text (D12 with D14).
      const hit = (el) => {
        const spot = this.box(el);
        const x = Math.round((spot.left + spot.right) / 2);
        const y = Math.round((spot.top + spot.bottom) / 2);
        const answer = document.elementFromPoint(x, y);
        const reached = Boolean(answer && (answer === el || el.contains(answer)));
        return { action: el.dataset.action, point: { x, y }, isIt: reached };
      };
      probe.tools = [...band.querySelectorAll(':scope > button')].map(hit);
      probe.controls = [...(group || band).querySelectorAll(':scope > button')].map(hit);
      // And focusable at that same instant: the first tool takes focus mid-fade.
      const [firstTool] = [...band.querySelectorAll(':scope > button')];
      firstTool.focus();
      probe.focusAction = firstTool.dataset.action;
      probe.focusable = document.activeElement === firstTool;
      return probe;
    },

    /** Whether an element takes part in the page: drawn, and with a box. */
    shown(el) {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden'
        && box.width > 0 && box.height > 0;
    },

    /**
     * Scroll until a content row sits under the strip, and say how many do (D18). The strip is
     * fixed, so the page is the thing that has to move to bring content into its box.
     */
    parkUnderStrip() {
      const rows = [...document.querySelectorAll(LEAF)];
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const step = Math.max(1, Math.round(window.innerHeight / 4));
      for (let scrollY = 0; scrollY <= maxScroll; scrollY += step) {
        window.scrollTo(0, scrollY);
        const strip = this.box(this.anyBand());
        const under = rows.filter((row) => {
          const box = row.getBoundingClientRect();
          return box.left < strip.right && box.right > strip.left
            && box.top < strip.bottom && box.bottom > strip.top;
        });
        if (under.length) return { scrollY: window.scrollY, overlapping: under.length };
      }
      return null;
    },

    /**
     * D18: what the strip covers. The content rows whose boxes overlap it, and what the browser
     * puts on top at the middle of its own box — plus the content column's width, measured again,
     * because D18 promises nothing reflowed to make room for the strip.
     */
    covers() {
      const strip = this.box(this.anyBand());
      const rows = [...document.querySelectorAll(LEAF)].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.left < strip.right && box.right > strip.left
          && box.top < strip.bottom && box.bottom > strip.top;
      });
      const point = [
        Math.round((strip.left + strip.right) / 2),
        Math.round((strip.top + strip.bottom) / 2),
      ];
      const hit = document.elementFromPoint(point[0], point[1]);
      return {
        strip,
        overlapping: rows.length,
        rows: rows.slice(0, 3).map((row) => `${row.className} ${JSON.stringify(this.box(row))}`),
        point,
        hitWhat: hit ? `${hit.tagName}.${hit.className}` : null,
        hitIsStrip: Boolean(hit && this.anyBand().contains(hit)),
        column: this.box(document.getElementById('evidence')),
      };
    },

    /**
     * Scroll the strip inside itself, by its own overflow amount, and read where its tools ended
     * up against its own box (D9: a short window scrolls the strip instead of losing its last tool).
     */
    scrollStripToEnd() {
      const band = this.anyBand();
      band.scrollTop = band.scrollHeight;
      return this.strip();
    },

    /**
     * Scroll one of the toolbox's own controls into its box (ticket 15, D9). A strip capped at the region
     * scrolls inside itself, so its placement group can be lying below the box's bottom edge — and a click
     * aimed at that control's page box would land on whatever content the strip is scrolled over.
     */
    revealControl(action) {
      const band = this.anyBand();
      const control = band.querySelector(`:scope > .ev-add-toolbox-group > button[data-action="${action}"]`);
      if (!control) return null;
      const here = control.getBoundingClientRect();
      const box = band.getBoundingClientRect();
      // 4px of clearance, so the button is not sitting on the strip's own border where it is cut off.
      if (here.bottom > box.bottom) band.scrollTop += here.bottom - box.bottom + 4;
      else if (here.top < box.top) band.scrollTop -= box.top - here.top + 4;
      return { action, ...this.box(control), shown: this.shown(control) };
    },

    /**
     * Whether the browser will put focus on each of the band's tools. A `display: none` button
     * is unfocusable by definition, which is the whole reason D13 asks for display rather than
     * a fade — and the thing jsdom cannot tell anyone. Asked on its own because it moves focus.
     */
    focusableTools() {
      const tools = [...document.querySelectorAll('#evidence > .ev-end-add-toolbox > button')];
      tools.forEach((tool) => tool.focus());
      return tools.filter((tool) => document.activeElement === tool).map((tool) => tool.dataset.action);
    },

    /** Who has focus now, in terms this check can reason about. */
    focused() {
      const el = document.activeElement;
      const near = (selector) => Boolean(el && el.closest && el.closest(selector));
      return {
        tag: el ? el.tagName : null,
        action: el && el.dataset ? el.dataset.action || null : null,
        // Whether the caret sits where an author could type — the only thing that makes "Escape
        // left the caret where it was" mean the document and not the band.
        editable: Boolean(el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')),
        inBand: near('[data-add-toolbox]'),
        // One of the nine tools, specifically — not a row's own control that happens to
        // carry the same action name, which is what makes the tab-order claim exact.
        bandTool: near('#evidence > .ev-end-add-toolbox > button'),
        inGroup: near('.ev-add-toolbox-group'),
      };
    },

    /**
     * Scroll to a field near the end of the document and hand back the viewport point to put
     * a caret in: close enough to the end that the real tab order runs into the band after a
     * handful of tabs, and not under the band itself.
     *
     * `clearOfPage` adds the one thing a tab-order walk needs and a right-click walk does not: the
     * field also has to answer the browser's hit test at its own centre. An edge strip is pinned over
     * the page's right edge (D18), so whether a caret click there reaches the author's row or the
     * strip is something to ask the page rather than assume — and a caret that lands on the strip
     * starts the walk from inside the toolbox, which would quietly empty the walk below it.
     */
    lateField(clearOfPage = false) {
      const fields = [...document.querySelectorAll(
        '#evidence [contenteditable="true"], #evidence .ev-url-input',
      )];
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      for (let i = fields.length - 1; i >= 0; i -= 1) {
        const field = fields[i];
        const box = this.box(field);
        const docTop = box.top + window.scrollY;
        // In the last fifth of the document.
        if (docTop < document.documentElement.scrollHeight * 0.8) continue;
        const scrollY = Math.round(docTop - window.innerHeight * 0.6);
        if (scrollY < 0 || scrollY > maxScroll) continue;
        window.scrollTo(0, scrollY);
        const point = centre(field);
        if (clearOfPage) {
          const hit = document.elementFromPoint(point.x, point.y);
          if (!hit || !(hit === field || field.contains(hit))) continue;
        }
        return { ...point, scrollY: window.scrollY, kind: `${field.tagName}.${field.className}` };
      }
      return null;
    },

    /** The field a tab-order walk starts from: `lateField`, with the page's hit test answered. */
    authorField() {
      return this.lateField(true);
    },

    /**
     * A section heading parked as low in the viewport as it can be with the band still pinned and
     * not covering it (ticket 09, spec D5). A right-click has to land on content: the band paints
     * over whatever has scrolled under it, so a point inside the band's own box answers the band and
     * no toolbox opens there at all. And it has to land as low as content allows, because the toolbox
     * it summons is centred on that point and only clamped to the viewport — the lower the point, the
     * more of that toolbox lands inside the band's box, and that overlap is the whole of D5 in
     * pixels. Returns the point to right-click, the band sitting under it and what the browser puts
     * on top there, or null when the document cannot offer one with the band still pinned.
     */
    nearBand() {
      // How far the heading's centre sits above the band's top edge: the lowest a right-click can
      // land on content, and therefore the deepest the toolbox it opens reaches into the band.
      const GAP = 8;
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      for (const title of [...document.querySelectorAll('#evidence h2.ev-title')]) {
        const here = this.box(title);
        const docTop = here.top + window.scrollY;
        const bandHeight = this.anyBand().getBoundingClientRect().height;
        // The scroll that puts this heading's centre GAP above the band's top edge.
        const scrollY = Math.round(docTop + here.height / 2
          - (window.innerHeight - bandHeight - GAP));
        if (scrollY < 0 || scrollY > maxScroll) continue;
        window.scrollTo(0, scrollY);
        const spot = this.box(title);
        const point = {
          x: Math.round(spot.left + Math.min(spot.width / 2, 120)),
          y: Math.round(spot.top + spot.height / 2),
        };
        const hit = hitAt(point, this.anyBand());
        const answer = hit.answer;
        const owner = answer && answer.closest ? answer.closest('h2.ev-title') : null;
        // The point has to answer this very heading, and not one of the chrome affordances sitting
        // on it, which the app deliberately ignores on right-click.
        if (owner !== title) continue;
        if (answer.closest('.ev-drag-handle, .ev-copy-overlay, .ev-controls')) continue;
        const bandBox = this.box(this.anyBand());
        // The band has to be pinned to the page bottom, not settled into the flow at the foot.
        if (Math.abs(bandBox.bottom - window.innerHeight) > AT) continue;
        // …and this point has to be clear of it, or there would be no toolbox to measure.
        if (point.y >= bandBox.top) continue;
        // A heading outside a section would answer the right-click with no toolbox at all.
        if (!title.closest('.ev-section')) continue;
        return {
          point,
          band: bandBox,
          // What the browser puts on top at the point about to be right-clicked: content, never the band.
          hitWhat: hit.hitWhat,
          hitIsBand: hit.hitIsBand,
        };
      }
      return null;
    },

    /**
     * The right-click toolbox as it stands over the band (ticket 09, spec D5): its own box against
     * the viewport, the band's box, both stacking levels as the browser resolved them, and for every
     * button it offers, the browser's own answer at that button's centre. The hit test is the point:
     * "painted above the band" is a measurement of what the pointer reaches, not a reading of two
     * z-index numbers — which is the same reason block 1 asks it about the band and the content.
     */
    paletteOverBand() {
      const palette = document.querySelector('#evidence > .ev-section-palette[data-section-palette]');
      if (!palette) return null;
      const band = this.anyBand();
      const bandBox = this.box(band);
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const button = (el) => {
        const spot = this.box(el);
        const point = centre(el);
        const hit = hitAt(point, band);
        return {
          action: el.dataset.action,
          shown: this.shown(el),
          disabled: Boolean(el.disabled),
          ...spot,
          point,
          // "Fully visible": the whole button, not the toolbox, inside the viewport.
          inViewport: spot.top >= -AT && spot.left >= -AT
            && spot.right <= viewport.width + AT && spot.bottom <= viewport.height + AT,
          // Is this button's own centre a point the band covers? That is the overlap being measured.
          overBand: point.x >= bandBox.left && point.x <= bandBox.right
            && point.y >= bandBox.top && point.y <= bandBox.bottom,
          hitWhat: hit.hitWhat,
          // The browser's answer at the button's centre is that button, not the band's chrome.
          hitIsButton: Boolean(hit.answer && (hit.answer === el || el.contains(hit.answer))),
          hitIsBand: hit.hitIsBand,
        };
      };
      const owner = document.querySelector('#evidence [data-palette-active]');
      return {
        phase: palette.getAttribute('data-palette-phase'),
        visible: palette.hasAttribute('data-palette-visible'),
        header: (palette.querySelector(':scope > .ev-section-palette-header') || {}).textContent?.trim() || '',
        zIndex: getComputedStyle(palette).zIndex,
        bandZIndex: getComputedStyle(band).zIndex,
        bandPlace: band.getAttribute('data-place'),
        palette: this.box(palette),
        band: bandBox,
        viewport,
        buttons: [...palette.querySelectorAll(':scope > button')].map(button),
        // Where the app says this toolbox is pointing, and what that element holds: the counts the
        // click below is measured against, before and after it.
        owner: owner ? { tag: owner.tagName, classes: owner.className, ...countContent(owner) } : null,
        document: countContent(document.getElementById('evidence')),
      };
    },

    /** The document's content counts, plus the counts inside the element stamped `bandProbe` — the
     *  section a right-click toolbox was pointing at, read again after its button was clicked. */
    contentCounts() {
      const probed = document.querySelector('#evidence [data-owner-probe]');
      return {
        document: countContent(document.getElementById('evidence')),
        owner: probed
          ? { tag: probed.tagName, classes: probed.className, connected: probed.isConnected, ...countContent(probed) }
          : null,
      };
    },

    // ---------------------------------------------------------------------------
    // 12 — the file a save writes, and what the browser keeps between loads
    // ---------------------------------------------------------------------------

    /**
     * The bytes this page's Save button would write, taken through the serializer the button uses:
     * `serialize()` in the app at the repo root (`test-evidence.html`), the same call `saveDownload`
     * puts into the downloaded blob and `saveInPlace` writes over the document's own file, and
     * exposed on the page as `evidence.serialize`. Called directly rather than by clicking Save,
     * because a real click in this browser reaches a file picker no check here can answer; the
     * portable suite does click the button. Kept on the page as well as handed back, so
     * `savedShape` can parse it the way the next load would parse the file.
     */
    saveFile() {
      const text = window.__evidence.serialize();
      window.__savedFile = text;
      if (!window.__firstSaved) window.__firstSaved = text;
      return {
        bytes: text.length,
        sections: document.querySelectorAll('#evidence > .ev-section').length,
        // Compared in the page, so the claim is about the whole file rather than a prefix of it.
        identicalToFirst: text === window.__firstSaved,
      };
    },

    /** The last saved bytes, whole. Handed to Node once, to write to a file and navigate to. */
    savedText() {
      return window.__savedFile || '';
    },

    /** The last saved bytes, parsed as a document rather than grepped as text. A saved page always
     *  *mentions* `data-place` and every placement icon, because it carries the script that stamps
     *  and draws them; `mentions` counts that out loud so the `leaked` counts below cannot be
     *  mistaken for a file that happens to hold no icons. */
    savedShape(iconPaths) {
      const text = window.__savedFile || '';
      const file = new DOMParser().parseFromString(text, 'text/html');
      const paths = new Set([...file.querySelectorAll('path')].map((path) => path.getAttribute('d')));
      return {
        bytes: text.length,
        mentions: iconPaths.filter((path) => text.includes(path)).length,
        leaked: iconPaths.filter((path) => paths.has(path)),
        markers: file.querySelectorAll('[data-place]').length,
        toolboxes: file.querySelectorAll('[data-add-toolbox], .ev-end-add-toolbox').length,
        groups: file.querySelectorAll('.ev-add-toolbox-group').length,
        controls: ['arrow-left', 'arrow-right', 'arrow-down', 'collapse', 'expand']
          .reduce((sum, action) => sum + file.querySelectorAll(`[data-action="${action}"]`).length, 0),
        sections: file.querySelectorAll('#evidence > .ev-section').length,
        // A saved page is a document, not a record of one window: nothing the browser measured
        // while the author worked rides along. (Ticket 04 pins that property itself.)
        htmlStyle: file.documentElement.getAttribute('style') || null,
      };
    },

    /** Which placement icon each control of the current placement draws, as the path itself. */
    groupIcons() {
      return [...document.querySelectorAll('#evidence > .ev-end-add-toolbox .ev-add-toolbox-group button')]
        .map((button) => {
          const path = button.querySelector(':scope > .ev-action-icon > path');
          return { action: button.dataset.action, path: path ? path.getAttribute('d') : null };
        });
    },

    /**
     * Both key-value areas, reached the way the app reaches them. On `file://` this Chromium lets
     * the page write to both — checked, not assumed — so "no placement key" is a real silence here
     * and not an assertion about an area nothing can use. The probe key this reader writes is
     * filtered back out, so the keys it reports are the page's own.
     */
    storageAreas() {
      const areas = {};
      for (const name of ['localStorage', 'sessionStorage']) {
        try {
          const area = window[name];
          area.setItem('evidence-placement-probe', '1');
          const keys = Object.keys(area).filter((key) => key !== 'evidence-placement-probe');
          area.removeItem('evidence-placement-probe');
          areas[name] = { writable: true, keys };
        } catch (error) {
          areas[name] = { writable: false, error: String((error && error.name) || error) };
        }
      }
      return areas;
    },
  };
}

/* The five controls a placement group can hold — D6's two travel arrows, the arrow back to the
 *  bottom, and D13's fold seen from both sides — which are also the five icons the registry draws
 *  for them. */
const PLACEMENT_ICONS = ['arrow-left', 'arrow-right', 'arrow-down', 'collapse', 'expand'];

/** A page box, phrased the way a failure should read. */
function describe(box) {
  return `x ${Math.round(box.left)}–${Math.round(box.right)}, y ${Math.round(box.top)}–${Math.round(box.bottom)}`;
}

/** One real left click at a viewport point. */
async function clickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(200);
}

const read = () => evaluate(client, () => window.__bp.read());
const scrollTo = (scrollY) =>
  evaluateExpression(client, `window.scrollTo(0, ${Math.round(scrollY)}), window.scrollY`);
const at = (scrollY) =>
  evaluateExpression(client, `window.__bp.at(${Math.round(scrollY)})`);
const target = () => evaluate(client, () => window.__bp.target());
const underBand = (index) =>
  evaluateExpression(client, `window.__bp.underBand(${index})`);
const toolPoint = (action) =>
  evaluateExpression(client, `window.__bp.toolPoint(${JSON.stringify(action)})`);
const clearance = () => evaluate(client, () => window.__bp.clearance());
const lateEntry = () => evaluate(client, () => window.__bp.lateEntry());
const entryPoint = (index) => evaluateExpression(client, `window.__bp.entryPoint(${index})`);
const landing = (index) => evaluateExpression(client, `window.__bp.landing(${index})`);
const parkAt = (scrollY) =>
  evaluateExpression(client, `window.__bp.parkAt(${Math.round(scrollY)})`);
const revealed = () => evaluate(client, () => window.__bp.revealed());
const foldState = () => evaluate(client, () => window.__bp.fold());
const stripState = () => evaluate(client, () => window.__bp.strip());
const panels = () => evaluate(client, () => window.__bp.panels());
const stripScrolledAt = (scrollY) => evaluateExpression(client, `window.__bp.scrolledTo(${Math.round(scrollY)})`);
const covers = () => evaluate(client, () => window.__bp.covers());
const fadeProbe = (action) => evaluateExpression(client, `window.__bp.fadeProbe(${JSON.stringify(action)})`);
const watchFade = () => evaluate(client, () => window.__bp.watchFade());
const fadeLog = () => evaluate(client, () => window.__bp.fadeLog());
const parkUnderStrip = () => evaluate(client, () => window.__bp.parkUnderStrip());
const scrollStripToEnd = () => evaluate(client, () => window.__bp.scrollStripToEnd());
const revealControl = (action) =>
  evaluateExpression(client, `window.__bp.revealControl(${JSON.stringify(action)})`);
/** Mark the live toolbox element, so a later read can say it is the same element. */
const stampProbe = (value) => evaluateExpression(client,
  `document.querySelector('#evidence > .ev-end-add-toolbox').dataset.probe = ${JSON.stringify(value)}, true`);
/** How far a band's edge sits from hugging the one control inside it: its own extent less the
 *  control's, less the band's padding and border on both sides. 0 means the box is exactly the
 *  control plus its own padding; anything else means it kept a size of its own. */
const hugs = (state, axis) => Math.abs(
  (axis === 'width' ? state.band.width - state.control.width
    : state.band.height - state.control.height)
  - (axis === 'width' ? state.padding.left + state.padding.right
    : state.padding.top + state.padding.bottom)
  - 2 * state.border,
);
/** The point a real click lands on: the centre of a measured box. */
const centreOf = (box) => ({
  x: Math.round((box.left + box.right) / 2),
  y: Math.round((box.top + box.bottom) / 2),
});
/** One of the placement group’s controls by action, out of a read of the toolbox. */
const controlNamed = (state, action) => {
  const [control] = state.controls.filter((candidate) => candidate.action === action);
  assert.ok(control, `the ${state.place} toolbox offers a "${action}" control `
    + `(it has ${state.controls.map((candidate) => candidate.action).join(', ')})`);
  return control;
};
/** The edges of two measured boxes that disagree by more than the tolerance, so “the box did not move”
 *  is one assertion that says which edge moved when it does. */
const edgesApart = (first, second) => ['left', 'right', 'top', 'bottom', 'width', 'height']
  .filter((edge) => Math.abs(first[edge] - second[edge]) > AT)
  .map((edge) => `${edge} ${Math.round(first[edge])} → ${Math.round(second[edge])}`);
/* Every pointer answer that the toolbox did not give: each point asked of a placement that the browser
 *  handed to something else — the panel over it, the page behind it, nothing at all — named with the
 *  point and what answered. An empty list is the whole of "the toolbox is reachable here". */
const answersOutOfReach = (answers) => answers
  .filter((answer) => !answer.isStrip)
  .map((answer) => `"${answer.action}" at (${answer.point.x}, ${answer.point.y}) answered ${answer.what}`);
/** Every tool a placement’s box is showing that does not answer its own centre to the pointer. Tools the
 *  box has scrolled out of view are inside the scroll rather than out of reach, so this asks only about
 *  the tools whose boxes lie inside the box (ticket 10). */
const toolsOutOfReach = (state) => answersOutOfReach(state.tools
  .filter((tool) => tool.shown
    && tool.top >= state.band.top - AT && tool.bottom <= state.band.bottom + AT
    && tool.left >= state.band.left - AT && tool.right <= state.band.right + AT)
  .map((tool) => state.toolAnswers.find((candidate) => candidate.action === tool.action))
  .filter(Boolean));
/** Whether two measured boxes take any pixels in common. */
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** The clear span between a strip's inner edge and the table-of-contents panel's outer edge. The
 *  panel's own right border belongs to the panel's box, so the span the strip should leave is the page
 *  gutter less that border — measured, never assumed. */
const clearOfPanel = (state) => state.band.left - state.panel.right;
const clearSpan = (state) => state.gutter - state.panel.border;
const focusableTools = () => evaluate(client, () => window.__bp.focusableTools());
const focused = () => evaluate(client, () => window.__bp.focused());
const lateField = () => evaluate(client, () => window.__bp.lateField());
const authorField = () => evaluate(client, () => window.__bp.authorField());
const nearBand = () => evaluate(client, () => window.__bp.nearBand());
const paletteOverBand = () => evaluate(client, () => window.__bp.paletteOverBand());
const contentCounts = () => evaluate(client, () => window.__bp.contentCounts());
const saveFile = () => evaluateExpression(client, 'window.__bp.saveFile()');
const savedText = () => evaluateExpression(client, 'window.__bp.savedText()');
const savedShape = (iconPaths) =>
  evaluateExpression(client, `window.__bp.savedShape(${JSON.stringify(iconPaths)})`);
const groupIcons = () => evaluate(client, () => window.__bp.groupIcons());
const storageAreas = () => evaluate(client, () => window.__bp.storageAreas());
/** Mark the element a right-click toolbox is pointing at, so the read after the click can say the
 *  content landed there and not somewhere else in the document. */
const stampOwner = (value) => evaluateExpression(client,
  `document.querySelector('#evidence [data-palette-active]').dataset.ownerProbe = ${JSON.stringify(value)}, true`);
/** A real right button press and release at a viewport point: the gesture that summons a toolbox. */
async function rightClickAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'right', clickCount: 1,
  });
}
/** Read a page-side value until it answers truthy, so nothing here races a toolbox opening. The poll
 *  is bounded: a toolbox that never opens reads null and the assertion that follows goes red. */
async function until(readOnce) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const value = await readOnce();
    if (value) return value;
    await wait(50);
  }
  return null;
}

/** Resize the shared tab for real, the way every other geometry check does. */
const setViewport = (width, height) =>
  client.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });

/** The smooth scroll an entry click starts, followed until the page stops moving. */
const settle = () =>
  evaluate(client, () => new Promise((resolve) => {
    let last = window.scrollY;
    let stable = 0;
    let frames = 0;
    (function tick() {
      if (window.scrollY === last) stable += 1;
      else { stable = 0; last = window.scrollY; }
      if (stable >= 5 || ++frames > 300) resolve(window.scrollY);
      else window.requestAnimationFrame(tick);
    })();
  }));

/**
 * One real key, sent to whatever has focus. `Escape` and `Enter` are named for the two things
 * this check asks of the keyboard: that Escape changes nothing, and that Enter on the fold
 * control does the fold — no scripted click, no synthetic event.
 */
async function pressKey({ key, code, keyCode, modifiers = 0, text = '', type = 'rawKeyDown' }) {
  const down = {
    type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers,
  };
  if (text) {
    down.text = text;
    down.unmodifiedText = text;
  }
  await client.send('Input.dispatchKeyEvent', down);
  await client.send('Input.dispatchKeyEvent', { ...down, type: 'keyUp', text: '', unmodifiedText: '' });
  await wait(80);
}

const pressTab = () => pressKey({ key: 'Tab', code: 'Tab', keyCode: 9 });
// Enter carries its text, which is what makes Chromium treat it as the activation key and
// fire the focused control's click — the same shape test/toc-jump-pulse.chromium.js uses.
const pressEnter = () => pressKey({
  key: 'Enter', code: 'Enter', keyCode: 13, type: 'keyDown', text: '\r',
});
const pressEscape = () => pressKey({ key: 'Escape', code: 'Escape', keyCode: 27 });
const pressCtrlE = () => pressKey({ key: 'e', code: 'KeyE', keyCode: 69, modifiers: 2, text: 'e' });
// Space activates a button on its key-up, not its key-down, and Chromium only gets that far when the
// key-down carries the character — the `rawKeyDown` every other press here sends carries none. So this
// sends a keyDown with ' ' on it and lets pressKey follow it with the keyUp that fires the click,
// which is exactly the difference between a focused button and a pressed one.
const pressSpace = () => pressKey({
  key: ' ', code: 'Space', keyCode: 32, type: 'keyDown', text: ' ',
});

/**
 * Tab the real order until `stop` says the walk has reached what the check was looking for, or it runs
 * out. The whole walk comes back however it went, so a control that is not in the order is reported as
 * unreachable rather than worked around: this is the only place in the suite that can say the keyboard
 * reaches a control at all, and it says it by walking, never by calling focus().
 */
async function tabUntil(stop, limit = 40) {
  const walk = [];
  for (let step = 0; step < limit; step += 1) {
    await pressTab();
    const here = await focused();
    walk.push(here);
    if (stop(here)) return { found: true, walk, here };
  }
  return { found: false, walk, here: await focused() };
}

/**
 * Every stop the real tab order makes inside the toolbox: tab from wherever the caret sits, and stop
 * once the walk has been through the toolbox and out of it again. The actions come back in the order
 * the browser visited them, which is what the tab order is; the reader is never told what that order
 * is supposed to be.
 */
async function tabThroughBand(limit = 40) {
  const walk = [];
  let out = null;
  for (let step = 0; step < limit; step += 1) {
    await pressTab();
    const here = await focused();
    if (here.inBand) {
      walk.push(here);
      continue;
    }
    if (walk.length) {
      out = here;
      break;
    }
  }
  return { walk, out };
}

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);

  // ---------------------------------------------------------------------------
  // 1 — mid-document: the band is at the page bottom and the content goes under it
  // ---------------------------------------------------------------------------
  const top = await read();
  assert.equal(top.band.place, 'bottom', 'the document opens in bottom placement');
  assert.equal(top.band.position, 'sticky', 'and the band is sticky, not fixed');
  assert.ok(top.maxScroll > top.innerHeight * 2,
    `a long document to scroll in (${top.maxScroll}px of scroll in a ${top.innerHeight}px viewport)`);

  const watch = await target();
  assert.ok(watch, 'the document holds a row that starts below the band, fits inside it, and can be '
    + 'scrolled there while the band is still pinned');
  assert.ok(watch.docTop > top.innerHeight,
    'that row starts below the band: its top edge is past the fold before any scroll');

  // A real scroll, by the document's own amount — the app's scroll listeners run exactly as
  // they do for a wheel, and no part of the page is asked to move itself.
  const mid = await at(watch.scrollY);
  assert.ok(Math.abs(mid.scrollY - watch.scrollY) < AT, 'the document really scrolled');
  assert.ok(Math.abs(mid.band.bottom - mid.innerHeight) <= AT,
    `the band's bottom edge sits on the viewport bottom at any scroll `
    + `(${mid.band.bottom} in a ${mid.innerHeight}px viewport, scrolled ${mid.scrollY})`);
  assert.ok(mid.band.height < mid.innerHeight / 2,
    `…and it is a band along the bottom edge, not a wall up the screen `
    + `(${mid.band.height}px tall in a ${mid.innerHeight}px viewport)`);

  const covered = await underBand(watch.index);
  assert.ok(covered.underBand,
    `the watched row has scrolled to lie wholly under the band `
    + `(row ${covered.row.top}–${covered.row.bottom}, band ${covered.band.top}–${covered.band.bottom})`);
  assert.ok(covered.withinBandEdges, '…inside the band horizontally, not past its edge');
  assert.ok(covered.hitIsBand && !covered.hitIsRow,
    `the browser puts the band over that row, not the row over it (elementFromPoint: ${covered.hitWhat})`);

  assert.match(mid.band.background, /^rgb\(\d+, \d+, \d+\)$/,
    `the band is an opaque fill, not a translucent tint (${mid.band.background})`);
  assert.equal(mid.band.background, mid.toolbar.background,
    'the opaque page surface the sticky document toolbar already uses');

  assert.ok(Math.abs(mid.band.width - mid.evidence.width) <= AT,
    `the band is as wide as the content column (${mid.band.width} against ${mid.evidence.width})`);
  assert.ok(Math.abs(mid.band.left - mid.evidence.left) <= AT
    && Math.abs(mid.band.right - mid.evidence.right) <= AT,
    `…and it lines up with the canvas, not the viewport `
    + `(band ${mid.band.left}–${mid.band.right}, canvas ${mid.evidence.left}–${mid.evidence.right})`);
  assert.ok(mid.band.width < mid.innerWidth - 2 * AT,
    `the band does not span the viewport (${mid.band.width} in a ${mid.innerWidth}px window)`);

  // ---------------------------------------------------------------------------
  // 2 — the foot of the document: the band settles into the flow (sticky, not fixed)
  // ---------------------------------------------------------------------------
  const foot = await at(mid.maxScroll);
  assert.ok(Math.abs(foot.scrollY - foot.maxScroll) < AT, 'the document is scrolled to its end');
  assert.ok(Math.abs(foot.band.bottom - foot.evidence.bottom) <= AT,
    `the band has come to rest in its own place in the flow `
    + `(band bottom ${foot.band.bottom}, content column bottom ${foot.evidence.bottom})`);
  const lift = foot.innerHeight - foot.band.bottom;
  assert.ok(
    Math.abs(lift - (foot.pagePaddingBottom + foot.band.marginBottom)) <= AT,
    `it lifts off the viewport edge by exactly the page's bottom padding plus its own bottom margin `
    + `(lift ${lift}, padding ${foot.pagePaddingBottom}, margin ${foot.band.marginBottom}) — `
    + 'a band pinned to the viewport instead of the document would still be flush here',
  );

  // ---------------------------------------------------------------------------
  // 3 — an add started from the band, from mid-document: the rebuilt band sticks again
  // ---------------------------------------------------------------------------
  const beforeScroll = await at(watch.scrollY);
  const beforeAdd = await toolPoint('add-section-top');
  assert.ok(beforeAdd.top >= 0 && beforeAdd.bottom <= beforeAdd.viewport,
    `the tools are on screen without going anywhere (button ${beforeAdd.top}–${beforeAdd.bottom})`);
  assert.equal(beforeAdd.scrollY, beforeScroll.scrollY, 'reading the tool point did not move the page');
  await clickAt(beforeAdd);

  const afterAdd = await read();
  assert.equal(afterAdd.toolboxes, 1, 'the add left one add toolbox, the one the app rebuilt');
  assert.equal(afterAdd.sections, beforeScroll.sections + 1, 'the click from the band added a section');
  assert.equal(afterAdd.band.place, 'bottom', '…and the rebuilt toolbox carries the placement it had');

  // The new section takes focus, and the browser scrolls it in — so the question this block
  // asks is of the *rebuilt* element at a scroll where sticking is observable: does the
  // toolbox the add constructed from scratch draw as the band again?
  const afterScroll = await at(watch.scrollY);
  assert.equal(afterScroll.band.position, 'sticky', 'the rebuilt toolbox is a sticky band');
  assert.ok(Math.abs(afterScroll.band.bottom - afterScroll.innerHeight) <= AT,
    `…pinned to the bottom edge again after the rebuild `
    + `(${afterScroll.band.bottom} in a ${afterScroll.innerHeight}px viewport, scrolled ${afterScroll.scrollY})`);

  // ---------------------------------------------------------------------------
  // 4 — clearance: the space the band reserves at the end of the scroll (ticket 04, D3)
  // ---------------------------------------------------------------------------
  //
  // The reservation is one property on the root scroller, spent by the browser rather
  // than by the app, so it is measurable nowhere else. Three measurements, every one of
  // them against a live box rather than a number this file believes:
  //
  //   a. a sweep of widths: the reservation equals the band's own height at every width,
  //      and the band re-wraps as the content column narrows, so the two move together.
  //      Only the end edge is reserved at any of them.
  //   b. a real click on a late table-of-contents entry: the heading arrives at its own
  //      landing offset — below the sticky document toolbar, above the band — which is
  //      what says the reservation stops at the bottom edge. Written as the
  //      `scroll-padding` shorthand, the top edge is reserved too and every jump lands a
  //      band-height late.
  //   c. a caret parked mid-document with the band over the bottom of its row, then
  //      `+ comment` clicked in the band: the row the add created is revealed above the
  //      band. This is where the reservation actually bites, and no call site moved to
  //      make it happen.

  // (a) The sweep. The band's height is a wrapped row of labelled buttons, so it follows
  // the width of the content column, and at the narrow end of the sweep its tools wrap to
  // an extra line. A clearance copied from anything other than the band cannot follow that.
  const sweep = [];
  for (const width of [1280, 1100, 900, 720, 520]) {
    await setViewport(width, 900);
    await wait(250); // the band re-wraps and the observation re-measures
    sweep.push({ width, ...(await clearance()) });
  }
  for (const sample of sweep) {
    assert.ok(sample.bandHeight > 0, `the band has a box at ${sample.width}px`);
    assert.ok(
      Math.abs(sample.reserved - sample.bandHeight) <= AT,
      `at ${sample.width}px the scroll reserves ${sample.reservedRaw} — the band's own `
      + `${sample.bandHeight}px, measured from the band and not from anywhere else`,
    );
    assert.equal(sample.reservedTop, 0,
      `…and only the end edge is reserved at ${sample.width}px`);
  }
  const bandHeights = sweep.map((sample) => sample.bandHeight);
  const reservations = sweep.map((sample) => sample.reserved);
  const bandSpread = Math.max(...bandHeights) - Math.min(...bandHeights);
  // The band is a row of buttons, so it grows by a whole line of tool labels when it
  // re-wraps. Anything smaller than that is the same row drawn twice, and a sweep that
  // never re-wrapped would not separate a measured clearance from a copied constant.
  const A_LINE = 10;
  assert.ok(bandSpread >= A_LINE,
    `the band really does re-wrap across the sweep (${bandHeights.join(' / ')}px, `
    + `${bandSpread}px of change), so a hand-tuned constant could not match it at every width`);
  assert.ok(
    Math.abs((Math.max(...reservations) - Math.min(...reservations)) - bandSpread) <= AT,
    `and the reservation moves with it, step for step (${bandHeights.join(' / ')}px `
    + `against ${reservations.join(' / ')}px)`,
  );

  // (b) A jump near the end of a long document, clicked for real in the panel.
  await setViewport(1280, 900);
  await wait(250);
  const jump = await lateEntry();
  assert.ok(jump, 'the fixture has a section in the last third of the document whose jump is not '
    + 'clamped by the scroll limit, so its landing is the stylesheet answering');
  const beforeJump = await read();
  const entry = await entryPoint(jump.index);
  assert.ok(entry.inSlice, `the "${jump.label}" entry is inside the panel's slice, so the pointer lands on it`);
  assert.ok(Math.abs(entry.pageMoved) <= AT, 'bringing the entry into the panel did not move the page');
  await clickAt(entry);
  const settledScroll = await settle();
  assert.ok(settledScroll - beforeJump.scrollY > beforeJump.innerHeight / 2,
    `the jump travelled a real distance — ${settledScroll - beforeJump.scrollY}px in a `
    + `${beforeJump.innerHeight}px window, from ${beforeJump.scrollY} to ${settledScroll} of ${jump.maxScroll})`);
  const landed = await landing(jump.index);
  assert.ok(
    Math.abs(landed.scrollY - landed.maxScroll) > AT,
    `the document did not hit its scroll limit on the way (${landed.scrollY} of ${landed.maxScroll}), `
    + 'so where the heading lands is the stylesheet\'s answer',
  );
  assert.ok(Math.abs(landed.heading.top - landed.offset) <= AT,
    `the heading stopped at its own ${landed.offset}px landing offset — not a band-height below it `
    + `(heading top ${landed.heading.top}, band top ${landed.band.top}); the clearance is the end `
    + 'edge only, so the top-side decision the jump and the current-section mark share is untouched');
  assert.ok(landed.heading.top >= landed.toolbar.bottom - AT,
    `…clear below the sticky document toolbar (toolbar bottom ${landed.toolbar.bottom})`);
  assert.ok(landed.heading.bottom <= landed.band.top - AT,
    `…and clear above the band (heading bottom ${landed.heading.bottom}, band top ${landed.band.top}) `
    + `— the ${jump.label} heading is readable, not stored behind the chrome`);

  // (c) An add started from the band while the author is working mid-document: the element
  // it creates is revealed above the band, with no nudge of the wheel afterwards.
  let parked = null;
  let parkedAt = null;
  for (const fraction of [0.5, 0.35, 0.65, 0.2, 0.8, 0.42, 0.58]) {
    const scroll = Math.round((await read()).maxScroll * fraction);
    parked = await parkAt(scroll);
    if (parked) { parkedAt = scroll; break; }
  }
  assert.ok(parked, 'somewhere in the document there is a row to work on, clear of the band, with a row-height of band overhanging the next row');
  const commentsBefore = (await revealed()).comments;
  await clickAt(parked.field); // a real caret in a real row: this is the anchor the add lands against
  const anchorScroll = (await read()).scrollY;
  const addPoint = await toolPoint('add-comment');
  assert.ok(addPoint.top >= 0 && addPoint.bottom <= addPoint.viewport,
    'the + comment control is on screen in the band, from mid-document');
  await clickAt(addPoint);
  const shown = await revealed();
  assert.ok(shown.row, `the add left focus in the row it created (${shown.focused})`);
  assert.ok(shown.comments > commentsBefore,
    `the click added a comment row (${commentsBefore} → ${shown.comments})`);
  assert.ok(shown.scrollY > anchorScroll,
    `the page moved of its own accord to show it (${anchorScroll} → ${shown.scrollY}px, parked at ${parkedAt})`);
  assert.ok(shown.inViewport,
    `the new row is in the viewport (${shown.row.top}–${shown.row.bottom} in a ${shown.viewport}px window)`);
  assert.ok(shown.aboveBand,
    `…above the band, not under it (row bottom ${shown.row.bottom}, band top ${shown.band.top}) — `
    + 'the author never has to nudge the wheel to see what the app just made');

  // ---------------------------------------------------------------------------
  // 5 — the fold: one click, and the band is a single control (ticket 05, D6, D8, D13, D14)
  // ---------------------------------------------------------------------------
  //
  // The portable suite reads the placement marker, the tooltips and the stylesheet rule text.
  // What is measured here is what only layout can say: that the open band keeps a gutter clear
  // of its placement group, that one real click leaves a box that has genuinely shrunk to the
  // one control it holds, that this control answers the pointer across its whole box and not
  // just across its 16px of icon, that the nine tools have left the page, the tab order and
  // the pointer alike, and that a single icon at the page corner reserves nothing at the end of
  // the scroll.

  // (a) Open, the group belongs to the band. D2 says the band's box is what contains the
  //     toolbox's controls; D6 says the tools keep a gutter clear of the group, so a wrapped
  //     row can never slide under the control the author is aiming at.
  const open = await foldState();
  assert.equal(open.place, 'bottom', 'the band is still open when the fold is tried');
  assert.equal(open.control.action, 'collapse', 'and its fold control faces inward');
  assert.equal(open.control.title, 'Hide the add toolbox to a single icon.', 'named by D8\'s tooltip');
  assert.equal(open.control.label, open.control.title, 'and by the same words as its accessible name');
  assert.equal(open.control.text, '', 'with nothing drawn but the icon');
  assert.equal(open.control.expanded, 'true', 'and the expanded state reported');
  assert.equal(open.tools.drawn, TOOL_ACTIONS.length, 'nine tools laid out');
  assert.ok(open.group.shown, 'and the placement group drawn beside them');
  assert.ok(
    open.control.top >= open.band.top - AT && open.control.bottom <= open.band.bottom + AT
      && open.control.left >= open.band.left - AT && open.control.right <= open.band.right + AT,
    `the group's control is inside the band's own box (${describe(open.control)} in ${describe(open.band)})`,
  );
  assert.ok(
    open.band.right - open.border - open.control.right >= 0
      && open.band.right - open.border - open.control.right <= open.padding.right + AT,
    `the control sits in the gutter the band keeps for it, at the band's outer end `
    + `(${open.band.right} − ${open.border} − ${open.control.right} inside a ${open.padding.right}px gutter)`,
  );
  assert.ok(
    open.group.top >= open.band.top - AT && open.group.bottom <= open.band.bottom + AT
      && open.group.left >= open.band.left - AT && open.group.right <= open.band.right + AT,
    `the whole column of placement controls sits inside the band's own fill `
    + `(${describe(open.group)} in ${describe(open.band)}) — D4's opaque surface covers every control `
    + 'the band holds, which is why the band keeps itself as tall as the group\'s column',
  );
  assert.ok(
    Math.abs((open.group.top + open.group.bottom) / 2 - (open.band.top + open.band.bottom) / 2) <= 1,
    'and the column is centred against the band it is pinned to, not dropped onto one of its rows',
  );
  assert.ok(open.tools.box.right <= open.control.left - AT,
    `D6's gutter is real: the tools stop at ${open.tools.box.right}, the control starts at ${open.control.left}`);
  assert.equal(open.tools.overlaps, 0,
    `and no tool's box touches the group's column (${describe(open.group)})`);
  // And it is as wide as the thing it keeps clear, not merely non-zero: a gutter thinner than
  // the control plus the inset it sits at is a gutter a wrapped row of tools could sit under.
  const openInset = open.band.right - open.border - open.control.right;
  assert.ok(open.padding.right >= openInset + open.control.width,
    `the gutter measures the group it reserves room for (${open.padding.right}px of band padding for a `
    + `${open.control.width}px control sitting ${openInset.toFixed(1)}px in from the band's edge)`);
  for (const aim of open.aims) {
    assert.equal(aim.action, 'collapse',
      `the control answers at its ${aim.where} (${aim.x}, ${aim.y}) even with the tools around it, and nothing of the tools is over it`);
  }

  // One width is one shape of the band, and D6's promise is about every shape: as the nine tools
  // re-wrap, the group stays inside the band, at its outer end, clear of every tool, and adds no
  // row of its own — the band's content edge sits exactly where the last row of tools ends. A flex
  // item in the band would take a line of its own the moment the tools filled one.
  const wrap = [];
  for (const width of [1100, 860, 640, 520]) {
    await setViewport(width, 900);
    await wait(220);
    wrap.push({ width, state: await foldState() });
  }
  const rowsAt = wrap.map(({ width, state }) =>
    `${width}px: ${Math.round(state.tools.box.bottom - state.tools.box.top)}px of tools`);
  assert.ok(new Set(wrap.map(({ state }) => Math.round(state.tools.box.bottom - state.tools.box.top))).size > 1,
    `the sweep really re-wrapped the tools (${rowsAt.join(', ')})`);
  for (const { width, state } of wrap) {
    assert.ok(state.group.shown && state.control.shown,
      `${width}px: the group is drawn at every shape the tools take`);
    assert.ok(
      state.control.top >= state.band.top - AT && state.control.bottom <= state.band.bottom + AT,
      `${width}px: still inside the band's own box (${describe(state.control)} in ${describe(state.band)})`,
    );
    assert.ok(state.band.right - state.border - state.control.right <= state.padding.right + AT,
      `${width}px: still at the band's outer end, in the gutter it keeps for it`,
    );
    assert.ok(state.tools.box.right <= state.control.left - AT,
      `${width}px: no tool reaches into the group's column (tools end at ${state.tools.box.right}, `
      + `the control starts at ${state.control.left})`,
    );
    assert.equal(state.tools.overlaps, 0,
      `${width}px: no tool's box overlaps the group's column at all (${describe(state.group)})`);
    // The band is exactly as tall as the taller of the two things it holds — the tools' wrapped
    // rows or the group's column — and not a pixel more. That is the whole D6 promise restated as a
    // measurement: the pinned group never takes a row of the band's own, and a second control in
    // its column (ticket 06's arrow) costs the band the control's height and nothing else.
    const tallest = Math.max(state.tools.box.bottom - state.tools.box.top, state.group.height);
    assert.ok(
      Math.abs(state.band.height
        - (tallest + state.padding.top + state.padding.bottom + 2 * state.border)) <= AT,
      `${width}px: the band is exactly as tall as the taller of its contents `
      + `(tools ${Math.round(state.tools.box.bottom - state.tools.box.top)}px, group column ${Math.round(state.group.height)}px, `
      + `band ${Math.round(state.band.height)}px)`,
    );
    assert.ok(
      state.group.top >= state.band.top - AT && state.group.bottom <= state.band.bottom + AT,
      `${width}px: and the whole column stays inside the band's fill (${describe(state.group)})`,
    );
  }

  // Back to the width the rest of this section reads at, and re-read for the click.
  await setViewport(1280, 900);
  await wait(250);
  const openBand = await foldState();

  // (b) One real click at the control's centre folds the band.
  await clickAt(openBand.point);
  await scrollTo(mid.scrollY);
  const shut = await foldState();
  assert.ok(shut.scrollY < shut.maxScroll - AT,
    `read with the band pinned, mid-document (${shut.scrollY} of ${shut.maxScroll})`);
  assert.equal(shut.place, 'hidden', 'D13: the placement marker moved to hidden');
  assert.ok(shut.focusIsControl,
    'and the press left the author\'s focus on the control they pressed — which is D14\'s premise: '
    + 'the Escape that follows is the band\'s own field cancel');
  assert.equal(shut.control.action, 'expand', 'and the very same control now faces outward');
  assert.equal(shut.control.title, 'Show the add toolbox.', 'with the other tooltip, verbatim');
  assert.equal(shut.control.label, shut.control.title, 'and the same words as its accessible name');
  assert.equal(shut.control.expanded, 'false', 'and the collapsed state reported');
  assert.equal(shut.tools.drawn, 0, 'not one tool is drawn');
  assert.deepEqual(shut.tools.displays, ['none'],
    `the tools are display: none, which is the only treatment that also takes them out of the tab order (${shut.tools.displays})`);
  assert.ok(shut.group.shown && shut.control.shown, 'the group and its control are what the band is now');
  assert.ok(hugs(shut, 'width') <= AT,
    `the box has shrunk to the control it holds: ${shut.band.width}px around a ${shut.control.width}px control `
    + `with ${shut.padding.left}/${shut.padding.right}px of padding and ${shut.border}px of border`,
  );
  assert.ok(hugs(shut, 'height') <= AT,
    `and hugs it the same way vertically (${shut.band.height} around ${shut.control.height})`,
  );
  assert.ok(shut.control.width >= shut.icon.width && shut.control.height >= shut.icon.height,
    `the control is a box around the icon, not the icon itself (${shut.control.width}x${shut.control.height} around ${shut.icon.width}x${shut.icon.height})`);
  assert.equal(shut.position, 'sticky', 'the folded band is still the sticky band it was');
  assert.equal(shut.zIndex, open.zIndex, 'at the band\'s own stacking level, so content still goes under it');
  assert.ok(
    Math.abs(shut.control.bottom - (shut.viewport - shut.border - shut.padding.bottom)) <= AT,
    `pinned to the bottom edge of the page with the band's own padding beneath it `
    + `(control bottom ${shut.control.bottom}, viewport ${shut.viewport})`,
  );
  assert.ok(Math.abs(shut.band.right - shut.column.right) <= AT,
    `at the outer end of the content column, where the group always sat (${shut.band.right} against ${shut.column.right})`);
  assert.equal(
    shut.reserved, 0,
    'D3: a single icon at the page corner reserves nothing at the end of the scroll',
  );
  for (const aim of shut.aims) {
    assert.equal(aim.action, 'expand',
      `the whole box is the hit area — its ${aim.where} (${aim.x}, ${aim.y}) answers the control, not the icon`);
  }
  assert.deepEqual(await focusableTools(), [],
    'the browser refuses focus to all nine folded tools: D13\'s single icon is the only thing in the tab order');

  // (c) The keyboard gets to the control, and the keyboard operates it. Walked from a real
  //     caret, one real Tab at a time: the walk is the evidence that the nine tools are gone
  //     from the order, and not merely invisible.
  const field = await lateField();
  assert.ok(field, 'the fixture has a field near the end of the document to work in');
  await clickAt(field);
  const caretBefore = await focused();
  await pressEscape();
  const afterEscape = await foldState();
  const caretAfter = await focused();
  assert.equal(afterEscape.place, 'hidden',
    'Escape with the caret in a field changes no placement and unfolds nothing (D14)');
  assert.equal(afterEscape.sections, shut.sections, 'and it adds nothing to the document either');
  assert.ok(caretBefore.editable && caretAfter.editable,
    `the caret was in an editable field before (${caretBefore.tag}) and is in one after (${caretAfter.tag})`);
  assert.deepEqual(caretAfter, caretBefore,
    'and the caret is in the same kind of field it was — Escape cancels the band\'s field, not the author\'s place in the document');
  const walk = await tabUntil((here) => here.inGroup, 25);
  assert.ok(walk.found, `the real tab order reaches the placement control (${walk.walk
    .map((step) => step.action || step.tag).join(' → ')})`);
  assert.deepEqual(walk.walk.filter((step) => step.bandTool), [],
    'and passes none of the nine tools on the way — a folded band really is one control deep');
  await pressEnter();
  const back = await foldState();
  assert.equal(back.place, 'bottom', 'Enter on the focused control brings the band back');
  assert.ok(back.focusIsControl,
    'and the very same control keeps the author\'s focus while it does, rather than being rebuilt under them');
  assert.equal(back.tools.drawn, TOOL_ACTIONS.length, 'with all nine tools drawn again');
  assert.equal(back.control.action, 'collapse', 'and the same control facing inward once more');
  assert.ok(
    Math.abs(back.reserved - back.band.height) <= AT,
    `and the reservation comes back with it (${back.reserved} for a ${back.band.height}px band)`,
  );

  // (d) Folded again, a real keyboard add. The add rebuilds the toolbox from scratch, and the
  //     rebuilt element has to come back folded — the failure mode the spec calls the most
  //     likely one, seen where the band actually is.
  await clickAt(back.point);
  assert.equal((await foldState()).place, 'hidden', 'folded again, by a second real click');
  const beforeFoldAdd = await foldState();
  await pressCtrlE();
  await wait(220);
  const added = await foldState();
  assert.equal(added.sections, beforeFoldAdd.sections + 1, 'Ctrl+E adds a section with the band folded');
  assert.equal(added.place, 'hidden', 'and the toolbox the add rebuilt is still folded');
  assert.equal(added.tools.drawn, 0, 'with its nine tools still undrawn');
  assert.ok(hugs(added, 'width') <= AT,
    `hugging its one control exactly as the element it replaced did (${added.band.width}px)`,
  );

  // D14: and a narrower window does not unfold it either, or wrap the group onto a line of its
  // own — the one thing the pinned group is there to prevent.
  await setViewport(520, 900);
  await wait(250);
  const narrow = await foldState();
  assert.equal(narrow.place, 'hidden', 'a resize changes no placement');
  assert.equal(narrow.tools.drawn, 0, 'and the band is still a single control');
  assert.ok(narrow.control.shown && narrow.control.top >= 0 && narrow.control.bottom <= narrow.viewport,
    `still on screen at the page corner (${describe(narrow.control)} in a ${narrow.viewport}px window)`);
  await setViewport(1280, 900);
  await wait(250);

  // D16, for the state where the band is nothing but this control: the print view carries
  // neither the band nor the icon that is all it holds.
  await client.send('Emulation.setEmulatedMedia', { media: 'print' });
  await wait(120);
  const printed = await foldState();
  assert.ok(!printed.group.shown && !printed.control.shown && printed.tools.drawn === 0,
    `the print view draws no band, no group and no fold control (${JSON.stringify({
      group: printed.group.shown, control: printed.control.shown, tools: printed.tools.drawn, })})`);
  assert.ok(printed.sections > 0, 'while the authored content is all still there to print');
  await client.send('Emulation.setEmulatedMedia', { media: '' });
  await wait(120);

  // ---------------------------------------------------------------------------
  // 6 — the right edge strip: one click, and the toolbox is a column down the page
  //     (ticket 06, spec D6, D7, D8, D9, D18)
  // ---------------------------------------------------------------------------
  //
  // The portable suite reads the marker, the control set, the tooltips and the rule text. What is
  // measured here is what no rule text can say: that the strip really is pinned to the viewport's
  // right edge, inset by the page gutter as the browser resolves the token; that it holds that
  // ground while a long document scrolls under it, at the top, in the middle and at the foot;
  // that the nine tools are still there with their labels, hints and tooltips, stacked down the
  // edge with the group lying across the bottom of the column and the fold at its outer end; that
  // a short window caps the strip at the viewport height less two gutters and makes it scroll
  // inside itself instead of losing its last tool; that it covers content where the two overlap and
  // the content column is not a pixel narrower for it; and that the print view carries none of it.

  // (a) The way in: the folded band, the open band, the strip — one real click each.
  const foldedFirst = await foldState();
  assert.equal(foldedFirst.place, 'hidden', 'the band is still folded where section 5 left it');
  assert.deepEqual(foldedFirst.controls.map((control) => control.action), ['expand'],
    'and a folded band holds its one expand control and no travel arrow at all (D13)');
  await clickAt(foldedFirst.point);
  const asBand = await stripState();
  assert.equal(asBand.place, 'bottom', 'expanding gives the bottom band back');
  assert.deepEqual(asBand.controls.map((control) => control.action), ['arrow-left', 'arrow-right', 'collapse'],
    'and the band\'s group holds both travel arrows in front of the fold, in that order (D6). Rewritten '
    + 'for ticket 07 rather than left asserting the pair it saw: the right-edge arrow is still there, '
    + 'still in front of the fold, and the left-edge arrow now stands beside it.');
  const rightArrow = asBand.controls.find((control) => control.action === 'arrow-right');
  assert.equal(rightArrow.title, 'Move the add toolbox to the right edge of the page.',
    'named by D8\'s tooltip, verbatim');
  assert.equal(rightArrow.label, rightArrow.title, 'and by the same words as its accessible name');
  assert.equal(rightArrow.text, '', 'with nothing drawn but the icon');
  assert.ok(rightArrow.shown, 'the arrow is drawn, and aimed at like any other control');

  // D4, now that the group holds two controls stacked instead of one: the column is pinned out of the
  // flex flow, so it adds nothing to the band's height, while the band's opaque fill still has to cover
  // every control it holds. Measured at the widths where the nine tools re-wrap from two rows to four,
  // the column of controls stays inside the box that paints behind it — expected from the measured boxes
  // and never from a length this file believes.
  for (const width of [1280, 900, 640]) {
    await setViewport(width, 900);
    await wait(250);
    const covered = await stripState();
    const toolSpan = Math.max(...covered.tools.map((tool) => tool.bottom))
      - Math.min(...covered.tools.map((tool) => tool.top));
    const tallestColumn = Math.max(toolSpan, covered.group.height);
    assert.ok(covered.group.top >= covered.band.top - AT
      && covered.group.bottom <= covered.band.bottom + AT,
      `${width}px: the stacked controls sit inside the band's own box — `
      + `${Math.round(covered.group.top)}–${Math.round(covered.group.bottom)} of controls inside `
      + `${Math.round(covered.band.top)}–${Math.round(covered.band.bottom)} of band`);
    assert.ok(covered.band.height + AT
      >= tallestColumn + covered.padding.top + covered.padding.bottom + 2 * covered.border,
      `${width}px: and the box is at least as tall as the taller of the two columns it holds — tools at `
      + `${Math.round(toolSpan)}px, controls at ${Math.round(covered.group.height)}px, in a `
      + `${Math.round(covered.band.height)}px band. Here the tools' rows carry that on their own; the `
      + `band's own height floor is what keeps the same claim true wherever the tools fit a single row.`);
  }
  await setViewport(1280, 900);
  await wait(250);

  await stampProbe('band');
  // The aim is read again rather than clicked where the arrow stood before the width sweep: a resize
  // settles the page at a different scroll offset, and a band that has come to rest in the flow sits
  // wherever the reflowed document puts it. The click has to aim at where the control is now.
  const bandReady = await stripState();
  assert.equal(bandReady.place, 'bottom', 'the sweep changed no placement on the way back');
  // The aim names the right-edge arrow rather than taking the group's first child: ticket 07 put the
  // left arrow in front of it, and a check that clicked controls[0] would now be a check about the
  // left edge. The click has to aim at where the control is now, and at the control this section is about.
  const [intoTheEdge] = bandReady.controls.filter((control) => control.action === 'arrow-right');
  await clickAt(centreOf(intoTheEdge));
  const asStrip = await stripState();
  assert.equal(asStrip.place, 'right', 'one click at the arrow\'s centre moved the toolbox to the right edge');
  assert.equal(asStrip.probe, 'band',
    'and it is the very element the band was — never rebuilt, never replaced at the page edge');
  assert.equal(asStrip.parent, 'evidence', 'still a direct child of the evidence root (D1)');
  assert.equal(asStrip.afterLastSection, true, 'still the element that follows the last top-level section');
  assert.equal(asStrip.position, 'fixed', 'pinned to the page, not carried by the document scroll');
  assert.ok(asBand.reserved > 0,
    `the bottom band reserves its own height at the end of the scroll (${asBand.reserved}px)`);
  assert.equal(asStrip.reserved, 0,
    'and the strip reserves nothing: the clearance rule is written for the bottom placement, and a box '
    + 'pinned to the viewport covers what it sits over rather than pushing the page out of the way');
  const GUTTER = asStrip.gutter;
  assert.ok(GUTTER > 0, `the page gutter resolves to a real inset (${GUTTER}px)`);
  assert.ok(asStrip.band.top >= GUTTER - AT,
    `held at least a page gutter in from the top (${asStrip.band.top} against a ${GUTTER}px gutter): a `
    + 'strip never rises above the region its two vertical insets describe. Where inside that region it '
    + 'sits is section 14; the horizontal inset is exact, just below (D9, 15)');
  assert.ok(Math.abs(asStrip.viewport.width - asStrip.band.right - GUTTER) <= AT,
    `and in from the viewport's right edge by the same gutter: the strip ends at ${asStrip.band.right} in a `
    + `${asStrip.viewport.width}px window with a ${GUTTER}px gutter`);
  assert.ok(asStrip.band.left >= GUTTER - AT,
    `…and it is wholly on the page (${describe(asStrip.band)})`);
  // The width follows from the same D9 claim: the strip is as wide as the labelled tools it carries, not
  // as wide as the content column the band filled. Measured against the widest tool's own box, which is
  // what puts the strip's left edge where the claim above says it is.
  const widestTool = Math.max(...asStrip.tools.map((tool) => tool.width));
  assert.ok(Math.abs(asStrip.band.width
    - (widestTool + 2 * asStrip.padding.left + 2 * asStrip.border)) <= AT,
    `${Math.round(asStrip.band.width)}px of strip around a ${Math.round(widestTool)}px tool with `
    + `${asStrip.padding.left}px of padding and ${asStrip.border}px of border — no wider than the tools, `
    + 'and no narrower, so the tools are drawn side to side rather than clipped');
  assert.equal(asStrip.zIndex, asBand.zIndex,
    'at the bottom band\'s own stacking level, so the panels still win against it and it wins against content');
  assert.match(asStrip.background, /^rgb\(\d+, \d+, \d+\)$/,
    `an opaque fill, not a translucent tint (${asStrip.background})`);
  assert.equal(asStrip.background, asBand.background,
    'the same page surface the band paints with — content under the strip is covered, not ghosted (D4)');
  assert.ok(Math.abs(asStrip.column.width - asBand.column.width) <= AT
    && Math.abs(asStrip.column.left - asBand.column.left) <= AT,
    `D18: and nothing reflowed to make room for it — the content column is ${describe(asStrip.column)} `
    + `against ${describe(asBand.column)} as it was on the band`);

  // D9: the strip is the toolbox, not a shrunken copy of it. Read as words, and as a column.
  assert.deepEqual(
    asStrip.tools.map((tool) => [tool.action, tool.label, tool.hint, tool.tip]),
    asBand.tools.map((tool) => [tool.action, tool.label, tool.hint, tool.tip]),
    'the nine tools are word for word what the band carried — labels, shortcut hints and tooltips intact',
  );
  assert.equal(asStrip.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length, 'every one of them drawn');
  const [firstTool] = asStrip.tools;
  assert.ok(new Set(asStrip.tools.map((tool) => Math.round(tool.width))).size > 1,
    `the tools keep their own widths — ${[...new Set(asStrip.tools.map((tool) => Math.round(tool.width)))].join(', ')}px — `
    + 'rather than stretching to the column or wrapping into a second stack of it sideways');
  for (const tool of asStrip.tools) {
    assert.ok(Math.abs(tool.left - firstTool.left) <= AT,
      `${tool.action} starts where the column starts (${tool.left} against ${firstTool.left}) — one column down the edge, not a reflowed grid`);
  }
  asStrip.tools.forEach((tool, index) => {
    if (!index) return;
    const above = asStrip.tools[index - 1];
    assert.ok(tool.top >= above.bottom - AT,
      `${tool.action} comes below ${above.action}, in the order the toolbox holds them`);
  });
  const lastTool = asStrip.tools.at(-1);
  assert.ok(asStrip.group.top >= lastTool.bottom - AT,
    `the group lies across the bottom of the column, below every tool (group top ${asStrip.group.top}, `
    + `last tool bottom ${lastTool.bottom})`);
  assert.deepEqual(asStrip.controls.map((control) => control.action), ['arrow-left', 'arrow-down', 'collapse'],
    'and its row is the way across to the left edge, the way back to the bottom, then the fold — no '
    + 'second right arrow, since that would be a no-op. Extended for ticket 07: the left arrow joins '
    + 'the row at its inner end, and D6\'s claim about the fold at the outer end below still stands.');
  const downControl = asStrip.controls.find((control) => control.action === 'arrow-down');
  const foldControl = asStrip.controls.at(-1);
  assert.equal(downControl.title, 'Move the add toolbox back to the bottom of the document.',
    'D8\'s return tooltip, verbatim');
  assert.equal(downControl.label, downControl.title, 'and its accessible name, the same words');
  assert.equal(downControl.text, '', 'icon-only like the arrow that came in');
  assert.ok(downControl.shown && foldControl.shown, 'both drawn at the bottom of the strip');
  assert.ok(foldControl.left > downControl.left
    && foldControl.right >= downControl.right - AT
    && foldControl.right <= asStrip.group.right + AT,
    `D6's outer end: the fold is the last thing in the row, nearest the edge the strip is parked on `
    + `(fold ${describe(foldControl)}, arrow ${describe(downControl)}, group ${describe(asStrip.group)})`);

  // (b) It holds its ground. The document scrolls for real, past its middle and down to its foot,
  //     and the strip does not move — which is the mirror of section 2's measurement of the band
  //     settling into the flow, and the reason this placement says `fixed`.
  const pinned = [];
  for (const fraction of [0, 0.45, 1]) {
    await scrollTo(Math.round(asStrip.maxScroll * fraction));
    pinned.push(await stripState());
  }
  assert.ok(new Set(pinned.map((state) => state.scrollY)).size === 3,
    `the document really scrolled through ${pinned.map((state) => state.scrollY).join(' → ')} of ${asStrip.maxScroll}`);
  assert.ok(Math.abs(pinned[0].column.top - pinned[2].column.top) > AT,
    'and the content really moved under the strip');
  for (const state of pinned) {
    assert.equal(state.place, 'right', 'the strip changed no placement on the way — no scroll listener has a hand in it');
    assert.equal(state.position, 'fixed', 'and it stayed pinned to the page');
    for (const edge of ['top', 'bottom', 'left', 'right']) {
      assert.ok(Math.abs(state.band[edge] - asStrip.band[edge]) <= AT,
        `its ${edge} edge sat at ${asStrip.band[edge]} through the whole scroll, and is at ${state.band[edge]} at ${state.scrollY}`);
    }
  }
  const atFoot = pinned[2];
  assert.ok(atFoot.band.top >= GUTTER - AT
    && atFoot.band.bottom <= atFoot.viewport.height - GUTTER + AT
    && atFoot.band.top < atFoot.viewport.height / 2,
    `at the foot of the document it is still pinned high in the page's own gutters — ${atFoot.band.top} to `
    + `${atFoot.band.bottom} in a ${atFoot.viewport.height}px window, exactly where it was mid-document. `
    + 'Section 14 measures where in that band of the page it sits; what this one cares about is that it '
    + 'never travelled down the page with the flow');
  assert.ok(atFoot.band.bottom < atFoot.column.bottom - AT,
    `and the content column has run out below it (strip bottom ${atFoot.band.bottom}, column bottom `
    + `${atFoot.column.bottom}) — a sticky box would have come to rest at the end of the flow here, `
    + 'which is exactly what section 2 measured the bottom band do');

  // (c) D18: it covers content, and that is the accepted outcome. What the browser answers at the
  //     middle of the strip is the strip, over rows that are sitting right there — at the width
  //     where the content column actually reaches the strip, which is not every width: a wide window
  //     leaves the reading measure short of the page's right edge.
  let over = null;
  const tried = [];
  for (const width of [1280, 1150, 1000, 900, 800, 720]) {
    await setViewport(width, 900);
    await wait(250);
    const parked = await parkUnderStrip();
    if (!parked) {
      const where = await stripState();
      tried.push(`${width}px: no content row reaches the strip (strip `
        + `${Math.round(where.band.left)}–${Math.round(where.band.right)}, column `
        + `${Math.round(where.column.left)}–${Math.round(where.column.right)})`);
      continue;
    }
    over = await covers();
    over.width = width;
    tried.push(`${width}px: parked at ${parked.scrollY}, ${parked.overlapping} rows under the strip`);
    break;
  }
  assert.ok(over.overlapping,
    `at some width the content column runs far enough right for the strip to sit over it `
    + `(tried 1280 → 720: ${tried.join('; ')})`);
  assert.ok(over.hitIsStrip,
    `${over.width}px: the browser puts the strip over that content (elementFromPoint at `
    + `${over.point.join(', ')}: ${over.hitWhat}) — no reflow, no narrower column and no automatic `
    + 'fold is added against that (D18)');
  const coveredColumn = over.column;
  // The same width with the toolbox back on the bottom edge: the column is the same box either way,
  // so the coverage is the strip lying over content, not the page moving out of its way.
  const returnArrow = (await stripState()).controls.find((control) => control.action === 'arrow-down');
  await clickAt(centreOf(returnArrow));
  const onTheBand = await stripState();
  assert.equal(onTheBand.place, 'bottom', 'the down control at the bottom of the strip gives the band back');
  assert.ok(Math.abs(onTheBand.column.left - coveredColumn.left) <= AT
    && Math.abs(onTheBand.column.width - coveredColumn.width) <= AT,
    `${over.width}px: and the content column is the same box with the toolbox on the band `
    + `(${Math.round(onTheBand.column.left)}–${Math.round(onTheBand.column.right)}) — the strip covers content, it does not displace it`);
  const outwardArrow = onTheBand.controls.find((control) => control.action === 'arrow-right');
  assert.equal(outwardArrow.action, 'arrow-right', 'and the band offers the way out to the edge again');
  await clickAt(centreOf(outwardArrow));
  assert.equal((await stripState()).place, 'right',
    'and one click takes the toolbox back to the right edge for what follows');

  // (d) D9: a short window. The strip is capped at the viewport height less two gutters and scrolls
  //     inside itself; its last tool comes into view rather than being lost off the page.
  await setViewport(1280, 420);
  await wait(250);
  const shortWindow = await stripState();
  const cap = shortWindow.viewport.height - 2 * shortWindow.gutter;
  assert.ok(shortWindow.scrollHeight > shortWindow.clientHeight,
    `the nine tools and the group really are taller than the cap (${shortWindow.scrollHeight}px of tools in a ${shortWindow.clientHeight}px box)`);
  assert.ok(Math.abs(shortWindow.band.height - cap) <= AT,
    `and the box stops at the cap: ${shortWindow.band.height}px in a ${shortWindow.viewport.height}px window `
    + `with ${shortWindow.gutter}px gutters`);
  assert.equal(shortWindow.overflowY, 'auto', 'D9: it scrolls inside itself rather than growing past the page');
  assert.ok(shortWindow.band.top >= shortWindow.gutter - AT
    && shortWindow.band.bottom <= shortWindow.viewport.height - shortWindow.gutter + AT,
    `wholly inside the gutters (${describe(shortWindow.band)})`);
  assert.equal(shortWindow.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length,
    'not one tool has been taken off the page to make the strip fit');
  const scrolledStrip = await scrollStripToEnd();
  assert.ok(scrolledStrip.scrollTop > 0, `the strip scrolls inside itself (${scrolledStrip.scrollTop}px of ${scrolledStrip.scrollHeight})`);
  const tailTool = scrolledStrip.tools.at(-1);
  assert.ok(tailTool.top >= scrolledStrip.band.top - AT && tailTool.bottom <= scrolledStrip.band.bottom + AT,
    `and scrolling it brings its last tool inside the box (${describe(tailTool)} in ${describe(scrolledStrip.band)})`);
  await setViewport(1280, 900);
  await wait(250);

  // D16, for the placement where the toolbox is a column up the side of the page: the print view
  // carries none of it, controls included.
  await client.send('Emulation.setEmulatedMedia', { media: 'print' });
  await wait(120);
  const printedStrip = await stripState();
  assert.ok(!printedStrip.group.shown && printedStrip.controls.every((control) => !control.shown),
    `the print view draws no strip, no placement group and none of its controls (${JSON.stringify(
    printedStrip.controls.map((control) => ({ action: control.action, shown: control.shown })))})`);
  assert.equal(printedStrip.tools.filter((tool) => tool.shown).length, 0,
    'nor the nine tools it still holds');
  assert.ok(printedStrip.sections > 0, 'while the authored content is all still there to print');
  await client.send('Emulation.setEmulatedMedia', { media: '' });
  await wait(120);

  // D13, once more from the placement this ticket adds: the fold works from the strip, and the
  // folded box is the same single icon the folded band is — the strip's own rules (fixed, column,
  // fit-content) give way to the hidden placement instead of lingering over it.
  const stripToFold = await stripState();
  assert.equal(stripToFold.place, 'right', 'the strip is out for its own fold to be tried');
  assert.equal(stripToFold.controls.length, 3, 'with its three controls, the fold the last of them');
  const [foldAim] = [stripToFold.controls.at(-1)];
  assert.equal(foldAim.action, 'collapse', 'facing inward, as it faces from every placement');
  await clickAt(centreOf(foldAim));
  const foldedStrip = await stripState();
  assert.equal(foldedStrip.place, 'hidden', 'one click at its centre folds the strip too');
  assert.equal(foldedStrip.tools.filter((tool) => tool.shown).length, 0,
    'and its nine tools leave the layout — no column of hidden buttons left standing at the edge');
  assert.deepEqual(foldedStrip.controls.map((control) => control.action), ['expand'],
    'exactly one control is left: a folded strip keeps no travel arrow under the fold');
  const [stripExpand] = foldedStrip.controls;
  assert.ok(stripExpand.shown && foldedStrip.group.shown, 'the group and its one control are what the strip is now');
  const hug = { ...foldedStrip, control: stripExpand };
  assert.ok(hugs(hug, 'width') <= AT && hugs(hug, 'height') <= AT,
    `the box hugs that one control, as it does on the band: ${foldedStrip.band.width}x${foldedStrip.band.height} `
    + `around a ${stripExpand.width}x${stripExpand.height} control with ${foldedStrip.padding.left}/`
    + `${foldedStrip.padding.top}px of padding and ${foldedStrip.border}px of border`);
  assert.equal(foldedStrip.position, 'sticky',
    'and it is the pinned single icon the fold always gives — not a fixed column of nothing at the edge');
  assert.equal(foldedStrip.reserved, 0, 'reserving nothing at the end of the scroll, as folded always does');

  // D19: and none of it is saved. A fresh load of the same document opens the band again, with
  // a fold control the boot made for itself.
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);
  const reloaded = await foldState();
  assert.equal(reloaded.place, 'bottom', 'a reload of a document that was folded opens the band again');
  assert.equal(reloaded.control.action, 'collapse', 'with a fold control drawn by the boot, facing inward');
  assert.equal(reloaded.tools.drawn, TOOL_ACTIONS.length, 'and all nine tools back');
  assert.deepEqual(reloaded.controls.map((control) => control.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'with the band\'s controls and not the strip\'s: nothing about either edge reached the file (D19)');

  // ---------------------------------------------------------------------------
  // 7 — the left edge strip: the same toolbox, an inset that answers the panel
  //     (ticket 07, spec D6, D7, D9, D15, D18)
  // ---------------------------------------------------------------------------
  //
  // Everything ticket 06 measured about a strip carries across to the left edge, so this section
  // re-measures only what the left edge changes: the inset, and the panel it has to share the top of
  // the page with. D9 insets a left strip past the fixed table-of-contents panel by one page gutter,
  // which puts the strip's left edge on the same line the page already reserves for the content area
  // to start — the body's own padding-left is that same sum — and leaves the panel's box and stacking
  // exactly as they were. Every number below is a live page box or a browser-resolved token: the
  // panel's own measured right edge, the gutter and the control size measured through probe boxes,
  // the body's computed padding. Nothing here quotes a length out of the stylesheet.

  // (a) The way in, and the box. One real click on the left arrow of a freshly loaded band, and the
  //     same element is a column at the left edge — the same size it measured at the right edge.
  await stampProbe('band');
  const onBand = await stripState();
  assert.equal(onBand.place, 'bottom', 'the reloaded document opens on the bottom band');
  assert.deepEqual(onBand.controls.map((control) => control.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'and its group holds both edge arrows in front of the fold, left edge first (D6)');
  const [leftArrow] = onBand.controls.filter((control) => control.action === 'arrow-left');
  assert.equal(leftArrow.title, 'Move the add toolbox to the left edge of the page.',
    'D8\'s left-edge sentence, verbatim, on a control at a real point on the page');
  await clickAt(centreOf(leftArrow));
  const onLeft = await stripState();
  assert.equal(onLeft.place, 'left', 'one click at its centre moved the toolbox to the left edge');
  assert.equal(onLeft.probe, 'band', 'and it is the very element the band was — never rebuilt at the edge (D1)');
  assert.equal(onLeft.parent, 'evidence', 'still a direct child of the evidence root');
  assert.equal(onLeft.afterLastSection, true, 'still the element that follows the last top-level section');
  assert.equal(onLeft.position, 'fixed', 'pinned to the page, exactly as the right strip is');
  assert.equal(onLeft.reserved, 0, 'and reserving nothing at the end of the document scroll (D3)');
  assert.equal(onLeft.zIndex, onBand.zIndex, 'in the bottom band\'s own stacking band');
  assert.equal(onLeft.background, onBand.background, 'painting the same opaque page surface (D4)');
  assert.ok(Math.abs(onLeft.tocWidth - onLeft.panel.width) <= AT,
    `the panel's width variable and the panel's measured box agree (${onLeft.tocWidth} against `
    + `${onLeft.panel.width}) — the inset is added to a width the page really lays out with`);
  assert.ok(Math.abs(onLeft.band.width - asStrip.band.width) <= AT
    && Math.abs(onLeft.band.height - asStrip.band.height) <= AT,
    `and the toolbox measures the same box at either edge: ${Math.round(onLeft.band.width)}x`
    + `${Math.round(onLeft.band.height)}px on the left against ${Math.round(asStrip.band.width)}x`
    + `${Math.round(asStrip.band.height)}px on the right — a left strip mirrors the right one, it is not `
    + 'a narrower copy of it');

  // (b) Where it lands, and what it leaves alone.
  const LEFT_GUTTER = onLeft.gutter;
  assert.ok(LEFT_GUTTER > 0, `the page gutter resolves to a real inset (${LEFT_GUTTER}px)`);
  assert.ok(Math.abs(onLeft.band.left - (onLeft.panel.left + onLeft.tocWidth + LEFT_GUTTER)) <= AT,
    `inset past the panel's width by the page gutter: the strip starts at ${onLeft.band.left}, the panel `
    + `measures ${onLeft.tocWidth}px from the page's left edge, and the gutter resolves to ${LEFT_GUTTER}`);
  assert.ok(!overlaps(onLeft.band, onLeft.panel),
    `the strip and the panel take no pixels in common (${describe(onLeft.band)} against `
    + `${describe(onLeft.panel)})`);
  assert.ok(Math.abs(clearOfPanel(onLeft) - clearSpan(onLeft)) <= AT,
    `and the clear span between them is the gutter the panel leaves — ${clearOfPanel(onLeft)}px between the `
    + `panel's outer edge and the strip's inner one, against a ${LEFT_GUTTER}px gutter less the panel's own `
    + `${onLeft.panel.border}px border, which belongs to the panel's box`);
  assert.ok(Math.abs(onLeft.band.left - onLeft.bodyPaddingLeft) <= AT,
    `flush with the content area's left boundary: the strip starts at ${onLeft.band.left}, and the body's `
    + `own padding-left — the page's own sum of panel width and gutter — is ${onLeft.bodyPaddingLeft}`);
  assert.ok(onLeft.band.top >= LEFT_GUTTER - AT,
    `and held at least a gutter in from the top of the page (${onLeft.band.top} against a `
    + `${LEFT_GUTTER}px gutter): the left strip lies inside the same region the right one is centred in, `
    + 'which section 14 measures on both edges (D9, 15)');
  assert.ok(onLeft.band.left >= AT && onLeft.band.right <= onLeft.viewport.width - AT,
    `wholly on the page (${describe(onLeft.band)} in a ${onLeft.viewport.width}px window)`);
  assert.ok(Math.abs(onLeft.column.left - onBand.column.left) <= AT
    && Math.abs(onLeft.column.width - onBand.column.width) <= AT,
    `D18: and nothing reflowed to make room for it — the content column is ${describe(onLeft.column)} `
    + `against ${describe(onBand.column)} as it was on the band`);
  assert.ok(onLeft.hit.stripIsStrip,
    `the browser puts the strip over whatever lies under it (elementFromPoint inside its own box: `
    + `${onLeft.hit.stripWhat}) — accepted covering, no reflow (D18)`);
  assert.ok(onLeft.hit.panelIsPanel,
    `while the table-of-contents panel still answers the pointer inside its own box `
    + `(${onLeft.hit.panelWhat}) — its stacking is untouched where they meet (D9)`);

  // (c) It holds that ground while the document scrolls for real, and the gap to the panel stays one
  //     gutter the whole way down. This is the same measurement ticket 06 made of a right strip, made
  //     of an inset that has a fixed panel next to it.
  const downTheLeft = [];
  for (const fraction of [0, 0.45, 1]) {
    downTheLeft.push(await stripScrolledAt(Math.round(onLeft.maxScroll * fraction)));
  }
  assert.ok(new Set(downTheLeft.map((state) => state.scrollY)).size === 3,
    `the document really scrolled through ${downTheLeft.map((state) => state.scrollY).join(' → ')} of `
    + `${onLeft.maxScroll}`);
  assert.ok(Math.abs(downTheLeft[0].column.top - downTheLeft[2].column.top) > AT,
    'and the content really moved under the strip');
  for (const state of downTheLeft) {
    assert.equal(state.place, 'left',
      'the strip changed no placement on the way — nothing about scrolling or width moves the marker (D15)');
    for (const edge of ['top', 'bottom', 'left', 'right']) {
      assert.ok(Math.abs(state.band[edge] - onLeft.band[edge]) <= AT,
        `its ${edge} edge sat at ${onLeft.band[edge]} through the whole scroll, and is at `
        + `${state.band[edge]} at ${state.scrollY}`);
    }
    assert.ok(Math.abs(clearOfPanel(state) - clearSpan(state)) <= AT
      && !overlaps(state.band, state.panel),
      `still the gutter clear of the panel at ${state.scrollY}px: ${clearOfPanel(state)}px between a strip `
      + `at ${state.band.left} and a panel ending at ${state.panel.right}`);
  }
  await stripScrolledAt(0);

  // (d) The panel moves and the inset follows. A real click on the real TOC toggle takes the panel to
  //     its collapsed width; the strip needs no rule of its own to keep clear of a panel it has never
  //     been told about, because it reads the same variable the panel is sized from.
  const tocToggle = onLeft.panel.toggle;
  assert.ok(tocToggle && tocToggle.shown, 'the panel has its toggle on screen to be clicked');
  await clickAt(centreOf(tocToggle));
  await wait(300);
  const collapsedPanel = await stripState();
  assert.ok(collapsedPanel.panel.width < onLeft.panel.width - AT,
    `the panel really narrowed: ${onLeft.panel.width}px to ${collapsedPanel.panel.width}px`);
  assert.ok(Math.abs(collapsedPanel.band.left - (collapsedPanel.panel.left + collapsedPanel.tocWidth
      + collapsedPanel.gutter)) <= AT
    && Math.abs(clearOfPanel(collapsedPanel) - clearSpan(collapsedPanel)) <= AT
    && !overlaps(collapsedPanel.band, collapsedPanel.panel),
    `and the strip came with it, the same inset and the same clear span: it starts at `
    + `${collapsedPanel.band.left} against a ${collapsedPanel.tocWidth}px panel now ending at `
    + `${collapsedPanel.panel.right}, ${clearOfPanel(collapsedPanel)}px clear`);
  await clickAt(centreOf(collapsedPanel.panel.toggle));
  await wait(300);
  const reopenedPanel = await stripState();
  assert.ok(Math.abs(reopenedPanel.panel.width - onLeft.panel.width) <= AT
    && Math.abs(reopenedPanel.band.left - onLeft.band.left) <= AT,
    `and both are back where they started (${reopenedPanel.panel.width}px of panel, strip at `
    + `${reopenedPanel.band.left})`);

  // (e) D15: the narrow breakpoint. Below 720px the page takes that panel width to 0px and hides the
  //     panel, so the inset reduces to a plain gutter with no rule of its own — and the placement,
  //     which no width ever touches, is untouched too.
  await setViewport(640, 900);
  await wait(300);
  const atNarrow = await stripState();
  assert.equal(atNarrow.place, 'left', 'no width changes the placement');
  assert.ok(!atNarrow.panel.shown, 'the table-of-contents panel is hidden at this width');
  assert.equal(atNarrow.tocWidth, 0, `and its width variable is 0px (${atNarrow.tocWidth})`);
  assert.ok(Math.abs(atNarrow.band.left - atNarrow.gutter) <= AT,
    `which reduces the inset to exactly one gutter: the strip starts at ${atNarrow.band.left} with a `
    + `${atNarrow.gutter}px gutter — the same inset as before, come down, not replaced by another one`);
  assert.ok(Math.abs(atNarrow.band.left - atNarrow.bodyPaddingLeft) <= AT,
    `still flush with the content area's left boundary (${atNarrow.bodyPaddingLeft})`);
  assert.equal(atNarrow.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length,
    'and the strip still lays out all nine labelled tools at the narrow width');
  await setViewport(1280, 900);
  await wait(300);
  const backWide = await stripState();
  assert.ok(Math.abs(backWide.band.left - (backWide.panel.left + backWide.tocWidth + backWide.gutter)) <= AT,
    `and the panel's width is back in the inset the moment the panel is: ${backWide.band.left} against a `
    + `${backWide.tocWidth}px panel and a ${backWide.gutter}px gutter`);

  // (f) D6's row at the bottom of a left strip: `fold ↓ →`. The toolbox holds the right arrow, then
  //     the down control, then the fold, and `flex-direction: row-reverse` draws that with the fold at
  //     the outer (left) end and the arrows between it and the content — measured here, since no rule
  //     text can say which end a row actually ends up at.
  assert.deepEqual(backWide.controls.map((control) => control.action),
    ['arrow-right', 'arrow-down', 'collapse'],
    'the left strip holds the right arrow, then the down control, then the fold');
  const [acrossArrow, downControlLeft, foldLeft] = backWide.controls;
  for (const control of backWide.controls) {
    assert.ok(control.shown, `${control.action} is drawn in the row`);
    assert.ok(Math.abs(control.top - foldLeft.top) <= AT
      && Math.abs(control.bottom - foldLeft.bottom) <= AT,
      `${control.action} lies in the same row as the fold — one row across the bottom of the column, `
      + 'not a stack of its own');
  }
  assert.ok(foldLeft.left < downControlLeft.left - AT
    && downControlLeft.left < acrossArrow.left - AT,
    `and read left to right the row is the fold, the down control, then the right arrow: ${foldLeft.left}, `
    + `${downControlLeft.left}, ${acrossArrow.left} — the fold at the outer end, the arrows between it `
    + 'and the content');
  assert.ok(backWide.group.top >= backWide.tools.at(-1).bottom - AT,
    `the row sits below every tool (group top ${backWide.group.top}, last tool bottom `
    + `${backWide.tools.at(-1).bottom})`);
  assert.ok(foldLeft.left - backWide.band.left
    <= backWide.padding.left + backWide.border + AT,
    `and the fold is the thing nearest the page's left edge, in the gutter the strip keeps for the group `
    + `(${foldLeft.left} against a box starting at ${backWide.band.left})`);

  // (g) D9: the left strip is the toolbox. Labels and shortcut hints are the band's words, drawn and
  //     inside their buttons rather than clipped by them, and the strip is as wide as the widest of
  //     them. The travel arrows keep their own minimum boxes beside the words.
  assert.deepEqual(
    onLeft.tools.map((tool) => [tool.action, tool.label, tool.hint, tool.tip]),
    onBand.tools.map((tool) => [tool.action, tool.label, tool.hint, tool.tip]),
    'the nine tools are word for word what the band carried — labels, shortcut hints and tooltips',
  );
  for (const tool of backWide.tools) {
    assert.ok(tool.label, `${tool.action} carries a label`);
    assert.ok(TOOL_ACTIONS.includes(tool.action), `${tool.action} answers a key of its own`);
    assert.ok(tool.hint, `${tool.action} carries its shortcut hint as words`);
    assert.ok(tool.labelBox && tool.labelBox.shown && tool.labelBox.width > 0,
      `${tool.action}'s label is drawn with a box of its own (${tool.labelBox && tool.labelBox.width}px)`);
    assert.ok(tool.labelBox.left >= tool.left - AT && tool.labelBox.right <= tool.right + AT,
      `${tool.action}'s label lies inside its button — nothing is clipped to make a left strip fit`);
    assert.ok(tool.hintBox && tool.hintBox.shown && tool.hintBox.width > 0
      && tool.hintBox.left >= tool.left - AT && tool.hintBox.right <= tool.right + AT,
      `${tool.action}'s shortcut hint is drawn, with a box of its own inside its button`
      + ` (${tool.hintBox && tool.hintBox.width}px, "${tool.hint}")`);
  }
  const widestLeftTool = Math.max(...backWide.tools.map((tool) => tool.width));
  assert.ok(Math.abs(backWide.band.width
    - (widestLeftTool + 2 * backWide.padding.left + 2 * backWide.border)) <= AT,
    `${Math.round(backWide.band.width)}px of strip around a ${Math.round(widestLeftTool)}px tool with `
    + `${backWide.padding.left}px of padding and ${backWide.border}px of border — wide enough for the words, `
    + 'and no wider than them');
  assert.ok(backWide.controlSize > 0, `the icon-only control size resolves (${backWide.controlSize}px)`);
  for (const control of backWide.controls) {
    assert.ok(control.width >= backWide.controlSize - AT && control.height >= backWide.controlSize - AT,
      `${control.action}'s box is at least the app's icon-only hit target (${Math.round(control.width)}x`
      + `${Math.round(control.height)} against ${backWide.controlSize})`);
  }

  // (h) D9's cap, on the left edge: a short window stops the strip at the viewport height less two
  //     gutters and makes it scroll inside itself rather than lose its last tool.
  await setViewport(1280, 420);
  await wait(300);
  const shortLeft = await stripState();
  assert.ok(Math.abs(shortLeft.band.height - (shortLeft.viewport.height - 2 * shortLeft.gutter)) <= AT,
    `capped at ${shortLeft.band.height}px in a ${shortLeft.viewport.height}px window with `
    + `${shortLeft.gutter}px gutters`);
  assert.ok(shortLeft.scrollHeight > shortLeft.clientHeight,
    `${shortLeft.scrollHeight}px of tools in a ${shortLeft.clientHeight}px box`);
  assert.equal(shortLeft.overflowY, 'auto', 'so it scrolls inside itself (D9)');
  const scrolledLeft = await scrollStripToEnd();
  assert.ok(scrolledLeft.scrollTop > 0,
    `and scrolling it brings its last tool in view (${scrolledLeft.scrollTop}px of ${scrolledLeft.scrollHeight})`);
  const tailLeft = scrolledLeft.tools.at(-1);
  assert.ok(tailLeft.top >= scrolledLeft.band.top - AT && tailLeft.bottom <= scrolledLeft.band.bottom + AT,
    `${describe(tailLeft)} inside ${describe(scrolledLeft.band)}`);
  await setViewport(1280, 900);
  await wait(300);

  // (i) D13: the fold works from the left strip too, and the box it leaves is the single icon every
  //     placement leaves — the strip's own rules give way to the folded one.
  const leftFoldAim = (await stripState()).controls.at(-1);
  assert.equal(leftFoldAim.action, 'collapse', 'the fold faces inward from the left edge like anywhere else');
  await clickAt(centreOf(leftFoldAim));
  const foldedLeft = await stripState();
  assert.equal(foldedLeft.place, 'hidden', 'one click at its centre folds a left strip');
  assert.deepEqual(foldedLeft.controls.map((control) => control.action), ['expand'],
    'and one control is all that is left of it');
  assert.equal(foldedLeft.tools.filter((tool) => tool.shown).length, 0,
    'with its nine tools out of the layout');
  assert.equal(foldedLeft.position, 'sticky',
    'and it is the pinned single icon the fold always gives, not a fixed column of nothing at the edge');
  const leftHug = { ...foldedLeft, control: foldedLeft.controls[0] };
  assert.ok(hugs(leftHug, 'width') <= AT && hugs(leftHug, 'height') <= AT,
    `the box hugs that one control: ${foldedLeft.band.width}x${foldedLeft.band.height} around a `
    + `${foldedLeft.controls[0].width}x${foldedLeft.controls[0].height} control`);
  assert.equal(foldedLeft.reserved, 0, 'and it reserves nothing at the end of the scroll');

  // D19: and none of the left edge is saved either. A fresh load of the same document opens the band
  // again, with the band's own controls.
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);
  await page.evaluate(installHelpersInPage);
  const afterLeft = await stripState();
  assert.equal(afterLeft.place, 'bottom', 'a reload of a document that was on the left edge opens the band again');
  assert.deepEqual(afterLeft.controls.map((control) => control.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'with the band\'s controls and not the strip\'s: nothing about either edge reached the file (D19)');

  // ---------------------------------------------------------------------------
  // 8 — the fade: a placement change lands in its new position, it does not travel
  //     (ticket 08, spec D12)
  // ---------------------------------------------------------------------------
  //
  // The portable suite pins what the fade is allowed to be — opacity alone, screen media only, off in
  // the app's existing reduced-motion block, no animation anywhere in the placement family. What only a
  // browser can measure is that the change behaves like a fade in the new place rather than a flight to
  // it, and that takes two different reads. The toolbox is armed to record the transitions it starts, so
  // the life of the fade is read as events — one opacity transition started, one ended, nothing of any
  // other property, nothing cancelled — without racing the driver's round trip against a 200ms fade;
  // read straight after a real click the toolbox is already on the edge the new placement puts it on,
  // and read a settle later it is fully visible and its box has not moved a pixel in between. Then the
  // same change is sampled from inside the fade, in the task that started it, where the browser's own
  // transition list says a transition is running, the element's opacity says it has not arrived yet,
  // and its box says it is already in the new position. Those reads are the whole of D12 as measurement,
  // and they are what would go wrong if a column of buttons did travel from the bottom edge to a side
  // edge across the content the author is reading. Mid-fade every tool and control still answers the
  // browser's hit test at its own centre and the first tool takes focus, so the fade costs the author no
  // clicks and no tab stop (D12 with D14). And with reduced motion emulated the same click starts no
  // transition at all: the toolbox is simply there, in its new place, at full opacity.
  const beforeFade = await stripState();
  assert.equal(beforeFade.place, 'bottom',
    'the reloaded document is on the band, which is where this fade starts');
  assert.deepEqual(beforeFade.animations, [], 'and nothing is animating on the toolbox before the click');
  await watchFade();
  const [outToEdge] = beforeFade.controls.filter((control) => control.action === 'arrow-right');
  await clickAt(centreOf(outToEdge));

  const midFade = await stripState();
  assert.equal(midFade.place, 'right', 'one click at the right arrow\'s centre moves the toolbox');
  assert.ok(Math.abs(midFade.band.right - (midFade.viewport.width - midFade.gutter)) <= AT,
    `and it is already in its new position as the fade begins: it ends at `
    + `${Math.round(midFade.band.right)} in a ${midFade.viewport.width}px window with a `
    + `${midFade.gutter}px gutter`);
  const started = await fadeLog();
  assert.ok(
    started.some((event) => event.property === 'opacity' && event.state === 'transitionrun'),
    `with an opacity transition started on the toolbox itself (${JSON.stringify(started)})`,
  );
  assert.deepEqual(
    started.filter((event) => event.property !== 'opacity'),
    [],
    `and no other property transitions at all — no offset, no transform, nothing that could carry the box `
    + `across the page (${JSON.stringify(started)})`,
  );

  const EDGES = ['left', 'right', 'top', 'bottom', 'width', 'height'];
  await wait(300);
  const settled = await stripState();
  assert.equal(settled.opacity, 1,
    `a short settle later it is fully visible — the fade never leaves it invisible (${settled.opacity})`);
  assert.deepEqual(settled.animations, [], 'and the fade is over: nothing is animating on it any more');
  const finished = await fadeLog();
  assert.ok(
    finished.some((event) => event.property === 'opacity' && event.state === 'transitionend'),
    `and the opacity transition ran to its end rather than being dropped (${JSON.stringify(finished)})`,
  );
  assert.deepEqual(
    finished.filter((event) => event.state !== 'transitionrun' && event.state !== 'transitionend'),
    [],
    `and nothing about it was cancelled (${JSON.stringify(finished)})`,
  );
  assert.deepEqual(
    EDGES.map((key) => Math.round(settled.band[key])),
    EDGES.map((key) => Math.round(midFade.band[key])),
    `in the same box it had at the first read — ${describe(midFade.band)} then ${describe(settled.band)}`,
  );
  assert.equal(settled.place, 'right', 'still the placement the click asked for');

  // The same change read from inside the fade. Everything below is sampled in the task that started
  // the transition, which is the only place "while it transitions" can be measured at all: a transition
  // is running on the toolbox and it names opacity and nothing else, the toolbox's opacity is below 1
  // so it really is fading rather than simply appearing, and its box is already the box of the
  // placement it has just moved to — so the fade happens in the new position and carries nothing
  // across the page. At that same instant the browser's hit test answers at the centre of every tool
  // and every control, and the first tool takes focus (D12 with D14: the fade costs no clicks and no
  // tab stop).
  const fading = await fadeProbe('arrow-down');
  assert.equal(fading.placeBefore, 'right', 'the way back to the bottom starts from the right edge');
  assert.equal(fading.place, 'bottom', 'one click on the down arrow moves the toolbox to the bottom band');
  assert.deepEqual(fading.animations, [{ kind: 'CSSTransition', property: 'opacity', playState: 'running' }],
    `with the browser's own transition list holding exactly one thing on the toolbox, and it is the fade `
    + `(${JSON.stringify(fading.animations)})`);
  assert.ok(fading.opacity < 1,
    `and the read landed inside the fade — the toolbox is part-way to visible, at opacity ${fading.opacity}`);
  assert.ok(Math.abs(fading.band.bottom - fading.innerHeight) <= AT,
    `and it is already in its new position while it fades: ${describe(fading.band)} sits on the `
    + `${fading.innerHeight}px bottom edge, ${fading.position}`);
  assert.deepEqual(fading.inline, { declarations: 0, transition: '', opacity: '' },
    'and the fade start is already handed back to the stylesheet by the time the click returns — nothing '
    + `is left inline on the toolbox (${JSON.stringify(fading.inline)})`);
  assert.deepEqual(fading.tools.filter((tool) => !tool.isIt).map((tool) => tool.action), [],
    'mid-fade all nine tools still answer the browser\'s hit test at their own centres');
  assert.deepEqual(fading.controls.filter((control) => !control.isIt).map((control) => control.action), [],
    'and so does every control of the placement group, the way to the edges included');
  assert.ok(fading.focusable,
    `and the first tool holds focus mid-fade (${fading.focusAction}) — the fade costs no tab stop`);

  // D12's other half, measured in the same page: emulating the request the app already obeys, a
  // placement change starts nothing at all.
  await client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await wait(250);
  await watchFade();
  const toLeftEdge = (await stripState()).controls.find((control) => control.action === 'arrow-left');
  assert.equal(toLeftEdge && toLeftEdge.action, 'arrow-left', 'the band offers the way to the left edge');
  await clickAt(centreOf(toLeftEdge));
  const reduced = await stripState();
  assert.equal(reduced.place, 'left', 'the same click sends it to the left edge');
  const reducedEvents = await fadeLog();
  assert.deepEqual(reducedEvents, [], 'and under reduced motion the fade is off: no transition runs at all');
  assert.deepEqual(reduced.animations, [], 'and nothing is animating on it once it has landed');
  assert.equal(reduced.opacity, 1, 'so the toolbox is simply there, at full opacity');
  assert.ok(
    Math.abs(reduced.band.left - (reduced.panel.left + reduced.tocWidth + reduced.gutter)) <= AT,
    `in its new position at once — ${Math.round(reduced.band.left)}px in from the left edge, `
    + `${Math.round(clearOfPanel(reduced))}px clear of a panel ending at `
    + `${Math.round(reduced.panel.right)}, in a ${reduced.viewport.width}px window`,
  );
  await client.send('Emulation.setEmulatedMedia', { features: [] });

  // ---------------------------------------------------------------------------
  // 9 — the right-click toolbox over the band: the surface the author asks for
  //     paints above the surface that is always there (ticket 09, spec D5)
  // ---------------------------------------------------------------------------
  //
  // The add toolbox is a fixture of the page: it is there before the author asks, and it stays. The
  // right-click toolbox is the opposite — summoned on the element under the pointer, and gone as soon
  // as it is used or the pointer leaves it. A fixture cannot be on top of a request. An author who
  // right-clicks a row that has scrolled under the band is asking about that row, and a band that
  // swallows the toolbox they just summoned answers a question they never asked. So the summoned
  // toolbox — its panel and the placeholders it marks while it opens — sits a step above every
  // placement of the add toolbox, and the chain runs toolbar, add toolbox, right-click toolbox,
  // table-of-contents panel, help panel, with room left on either side of the link joined here. That
  // the add toolbox paints over the page toolbar is deliberate (ticket 05) and stays as it was: the
  // toolbox belongs to the document, the toolbar does not. The other reversal stands too — a toolbox
  // summoned near the top of the window runs under the toolbar, because it follows the pointer and an
  // author who right-clicked there was pointing at content, not at the toolbar.
  //
  // All of it measured, not read off two z-index numbers. A band whose tools wrap puts a tall box on
  // the bottom edge, and a toolbox opened just above it reaches down into that box: the browser's own
  // hit test at each button's centre decides whether the author can click it — the same instrument
  // block 1 uses to show the band covering content, turned around. A pointer inside the band's own box
  // is not the gesture here: it answers the band, which is chrome and opens no toolbox at all, so the
  // right-click lands on the lowest content in the window and the toolbox it summons is what overlaps
  // the band.

  // Block 8 left the toolbox as a column at an edge; this block needs it as a band.
  const backDown = (await stripState()).controls.find((control) => control.action === 'arrow-down');
  assert.equal(backDown && backDown.action, 'arrow-down',
    'the column at the edge offers the way back to the bottom of the document');
  await clickAt(centreOf(backDown));

  // A narrow window is not a corner here: it is what makes the band tall. Its tools wrap onto a
  // second row, so the box it pins to the bottom edge reaches further up the page, and a toolbox
  // opened near it has more of the author's view lying under it.
  await setViewport(520, 900);
  await wait(250);
  const bandAgain = await read();
  assert.equal(bandAgain.band.place, 'bottom',
    `the toolbox is back as a band at the page bottom (${describe(bandAgain.band)})`);
  assert.ok(bandAgain.band.height > 160,
    `and in a ${Math.round(bandAgain.band.width)}px-wide window its tools wrap, so the band stands `
    + `${Math.round(bandAgain.band.height)}px up from the bottom edge`);

  const spot = await nearBand();
  assert.ok(spot, 'a section heading can be parked as low in the window as content goes, with the band still pinned');
  assert.ok(!spot.hitIsBand,
    `the point about to be right-clicked answers content, not the band (${spot.hitWhat})`);
  assert.ok(spot.point.y < spot.band.top,
    `the lowest content in the window sits ${Math.round(spot.band.top - spot.point.y)}px clear of the band's top edge`);

  await rightClickAt(spot.point);
  const opened = await until(async () => {
    const state = await paletteOverBand();
    return state && state.phase === 'settled' && state.visible ? state : null;
  });
  assert.ok(opened, 'a real right-click over the band opened a toolbox on the content under it and let it settle');
  assert.equal(opened.bandPlace, 'bottom',
    `the add toolbox it opened over is the band, in bottom placement (${describe(opened.band)})`);
  assert.ok(overlaps(opened.palette, opened.band),
    `the summoned toolbox — ${describe(opened.palette)} — lies over the band, ${describe(opened.band)}`);
  assert.ok(Number(opened.zIndex) > Number(opened.bandZIndex),
    `the page carries it above the band — level ${opened.zIndex} over level ${opened.bandZIndex}`);

  const offered = opened.buttons.filter((button) => button.shown);
  assert.ok(offered.length >= 8,
    `the toolbox offers ${offered.length} buttons (${offered.map((b) => b.action).join(', ')})`);
  const under = offered.filter((button) => button.overBand);
  assert.ok(under.length,
    `its buttons reach into the band's own box — ${under.length} of the ${offered.length} lie inside it `
    + `(${under.map((b) => b.action).join(', ')})`);
  const outside = offered.filter((button) => !button.inViewport);
  assert.deepEqual(outside.map((button) => `${button.action} at ${describe(button)}`), [],
    `every button it offers is fully visible in the ${opened.viewport.width}x${opened.viewport.height}px window`);
  const unreachable = offered.filter((button) => !button.hitIsButton);
  assert.deepEqual(
    unreachable.map((button) => `${button.action} at (${button.point.x}, ${button.point.y}) answered ${button.hitWhat}`),
    [],
    `and the pointer reaches every one of them, the ${under.length} inside the band's box included`,
  );

  // And a click goes through. Chosen by position rather than by name: the lowest tool that puts
  // content in the document, which is the one the band is most likely sitting on. `add-file` is out
  // of the running because its content arrives through a file picker, not through the page. Each
  // entry names the count its click moves, and where that content is expected to land: `add-section-sib`
  // puts a sibling beside the section the toolbox was pointing at, never inside it, and at any depth, so
  // its document count is sections rather than top-level sections.
  const TOOL = {
    'add-comment': { metric: 'comments', inOwner: 'comments' },
    'add-code': { metric: 'codes', inOwner: 'codes' },
    'add-property': { metric: 'properties', inOwner: 'properties' },
    'add-url': { metric: 'urls', inOwner: 'urls' },
    'add-section-sub': { metric: 'sections', inOwner: 'sections' },
    'add-section-sib': { metric: 'sections', inOwner: null },
  };
  const [tool] = offered
    .filter((button) => !button.disabled && TOOL[button.action])
    .sort((first, second) => second.point.y - first.point.y);
  assert.ok(tool, `the toolbox offers a tool that puts content in (${offered.map((b) => b.action).join(', ')})`);
  const toolEffect = TOOL[tool.action];
  assert.ok(tool.overBand,
    `the tool this click goes to — "${tool.action}" at (${tool.point.x}, ${tool.point.y}) — is one the band covers `
    + `(${under.map((b) => b.action).join(', ')})`);
  assert.ok(opened.owner, `the toolbox was pointing at a ${opened.header}`);

  await stampOwner('under-band');
  const before = opened.document;
  const beforeOwner = opened.owner;
  await clickAt(tool.point);
  const after = await until(async () => {
    const counts = await contentCounts();
    return counts.document[toolEffect.metric] === before[toolEffect.metric] + 1 ? counts : null;
  });
  assert.ok(after, `clicking "${tool.action}" through the band put content in the document — `
    + `${before[toolEffect.metric]} ${toolEffect.metric} stayed ${after?.document[toolEffect.metric] ?? before[toolEffect.metric]}`);
  assert.equal(after.document[toolEffect.metric], before[toolEffect.metric] + 1,
    `one click on "${tool.action}" added one of its ${toolEffect.metric} to the document`);
  if (toolEffect.inOwner) {
    assert.ok(after.owner && after.owner.connected,
      `and the element the toolbox was pointing at is still in the document (${beforeOwner.tag}.${beforeOwner.classes})`);
    assert.equal(after.owner[toolEffect.inOwner], beforeOwner[toolEffect.inOwner] + 1,
      `and the content landed inside that element rather than as well somewhere else in the document — `
      + `${toolEffect.inOwner} went ${beforeOwner[toolEffect.inOwner]} to ${after.owner[toolEffect.inOwner]}`);
  }

  // ---------------------------------------------------------------------------
  // 10 — panels and narrow screens: who lies over whom, and a strip a small
  //      window cannot push out of the viewport (ticket 10, spec D5, D9, D15)
  // ---------------------------------------------------------------------------
  //
  // The two silences are pinned portably: no width block in the stylesheet says a word about the add
  // toolbox, and no rule of the toolbox’s says a word about a panel. What those silences produce is a
  // matter of layout, and only a browser can say it. At a window inside the help-panel breakpoint the
  // help panel is the whole viewport and the surface on top, so an edge strip under it is covered — the
  // answer the spec accepts — and closing the panel uncovers the very same box, at the same inset,
  // answering the pointer again at its centre and at every tool and control it shows. That holds through
  // a fold and an expand and across a second open-and-close cycle, because nothing about a panel ever
  // reached the strip in the first place.
  //
  // At the narrow breakpoint the table-of-contents panel is gone and its width variable is 0px, so a
  // left strip’s one inset expression reduces to the plain page gutter with no rule of its own, and the
  // page’s own left edge lands on that same gutter. The strip’s cap is the viewport less two of those
  // narrow gutters, which at a phone-sized window is shorter than nine labelled tools: the strip
  // scrolls inside itself, and its last tool comes into the box. The bottom band keeps its sticky box
  // there, one narrow gutter inside a 380px viewport and as wide as the content column it sits in, and
  // the right strip keeps its one-gutter inset off the viewport’s right edge. No placement, fold or
  // control set changes at any width.
  //
  // Every click in this section is a real pointer click, the clicks on the page-corner help toggle
  // included: a panel that opened only to a scripted click would say nothing about a surface lying over
  // the strip and what uncovers it again.

  // (a) A strip at the help-panel breakpoint: below 1040px, above the narrow breakpoint, with the
  //     table-of-contents panel still open at its usual width. The strip itself is unaffected by either.
  await setViewport(900, 620);
  await wait(300);
  await stripScrolledAt(0);
  const peckSmall = await stripState();
  assert.equal(peckSmall.place, 'bottom', 'at 900x620 the toolbox is at the bottom of the document, as at any width');
  assert.ok(Math.abs(peckSmall.band.bottom - peckSmall.viewport.height) <= AT,
    `pinned to the bottom edge of a ${peckSmall.viewport.height}px window (${describe(peckSmall.band)})`);
  assert.ok(peckSmall.panel.shown, 'with the table-of-contents panel drawn at this width');
  assert.ok(Math.abs(peckSmall.panel.width - peckSmall.tocWidth) <= AT,
    `and drawn at the width its own variable gives it — ${Math.round(peckSmall.panel.width)}px of panel, `
    + `--ev-toc-width ${Math.round(peckSmall.tocWidth)}px: the surface the strip shares this page with is the `
    + 'full panel, not the collapsed rail');

  await stampProbe('panels');
  await clickAt(centreOf(controlNamed(peckSmall, 'arrow-right')));
  const peckEdge = await panels();
  assert.equal(peckEdge.place, 'right', 'one real click on the right arrow takes it to the right edge');
  assert.equal(peckEdge.probe, 'panels', 'and it is the element that was the band (D1)');
  assert.equal(peckEdge.position, 'fixed', 'pinned to the viewport, at this breakpoint like any other');
  assert.ok(Math.abs(peckEdge.band.right - (peckEdge.viewport.width - peckEdge.gutter)) <= AT,
    `one ${Math.round(peckEdge.gutter)}px gutter inside a ${peckEdge.viewport.width}px viewport `
    + `(right edge ${Math.round(peckEdge.band.right)})`);
  assert.ok(peckEdge.band.top >= peckEdge.gutter - AT
    && peckEdge.band.bottom <= peckEdge.viewport.height - peckEdge.gutter + AT,
    `and one gutter inside the top and bottom edges alike: ${describe(peckEdge.band)} in a `
    + `${peckEdge.viewport.height}px window — the strip never hangs outside the viewport at this width`);
  assert.ok(peckEdge.band.left >= peckEdge.panel.right - AT,
    `and on this width the two side-by-side surfaces keep their distance: the strip's inner edge at `
    + `${Math.round(peckEdge.band.left)} lies clear of the open panel's outer edge at `
    + `${Math.round(peckEdge.panel.right)} — at a mid width neither has to give way to the other`);
  assert.equal(peckEdge.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length,
    'with all nine labelled tools laid out in it');
  assert.deepEqual(toolsOutOfReach(peckEdge), [],
    'every tool the box shows answers its own centre to the pointer');
  assert.deepEqual(answersOutOfReach(peckEdge.controlAnswers), [],
    'and so does every control of the placement group');
  assert.ok(peckEdge.clientHeight >= peckEdge.scrollHeight - AT,
    `this window is tall enough that the strip needs no internal scroll `
    + `(${peckEdge.clientHeight}px of box for ${peckEdge.scrollHeight}px of content)`);

  // (b) The help panel over it. The panel wins because it is above the strip in the chain the right-click
  //     check pinned (D5), not because anything about the panel reaches the strip; and closing it takes
  //     the covering away and nothing else.
  const peckBefore = await panels();
  assert.ok(peckBefore.helpToggle.answer.isToggle,
    'the page-corner help toggle is on top of everything, panel or no panel — the way in and the way out');
  await clickAt(centreOf(peckBefore.helpToggle));
  const peckOpen = await panels();
  assert.ok(peckOpen.open, 'a real click on the ? opens the help panel');
  assert.ok(peckOpen.help.width >= peckOpen.viewport.width - AT
    && peckOpen.help.height >= peckOpen.viewport.height - AT,
    `and at this breakpoint the panel is the whole viewport: ${describe(peckOpen.help)} in a `
    + `${peckOpen.viewport.width}x${peckOpen.viewport.height}px window`);
  assert.ok(peckOpen.help.zIndex > peckOpen.zIndex,
    `lying above the strip by the chain alone — panel level ${peckOpen.help.zIndex} against the strip’s ${peckOpen.zIndex}`);
  assert.ok(peckOpen.centreAnswer.isHelp && !peckOpen.centreAnswer.isStrip,
    `so at the strip’s own centre the browser answers the panel (${peckOpen.centreAnswer.what}): an edge `
    + 'strip under a full-viewport panel is the accepted answer, not something the toolbox works around');
  assert.equal(peckOpen.place, 'right', 'while the panel covers it the strip has not been moved, hidden or re-levelled');
  assert.deepEqual(edgesApart(peckBefore.band, peckOpen.band), [],
    `its box is exactly what it was (${describe(peckOpen.band)}) — no rule of the panel touches it (D15)`);

  await clickAt(centreOf(peckOpen.helpToggle));
  const peckClosed = await panels();
  assert.ok(!peckClosed.open, 'the same control closes it, from under the panel it was covering');
  assert.equal(peckClosed.help.pointerEvents, 'none', 'and a closed panel takes no pointer at all');
  assert.ok(peckClosed.centreAnswer.isStrip,
    `the strip answers its own centre again (${peckClosed.centreAnswer.what}) — closing the panel is the `
    + 'whole of what brings it back');
  assert.deepEqual(peckClosed.centreAnswer.point, peckBefore.centreAnswer.point,
    'at the same point it answered before the panel ever opened');
  assert.deepEqual(
    answersOutOfReach([...peckClosed.toolAnswers, ...peckClosed.controlAnswers]),
    [],
    'with every tool and every control of the strip reachable again');
  assert.deepEqual(edgesApart(peckEdge.band, peckClosed.band), [],
    'at the box it had before the panel opened, with the same inset and cap');
  assert.equal(peckClosed.probe, 'panels', 'on the same element throughout (D1)');

  // A second cycle, in both directions, and the strip is still where the author left it — the pair of
  // statements the ticket asks for is “panel over strip” and “panel away, strip back”, not once but as a
  // standing property.
  await clickAt(centreOf(peckClosed.helpToggle));
  const peckOpenAgain = await panels();
  assert.ok(peckOpenAgain.open && peckOpenAgain.centreAnswer.isHelp,
    'open over the strip again');
  assert.deepEqual(edgesApart(peckEdge.band, peckOpenAgain.band), [],
    'the strip’s box unmoved by the second covering too');
  await clickAt(centreOf(peckOpenAgain.helpToggle));
  const peckClosedAgain = await panels();
  assert.ok(!peckClosedAgain.open && peckClosedAgain.centreAnswer.isStrip, 'and closed, the strip answers again');

  // (c) A fold and an expand in the middle of that, with the panel opened over the folded icon. D13’s
  //     “the strip comes back at the same inset it had, after a fold and expand” has to survive a panel
  //     being opened and closed in between, at a window where the panel is the viewport.
  const peckFolded = await panels();
  await clickAt(centreOf(controlNamed(peckFolded, 'collapse')));
  const peckShut = await panels();
  assert.equal(peckShut.place, 'hidden', 'the strip folds at this window exactly as at any other');
  assert.deepEqual(peckShut.controls.map((control) => control.action), ['expand'],
    'to its one expand control');
  assert.ok(peckShut.centreAnswer.isStrip, 'and that icon answers the pointer at its centre');
  assert.deepEqual(answersOutOfReach(peckShut.controlAnswers), [],
    'and so does its one expand control — a folded toolbox with the panel closed is reachable in full');
  await clickAt(centreOf(peckShut.helpToggle));
  const peckShutOpen = await panels();
  assert.ok(peckShutOpen.open && peckShutOpen.centreAnswer.isHelp,
    'the help panel opens over the folded icon as it does over the strip');
  assert.deepEqual(peckShutOpen.controls.map((control) => control.action), ['expand'],
    'and the fold itself is undisturbed by the panel: still the one icon, not a toolbox redrawing itself '
    + 'against the panel’s width (D15)');
  assert.deepEqual(edgesApart(peckShut.band, peckShutOpen.band), [],
    `and the icon’s box is untouched (${describe(peckShutOpen.band)})`);
  await clickAt(centreOf(peckShutOpen.helpToggle));
  const peckShutClosed = await panels();
  assert.ok(!peckShutClosed.open && peckShutClosed.centreAnswer.isStrip,
    'closing it uncovers the icon and the pointer reaches it again — a folded toolbox has never needed the panel closed to be opened');
  await clickAt(centreOf(controlNamed(peckShutClosed, 'expand')));
  const peckExpanded = await panels();
  assert.equal(peckExpanded.place, 'bottom', 'and expanding gives the bottom band, the fold control’s one target');
  await clickAt(centreOf(controlNamed(peckExpanded, 'arrow-right')));
  const peckRestriped = await panels();
  assert.equal(peckRestriped.place, 'right', 'one click returns the author to the edge they were on');
  assert.deepEqual(edgesApart(peckEdge.band, peckRestriped.band), [],
    `at the same box they left: ${describe(peckRestriped.band)} against ${describe(peckEdge.band)}`);
  assert.deepEqual(peckRestriped.controls.map((control) => control.action),
    ['arrow-left', 'arrow-down', 'collapse'],
    'with the right strip’s own controls, none of them changed by the panels opened and closed on the way');

  // (d) The narrow breakpoint. Below 720px the table-of-contents panel is hidden and its width variable
  //     is 0px, so the left strip’s inset expression reduces to the plain page gutter — and the page’s
  //     content starts on that same line — while the strip’s cap, written off the same gutter token,
  //     comes down to a phone-height window less two narrow gutters.
  await setViewport(380, 420);
  await wait(300);
  const peckNarrow = await panels();
  assert.equal(peckNarrow.place, 'right', 'no width changes the placement the author chose');
  assert.ok(!peckNarrow.panel.shown, 'the table-of-contents panel is not drawn at all at 380px');
  assert.equal(peckNarrow.tocWidth, 0, 'and the width variable the left inset adds is 0px');
  assert.ok(Math.abs(peckNarrow.bodyPaddingLeft - peckNarrow.gutter) <= AT,
    `the page itself starts at one ${Math.round(peckNarrow.gutter)}px gutter (${peckNarrow.bodyPaddingLeft})`);
  assert.ok(Math.abs(peckNarrow.band.right - (peckNarrow.viewport.width - peckNarrow.gutter)) <= AT,
    `the right strip reads the same narrow gutter off the same rule: right edge ${Math.round(peckNarrow.band.right)} `
    + `in a ${peckNarrow.viewport.width}px viewport`);
  const narrowCap = peckNarrow.viewport.height - (2 * peckNarrow.gutter);
  assert.ok(Math.abs(peckNarrow.band.height - narrowCap) <= AT,
    `capped at the viewport less two of those gutters: ${Math.round(peckNarrow.band.height)}px in a `
    + `${peckNarrow.viewport.height}px window`);
  assert.ok(peckNarrow.scrollHeight > peckNarrow.clientHeight + AT,
    `nine labelled tools do not fit in that — ${peckNarrow.scrollHeight}px of content in `
    + `${peckNarrow.clientHeight}px of box`);
  assert.equal(peckNarrow.overflowY, 'auto', 'so the strip scrolls inside itself instead of growing past the window');
  assert.ok(peckNarrow.band.top >= peckNarrow.gutter - AT
    && peckNarrow.band.bottom <= peckNarrow.viewport.height - peckNarrow.gutter + AT,
    `and never leaves it: ${describe(peckNarrow.band)}`);
  assert.equal(peckNarrow.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length,
    'not one tool has been taken off the page to make the strip fit');
  const peckNarrowEnd = await scrollStripToEnd();
  assert.ok(peckNarrowEnd.scrollTop > 0,
    `the strip scrolls on its own (${peckNarrowEnd.scrollTop}px of ${peckNarrowEnd.scrollHeight})`);
  const narrowTail = peckNarrowEnd.tools.at(-1);
  assert.ok(narrowTail.top >= peckNarrowEnd.band.top - AT
    && narrowTail.bottom <= peckNarrowEnd.band.bottom + AT,
    `and its last tool — "${narrowTail.action}" — comes into the box (${describe(narrowTail)} in `
    + `${describe(peckNarrowEnd.band)})`);
  // The placement group is the last thing in that scroll: below the box's lower edge at the top of the
  // strip, inside it once the strip has been scrolled to its end. Nothing is lost off the page — the fold
  // and the arrow back to the bottom, the author's way out of a strip a small window has made awkward,
  // are one scroll of the strip away. (D9, D15; and no width changes the placement to make it easier.)
  const peckNarrowReached = await panels();
  assert.ok(peckNarrow.group.bottom > peckNarrow.band.bottom + AT,
    `the group starts below the capped box: its top at ${Math.round(peckNarrow.group.top)} against the box's `
    + `lower edge at ${Math.round(peckNarrow.band.bottom)}, so the strip's own scroll is what reaches it`);
  assert.ok(peckNarrowReached.group.top >= peckNarrowReached.band.top - AT
    && peckNarrowReached.group.bottom <= peckNarrowReached.band.bottom + AT,
    `and inside it at the end of that scroll (${describe(peckNarrowReached.group)} in `
    + `${describe(peckNarrowReached.band)})`);
  assert.deepEqual(answersOutOfReach(peckNarrowReached.controlAnswers), [],
    'where all three of its controls answer the pointer');

  // The help panel at this width covers the whole viewport and the strip with it, and the way back is the
  // same single click on the same toggle that stays above the panel.
  const peckNarrowBefore = await panels();
  await clickAt(centreOf(peckNarrowBefore.helpToggle));
  const peckNarrowOpen = await panels();
  assert.ok(peckNarrowOpen.open, 'the help panel opens at 380px as it does at 900');
  assert.ok(peckNarrowOpen.help.width >= peckNarrowOpen.viewport.width - AT
    && peckNarrowOpen.help.height >= peckNarrowOpen.viewport.height - AT,
    `and it is the whole ${peckNarrowOpen.viewport.width}x${peckNarrowOpen.viewport.height}px viewport, covering the strip`);
  assert.ok(peckNarrowOpen.centreAnswer.isHelp && !peckNarrowOpen.centreAnswer.isStrip,
    `the panel answers the strip’s own centre (${peckNarrowOpen.centreAnswer.what})`);
  assert.deepEqual(edgesApart(peckNarrow.band, peckNarrowOpen.band), [],
    'with the strip’s box and cap exactly as they were beneath it');
  await clickAt(centreOf(peckNarrowOpen.helpToggle));
  const peckNarrowClosed = await panels();
  assert.ok(!peckNarrowClosed.open && peckNarrowClosed.centreAnswer.isStrip,
    'one click on the toggle closes it and the strip answers the pointer again');
  assert.deepEqual(edgesApart(peckNarrow.band, peckNarrowClosed.band), [],
    'at the same capped, guttered box, after the fold and expand and panel cycles above it');
  assert.deepEqual(toolsOutOfReach(peckNarrowClosed), [],
    'and every tool the box shows at this scroll reaches the pointer');

  // (e) The same two placements at the narrow width, measured against that width: the left strip reduced
  //     to a plain gutter by the panel width that is already zero, and the band keeping its sticky flow
  //     box. Both by the rules that place them at any width (D9, D15).
  await clickAt(centreOf(controlNamed(peckNarrowClosed, 'arrow-left')));
  const peckNarrowLeft = await panels();
  assert.equal(peckNarrowLeft.place, 'left', 'one click moves the strip to the left edge at 380px as well');
  assert.ok(Math.abs(peckNarrowLeft.band.left - peckNarrowLeft.gutter) <= AT,
    `at exactly one narrow gutter: left edge ${Math.round(peckNarrowLeft.band.left)}, gutter `
    + `${Math.round(peckNarrowLeft.gutter)} — the same inset expression, with the panel’s 0px in it`);
  assert.ok(Math.abs(peckNarrowLeft.band.left - peckNarrowLeft.bodyPaddingLeft) <= AT,
    `on the same line the page reserves for the content to start (${peckNarrowLeft.bodyPaddingLeft})`);
  assert.ok(Math.abs(peckNarrowLeft.band.height - narrowCap) <= AT,
    `the same cap (${Math.round(peckNarrowLeft.band.height)}px), and ${peckNarrowLeft.scrollHeight}px of tools in it`);
  assert.equal(peckNarrowLeft.overflowY, 'auto', 'scrolling inside itself the same way');
  assert.deepEqual(peckNarrowLeft.controls.map((control) => control.action),
    ['arrow-right', 'arrow-down', 'collapse'],
    'with its own group — fold first, at the outer end — in its left-edge order at this width as well');
  for (const edge of ['top', 'bottom', 'width', 'height']) {
    assert.ok(Math.abs(peckNarrowLeft.band[edge] - peckNarrow.band[edge]) <= AT,
      `and the strip's own ${edge} is the one it measured at the right edge a click ago: `
      + `${Math.round(peckNarrow.band[edge])}px there, ${Math.round(peckNarrowLeft.band[edge])}px here — `
      + 'only the inset moved');
  }
  // D9 for this edge too: the left strip is capped to the same phone-height box and its nine labelled
  // tools do not fit in it, so it scrolls inside itself and nothing is lost off the page.
  const peckNarrowLeftEnd = await scrollStripToEnd();
  assert.ok(peckNarrowLeftEnd.scrollTop > 0,
    `the left strip scrolls inside itself just the same — ${peckNarrowLeftEnd.scrollTop}px of `
    + `${peckNarrowLeftEnd.scrollHeight}px of content in a ${peckNarrowLeftEnd.clientHeight}px box`);
  assert.ok(peckNarrowLeftEnd.group.top >= peckNarrowLeftEnd.band.top - AT
    && peckNarrowLeftEnd.group.bottom <= peckNarrowLeftEnd.band.bottom + AT,
    `bringing its group — the fold control and the arrow back to the bottom, the author's way out of a `
    + `strip a small window has made awkward — into the capped box (${describe(peckNarrowLeftEnd.group)} `
    + `in ${describe(peckNarrowLeftEnd.band)})`);
  assert.deepEqual(answersOutOfReach((await panels()).controlAnswers), [],
    'at the end of that scroll, on this edge as on the other');
  // The panel covers this edge too, and uncovering it is the same one click on the same toggle. Left is
  // the placement whose inset the narrow block actually moves, so it is the one worth re-measuring under
  // a full-viewport panel: the box that comes back has to be the plain-gutter box that went under.
  const peckLeftPanel = await panels();
  await clickAt(centreOf(peckLeftPanel.helpToggle));
  const peckLeftOpen = await panels();
  assert.ok(peckLeftOpen.open, 'the help panel opens over a left strip at a phone width as well');
  assert.ok(peckLeftOpen.centreAnswer.isHelp && !peckLeftOpen.centreAnswer.isStrip,
    `and answers the strip’s own centre (${peckLeftOpen.centreAnswer.what}) — the covering is not an affair `
    + 'of the edge the author happened to choose');
  assert.deepEqual(edgesApart(peckLeftPanel.band, peckLeftOpen.band), [],
    `with the plain-gutter box untouched underneath it (${describe(peckLeftOpen.band)})`);
  await clickAt(centreOf(peckLeftOpen.helpToggle));
  const peckLeftClosed = await panels();
  assert.ok(!peckLeftClosed.open && peckLeftClosed.centreAnswer.isStrip,
    'and one click on the toggle uncovers it, so the strip answers the pointer again');
  assert.deepEqual(edgesApart(peckNarrowLeft.band, peckLeftClosed.band), [],
    `at the same left edge it had before the panel opened — ${Math.round(peckLeftClosed.band.left)}px, one `
    + `${Math.round(peckLeftClosed.gutter)}px gutter — because closing the panel does not redraw the inset `
    + 'the narrow breakpoint wrote (D9, D15)');

  // A taller window at the same narrow width, so the wrapped band — which caps nothing and simply grows
  // to the four rows of labelled tools a 380px column asks for — fits between the gutters. Same sticky
  // box, same inset, same group, as at any width: the narrow breakpoint changes the gutter it reads and
  // nothing else (D15).
  await setViewport(380, 680);
  await wait(300);
  const peckTallLeft = await panels();
  assert.equal(peckTallLeft.place, 'left', 'the same left strip at a taller window of the same narrow width');
  const tallCap = peckTallLeft.viewport.height - (2 * peckTallLeft.gutter);
  assert.deepEqual(answersOutOfReach(peckTallLeft.controlAnswers), [],
    `and its group lies inside the box here with no scroll at all — ${describe(peckTallLeft.group)} inside `
    + `${describe(peckTallLeft.band)}: it is a window's height that decides whether the author has to scroll `
    + 'a strip to its controls, never a narrow width');
  assert.ok(peckTallLeft.band.height <= tallCap + AT,
    `the cap still holds at the taller window: ${Math.round(peckTallLeft.band.height)}px of box under a `
    + `${Math.round(tallCap)}px cap in a ${peckTallLeft.viewport.height}px window`);
  assert.ok(peckTallLeft.clientHeight >= peckTallLeft.scrollHeight - AT,
    `and the strip no longer needs to scroll inside itself there — ${peckTallLeft.clientHeight}px of box for `
    + `${peckTallLeft.scrollHeight}px of content, so it is the window's height and never the narrow width `
    + 'that asks for the internal scroll');
  await clickAt(centreOf(controlNamed(peckTallLeft, 'arrow-down')));
  const peckNarrowBand = await panels();
  assert.equal(peckNarrowBand.place, 'bottom', 'and one more click gives the bottom band back');
  assert.equal(peckNarrowBand.position, 'sticky', 'still the box in the document flow that it is at full width');
  assert.ok(Math.abs(peckNarrowBand.band.width - peckNarrowBand.column.width) <= AT,
    `as wide as the content column it sits in (${Math.round(peckNarrowBand.band.width)} of `
    + `${Math.round(peckNarrowBand.column.width)}px)`);
  assert.ok(Math.abs(peckNarrowBand.band.left - peckNarrowBand.gutter) <= AT,
    `inset by that same narrow gutter (${Math.round(peckNarrowBand.band.left)})`);
  assert.ok(Math.abs(peckNarrowBand.band.bottom - peckNarrowBand.viewport.height) <= AT,
    `pinned to the bottom edge of the ${peckNarrowBand.viewport.height}px window mid-document `
    + `(${describe(peckNarrowBand.band)})`);
  assert.equal(peckNarrowBand.tools.filter((tool) => tool.shown).length, TOOL_ACTIONS.length,
    'with all nine labelled tools at a 380px width too, wrapped to whatever rows it needs');
  const offscreenTools = peckNarrowBand.tools.filter((tool) => tool.shown)
    .filter((tool) => tool.top < -AT || tool.bottom > peckNarrowBand.viewport.height + AT)
    .map((tool) => `"${tool.action}" at ${Math.round(tool.top)}–${Math.round(tool.bottom)}`);
  assert.deepEqual(offscreenTools, [], 'and every one of them on screen at this window height');
  assert.deepEqual(answersOutOfReach(peckNarrowBand.controlAnswers), [],
    'with the band’s group answering the pointer at 380px as it does at 1280px');
  assert.deepEqual(peckNarrowBand.controls.map((control) => control.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'and the band’s own group, in the order it has at every width');

  // The band at a phone width lies under the panel just as the strip did: the covering is the panel’s
  // full-viewport width, and it is the same click that takes it away.
  await clickAt(centreOf(peckNarrowBand.helpToggle));
  const peckBandOpen = await panels();
  assert.ok(peckBandOpen.centreAnswer.isHelp && !peckBandOpen.centreAnswer.isStrip,
    'the panel lies over the band as it lies over a strip');
  assert.deepEqual(edgesApart(peckNarrowBand.band, peckBandOpen.band), [],
    'with the band’s box untouched underneath');
  await clickAt(centreOf(peckBandOpen.helpToggle));
  const peckBandClosed = await panels();
  assert.ok(!peckBandClosed.open && peckBandClosed.centreAnswer.isStrip,
    'and closing it uncovers the band at the same place');
  assert.equal(peckBandClosed.probe, 'panels', 'the one toolbox element, through every placement, panel and width in this section');

  await setViewport(1280, 900);
  await wait(250);

  // ---------------------------------------------------------------------------
  // 12 — the file a save writes, and the document that file loads back as
  //      (ticket 12, spec D11, D19)
  // ---------------------------------------------------------------------------
  //
  // What this section adds over the portable one is not visibility. jsdom reads the stylesheet's
  // rules but lays none of them out, so there a toolbox is as "visible" at the bottom as on an
  // edge, and no claim about a file can turn on it. What a browser answers and jsdom cannot is
  // (a) what the page's own Save serializer writes while the toolbox is actually laid out on an
  // edge or folded to an icon, and (b) what the next load paints from the file it wrote — a real
  // navigation, whose first frames are what the author meets on reopening the page.
  //
  // The bytes are compared inside the page (`identicalToFirst`), not in Node, so the claim is about
  // whole files rather than whatever arrived over the wire; one of them is then written out and
  // navigated to. The serializer is the one the Save button uses (see `saveFile` in the page helpers
  // above): this browser would answer that click with a file picker no check here can reply to, and
  // the portable suite clicks the button itself.

  // The five placement icons, collected as each placement draws them. A saved page necessarily
  // mentions every one, because it carries the script that draws them; the shape read below counts
  // those mentions as well as the elements, so an empty `leaked` cannot be mistaken for a file with
  // no icons in it at all.
  const iconPaths = new Map();
  const noteIcons = async (place) => {
    for (const { action, path } of await groupIcons()) {
      assert.ok(path, `the "${action}" control at ${place} placement draws an icon path`);
      iconPaths.set(action, path);
    }
  };

  const onBandBeforeSave = await read();
  assert.equal(onBandBeforeSave.band.place, 'bottom', 'the save section starts on the bottom band');
  // The browser's two key-value areas before any of this session's placement changes, so "no new
  // key" is a comparison and not a reading of an empty page at the end.
  const storedBefore = await storageAreas();
  const savedOnBand = await saveFile();
  assert.ok(savedOnBand.sections > 0 && savedOnBand.bytes > 10000,
    `the serializer answered with a whole document: ${savedOnBand.bytes} bytes, `
    + `${savedOnBand.sections} sections`);
  await noteIcons('the bottom band');

  const toRight = await stripState();
  await clickAt(centreOf(controlNamed(toRight, 'arrow-right')));
  await wait(400);
  const onRight = await stripState();
  assert.equal(onRight.place, 'right', 'the toolbox is a real column down the right edge');
  await noteIcons('the right edge');
  const savedOnRight = await saveFile();

  const toFold = await stripState();
  await clickAt(centreOf(controlNamed(toFold, 'collapse')));
  await wait(400);
  const folded = await foldState();
  assert.equal(folded.place, 'hidden', 'and folded to its one icon at the end of the content column');
  await noteIcons('a folded band');
  const savedFolded = await saveFile();

  const toBand = await foldState();
  await clickAt(centreOf(controlNamed(toBand, 'expand')));
  await wait(400);
  const toLeft = await stripState();
  await clickAt(centreOf(controlNamed(toLeft, 'arrow-left')));
  await wait(400);
  const atLeftEdge = await stripState();
  assert.equal(atLeftEdge.place, 'left', 'and a column down the left edge, beside the table-of-contents panel');
  await noteIcons('the left edge');
  const savedOnLeft = await saveFile();

  // What that one file holds, asked of the parsed file rather than of its text — and with every
  // placement's icons collected, so "none of them is in there" covers all five.
  assert.equal(iconPaths.size, PLACEMENT_ICONS.length,
    'and the four placements between them drew all five placement icons, so the absence below is a strip');
  const savedFileShape = await savedShape([...iconPaths.values()]);

  // D19: four saves, one file. A placement is a fact about the author's moment; the file is a fact
  // about the document, and it does not change.
  assert.equal(savedOnRight.bytes, savedOnBand.bytes,
    `saving on the right edge writes ${savedOnRight.bytes} bytes — as many as from the band`);
  assert.equal(savedOnRight.identicalToFirst, true, 'and byte for byte the same file');
  assert.equal(savedFolded.identicalToFirst, true, 'the same file from a toolbox folded to one icon');
  assert.equal(savedOnLeft.identicalToFirst, true, 'the same file from the left edge');

  assert.deepEqual(savedFileShape.leaked, [],
    `none of the ${iconPaths.size} placement icons this page drew is a drawn path in the file it parsed back`);
  assert.equal(savedFileShape.mentions, iconPaths.size,
    'while the same file mentions every one of them, in the script that has to draw them on the next load');
  assert.equal(savedFileShape.markers, 0, 'no element in the file carries a placement marker');
  assert.equal(savedFileShape.toolboxes, 0, 'no add toolbox at all');
  assert.equal(savedFileShape.groups, 0, 'no placement group');
  assert.equal(savedFileShape.controls, 0, 'no travel arrow or fold control');
  assert.equal(savedFileShape.sections, savedOnBand.sections,
    'and every section is in there: the file is the same length for what it kept, not shorter for what it lost');
  assert.equal(savedFileShape.htmlStyle, null,
    'and no inline style on the root element — a saved page is a document, not a record of one window');

  // What the browser kept through that: four saves, a reload, and a placement change on the page
  // the reload painted. The two key-value areas are read on the page that did the travelling —
  // this page's own sessionStorage would not survive the navigation below — and again after it, so
  // the claim covers the area the reloaded document can reach too. The areas are writeable here
  // (the reader writes a probe key and reads it back), so the silence is a silence and not a seam
  // that was never reachable; the appearance the author chose is the one thing the app stores, and
  // it is not a placement.
  const placementKeys = (area) => area.keys.filter((key) =>
    /place|placement|toolbox|band|fold|strip|bottom|left|right|arrow|collapse|expand|clearance/i.test(key));
  const storedAfterDrive = await storageAreas();
  const placementStoreKeys = [
    ...placementKeys(storedAfterDrive.localStorage),
    ...placementKeys(storedAfterDrive.sessionStorage),
  ];
  for (const [name, area] of Object.entries(storedAfterDrive)) {
    assert.equal(area.writable, true, `${name} answers reads and writes on this page`);
    assert.deepEqual(
      area.keys,
      storedBefore[name].keys,
      `${name} holds no new key after every placement and both folds — it started with `
      + `${storedBefore[name].keys.length ? storedBefore[name].keys.join(', ') : 'nothing at all'}`,
    );
    assert.deepEqual(placementKeys(area), [], `and no key in ${name} names a placement, a fold or the band`);
  }

  // The next load: a real navigation to the file this page saved on the left edge.
  const savedPath = join(fixtureDir, 'saved-from-the-left-edge.html');
  writeFileSync(savedPath, await savedText());
  await client.send('Page.navigate', { url: `file://${savedPath}` });
  await wait(500);
  await page.evaluate(installHelpersInPage);

  const reopened = await foldState();
  assert.equal(reopened.place, 'bottom',
    'D11: a document saved on the right edge boots with its add toolbox on the bottom band');
  assert.equal(reopened.control.action, 'collapse',
    'and unfolded: the fold control faces inward, ready to fold the band away');
  assert.equal(reopened.control.expanded, 'true', 'and says so to assistive technology');
  assert.equal(reopened.tools.drawn, TOOL_ACTIONS.length, 'with all nine labelled tools drawn');
  assert.deepEqual(reopened.controls.map((control) => control.action),
    ['arrow-left', 'arrow-right', 'collapse'],
    'and the bottom band’s whole group in front of them — not the right-edge or folded set the author saved from');

  const reopenedDoc = await read();
  assert.equal(reopenedDoc.sections, savedOnBand.sections,
    `the reloaded page holds the ${savedOnBand.sections} sections the file describes`);
  assert.equal(reopenedDoc.toolboxes, 1, 'with one add toolbox, as any load builds it');
  const midScroll = Math.round((reopenedDoc.maxScroll - reopenedDoc.band.height) / 2);
  assert.ok(midScroll > 0, `mid-document scroll (${midScroll}px), where the band is pinned rather than settled`);
  const reopenedPinned = await at(midScroll);
  assert.equal(reopenedPinned.band.place, 'bottom', 'the first frames of the reloaded page have it at the bottom');
  assert.equal(reopenedPinned.band.position, 'sticky', 'pinned there by the same rule as any other load');
  assert.ok(Math.abs(reopenedPinned.band.bottom - reopenedPinned.innerHeight) <= AT,
    `on the bottom edge of the ${reopenedPinned.innerHeight}px window (${describe(reopenedPinned.band)})`);
  assert.ok(reopenedPinned.band.width > reopenedPinned.band.height * 3
    && reopenedPinned.band.width > atLeftEdge.band.width * 2,
    `a bar ${Math.round(reopenedPinned.band.width)}px wide by ${Math.round(reopenedPinned.band.height)}px tall along the `
    + `bottom — as wide as the ${Math.round(reopenedPinned.evidence.width)}px content column it sits in, not the `
    + `${Math.round(atLeftEdge.band.width)}px column down the page's left edge the author saved from`);
  const reservedReloaded = await clearance();
  assert.ok(reservedReloaded.reserved > 0
    && Math.abs(reservedReloaded.reserved - reservedReloaded.bandHeight) <= AT,
    `with this load measuring and writing the bottom band's own clearance again: `
    + `${Math.round(reservedReloaded.reserved)}px reserved for a `
    + `${Math.round(reservedReloaded.bandHeight)}px band`);

  // And the placement still works on the reloaded page — refusing to inherit a saved placement is
  // only worth anything if the author can move the toolbox again from the page they just reopened.
  const reopenedToRight = await stripState();
  await clickAt(centreOf(controlNamed(reopenedToRight, 'arrow-right')));
  await wait(400);
  const reopenedMoved = await stripState();
  assert.equal(reopenedMoved.place, 'right',
    'one click on the reloaded page’s right arrow takes it to the right edge');

  // What the reloaded page reads back out of those areas. Local storage carries over from the page
  // that wrote this file; this document's own session starts fresh, and the navigation cannot tell
  // the two apart — so the claim asked here is the one both areas can answer: no key naming a
  // placement, after a page that moved the toolbox once more.
  const storedReloaded = await storageAreas();
  for (const [name, area] of Object.entries(storedReloaded)) {
    assert.deepEqual(
      placementKeys(area),
      [],
      `and the reloaded page's ${name} names no placement either `
      + `(${area.keys.length ? area.keys.join(', ') : 'nothing at all'})`,
    );
  }


  console.log(`ok — the add toolbox stays pinned to the page bottom while a long document scrolls `
    + `under it, covers what is under it, and re-pins itself after an add started from it; and it `
    + `reserves its own height at the end of the scroll (${bandHeights.join(' / ')}px of band → `
    + `${reservations.join(' / ')}px reserved), so the "${jump.label}" heading lands at its own `
    + `${landed.offset}px offset clear of it and a comment added from the band is revealed above it; `
    + `and one click on its fold control leaves a ${Math.round(shut.band.width)}x${Math.round(shut.band.height)}px `
    + `box around the one icon it holds — nine tools out of the layout, the tab order and the `
    + `pointer, the icon still pinned to the bottom edge at the outer end of the content column, `
    + `nothing reserved at the end of the scroll, nothing in the print view, and nothing saved; `
    + `and one click on its right arrow turns the same element into a column down the page's right `
    + `edge — ${Math.round(asStrip.band.width)}px of labelled tools pinned at the viewport's right edge `
    + `${Math.round(GUTTER)}px in, holding that box through the whole ${asStrip.maxScroll}px of scroll, `
    + `with its group lying across the bottom of the column, covering ${over.overlapping} content rows `
    + `without narrowing the column a pixel, capped at ${Math.round(cap)}px and scrolling inside `
    + `itself in a ${shortWindow.viewport.height}px window, and absent from the print view and the file; `
    + `and one click on its left arrow moves that same element to the page's left edge — `
    + `${Math.round(onLeft.band.width)}x${Math.round(onLeft.band.height)}px of labelled tools, the same `
    + `box it measured at the right edge, pinned at ${Math.round(onLeft.band.left)}px: one `
    + `${Math.round(onLeft.gutter)}px gutter clear of a ${Math.round(onLeft.panel.width)}px `
    + `table-of-contents panel it shares the top of the page with, flush with the line the page reserves `
    + `for the content to start, holding that ground through the whole ${onLeft.maxScroll}px of scroll and `
    + `following the panel when it is collapsed to ${Math.round(collapsedPanel.panel.width)}px, reduced to `
    + `a plain ${Math.round(atNarrow.gutter)}px gutter at 640px where the panel is gone, with its group `
    + `drawn fold-first at the outer end, its labels and shortcut hints drawn inside their buttons, its `
    + `controls at least the hit target, its cap and internal scroll intact in a `
    + `${shortLeft.viewport.height}px window, and nothing of it saved; and one last click fades it into `
    + `its new place rather than moving it there — already ${Math.round(midFade.band.right)}px along the `
    + `right edge with ${started.length} transition event on it `
    + `(${started.map((event) => `${event.property} ${event.state}`).join(', ')}), its box unmoved between `
    + `that read and the settle it faded up to opacity ${settled.opacity} in; read from inside the fade `
    + `itself it carried ${fading.animations.length} transition on ${fading.animations[0].property} at `
    + `opacity ${fading.opacity}, already ${Math.round(fading.band.bottom)}px down on the `
    + `${fading.innerHeight}px bottom edge with ${fading.tools.length + fading.controls.length} tools and `
    + `controls answering the pointer and ${fading.focusAction} holding focus, and `
    + `${reducedEvents.length} transition event at opacity ${reduced.opacity} when the page asks for `
    + `reduced motion; and a toolbox summoned by a real right-click over that band stands above it — `
    + `${Math.round(opened.band.height)}px of band along the bottom of a `
    + `${opened.viewport.width}x${opened.viewport.height}px window, with ${Math.round(opened.palette.height)}px of `
    + `summoned toolbox laid across it, ${under.length} of its ${offered.length} buttons inside the band's own box `
    + `and every one of them fully visible and answering the pointer at its centre, until one real click on `
    + `"${tool.action}" through the band added content there, taking the document's `
    + `${toolEffect.metric} from ${before[toolEffect.metric]} to ${after.document[toolEffect.metric]}; `
    + `and at a 900x620 window the help panel opens to ${Math.round(peckOpen.help.width)}x`
    + `${Math.round(peckOpen.help.height)}px — the whole viewport, level ${peckOpen.help.zIndex} against the `
    + `strip's ${peckOpen.zIndex} — covering the ${Math.round(peckEdge.band.width)}px strip at its centre, and `
    + `one click on the page-corner toggle uncovers a box not a pixel moved, answering the pointer again at `
    + `every tool and control, through a fold and an expand and a second cycle; and at 380px the `
    + `table-of-contents panel is gone and its width is 0px, so a left strip sits on a plain `
    + `${Math.round(peckNarrowLeft.gutter)}px gutter while the right strip's ${Math.round(peckNarrow.band.height)}px `
    + `box, capped at the ${peckNarrow.viewport.height}px window less two of those gutters, scrolls its `
    + `${peckNarrow.scrollHeight}px of labelled tools inside itself and brings its last one into the box; and `
    + `the left strip scrolls its own ${peckNarrowLeftEnd.scrollHeight}px inside the same capped box, while the `
    + `panel lies over either edge and comes off either at the box it had — a left edge back at `
    + `${Math.round(peckLeftClosed.band.left)}px, one ${Math.round(peckLeftClosed.gutter)}px gutter from a `
    + `${peckLeftClosed.viewport.width}px window's edge, with nothing of the toolbox moved by a panel or a width; `
    + `and the file this page saves is one file wherever the toolbox is — ${savedOnBand.bytes} bytes from the band, `
    + `${savedOnRight.bytes} from the right edge, ${savedFolded.bytes} folded, ${savedOnLeft.bytes} from the left edge, `
    + `byte for byte the same each time, holding ${savedFileShape.sections} sections and ${savedFileShape.mentions} mentions `
    + `of the ${iconPaths.size} placement icons in its script and ${savedFileShape.leaked.length} of those icons as drawn `
    + `paths, ${savedFileShape.markers} placement markers, ${savedFileShape.toolboxes} add toolboxes, `
    + `${savedFileShape.groups} placement groups and ${savedFileShape.controls} placement controls as elements; and that `
    + `file, navigated to, comes up as a `
    + `${Math.round(reopenedPinned.band.width)}x${Math.round(reopenedPinned.band.height)}px bottom band, unfolded and `
    + `facing inward with its ${reopened.tools.drawn} tools drawn, ${Math.round(reservedReloaded.reserved)}px reserved at `
    + `the end of the scroll, one click from the right edge again, `
    + `and ${placementStoreKeys.length} keys in either of the page's key-value areas naming any of it`);

  // Back to the fixture the other sections read, so a section added after this one does not start on
  // a document this check wrote.
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);
  await page.evaluate(installHelpersInPage);

  // ---------------------------------------------------------------------------
  // 13 — the keyboard: reaching the placement controls, pressing them, and where the author's focus
  //      ends up when a placement change takes the control they pressed away
  //      (ticket 14, spec D8, D13, D14)
  // ---------------------------------------------------------------------------
  //
  // The portable suite reads which elements a browser *could* tab to. Only a browser runs the order,
  // turns a key into a button press, or drops focus when the element holding it goes away, so the four
  // things measured here live nowhere else in the suite:
  //
  //   a. the real tab order through the toolbox — nine tools, then the placement group's arrows and
  //      fold control — walked one real Tab at a time in three placements, then folded, where the
  //      nine tools are gone from the walk entirely and come back into it in the same relative order.
  //      This is also the only place that can say a placement control is reachable by Tab at all.
  //   b. Enter and Space on a placement control: each is a real key event and nothing else, and each
  //      moves the toolbox exactly as a click does.
  //   c. where the author's focus ends up. Every move in the table is one whose pressed control the
  //      new placement does not offer, so the control under the author's fingers is removed from the
  //      page by the press itself. A browser puts focus on the document then. The app hands it to the
  //      control the new placement holds that answers the press just made — the way back — and the
  //      next Tab continues through the toolbox from there.
  //   d. Escape, still only Escape: with the author standing on a placement control and a strip out,
  //      it changes no placement and moves no focus.

  // The tools, in the order the toolbox holds them — the file's own list above. Nothing here names the
  // group's controls: the walk says what they are and in what order, and the assertions read the walk
  // back.
  const TOOLS = TOOL_ACTIONS;
  const stopActions = (walk) => walk.map((stop) => stop.action);
  const walked = (walk) => walk.map((stop) => stop.action || stop.tag).join(' → ');

  /**
   * Park the caret in the author's own row and walk the toolbox's tab order from there, in whichever
   * placement the toolbox currently is. The field is chosen by the browser's hit test because a strip
   * may be painted over the page's right edge (D18) and a click there would land on the strip, not on
   * the document the author is working in.
   */
  const walkBand = async (place) => {
    const state = await foldState();
    assert.equal(state.place, place, `the toolbox is in ${place} placement for this walk`);
    const spot = await authorField();
    assert.ok(spot, `the fixture offers a field near the end of the document, reachable with no strip in the way (${place})`);
    await clickAt(spot);
    const caret = await focused();
    assert.ok(caret.editable, `and the caret really is in that field (${caret.tag}), not in the toolbox`);
    const { walk, out } = await tabThroughBand();
    assert.ok(walk.length, `the real tab order reaches the ${place} toolbox (${walked(walk)})`);
    assert.ok(out, `and walks out of it again (${out.tag}) — the walk did not stall inside the toolbox`);
    return { walk, painted: await paintedOrder() };
  };

  /**
   * The placement group's controls in the order they are drawn along the axis the group itself lays out
   * on — left to right for a row, top to bottom for a column, with the axis read from the stylesheet
   * rather than guessed from the placement. That is what "the order the controls are seen in" means in
   * layout, and it is the one thing about the walk no portable check can say: jsdom lays nothing out.
   */
  const paintedOrder = () => evaluate(client, () => {
    const group = window.__bp.anyBand().querySelector(':scope > .ev-add-toolbox-group');
    const axis = getComputedStyle(group).flexDirection.startsWith('row') ? 'left' : 'top';
    return [...group.querySelectorAll('button')]
      .map((control) => ({ action: control.dataset.action, at: control.getBoundingClientRect()[axis] }))
      .sort((a, b) => a.at - b.at)
      .map((control) => control.action);
  });

  /** The group's own stretch of a walk, in the order the walk stepped over it. */
  const walkedGroup = (walk, painted) => [...stopActions(walk).slice(-painted.length)];

  const { walk: bandWalk, painted: bandPainted } = await walkBand('bottom');
  assert.deepEqual(stopActions(bandWalk), [...TOOLS, 'arrow-left', 'arrow-right', 'collapse'],
    `the bottom band is tabbed through as it is read — nine tools, then the group's ← → fold column (${walked(bandWalk)})`);

  await clickAt(centreOf(controlNamed(await foldState(), 'arrow-right')));
  await wait(300);
  const { walk: rightWalk, painted: rightPainted } = await walkBand('right');
  assert.deepEqual(stopActions(rightWalk), [...TOOLS, 'arrow-left', 'arrow-down', 'collapse'],
    `a right strip holds the same nine tools in the same order, then its ← ↓ fold (${walked(rightWalk)}) — pinned `
    + 'to the page edge by a fixed box changes nothing about the order the document is in');

  await clickAt(centreOf(controlNamed(await foldState(), 'arrow-left')));
  await wait(300);
  const { walk: leftWalk, painted: leftPainted } = await walkBand('left');
  assert.deepEqual(stopActions(leftWalk), [...TOOLS, 'arrow-right', 'arrow-down', 'collapse'],
    `a left strip, reached by crossing the page: the arrow for the edge the author is not on, then ↓ fold (${walked(leftWalk)})`);

  await clickAt(centreOf(controlNamed(await foldState(), 'collapse')));
  await wait(300);
  const { walk: foldWalk, painted: foldPainted } = await walkBand('hidden');
  assert.deepEqual(stopActions(foldWalk), ['expand'],
    `folded, the walk finds one control and no other (${walked(foldWalk)}) — the nine tools are out of the tab `
    + 'order, not merely invisible, which is what D13 asks display: none for');

  // Whether the walk follows the eye. Every placement but one is tabbed through in exactly the order its
  // controls are drawn along the row or column the group lays out on, and the exception is named here
  // rather than left to be rediscovered as a bug: ticket 07 drew D6's left row in reverse — `fold ↓ →`,
  // the fold tucked into the screen corner with the arrows facing the content — with
  // `flex-direction: row-reverse`, and a browser's Tab order follows the document, not the row's pixels.
  // Drawing that row in the order it is tabbed would mean setting the group's children per placement,
  // which shuffles controls across the author's focus on every crossing (ticket 07's stated reason for
  // mirroring in the stylesheet instead), or re-sequencing the controls with a tabindex, which is worse
  // for the author than a row read right to left. So the group keeps one structure in every placement,
  // and this check pins the mirror as a decided fact: the left edge is the one placement where the
  // ticket's "the same order it is seen in" is not paid.
  for (const [place, walk, painted] of [
    ['the bottom band', bandWalk, bandPainted],
    ['a right strip', rightWalk, rightPainted],
    ['a folded band', foldWalk, foldPainted],
  ]) {
    assert.deepEqual(painted, walkedGroup(walk, painted),
      `${place}: drawn ${painted.join(' → ')} along its own axis and tabbed through in that very order`);
  }
  assert.deepEqual(leftPainted, ['collapse', 'arrow-down', 'arrow-right'],
    `a left strip is drawn ${leftPainted.join(' → ')}, left to right: the fold in the screen corner and the `
    + 'arrows facing the content, exactly as D6 draws it');
  assert.deepEqual(leftPainted, walkedGroup(leftWalk, leftPainted).reverse(),
    `and it is the one placement tabbed through in reverse (${walkedGroup(leftWalk, leftPainted).join(' → ')}): `
    + 'the group holds the same controls in the same order in all four placements, and only the '
    + 'stylesheet mirrors this row');

  // (b) the fold by key, both keys, and the element that keeps the author's focus through them. The
  //     fold control is rewritten in place rather than replaced (ticket 05), which is the one placement
  //     change that costs the author nothing — and it is the case a browser check has to confirm, since
  //     "the same element" is only worth anything if the focus stayed on it.
  const foldSpot = await authorField();
  await clickAt(foldSpot);
  const ontoExpand = await tabUntil((here) => here.inBand && here.action === 'expand');
  assert.ok(ontoExpand.found, `Tab reaches the folded box's one control (${walked(ontoExpand.walk)})`);
  await pressEnter();
  await wait(300);
  const unfolded = await foldState();
  assert.equal(unfolded.place, 'bottom', 'Enter on the focused expand control brings the band back');
  assert.ok(unfolded.focusIsControl,
    'and the same control holds the author\'s focus through it — rewritten in place, not rebuilt under them');
  assert.equal(unfolded.control.action, 'collapse', 'facing inward again, in that same element');
  assert.equal(unfolded.tools.drawn, TOOL_ACTIONS.length, 'with all nine tools drawn, and back in the order measured above');
  await pressSpace();
  await wait(300);
  const refolded = await foldState();
  assert.equal(refolded.place, 'hidden', 'Space folds it again — the same answer Enter and a click give');
  assert.ok(refolded.focusIsControl, 'and the author never left the control');
  assert.equal(refolded.control.action, 'expand', 'which is facing outward once more, still the same element');
  await pressEnter();
  await wait(300);
  assert.equal((await foldState()).place, 'bottom', 'Enter out of the fold, for the arrow moves below start at the band');

  const { walk: backByKeyboard } = await walkBand('bottom');
  assert.deepEqual(stopActions(backByKeyboard), stopActions(bandWalk),
    'and un-folded by the keyboard, every tool is back in the tab order in the same relative order it was in '
    + 'before the fold — D13\'s promise, measured by walking it');

  // (c) The travel arrows. Every row is a move whose pressed control the destination placement does not
  // offer — no placement offers the arrow for the edge it is already on — so the press takes away the
  // very element that has focus, and where the author ends up is the whole of this ticket's claim.
  const KEY_MOVES = [
    ['bottom', 'arrow-right', 'right', 'arrow-down', pressSpace],
    ['right', 'arrow-left', 'left', 'arrow-right', pressEnter],
    ['left', 'arrow-down', 'bottom', 'arrow-left', pressSpace],
    ['bottom', 'arrow-left', 'left', 'arrow-down', pressEnter],
  ];
  const keyboardMoves = [];
  for (const [from, pressed, to, lands, key] of KEY_MOVES) {
    const name = key === pressEnter ? 'Enter' : 'Space';
    const spot = await authorField();
    assert.ok(spot, `the caret goes back to the author's row before the ${name} press`);
    await clickAt(spot);
    const reach = await tabUntil((here) => here.inBand && here.action === pressed);
    assert.ok(reach.found, `Tab from the author's row reaches the "${pressed}" control of the ${from} toolbox (${walked(reach.walk)})`);
    assert.ok(reach.here.inGroup,
      `and it is a control of the placement group the keyboard is on, not a row's control of the same name (${reach.here.tag})`);

    const before = await foldState();
    assert.equal(before.place, from, `the toolbox is in ${from} placement for the ${name} press`);
    await key();
    await wait(300);

    const after = await foldState();
    const focus = await focused();
    keyboardMoves.push(`${from} —${name} ${pressed}→ ${to}`);
    assert.equal(after.place, to,
      `${name} on the focused "${pressed}" control moved the toolbox to ${to} placement — a key event and nothing else`);
    assert.equal(after.tools.drawn, TOOL_ACTIONS.length, `and it folded nothing on the way (${after.tools.drawn} tools drawn)`);
    assert.notEqual(focus.tag, 'BODY',
      `the author's focus did not fall to the document, which is where a browser leaves it when the `
      + `pressed "${pressed}" control is taken out of the page (${from} → ${to})`);
    assert.equal(focus.action, lands,
      `it is on the "${lands}" control — the one the ${to} placement holds that moves the toolbox back to ${from}`);
    assert.ok(focus.inGroup, 'inside the placement group of the toolbox as it now stands');
    assert.equal(focus.tag, 'BUTTON', 'and on a control, not on a field or the page');

    // The author keeps going: the next Tab continues through the toolbox from where the press left them.
    await pressTab();
    await wait(80);
    const onward = await focused();
    const order = after.controls.map((control) => control.action);
    const at = order.indexOf(focus.action);
    if (at + 1 < order.length) {
      assert.ok(onward.inBand, `the next Tab is still inside the ${to} toolbox (${onward.action || onward.tag})`);
      assert.equal(onward.action, order[at + 1],
        `and lands on "${order[at + 1]}", the next control of the ${to} placement's group after "${focus.action}"`);
    } else {
      assert.ok(!onward.inBand,
        `and the walk leaves the ${to} toolbox from there, "${focus.action}" being its last control (${onward.action || onward.tag})`);
    }
  }

  // (d) Escape, with the author on a placement control and a strip out: still only the app's cancel.
  const escapeState = await foldState();
  const escapeSpot = await authorField();
  await clickAt(escapeSpot);
  const ontoArrow = await tabUntil((here) => here.inBand && here.action === 'arrow-right');
  assert.ok(ontoArrow.found, `Tab reaches the left strip's "arrow-right" control (${walked(ontoArrow.walk)})`);
  await pressEscape();
  const escapeAfter = await foldState();
  assert.equal(escapeAfter.place, escapeState.place,
    'Escape with the author on a placement control changes no placement (D14)');
  assert.deepEqual(escapeAfter.controls.map((control) => control.action),
    escapeState.controls.map((control) => control.action),
    'and leaves the same controls in the group');
  assert.deepEqual(await focused(), ontoArrow.here,
    'and moves the author nowhere: the same control, in the same place in the walk');

  console.log(`ok — the keyboard reaches the placement controls by Tab alone and presses them with Enter `
    + `and Space: the real tab order walks the band as ${walked(bandWalk)}, the right strip as `
    + `${walked(rightWalk)}, the left strip as ${walked(leftWalk)} and a folded box as ${walked(foldWalk)}, with the `
    + `nine tools out of the walk and back into it; ${keyboardMoves.join('; ')} — every one of those presses `
    + `removing the control it was pressed on and leaving the author on the control that comes back the way `
    + `they came, one Tab from the next control in the new placement's order; and Escape on a placement `
    + `control changes nothing at all`);

  // ---------------------------------------------------------------------------
  // A fourteenth check, for the centring of .scratch/sticky-add-toolbox/15 (spec D9).
  //
  // The thirteenth section of this file walks the placement group across the page's edges and leaves the
  // toolbox where the author put it; sections six and seven pinned where each edge strip lies across the
  // page — one gutter in from that edge, held through a scroll. What they said about its height was only
  // that it stays inside the region between the two gutters. Now it says where in that box the strip sits.
  //
  // A strip that hangs from the top gutter with the same cap as a floor is centred by accident: raise the
  // floor and every tool falls off the bottom at once, and the region's top edge would be a fiction. So
  // this section measures the centring where centring is real and where it cannot be.
  //
  //    (a) at four windows — 1280x900 where the nine labelled tools fit twice over, 520x900 where they
  //        have to clear a table-of-contents panel as well, 1280x420 where they do not fit, and 1280x180
  //        where barely one of them does — the tools are moved to each edge in the browser and the free
  //        space above the strip and below it is measured from the page's own gutter and the region the
  //        stylesheet's own --ev-add-toolbox-edge-region token resolves to. The two free spaces are equal
  //        when there is any to spare, and both zero when the tools fill the region; the strip is never
  //        taller than the region, never starts below its top inset, and no tool ever lies above it.
  //    (b) at a narrow window, where the page retunes its gutter, the same measurement says the strip is
  //        still centred — with the wider gutter, the region shorter, and no rule in the stylesheet
  //        naming the toolbox at that width at all.
  //
  // The mechanism is not named anywhere here. What pins it is that the free space above equals the free
  // space below: a top inset with a floor is measured by this section and fails it at 1280x180, and any
  // scheme that moved the whole toolbox — a transform on the element — is measured by the twelfth
  // section's byte-for-byte saved file and the thirteenth's tab order. The band is measured once, from an
  // edge, only to say the down control still brings it back pinned to the bottom of the page: this ticket
  // touched the two edge placements and the region they share, and nothing else.
  // ---------------------------------------------------------------------------
  {
    const viewLabel = (view) => `${view.width}x${view.height}`;

    /** The space between a strip's box and the two insets of the region it lies in. */
    const freeSpace = (state) => ({
      above: state.band.top - state.gutter,
      below: state.viewport.height - state.gutter - state.band.bottom,
    });

    /**
     * Take the live toolbox to an edge placement by clicking the arrow that names that edge. On a window
     * shorter than its tools a strip scrolls inside itself (D9), so its arrow can be lying outside the box
     * it was read at: the control is scrolled into the strip first, and the click is aimed at where it got
     * to — and the click is only aimed once the control is known to be inside the box.
     */
    const moveToEdge = async (edge) => {
      const action = edge === 'right' ? 'arrow-right' : 'arrow-left';
      let state = await stripState();
      if (state.place !== edge) {
        await revealControl(action);
        await wait(120);
        state = await stripState();
        const arrow = state.controls.find((control) => control.action === action);
        assert.ok(arrow && arrow.shown,
          `the ${state.place} toolbox offers a drawn "${action}" control to be clicked`);
        assert.ok(arrow.top >= state.band.top - AT && arrow.bottom <= state.band.bottom + AT,
          `and the control lies inside the strip's own box before it is clicked — ${describe(arrow)} in `
          + `${describe(state.band)}, the strip being capped and scrolled at this height (D9)`);
        await clickAt(centreOf(arrow));
        await wait(250);
        state = await stripState();
      }
      assert.equal(state.place, edge, `and the toolbox stands at the ${edge} edge`);
      // Sections 7 and 11 scroll a capped strip to the end of its own content; a strip left scrolled down
      // would show its topmost tool above where the region starts, which is that scroll, not the box. So
      // the strip is brought back to the top of its own scroll before the region is measured round it.
      await evaluateExpression(client, 'window.__bp.anyBand().scrollTop = 0');
      await wait(100);
      return stripState();
    };

    const CENTRE_VIEWS = [
      { width: 1280, height: 900, fits: true, why: 'a window taller than the column of tools' },
      { width: 520, height: 900, fits: true, why: 'a window where the tools also have to clear a '
        + 'table-of-contents panel' },
      { width: 1280, height: 420, fits: false, why: 'a window shorter than the column of tools' },
      { width: 1280, height: 180, fits: false, why: 'a window barely as tall as one control' },
    ];

    const centreReads = [];
    for (const view of CENTRE_VIEWS) {
      await setViewport(view.width, view.height);
      await wait(300);
      for (const edge of ['right', 'left']) {
        const state = await moveToEdge(edge);
        const region = state.edgeRegion;
        const free = freeSpace(state);
        centreReads.push({
          view: viewLabel(view),
          edge,
          region,
          gutter: state.gutter,
          viewport: state.viewport.height,
          height: state.band.height,
          ...free,
          tools: state.tools.length,
        });

        assert.ok(region > 0 && state.gutter > 0,
          `at ${viewLabel(view)} on the ${edge} edge the page has a real gutter (${state.gutter}px) and a `
          + `real region (${region}px) for a strip to be centred in`);
        assert.ok(state.band.height <= region + AT,
          `the ${edge} strip is ${state.band.height}px in a ${region}px region (D9's cap): its box never `
          + `exceeds the page's height less two of its ${state.gutter}px gutters (${view.height} - 2 x `
          + `${state.gutter})`);
        assert.ok(state.band.top >= state.gutter - AT
          && state.band.bottom <= state.viewport.height - state.gutter + AT,
          `and lies inside that region — its box runs y ${Math.round(state.band.top)}–`
          + `${Math.round(state.band.bottom)} of a ${view.height}px window, with insets of `
          + `${state.gutter}px top and bottom (D9, 15)`);
        assert.ok(state.band.width < state.viewport.width - 2 * state.gutter,
          `and never fills the page across: ${state.band.width}px wide in a ${view.width}px window`);

        for (const tool of state.tools) {
          assert.ok(tool.top >= state.gutter - AT,
            `"${tool.action}" lies at y ${Math.round(tool.top)} — no tool is pushed above the region's top `
            + `inset of ${state.gutter}px, whatever the window`);
        }

        if (view.fits) {
          assert.ok(free.above > AT && free.below > AT,
            `${view.why}: with ${state.tools.length} labelled tools in ${region}px of region there is free `
            + `space to centre in — ${Math.round(free.above)}px above the strip and `
            + `${Math.round(free.below)}px below`);
          assert.ok(Math.abs(free.above - free.below) <= AT,
            `and it is centred: the free space above the strip (${Math.round(free.above)}px) equals the `
            + `free space below it (${Math.round(free.below)}px), both measured from the page's own `
            + `${state.gutter}px insets (D9, 15)`);
        } else {
          assert.ok(state.band.height >= region - AT,
            `${view.why}: the strip fills the region — ${state.band.height}px against ${region}px, `
            + `${state.tools.length} labelled tools and their shortcuts inside it`);
          assert.ok(Math.abs(free.above) <= AT && Math.abs(free.below) <= AT,
            `and is flush with both its insets, so there is no space left to centre in: `
            + `${Math.round(free.above)}px above, ${Math.round(free.below)}px below`);
          assert.ok(state.scrollHeight > state.clientHeight + AT,
            `and keeps scrolling its tools inside itself rather than overflow the page: `
            + `${state.scrollHeight}px of content in ${state.clientHeight}px of box, `
            + `${state.scrollHeight - state.clientHeight}px of it out of sight at either end (D9)`);
        }
      }
    }

    const centred = centreReads.filter((r) => r.above > AT && r.below > AT);
    const filled = centreReads.filter((r) => Math.abs(r.above) <= AT && Math.abs(r.below) <= AT);
    assert.ok(centred.length === 4 && filled.length === 4,
      `of the eight reads — two edges in four windows — four sat centred with room to spare and four filled `
      + `the region: ${centred.length} centred, ${filled.length} filled`);

    // (b) A narrow window, where the page retunes its gutter: the region the strip is centred in is
    // derived from that gutter, so it changes with it, and this had better not need a rule of its own.
    await setViewport(520, 900);
    await wait(300);
    const narrowReads = [];
    for (const edge of ['right', 'left']) {
      const state = await moveToEdge(edge);
      const free = freeSpace(state);
      narrowReads.push({
        edge,
        gutter: state.gutter,
        region: state.edgeRegion,
        viewport: state.viewport.height,
        ...free,
      });
      assert.ok(Math.abs(free.above - free.below) <= AT && free.above > AT,
        `at 520x900 on the ${edge} edge the strip is still centred in the narrower region its re-tuned `
        + `gutter leaves: a ${state.gutter}px gutter, a ${Math.round(state.edgeRegion)}px region, `
        + `${Math.round(free.above)}px of free space above and ${Math.round(free.below)}px below (D15, D9, 15)`);
    }
    const wideRead = centreReads.find((r) => r.view === '1280x900' && r.edge === 'right');
    const narrow = narrowReads.find((r) => r.edge === 'right');
    assert.ok(narrow.gutter < wideRead.gutter
      && Math.abs(narrow.region - (narrow.viewport - 2 * narrow.gutter)) <= AT
      && Math.abs(wideRead.region - (wideRead.viewport - 2 * wideRead.gutter)) <= AT,
      `and the region it is centred in is the one the narrow gutter makes: ${wideRead.gutter}px of gutter `
      + `and ${Math.round(wideRead.region)}px of region at 1280px wide, ${narrow.gutter}px of gutter and `
      + `${Math.round(narrow.region)}px of region at 520px — each of them the ${wideRead.viewport}px window `
      + 'less two of whatever gutter the page is using at that width (D15, 15)');
    // What makes the re-tune happen is not a rule about the toolbox at that width. The conditional rules that
    // do speak about the toolbox — the narrow ones of tickets 11 and 12 — are counted here only to say that
    // none of them re-declares the region or writes a top, a bottom or a max-height for an edge strip: the
    // centring is one pair of rules near the two placements and nothing else.
    const conditionalRules = await evaluate(client, () => {
      const rules = [];
      for (const sheet of document.styleSheets) {
        for (const rule of sheet.cssRules || []) {
          if (rule instanceof CSSMediaRule) {
            for (const inner of rule.cssRules) {
              rules.push({
                media: rule.conditionText,
                selector: inner.selectorText || '',
                css: inner.cssText || '',
              });
            }
          }
        }
      }
      return rules;
    });
    const toolboxRules = conditionalRules.filter((rule) =>
      rule.selector.includes('add-toolbox') || rule.selector.includes('end-add'));
    assert.ok(toolboxRules.length > 0,
      `${toolboxRules.length} conditional rules do speak about the toolbox — the narrow screens of tickets `
      + '11 and 12, the panel of 10 and 13');
    const speaking = toolboxRules.filter((rule) =>
      rule.css.includes('add-toolbox-edge-region')
      || /[{;]\s*(top|bottom|max-height)\s*:/.test(rule.css));
    assert.deepEqual(speaking, [],
      'and not one of those ' + toolboxRules.length + ' rules re-declares the region or writes a top, a '
      + 'bottom or a max-height for a strip: at a narrow window it re-centres because the region is read '
      + 'from the gutter the page re-tunes there, not because anything there says so (D15, D20, 15)');

    // The one thing this ticket must not have touched: the band is still pinned to the bottom of the page,
    // and the down control on either edge still brings it back there.
    await revealControl('arrow-down');
    await wait(120);
    await clickAt(centreOf((await stripState()).controls.find((c) => c.action === 'arrow-down')));
    await wait(250);
    const backToBand = await stripState();
    assert.equal(backToBand.place, 'bottom', 'the down control on an edge strip gives the band back');
    assert.ok(Math.abs(backToBand.band.bottom - backToBand.viewport.height) <= AT
      && backToBand.band.top < backToBand.band.bottom,
      `and the down control still brings the toolbox back to the bottom of the page, not into the region an `
      + `edge strip is centred in: a band y ${Math.round(backToBand.band.top)}–`
      + `${Math.round(backToBand.band.bottom)} in a ${backToBand.viewport.height}px window (D9, D15)`);

    console.log('ok — an edge strip is centred in the box its two gutter insets describe, on both edges at '
      + `${centreReads.map((r) => `${r.view} ${r.edge}`).join(', ')} — a ${wideRead.region}px region with a `
      + `${wideRead.gutter}px gutter leaves ${Math.round(wideRead.above)}px of free space above a `
      + `${Math.round(wideRead.height)}px strip and the same below it, the 520x900 re-tune to a `
      + `${narrow.gutter}px gutter re-centres it in a ${Math.round(narrow.region)}px region, which nothing `
      + 'in any conditional rule says — and where the tools do not fit the strip fills the region from '
      + 'inset to inset, holds every tool inside it and scrolls the rest of them inside itself, while the '
      + 'band the down control returns to is still pinned to the bottom of the page');
  }

} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
