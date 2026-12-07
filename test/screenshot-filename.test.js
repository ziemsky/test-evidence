import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { sectionAction, appSource, loadApp, addFirstSection, screenStyles, stylesheetRule } from './helpers.js';

/** Build a saved-file document with one screenshot referencing the given src. */
function withScreenshotSrc(src) {
  return appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    `<main id="evidence">
      <h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>
      <section class="ev-section">
        <h2 class="ev-title"><span class="ev-text ev-title-text">Shots</span></h2>
        <div class="ev-body">
          <div class="ev-screenshot">
            <img class="ev-img" src="${src}" alt="">
            <span class="ev-text ev-caption">A caption</span>
          </div>
        </div>
      </section>
    </main>`,
  );
}

/** Parse the embedded <style> block into rules (same helper as hover-reveal). */
function styleRules() {
  const source = appSource();
  const match = /<style>([\s\S]*?)<\/style>/.exec(source);
  assert.ok(match, 'an embedded <style> block exists');
  const css = match[1].replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const declarations = m[2].split(';').map((d) => d.trim()).filter(Boolean);
    rules.push({ selectors, declarations, body: m[2] });
  }
  return rules;
}

// ---------------------------------------------------------------------------
// DOM structure: label present, correct text, correct position
// ---------------------------------------------------------------------------

test('screenshot with assets/ src gets a filename label with decoded basename (0063/§26)', () => {
  const { document } = loadApp(withScreenshotSrc('assets/shot-20260909-143022.png'));
  const screenshot = document.querySelector('.ev-screenshot');
  const label = screenshot.querySelector(':scope > .ev-filename');
  assert.ok(label, 'label element exists');
  assert.equal(label.tagName, 'SPAN', 'label is a span');
  assert.ok(label.hasAttribute('data-chrome'), 'label is chrome');
  assert.equal(label.textContent, 'shot-20260909-143022.png', 'text is the decoded basename with extension');
});

test('label is between img and caption in DOM order (0063/§26)', () => {
  const { document } = loadApp(withScreenshotSrc('assets/shot-20260909-143022.png'));
  const screenshot = document.querySelector('.ev-screenshot');
  const children = [...screenshot.children].map((el) => el.className || el.tagName.toLowerCase());
  const imgIdx = children.indexOf('ev-img');
  const labelIdx = children.indexOf('ev-filename');
  const captionIdx = children.findIndex((c) => c.includes('ev-caption'));
  assert.ok(imgIdx < labelIdx, 'label after img');
  assert.ok(labelIdx < captionIdx, 'label before caption');
});

test('URL-encoded asset name is decoded in the label (0063/§26)', () => {
  const { document } = loadApp(withScreenshotSrc('assets/my%20screenshot.png'));
  const label = document.querySelector('.ev-screenshot > .ev-filename');
  assert.equal(label.textContent, 'my screenshot.png', 'decoded basename shown');
});

test('example screenshot filename labels correctly (0063/§26)', () => {
  const { document } = loadApp(withScreenshotSrc('assets/example-shop-order-204-before.png'));
  const label = document.querySelector('.ev-screenshot > .ev-filename');
  assert.equal(label.textContent, 'example-shop-order-204-before.png', 'extension preserved');
});

test('screenshot with data-URL src gets no filename label (0063/§26)', () => {
  const { document } = loadApp(withScreenshotSrc('data:image/png;base64,iVBORw0KGgo='));
  const screenshot = document.querySelector('.ev-screenshot');
  assert.equal(screenshot.querySelector(':scope > .ev-filename'), null, 'no label for data-URL');
});

test('pending placeholder has no filename label (0063/§26)', () => {
  const { document } = loadApp();
  const section = addFirstSection(document);
  sectionAction(section, 'add-screenshot').click();
  const pending = document.querySelector('.ev-screenshot-pending');
  assert.ok(pending, 'placeholder exists');
  assert.equal(pending.querySelector('.ev-filename'), null, 'no label in placeholder');
});

