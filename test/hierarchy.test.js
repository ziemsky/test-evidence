import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, appSource } from './helpers.js';

// 0031: drop the nested-section indentation (0030's locked decision;
// SPEC §7/§11). Nested sections sit flush at the same left edge as
// top-level sections — the hierarchy no longer reads from horizontal
// offset (per-depth header sizes and the hover ancestor rails are
// 0032/0033 and out of scope here).
// Seams (pre-agreed in 0030's spec): the stylesheet text (rule-text seam,
// 0024's hover-reveal prior art — jsdom cannot evaluate rendered layout
// offsets) and the live DOM through loadApp() (computed style).

/** Parse the embedded <style> block into [{ selectors, declarations }]. */
function styleRules() {
  const source = appSource();
  const match = /<style>([\s\S]*?)<\/style>/.exec(source);
  assert.ok(match, 'an embedded <style> block exists');
  const css = match[1].replace(/\/\*[\s\S]*?\*\//g, ' '); // drop comments
  const rules = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
      declarations: m[2].split(';').map((d) => d.trim()).filter(Boolean),
    });
  }
  return rules;
}

/**
 * A selector indents nested sections if it selects a .ev-section that has
 * section/body context in front of it, e.g. ".ev-section .ev-body >
 * .ev-section" or ".ev-section .ev-section". A bare ".ev-section" or a
 * top-level anchor like "#evidence > .ev-section" does not.
 */
const indentsNestedSection = (sel) => {
  const last = sel.lastIndexOf('.ev-section');
  if (last === -1) return false;
  return /(^|[\s>+~])[^>+~]*\.ev-section|\.ev-body/.test(sel.slice(0, last));
};

test('no stylesheet rule indents nested sections — no margin-left/padding-left on a nested-section selector', () => {
  const offenders = [];
  for (const rule of styleRules()) {
    const indents = rule.declarations.some(
      (d) => d.startsWith('margin-left') || d.startsWith('padding-left'),
    );
    if (!indents) continue;
    for (const sel of rule.selectors) {
      if (indentsNestedSection(sel)) offenders.push(`${sel} { ${rule.declarations.join('; ')} }`);
    }
  }
  assert.deepEqual(offenders, [], `no rule indents nested sections, found: ${offenders.join('  ')}`);
});

const bodyOf = (section) => section.querySelector(':scope > .ev-body');

// .scratch/section-add-family/01: the tree this suite measures is authored markup, not a tree
// grown by clicking a section toolbox's `+ subsection` twice and the add toolbox's `+ section`.
// Those are three of the tools the section-add family moves (.scratch/section-add-family/03/04),
// so the depth an offset check reads must not come from where one of those tools happened to
// land. The clicked builder is gone for that reason; the markup below is the very tree it made —
// 1 / 1.1 / 1.1.1 / 2, all untitled, same body order, same depths — and the app stamps the same
// numbering, chrome and depth on it as on a UI-built one.
const BOOT_MAIN =
  '<main id="evidence"><h1 class="ev-doc-title">' +
  '<span class="ev-text ev-doc-title-text"></span></h1></main>';

const authored = (title, body = '') =>
  `<section class="ev-section"><h2 class="ev-title">` +
  `<span class="ev-text ev-title-text">${title}</span></h2>` +
  `<div class="ev-body">${body}</div></section>`;

/** 1 / 1.1 / 1.1.1 / 2, authored — the tree 0031 measures, in the shape the drag suite uses. */
const TREE_MAIN = `<main id="evidence"><h1 class="ev-doc-title">` +
  '<span class="ev-text ev-doc-title-text"></span></h1>' +
  authored('', authored('', authored(''))) + authored('') + '</main>';

const bootOver = (main) => {
  assert.ok(appSource().includes(BOOT_MAIN), 'the boot template carries the main being replaced');
  return appSource().replace(BOOT_MAIN, main);
};

/** Read the authored 1 / 1.1 / 1.1.1 / 2 out of the booted document. */
function buildTree(document) {
  const [s1, s2] = document.querySelectorAll('#evidence > .ev-section');
  const s11 = bodyOf(s1).querySelector(':scope > .ev-section');
  const s111 = bodyOf(s11).querySelector(':scope > .ev-section');
  assert.ok(s1 && s2 && s11 && s111, 'the authored tree is the 1 / 1.1 / 1.1.1 / 2 it claims');
  return { s1, s11, s111, s2 };
}

test('live DOM: top-level and nested sections at any depth share the same left offset', (t) => {
  const { document, window } = loadApp(bootOver(TREE_MAIN));
  const { s1, s11, s111, s2 } = buildTree(document);
  const depths = [
    ['top-level 1', s1],
    ['depth-1 1.1', s11],
    ['depth-2 1.1.1', s111],
    ['top-level 2', s2],
  ];
  for (const [label, section] of depths) {
    const ml = window.getComputedStyle(section).marginLeft;
    assert.equal(ml, '0px', `${label} sits flush (margin-left 0), got ${ml}`);
  }
});
