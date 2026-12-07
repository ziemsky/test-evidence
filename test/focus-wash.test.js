import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { sectionAction, appSource, loadApp, downloadText, stubImagePipeline, pasteImage, waitFor, addFirstSection } from './helpers.js';

// 0034: focus-wash row highlight (SPEC §17). Focusing any editable (section
// title, comment text, property key/value) replaces the per-fragment inline
// outline with a quiet full-width neutral-gray band on the field's row.
// Seams (pre-agreed in the ticket, per 0024/0033 prior art):
//   1. the stylesheet rule text — jsdom cannot evaluate :focus-within
//      styles, so the wash's look and its keying are asserted on the rules
//   2. the live DOM through focus events — jsdom evaluates :focus-within
//      matches while focus is held; it cannot observe the clear, so
//      "clears when focus leaves" is a rule-text assertion
//   3. the saved file text — nothing focus-related is persisted

// The washable rows: section titles, authored evidence rows with editable
// fields (including URL rows), document titles, screenshots with captions, and
// the screenshot row strip around them. The strip is in the list because of
// .scratch/focus-anchored-adds/06 (spec A3): a body-level add anchors on the
// strip rather than on one picture inside it, so the strip is the row whose
// focus the author has to see.
const WASH_ROWS = ['h2.ev-title', '.ev-doc-title', '.ev-comment', '.ev-code', '.ev-file', '.ev-url', '.ev-property', '.ev-screenshot', '.ev-shot-row'];
const WASH_COLOR = 'var(--ev-focus-surface)';

/** Parse the embedded <style> block into [{ selectors, declarations }] (0024's rule-text seam). */
function styleRules() {
  const source = appSource();
  const match = /<style>([\s\S]*?)<\/style>/.exec(source);
  assert.ok(match, 'an embedded <style> block exists');
  const css = withoutPrintMedia(match[1]).replace(/\/\*[\s\S]*?\*\//g, ' '); // drop comments
  const rules = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
      declarations: m[2].split(';').map((d) => d.trim()).filter(Boolean),
    });
  }
  return rules;
}

function withoutPrintMedia(css) {
  const start = css.indexOf('@media print');
  if (start === -1) return css;
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}') depth--;
    if (depth === 0) return css.slice(0, start) + css.slice(i + 1);
  }
  assert.fail('the print media rule is closed');
}

const focusWithinRules = (rules) =>
  rules.filter((r) => r.selectors.some((s) => s.endsWith(':focus-within')));

// Three kinds of :focus-within rule. The wash paints the treatment; a
// suppression cancels it for a row inside an already washed row ("one wash per
// row", 06); a padding restatement keeps a row's own authored padding while it
// takes the wash. Only the wash names the wash colour, and only a suppression
// cancels a background, which is how the three are told apart.
const paintsWash = (r) => r.declarations.some((d) => d.includes(WASH_COLOR));
const cancelsBackground = (r) => r.declarations.some((d) =>
  d.startsWith('background:') && /:\s*(transparent|none)$/.test(d));
const washRules = (rules) => focusWithinRules(rules).filter(paintsWash);
const washSuppressingRules = (rules) =>
  focusWithinRules(rules).filter((r) => !paintsWash(r) && cancelsBackground(r));
const washPaddingRestatements = (rules) =>
  focusWithinRules(rules).filter((r) =>
    !paintsWash(r) && !cancelsBackground(r) && r.declarations.some((d) => d.startsWith('padding')));

test('the wash: one shared rule covers every washable row, keyed on :focus-within', () => {
  const rules = styleRules();
  const wash = washRules(rules);
  assert.equal(wash.length, 1, 'one shared :focus-within wash rule exists');

  const covered = [];
  for (const r of wash) {
    // The locked look: the single neutral-gray value, the ~2px vertical
    // padding (accepted layout shift), and no fade/transition (instant).
    assert.ok(
      r.declarations.some((d) => d.startsWith('background') && d.includes(WASH_COLOR)),
      `the wash uses the locked neutral-gray value, got ${r.declarations.join('; ')}`,
    );
    assert.ok(
      r.declarations.some((d) => d.startsWith('padding') && /2px/.test(d)),
      `the washed state adds ~2px vertical padding, got ${r.declarations.join('; ')}`,
    );
    assert.ok(
      !r.declarations.some((d) => d.startsWith('transition') || d.startsWith('animation')),
      'no fade or transition on the wash',
    );
    for (const sel of r.selectors) {
      const row = sel.slice(0, sel.lastIndexOf(':focus-within')).trim();
      assert.ok(WASH_ROWS.includes(row), `wash rule for a washable row, got ${sel}`);
      assert.ok(sel.endsWith(':focus-within'), `wash rule is focus-within-driven, got ${sel}`);
      covered.push(row);
    }
  }
  assert.deepEqual(covered, WASH_ROWS, 'each washable row covered exactly once');
});

