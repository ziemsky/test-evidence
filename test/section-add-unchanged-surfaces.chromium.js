import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluate, evaluateExpression, openPage, wait } from './browser.js';

// .scratch/section-add-family/09: the two screenshot toolboxes as they are DRAWN, under a real
// pointer.
//
// The portable guard (test/section-add-unchanged-surfaces.test.js) locks both lists, and it does so
// by summoning each toolbox with a contextmenu event — so the list it asserts is the list the app
// builds for that owner. What jsdom has no answer for is whether that list is what gets painted and
// pressed: a hidden, disabled or off-panel section tool would pass a DOM read. This check closes
// that gap for the two surfaces this feature deliberately left alone:
//
//   1. a real right-button gesture at a point that belongs to a screenshot ROW and to no picture in
//      it opens the strip's toolbox — the panel names the strip, and every row drawn in it is one of
//      the strip's own tools: the six content adds, a rule, six alignment tools. Nothing else is
//      drawn there, and nothing else carries an action, so no section tool hides in a state jsdom
//      did not look at;
//   2. the legacy chrome mounted on each screenshot surface is taken out of layout and hit-testing
//      with `display: none` — so there is no second toolbox on a strip or a picture for a section tool
//      to have hidden in, and what is mounted there (for delegated actions and for serialization
//      stripping) is the owner's own tools, with no add among them;
//   3. a real right-button gesture on a picture's own part opens the picture's toolbox: it names the
//      picture, and its drawn rows are exactly its content adds, its sizes, its standalone, open-image,
//      rename, paste-after and delete tools, each a box on screen inside the panel;
//   4. a real press at the point the drawn `+ screenshot` of that picture toolbox occupies puts a
//      pending screenshot into the strip that picture lives in, immediately after that picture — an
//      ordered read of the strip's pictures, one a plain body end could not satisfy; and a real press
//      at the point the strip toolbox's own `+ screenshot` occupies puts another at the end of that same
//      strip. Neither press grows a section, a body child or a row anywhere else, and the app keeps one
//      placeholder at a time, so the second read is the first placeholder moved: the placement rules this
//      feature left alone, answered by a pointer on a painted button.
//
// Run with `npm run test:chromium:unchanged-surfaces`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtureAssets = join(projectRoot, 'test', 'fixtures', 'default-content', 'assets');

// The locked lists, written out in full: the claim is exactly these tools, in exactly this order.
const STRIP_TOOLBOX = [
  'add-comment', 'add-code', 'add-property', 'add-screenshot', 'add-file', 'add-url',
  '-',
  'row-valign-top', 'row-valign-middle', 'row-valign-bottom', '-',
  'row-halign-left', 'row-halign-center', 'row-halign-right',
];
const PICTURE_TOOLBOX = [
  // .scratch/image-add-tools/05 and 06 put the whole content-add list at the head of a picture's list;
  // the rule behind it is the one this check owns — the section add family draws nowhere on this surface.
  ...STRIP_TOOLBOX.slice(0, 6), '-',
  'size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
  'size-original', 'standalone', '-', 'open-image', '-', 'rename-file', '-', 'paste-after', '-', 'delete',
];
const SECTION_TOOLS = ['add-section-top', 'add-section-sub', 'add-section-sib'];