test('screenshot inside a shot-row also gets a filename label (0063/§26)', () => {
  const html = appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>',
    `<main id="evidence">
      <h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1>
      <section class="ev-section">
        <h2 class="ev-title"><span class="ev-text ev-title-text">Shots</span></h2>
        <div class="ev-body">
          <div class="ev-shot-row">
            <div class="ev-screenshot">
              <img class="ev-img" src="assets/shot-a.png" alt="">
              <span class="ev-text ev-caption">A</span>
            </div>
            <div class="ev-screenshot">
              <img class="ev-img" src="data:image/png;base64,x" alt="">
              <span class="ev-text ev-caption">B</span>
            </div>
          </div>
        </div>
      </section>
    </main>`,
  );
  const { document } = loadApp(html);
  const shots = document.querySelectorAll('.ev-shot-row > .ev-screenshot');
  assert.equal(shots[0].querySelector(':scope > .ev-filename')?.textContent, 'shot-a.png', 'asset shot has label');
  assert.equal(shots[1].querySelector(':scope > .ev-filename'), null, 'data-URL shot has no label');
});

// ---------------------------------------------------------------------------
// Overlay geometry: pinned to the rendered image's bottom-right corner (0120)
// ---------------------------------------------------------------------------

/** Stub the two rects the overlay geometry is derived from (jsdom has no layout). */
function stubShotGeometry(image, screenshot) {
  // The item is 500x300 at (100,200); the image is 420x260 centered inside it,
  // so the image edges are well away from the item edges.
  screenshot.getBoundingClientRect = () => ({ left: 100, top: 200, right: 600, bottom: 500, width: 500, height: 300 });
  image.getBoundingClientRect = () => ({ left: 140, top: 212, right: 560, bottom: 472, width: 420, height: 260 });
}

test('label is pinned to the image bottom-right corner, not the row box (0120/§26)', () => {
  const { document, window } = loadApp(withScreenshotSrc('assets/shot-20260909-143022.png'));
  const screenshot = document.querySelector('.ev-screenshot');
  const image = screenshot.querySelector(':scope > .ev-img');
  const label = screenshot.querySelector(':scope > .ev-filename');
  stubShotGeometry(image, screenshot);

  image.dispatchEvent(new window.Event('load'));

  // 40px of centered gutter right of the image, plus the 2px overlay inset.
  assert.equal(label.style.right, '42px', 'plate right edge sits 2px inside the image edge');
  // 28px of caption below the image, plus the same 2px inset.
  assert.equal(label.style.bottom, '30px', 'plate bottom edge sits 2px inside the image edge');
});

test('label wraps inside the image width (0120/§26)', () => {
  const { document, window } = loadApp(withScreenshotSrc('assets/shot-20260909-143022.png'));
  const screenshot = document.querySelector('.ev-screenshot');
  const image = screenshot.querySelector(':scope > .ev-img');
  const label = screenshot.querySelector(':scope > .ev-filename');
  stubShotGeometry(image, screenshot);

  image.dispatchEvent(new window.Event('load'));

  assert.equal(label.style.maxWidth, '416px', 'plate never outgrows the rendered image');
});

test('the plate re-anchors when the screenshot unit itself changes size (0120/§26)', () => {
  // The plate is anchored to the picture, but it is the screenshot unit whose
  // box moves when an empty caption reveals its hover hint, a typed caption
  // gains a line, or the unit takes its focus padding. Watching only the
  // section body misses all three whenever a row's height comes from a taller
  // member, and the plate keeps an anchor from before the reflow.
  const prelude =
    '<script>window.__observed=[];window.ResizeObserver=class{constructor(){}observe(target){window.__observed.push(target)}};</script><script>';
  const source = appSource()
    .replace('\n<script>\n', `\n${prelude}\n`)
    .replace(
      '<main id="evidence">',
      '<main id="evidence"><section class="ev-section"><h2 class="ev-title"><span class="ev-title-text">Observed</span></h2><div class="ev-body"><div class="ev-screenshot"><img class="ev-img" src="assets/observed.png" alt=""><span class="ev-text ev-caption">A caption</span></div></div></section>',
    );
  const { document, window } = loadApp(source);
  const shot = document.querySelector('.ev-screenshot');
  const observed = window.__observed;
  assert.ok(observed.includes(shot), 'each screenshot unit is watched for reflow');
  assert.ok(
    observed.includes(shot.parentElement),
    'the section body stays watched, since its width sets the image column',
  );
});

// ---------------------------------------------------------------------------
// CSS: display none at rest, visible on hover
// ---------------------------------------------------------------------------