test('only editable-bearing row types wash', () => {
  const rules = styleRules();
  for (const r of washRules(rules)) {
    for (const sel of r.selectors) {
      const row = sel.slice(0, sel.lastIndexOf(':focus-within')).trim();
      assert.ok(WASH_ROWS.includes(row), `wash keying covers only editable-bearing rows (got ${sel})`);
    }
  }
});

test('one neutral-gray value for every wash row (light and dark mode alike)', () => {
  const rules = styleRules();
  const backgrounds = washRules(rules).map((r) =>
    r.declarations.find((d) => d.startsWith('background')),
  );
  for (const bg of backgrounds) {
    assert.equal(bg, `background: ${WASH_COLOR}`, 'every wash row uses the single locked value');
  }
});

// ---------------------------------------------------------------------
// The live DOM through focus events (jsdom evaluates :focus-within while
// focus is held; it cannot observe the clear, so the clear is a
// rule-text assertion above)
// ---------------------------------------------------------------------

test('any focus within a property row washes that row — key, value, or its own buttons', () => {
  const { document } = loadApp(); // 0040: build the section and two property rows
  const section = addFirstSection(document);
  sectionAction(section, 'add-property').click();
  sectionAction(section, 'add-property').click();
  const rows = [...document.querySelectorAll('.ev-property')];
  const [row, other] = rows;

  row.querySelector('.ev-prop-value').focus();
  assert.ok(row.matches(':focus-within'), 'the property row is focus-within when its value is focused');
  assert.ok(!other.matches(':focus-within'), 'a sibling row that never held focus is not');

  row.querySelector('.ev-prop-key').focus();
  assert.ok(row.matches(':focus-within'), 'focusing the key washes the same row (no key-vs-value distinction)');

  // any-focus, not text-only: the row's own control buttons keep the wash on
  row.querySelector('button[data-action="delete"]').focus();
  assert.ok(row.matches(':focus-within'), 'the row is focus-within while its delete button is focused');
});

test('any focus within a comment row washes the whole row, multi-line included', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-comment').click();
  const row = document.querySelector('.ev-comment');
  assert.ok(row, 'the section control row added a comment row');
  const text = row.querySelector('.ev-comment-text');
  text.textContent = 'step one failed\nstep two also failed\nsee log';
  text.focus();
  assert.ok(row.matches(':focus-within'), 'the comment row is focus-within (one wash across the whole row, not per line)');

  // and through the row's buttons (the delete-confirmation moment keeps it on)
  row.querySelector('button[data-action="delete"]').focus();
  assert.ok(row.matches(':focus-within'), 'the comment row stays focus-within while its delete button is focused');
});

test('any focus within a screenshot row washes the image and caption row', async () => {
  const { document, window } = loadApp();
  const section = addFirstSection(document);
  stubImagePipeline(window);
  sectionAction(section, 'add-screenshot').click();
  pasteImage(window, document.body);
  await waitFor(() => section.querySelector('.ev-screenshot'));
  const row = section.querySelector('.ev-screenshot');

  row.querySelector('.ev-caption').focus();
  assert.ok(row.matches(':focus-within'), 'caption focus washes its screenshot row');
  row.querySelector('button[data-action="delete"]').focus();
  assert.ok(row.matches(':focus-within'), 'a screenshot toolbox button keeps the row washed');
});

// ---------------------------------------------------------------------
// .scratch/focus-anchored-adds/06 (spec A3): a screenshot row strip is a row
// too — and it, not the picture inside it, is what a body-level add anchors on.
// ---------------------------------------------------------------------