// An authored document, content markup only, the way the portable suites author it: one section
// whose body opens with a three-picture strip and then holds a comment, and one section holding a
// single picture beside a comment. Three pictures is deliberate: the strip's own screenshot answer and
// a picture's screenshot answer land in different slots only when the pressed picture is not the last
// one, so where the pending placeholder comes to rest is a slot a reader — and an assertion — can tell
// apart.
const AUTHORED_MAIN = '<main id="evidence">'
  + '<h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text">'
  + 'The toolboxes left alone, with a pointer</span></h1>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Screens</span></h2><div class="ev-body">'
  + '<div class="ev-shot-row"><div class="ev-screenshot" data-size="small">'
  + '<img class="ev-img" alt="First" src="assets/example-shop-order-204-before.png">'
  + '<span class="ev-text ev-caption">first</span></div>'
  + '<div class="ev-screenshot" data-size="small">'
  + '<img class="ev-img" alt="Second" src="assets/example-shop-order-204-after.png">'
  + '<span class="ev-text ev-caption">second</span></div>'
  + '<div class="ev-screenshot" data-size="small">'
  + '<img class="ev-img" alt="Third" src="assets/example-shop-order-204-before.png">'
  + '<span class="ev-text ev-caption">third</span></div></div>'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">below the strip</span></div>'
  + '</div></section>'
  + '<section class="ev-section"><h2 class="ev-title"><span class="ev-text ev-title-text">'
  + 'Alone</span></h2><div class="ev-body">'
  + '<div class="ev-comment"><span class="ev-text ev-comment-text">beside the picture</span></div>'
  + '<div class="ev-screenshot" data-size="small">'
  + '<img class="ev-img" alt="Solo" src="assets/example-shop-order-204-before.png">'
  + '<span class="ev-text ev-caption">solo</span></div>'
  + '</div></section>'
  + '</main>';

const fixtureDir = mkdtempSync(join(tmpdir(), 'test-evidence-unchanged-'));
mkdirSync(join(fixtureDir, 'assets'), { recursive: true });
for (const name of readdirSync(fixtureAssets)) {
  copyFileSync(join(fixtureAssets, name), join(fixtureDir, 'assets', name));
}
const appSource = readFileSync(join(projectRoot, 'test-evidence.html'), 'utf8');
const mainStart = appSource.indexOf('<main id="evidence">');
const mainEnd = appSource.indexOf('</main>', mainStart);
if (mainStart === -1 || mainEnd === -1) throw new Error('no evidence document in test-evidence.html');
const docPath = join(fixtureDir, DOCUMENT_FILE);
writeFileSync(docPath, appSource.slice(0, mainStart) + AUTHORED_MAIN
  + appSource.slice(mainEnd + '</main>'.length));

const page = await openPage({ width: 1280, height: 700 });
const client = page.client;