test('CSS: .ev-filename is display:none at rest (0063/§26)', () => {
  const rules = styleRules();
  const decls = rules.filter((r) => r.selectors.includes('.ev-screenshot > .ev-filename'))
    .flatMap((r) => r.declarations);
  assert.ok(decls.includes('display: none'), 'hidden at rest');
});

test('CSS: .ev-filename is visible on .ev-screenshot:hover (0063/§26)', () => {
  const rules = styleRules();
  const decls = rules.filter((r) => r.selectors.includes('.ev-screenshot:hover > .ev-filename'))
    .flatMap((r) => r.declarations);
  assert.ok(decls.includes('display: block'), 'shown on hover as a block over the image');
});

// The plate itself (0120): painted onto the image, anchored bottom-right,
// wrapping within the image's width, and inert to the pointer.
test('CSS: the label is an overlay anchored to the image bottom-right corner (0120/§26)', () => {
  const overlay = stylesheetRule(screenStyles(), '.ev-screenshot > .ev-filename');
  assert.match(overlay, /position:\s*absolute/, 'the plate is out of the image flow');
  assert.match(overlay, /right:/, 'a pre-load fallback anchors the plate right');
  assert.match(overlay, /bottom:/, 'a pre-load fallback anchors the plate bottom');
  assert.match(overlay, /max-width:/, 'the pre-load fallback caps the plate width');
  assert.doesNotMatch(overlay, /(^|;)\s*width:/, 'only the measured image width caps the plate');
});

test('CSS: the label plate is translucent and wraps inside its width (0120/§26)', () => {
  const overlay = stylesheetRule(screenStyles(), '.ev-screenshot > .ev-filename');
  const background = /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/.exec(overlay);
  assert.ok(background, 'the plate paints a translucent rgba surface');
  assert.ok(Number(background[4]) > 0 && Number(background[4]) < 1, 'the surface is see-through, not opaque');
  assert.match(overlay, /color:/, 'the plate sets its own text color to read over any image');
  assert.match(overlay, /overflow-wrap:\s*(anywhere|break-word)/, 'a long name breaks inside the plate');
  assert.doesNotMatch(overlay, /white-space:\s*nowrap/, 'the name is allowed to wrap');
  assert.match(overlay, /pointer-events:\s*none/, 'the plate never takes the pointer');
});

test('CSS: no transition on .ev-filename reveal (0063/§26)', () => {
  const rules = styleRules();
  for (const r of rules) {
    if (r.selectors.some((s) => s.includes('ev-filename'))) {
      assert.ok(
        !r.declarations.some((d) => d.startsWith('transition') || d.startsWith('animation')),
        'no transition or animation on the filename label',
      );
    }
  }
});

// ---------------------------------------------------------------------------
// Serialization: no .ev-filename in saved file
// ---------------------------------------------------------------------------

test('saved file contains no .ev-filename element (0063/§26, A4)', () => {
  const { document } = loadApp(withScreenshotSrc('assets/shot-20260909-143022.png'));
  const clone = document.documentElement.cloneNode(true);
  clone.querySelectorAll('[data-chrome]').forEach((el) => el.remove());
  clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
  const saved = new JSDOM(clone.outerHTML).window.document;
  assert.equal(saved.querySelectorAll('.ev-filename').length, 0, 'chrome label stripped from saved file');
});

// ---------------------------------------------------------------------------
// Idempotency: save → reload → save byte-identical
// ---------------------------------------------------------------------------

test('save → reload → save is byte-identical with filename labels present on screen (0063/§26, A4)', () => {
  const source = withScreenshotSrc('assets/shot-20260909-143022.png');
  // First boot + save
  const first = loadApp(source);
  const serialize = (doc) => {
    const clone = doc.documentElement.cloneNode(true);
    clone.querySelectorAll('[data-chrome]').forEach((el) => el.remove());
    clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
    clone.querySelectorAll('[data-depth]').forEach((el) => el.removeAttribute('data-depth'));
    clone.querySelectorAll('[data-rail]').forEach((el) => el.removeAttribute('data-rail'));
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  };
  const save1 = serialize(first.document);
  // Second boot from the saved file
  const second = loadApp(save1);
  const save2 = serialize(second.document);
  assert.equal(save1, save2, 'second save is byte-identical to first');
});