/** Paste one screenshot into the section's pending placeholder. */
async function pasteShot(section, window) {
  const before = section.querySelectorAll('.ev-screenshot img').length;
  sectionAction(section, 'add-screenshot').click();
  pasteImage(window, section.querySelector('.ev-screenshot-pending'));
  await waitFor(() => section.querySelectorAll('.ev-screenshot img').length === before + 1);
}

test('focus inside a picture makes the whole row strip focus-within', async () => {
  const { document, window } = loadApp();
  stubImagePipeline(window);
  const section = addFirstSection(document);
  await pasteShot(section, window);
  await pasteShot(section, window);
  const strip = section.querySelector(':scope > .ev-body > .ev-shot-row');
  const shots = [...strip.querySelectorAll(':scope > .ev-screenshot')];
  assert.equal(shots.length, 2, 'two pictures share one row strip');

  const caption = shots[1].querySelector('.ev-caption');
  caption.textContent = 'second picture';
  caption.focus();
  assert.ok(strip.matches(':focus-within'), 'the strip holds the focus state for anything inside it');
  assert.ok(shots[1].matches(':focus-within'), 'and so does the picture around that caption');
  assert.ok(!shots[0].matches(':focus-within'), 'a neighbouring picture in the same strip holds no focus');
});

test('the section-title wash stays on the title row — never the body or a nested row', () => {
  const { document } = loadApp();
  const section = addFirstSection(document); // 0040: build the section
  sectionAction(section, 'add-property').click();
  const title = section.querySelector(':scope > h2.ev-title');
  const body = section.querySelector(':scope > .ev-body');
  const propRow = body.querySelector('.ev-property');

  title.querySelector('.ev-title-text').focus();
  assert.ok(title.matches(':focus-within'), 'the title row is focus-within when its title is focused');
  assert.ok(!body.matches(':focus-within'), 'the section body is not lit — a section never washes as a whole');
  assert.ok(!propRow.matches(':focus-within'), 'a row inside the body is not lit by the title focus');

  // The shared palette is outside the title row, so focusing its action does
  // not wash the authored title row itself.
  sectionAction(section, 'copy').focus();
  assert.ok(!title.matches(':focus-within'), 'the external palette does not wash the title row');
});

test('outline suppression: the focused editables draw no outline of any kind', () => {
  const rules = styleRules();
  // The suppression itself: outline: none on the focused editables (this
  // also suppresses the UA default ring, without which the per-fragment
  // outline returns via the browser's own ring).
  assert.ok(
    rules.some(
      (r) => r.selectors.includes('.ev-text:focus') && r.declarations.includes('outline: none'),
    ),
    'a rule sets outline: none on the focused editables',
  );
  // And no rule anywhere draws an outline on a focused element — the old
  // per-fragment outline is gone, not just overridden.
  for (const r of rules) {
    if (r.selectors.some((s) => s.includes(':focus'))) {
      for (const d of r.declarations) {
        if (d.startsWith('outline')) {
          assert.equal(d, 'outline: none', `no drawn outline on focused elements, got ${d}`);
        }
      }
    }
  }
});

test('one wash per row: a picture inside a washed strip paints no band, edge or padding of its own', () => {
  const rules = styleRules();
  const suppressing = washSuppressingRules(rules);
  assert.equal(suppressing.length, 1, 'exactly one rule suppresses the wash inside a washed row');

  const [rule] = suppressing;
  assert.deepEqual(
    rule.selectors,
    ['.ev-shot-row:focus-within > .ev-screenshot:focus-within'],
    'the suppression names a picture whose row strip holds the focus, and nothing else',
  );
  // The three things the wash paints, each cancelled. A band inside a band is
  // what the author must not see, so all three are stated, not inherited.
  assert.deepEqual(
    rule.declarations,
    ['background: transparent', 'box-shadow: none', 'padding-top: 0', 'padding-bottom: 0'],
    'the inner picture keeps no surface, no inset edge and no focus padding',
  );
});