// Page-side readers. Each runs as its own expression (browser.js serialises the function text), so it
// closes over nothing from this module.
function installReadersInPage() {
  const captionOf = (shot) => (shot.querySelector(':scope > .ev-caption') || {}).textContent || '';

  const pictureByCaption = (caption) => {
    const found = [...document.querySelectorAll('#evidence .ev-screenshot')]
      .find((shot) => captionOf(shot) === caption);
    if (!found) throw new Error(`no picture captioned ${caption}`);
    return found;
  };

  window.__h = {
    /** The toolbox as the app holds it: phase, whose toolbox it says it is, and its tools in order. */
    palette() {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      if (!palette) return { present: false };
      const header = palette.querySelector(':scope > .ev-section-palette-header');
      return {
        present: true,
        phase: palette.getAttribute('data-palette-phase'),
        header: header ? header.textContent : '',
        actions: [...palette.querySelectorAll('[data-action]')].map((button) => button.dataset.action),
        disabled: [...palette.querySelectorAll('[data-action]')]
          .filter((button) => button.disabled).map((button) => button.dataset.action),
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

    /**
     * The settled toolbox as painted, top to bottom: every tool by its action, every rule as '-',
     * each with the box it occupies. A section tool that existed only as a hidden or off-panel row
     * would still show up here, and a row that is not drawn has no box.
     */
    toolboxRows() {
      const panel = document.querySelector('#evidence > .ev-section-palette');
      const panelBox = panel.getBoundingClientRect();
      return {
        panel: {
          top: panelBox.top, bottom: panelBox.bottom, left: panelBox.left, right: panelBox.right,
        },
        rows: [...panel.children]
          .filter((slot) => slot.matches('hr, button[data-action]'))
          .map((slot) => {
            const box = slot.getBoundingClientRect();
            return {
              slot: slot.matches('hr') ? '-' : slot.dataset.action,
              label: slot.matches('hr') ? '' : (slot.textContent || '').replace(/\s+/g, ' ').trim(),
              title: slot.matches('hr') ? '' : slot.title || '',
              top: Math.round(box.top * 10) / 10,
              bottom: Math.round(box.bottom * 10) / 10,
              height: Math.round(box.height * 10) / 10,
            };
          }),
      };
    },

    /** The viewport point at the centre of one toolbox tool, and whether the tool is what is under it. */
    toolPoint(action) {
      const palette = document.querySelector('#evidence > .ev-section-palette');
      const button = palette && palette.querySelector(`[data-action="${action}"]`);
      if (!button) throw new Error(`no toolbox tool for ${action}`);
      const box = button.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        x, y,
        top: box.top, bottom: box.bottom,
        disabled: button.disabled,
        onScreen: box.top >= 0 && box.bottom <= window.innerHeight,
        hitIsTheTool: !!(hit && button.contains(hit)),
        viewport: window.innerHeight,
      };
    },

    /**
     * A viewport point that lies on a screenshot row and on no picture inside it — the only way a
     * pointer can address the strip rather than one of its images. Points are probed with
     * elementFromPoint, so the check knows which element the gesture addressed instead of assuming
     * the strip's bounding box is free of children.
     */
    stripPoint() {
      const row = document.querySelector('#evidence .ev-shot-row');
      row.scrollIntoView({ block: 'center' });
      const box = row.getBoundingClientRect();
      const y = Math.round(box.top + box.height / 2);
      for (let x = Math.round(box.right - 4); x > box.left; x -= 2) {
        const hit = document.elementFromPoint(x, y);
        if (hit === row) {
          return { x, y, found: true, rowBox: { left: box.left, right: box.right } };
        }
      }
      return { found: false, rowBox: { left: box.left, right: box.right, top: box.top } };
    },

    /**
     * The point at the centre of one picture's box, and the picture part sitting there.
     *
     * .scratch/image-add-tools/02 (spec D7): the box's own area belongs to the row, so a
     * centre point only reaches the picture when it lands on one of the picture's parts.
     * The check reads which element is under it and says so, rather than accepting a hit
     * anywhere inside the box.
     */
    picturePoint(caption) {
      const shot = pictureByCaption(caption);
      shot.scrollIntoView({ block: 'center' });
      const box = shot.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        x, y,
        hitPart: hit && hit !== shot && shot.contains(hit) ? hit.className : null,
        box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      };
    },

    /** The pictures of the strip that holds a captioned picture, in order, caption-named. */
    stripPictures(caption) {
      const row = pictureByCaption(caption).closest('.ev-shot-row');
      return [...row.children]
        .filter((child) => child.matches('.ev-screenshot, .ev-screenshot-pending'))
        .map((child) => ({
          cls: child.className.split(' ')[0],
          caption: (child.querySelector(':scope > .ev-caption') || { textContent: '' }).textContent,
        }));
    },

    /**
     * The legacy chrome mounted on the strip and on a picture, with how CSS paints it. Since 0095 both
     * are mounted but taken out of layout and hit-testing with `display: none !important`, whatever the
     * hover state: the actions they hold are reachable by no pointer, and the only tools a pointer can
     * press on these two surfaces are the ones of the summoned toolbox read above. That is what makes
     * those lists the whole story for a strip and a picture.
     */
    mountedControls() {
      const row = document.querySelector('#evidence .ev-shot-row');
      const shot = row.querySelector(':scope > .ev-screenshot');
      const read = (host, selector) => {
        const chrome = host.querySelector(`:scope > ${selector}`);
        if (!chrome) return null;
        const buttons = [...chrome.querySelectorAll('[data-action]')];
        return {
          actions: buttons.map((b) => b.dataset.action),
          display: window.getComputedStyle(chrome).display,
          painted: buttons.filter((b) => b.getBoundingClientRect().height > 0).length,
        };
      };
      return {
        strip: read(row, '.ev-row-controls'),
        picture: read(shot, '.ev-controls'),
      };
    },

    /** Every body in the document as class-name lists, keyed by section title. */
    snapshot() {
      const out = {};
      const titleOf = (section) =>
        section.querySelector(':scope > .ev-title > .ev-title-text').textContent;
      const walk = (section, path) => {
        const body = section.querySelector(':scope > .ev-body');
        out[path] = [...body.children].map((child) => child.className.split(' ')[0]);
        [...body.querySelectorAll(':scope > .ev-section')]
          .forEach((nested) => walk(nested, `${path} / ${titleOf(nested)}`));
      };
      [...document.querySelectorAll('#evidence > .ev-section')]
        .forEach((section) => walk(section, titleOf(section)));
      return out;
    },

    /** Every section in the document, and every section-tool button living on a screenshot surface. */
    sectionCount() {
      return {
        sections: document.querySelectorAll('#evidence .ev-section').length,
        onScreenshots: [...document.querySelectorAll('#evidence .ev-shot-row [data-action], '
          + '#evidence .ev-screenshot [data-action], #evidence .ev-screenshot-pending [data-action]')]
          .filter((button) => button.dataset.action.startsWith('add-section'))
          .map((button) => button.dataset.action),
      };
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

/** Press and release at a viewport point, reading what is under the point between the halves. */
async function pressAt(point) {
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  const during = await evaluate(client, () => {
    const el = document.activeElement;
    return { tag: el.tagName, action: el.dataset ? el.dataset.action || '' : '' };
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await wait(180);
  return during;
}

const settle = () => evaluate(client, () => window.__h.settle());
const toolboxRows = () => evaluate(client, () => window.__h.toolboxRows());
const snapshot = () => evaluate(client, () => window.__h.snapshot());
const sectionCount = () => evaluate(client, () => window.__h.sectionCount());
const mountedControls = () => evaluate(client, () => window.__h.mountedControls());
const stripPoint = () => evaluate(client, () => window.__h.stripPoint());
const stripPictures = (caption) =>
  evaluateExpression(client, `window.__h.stripPictures(${JSON.stringify(caption)})`);
const picturePoint = (caption) =>
  evaluateExpression(client, `window.__h.picturePoint(${JSON.stringify(caption)})`);
const toolPoint = (action) =>
  evaluateExpression(client, `window.__h.toolPoint(${JSON.stringify(action)})`);

try {
  await client.send('Page.navigate', { url: `file://${docPath}` });
  await wait(400);
  await page.evaluate(installReadersInPage);

  // 2, read first because any pointer event would park the hover state somewhere: neither screenshot
  // surface shows a toolbox of its own — the legacy chrome mounted on each is taken out of layout and
  // hit-testing, so the toolbox read below is the only one a pointer reaches.
  const legacy = await mountedControls();
  assert.ok(legacy.strip && legacy.picture,
    'the strip and the picture each still carry their legacy mounted chrome — kept mounted for '
    + 'delegated actions and for serialization stripping');
  assert.equal(legacy.strip.display, 'none',
    'the strip\'s is taken out of layout, so it paints nothing at any hover state');
  assert.equal(legacy.picture.display, 'none',
    'and so is the picture\'s');

  const start = await snapshot();
  assert.deepEqual(start['Screens'], ['ev-shot-row', 'ev-comment'],
    'the strip this check presses opens the body of its section, and one comment follows it');
  assert.deepEqual(start['Alone'], ['ev-comment', 'ev-screenshot'],
    'the other section holds a comment and a picture of its own');

  // 1 — a real right-button gesture at a point that is the strip's own, and no picture's.
  const strip = await stripPoint();
  assert.ok(strip.found,
    'a point on the strip and on none of its pictures exists to be pressed — the strip is a strip '
    + 'of its own, not only its images');
  await rightClickAt(strip);
  const stripPanel = await settle();
  assert.ok(stripPanel.present, 'a real right-button gesture on a screenshot row opens a toolbox');
  assert.equal(stripPanel.phase, 'settled',
    '…and it is read only once its radiate-open animation settles');
  assert.equal(stripPanel.header, 'Screenshot row',
    `the toolbox names the strip the pointer was on, not one of its pictures (header "${stripPanel.header}")`);

  const stripRows = await toolboxRows();
  assert.deepEqual(stripRows.rows.map((row) => row.slot), STRIP_TOOLBOX,
    'the strip\'s toolbox is drawn as it was drawn before this feature landed: six content adds, a '
    + 'rule, then the strip\'s six alignment tools');
  assert.ok(stripRows.rows.every((row) => row.slot === '-' || row.height > 12),
    'every tool drawn in it is a row tall enough to be pressed — nothing is drawn as a sliver or a '
    + `stub: ${stripRows.rows.map((row) => `${row.slot} ${row.height}`).join(', ')}`);
  assert.deepEqual(
    stripRows.rows.filter((row) => SECTION_TOOLS.includes(row.slot)), [],
    'no tool of the section add family is drawn on a strip\'s toolbox at all');
  assert.deepEqual(stripPanel.actions.filter((action) => action.startsWith('add-section')), [],
    'and none is present in the panel under any state — enabled, disabled or hidden');
  assert.equal(stripPanel.actions.length, STRIP_TOOLBOX.filter((slot) => slot !== '-').length,
    'and the panel holds no action beyond that list, so nothing hides there under another name');

  // 2 — and that legacy chrome holds no add of any kind, painted or not: there is no second toolbox on
  // these two surfaces for a section tool to have hidden in.
  assert.deepEqual(legacy.strip.actions,
    ['row-valign-top', 'row-valign-middle', 'row-valign-bottom',
      'row-halign-left', 'row-halign-center', 'row-halign-right'],
    'the strip\'s legacy chrome holds only alignment tools: no add of any kind sits on the strip, so no '
    + 'section add could have crept onto it either');
  assert.equal(legacy.strip.painted, 0,
    'and none of it is painted, so none of it can be pressed by mistake');
  assert.deepEqual(legacy.picture.actions,
    ['size-smaller', 'size-small', 'size-medium', 'size-large', 'size-larger', 'size-page-width',
      'size-original', 'standalone', 'open-image', 'rename-file', 'paste-after', 'delete'],
    'the picture\'s legacy chrome holds its sizes, its standalone, open-image, rename, paste-after and '
    + 'delete tools — and its adds live only in the summoned toolbox, which claim 3 reads there');
  assert.equal(legacy.picture.painted, 0, 'and none of that is painted either');

  // 3 — a real right-button gesture on a picture's own part opens that picture's toolbox.
  const pictureHover = await picturePoint('second');
  assert.ok(pictureHover.hitPart,
    `the point pressed next is one of the picture's own parts, not its box (hit: ${pictureHover.hitPart})`);
  await rightClickAt(pictureHover);
  const picturePanel = await settle();
  assert.equal(picturePanel.header, 'Screenshot',
    `the toolbox now names the picture the pointer moved to (header "${picturePanel.header}")`);
  const pictureRows = await toolboxRows();
  assert.deepEqual(pictureRows.rows.map((row) => row.slot), PICTURE_TOOLBOX,
    'the picture\'s toolbox is drawn as this feature leaves it: its content adds — the whole list, filled '
    + 'out across .scratch/image-add-tools/05 and 06 — then its sizes, its standalone, open-image, '
    + 'rename, paste-after and delete tools, each where it has always been drawn');
  assert.deepEqual(
    pictureRows.rows.filter((row) => SECTION_TOOLS.includes(row.slot)), [],
    'no tool of the section add family is drawn on a picture\'s toolbox at all');
  assert.deepEqual(picturePanel.actions.filter((action) => action.startsWith('add-section')), [],
    'and none is present in that panel under any state');
  assert.ok(pictureRows.rows.every((row) => row.slot === '-'
      || (row.top >= pictureRows.panel.top - 1 && row.bottom <= pictureRows.panel.bottom + 1)),
    'every one of those rows is drawn inside the panel, so none is a row parked outside the view');
  assert.deepEqual(
    pictureRows.rows.filter((row) => row.slot.startsWith('add-')).map((row) => row.label),
    ['+ comment', '+ code', '+ property', '+ screenshot', '+ file', '+ url'],
    'every add of the list is drawn under the label every toolbox gives it, and no section tool wears '
    + 'one of them');

  // 4 — a real press on that drawn add. The point is read off the tool's own box, and the element
  // under it is the tool, so the press is known to have landed on it.
  const add = await toolPoint('add-screenshot');
  assert.ok(!add.disabled, 'the pending-screenshot add is offered on a picture in real Chromium');
  assert.ok(add.onScreen && add.hitIsTheTool,
    `the add sits where a pointer can reach it, unobstructed `
    + `(${Math.round(add.top)}–${Math.round(add.bottom)} of ${add.viewport})`);
  const during = await pressAt(add);
  assert.equal(during.action, 'add-screenshot',
    'the press lands on the tool it is pointing at — focus moves onto the button between press and release');

  assert.deepEqual(await stripPictures('second'), [
    { cls: 'ev-screenshot', caption: 'first' },
    { cls: 'ev-screenshot', caption: 'second' },
    { cls: 'ev-screenshot-pending', caption: '' },
    { cls: 'ev-screenshot', caption: 'third' },
  ], 'the pending screenshot joined the strip that holds the pressed picture, immediately after that '
    + 'picture and ahead of the picture after it — not at the strip end, which is what the strip\'s own '
    + 'toolbox answers below, and not in the body beside it. The answer this feature left alone, read by '
    + 'a pointer on a painted button');
  const after = await snapshot();
  assert.deepEqual(after['Screens'], start['Screens'],
    'the strip is still the body\'s first child and the comment kept its place: no row was split, '
    + 'added or moved, and no section appeared in that body');
  assert.deepEqual(after['Alone'], start['Alone'],
    'the other section gained nothing at all');
  const counted = await sectionCount();
  assert.equal(counted.sections, 2, 'the document still holds exactly the two sections it started with');
  assert.deepEqual(counted.onScreenshots, [],
    'and no section-tool button lives on the strip, on either picture, or on the pending screenshot the '
    + 'press just made — the surfaces that never offered one still do not');

  // 5 — the same verb on the strip's own toolbox, back at the strip point the check opened on. The strip
  // answer puts the placeholder at the end of the strip rather than after a picture it was not aimed at.
  await rightClickAt(strip);
  const again = await settle();
  assert.equal(again.header, 'Screenshot row',
    'the pointer goes back to the strip and the toolbox names the strip again');
  assert.deepEqual((await toolboxRows()).rows.map((row) => row.slot), STRIP_TOOLBOX,
    'and the strip toolbox draws the same locked list a second time — nothing about the press above '
    + 'changed what a strip is offered');
  const stripAdd = await toolPoint('add-screenshot');
  assert.ok(stripAdd.onScreen && stripAdd.hitIsTheTool,
    'its add is drawn where a pointer can reach it');
  await pressAt(stripAdd);
  assert.deepEqual(await stripPictures('second'), [
    { cls: 'ev-screenshot', caption: 'first' },
    { cls: 'ev-screenshot', caption: 'second' },
    { cls: 'ev-screenshot', caption: 'third' },
    { cls: 'ev-screenshot-pending', caption: '' },
  ], 'the strip\'s own answer carries the placeholder past every picture the strip holds — the slot the '
    + 'picture answer above deliberately did not take. The app keeps one placeholder at a time, so this '
    + 'is that same placeholder moved, not a second one added');
  const settled = await snapshot();
  assert.deepEqual(settled['Screens'], ['ev-shot-row', 'ev-comment'],
    'the strip is still the body\'s first child with the same one row after it, however many pictures '
    + 'the two answers put inside it');
  assert.deepEqual(settled['Alone'], start['Alone'],
    'and the section with a picture of its own gained nothing from either press');
  const recount = await sectionCount();
  assert.equal(recount.sections, 2, 'two presses added no section anywhere');
  assert.deepEqual(recount.onScreenshots, [],
    'and the two pending screenshots they made carry no section tool either');

  console.log('ok — a real pointer opens the toolbox of a screenshot row and of one picture inside it; '
    + 'both are drawn exactly as they were before the section add family existed, with no section tool '
    + 'drawn, disabled or hidden in either; and real presses on their + screenshot tools put pending '
    + 'screenshots inside that strip — after the pressed picture for the picture toolbox, at the strip '
    + 'end for the strip toolbox — with no section anywhere');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