test('the suppression is scoped to strips — a screenshot directly in a body keeps its own treatment', () => {
  const rules = styleRules();
  // Every rule that takes a washed screenshot's paint names a strip ancestor, so
  // a screenshot that is a body's own child (the legacy flat layout) is never
  // reached by it.
  for (const r of rules) {
    for (const sel of r.selectors.filter((s) => s.includes('.ev-screenshot:focus-within'))) {
      if (sel === '.ev-screenshot:focus-within') continue; // the wash itself
      assert.match(
        sel,
        /^\.ev-shot-row:focus-within\s*>\s*\.ev-screenshot:focus-within$/,
        'only a picture inside a strip loses its own wash, got ' + sel,
      );
    }
  }
  // And the shared wash still covers a bare screenshot, flat layout and all.
  assert.ok(washRules(rules)[0].selectors.includes('.ev-screenshot:focus-within'),
    'a screenshot directly in a body still washes itself');
});

test('the strip keeps its own authored padding under the wash — it grows, it does not jump', () => {
  const rules = styleRules();
  const restatements = washPaddingRestatements(rules);
  assert.equal(restatements.length, 1, 'one rule restates padding for a washed row');
  const [rule] = restatements;
  assert.deepEqual(rule.selectors, ['.ev-shot-row:focus-within'], 'and it belongs to the row strip alone');
  assert.deepEqual(
    rule.declarations,
    ['padding-top: calc(0.5em + 2px)'],
    `the wash's 2px sits on top of the strip's own top padding, got ` + rule.declarations.join('; '),
  );

  // The 0.5em is not a second magic number: it is the strip's own at-rest value.
  const atRest = rules.find((r) => r.selectors.includes('.ev-shot-row'));
  assert.ok(atRest, 'the row strip has its own base rule');
  assert.ok(atRest.declarations.includes('padding-top: 0.5em'),
    'and that base rule is what the washed value adds to');
});

test('the strip wash reuses the focus treatment colours — no new colour token', () => {
  const source = appSource();
  const style = /<style>([\s\S]*?)<\/style>/.exec(source)[1];
  const defined = new Set(
    [...style.matchAll(/(--ev-[a-z-]+)\s*:/g)].map((m) => m[1]).filter((name) => /focus/.test(name)),
  );
  assert.deepEqual(
    [...defined].sort(),
    ['--ev-focus-edge', '--ev-focus-surface'],
    'the focus treatment still owns exactly its two tokens: the strip borrows them',
  );

  // The strip takes the wash from the shared rule, so it paints the same two
  // values every other row paints — and the suppression names no colour at all.
  const rules = styleRules();
  const wash = washRules(rules)[0];
  assert.ok(wash.selectors.includes('.ev-shot-row:focus-within'), 'the strip is in the shared wash rule');
  assert.deepEqual(
    wash.declarations,
    ['background: var(--ev-focus-surface)', 'box-shadow: inset 2px 0 0 var(--ev-focus-edge)', 'padding-top: 2px', 'padding-bottom: 2px'],
    'the shared wash rule still paints only the two focus tokens',
  );
});

// ---------------------------------------------------------------------
// The saved file text: nothing focus-related is persisted
// ---------------------------------------------------------------------

test('a save after focusing/editing is byte-identical to a save without — no focus state is persisted', async () => {
  const touched = loadApp();
  // 0040: both documents build the same content (section, property, comment)
  const tSection = addFirstSection(touched.document);
  sectionAction(tSection, 'add-property').click();
  const d = touched.document;
  d.querySelector('.ev-prop-value').focus();
  d.querySelector('.ev-title-text').focus();
  sectionAction(tSection, 'add-comment').click();
  d.querySelector('.ev-comment-text').focus(); // focus held on a row at save time
  d.getElementById('save-btn').click();
  const s1 = await downloadText(touched.downloads.find((x) => x.name));

  const pristine = loadApp();
  const pSection = addFirstSection(pristine.document);
  sectionAction(pSection, 'add-property').click();
  sectionAction(pSection, 'add-comment').click(); // same content, never focused
  pristine.document.getElementById('save-btn').click();
  const s2 = await downloadText(pristine.downloads.find((x) => x.name));

  assert.equal(s1, s2, 'focus leaves no trace in the saved file');
  const saved = new JSDOM(s1).window.document;
  assert.equal(saved.querySelectorAll('[contenteditable]').length, 0, 'no contenteditable attributes survive the save');
});
