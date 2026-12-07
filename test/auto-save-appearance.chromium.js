import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

// .scratch/auto-save/13 — the Auto-save control as toolbar furniture, in a real page (spec D13, D14).
//
// The portable suite (test/auto-save-appearance.test.js) pins every appearance claim that is rule
// text or an attribute: which rules exist and which do not, the muted tone each appearance names, the
// absence of the three spoken-for colours, the fade the unavailable state takes, the treatment the
// control never borrows from the Save button, and the fact that none of it reaches the saved bytes.
// What jsdom cannot show is the control as painted:
//
//   A whether this browser honours `accent-color` at all — without it the whole D13 colour promise is
//     void in a real page — and what the control is actually computed in, in each appearance, against
//     the Save button beside it. A browser's default checkbox is Chromium blue; that is exactly the
//     colour D13 forbids, and only a real page says the app's grey replaced it.
//   B the box at a real size: a square, one em of the toolbar's own type, no taller than the button
//     whose line it shares.
//   C the focus indication a real Tab press produces, next to the Save button's;
//   D the unavailable state as drawn, after the author refuses the folder dialog with a real click on
//     the control: faded, still in place, never ticked;
//   E the print rendering, with the page asked to lay itself out for paper.
//
// It takes no position on the questions the other auto-save browser checks own: the control's seating
// at a narrow width and the refusal sentence's effect on the toolbar's layout belong to ticket 15, and
// the control's survival of rebuilds, its keyboard path and its writes to test/auto-save-control
// .chromium.js.
//
// Run with `npm run test:chromium:auto-save-appearance`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// A sub-pixel tolerance for comparing measured boxes; every value it is compared against is a live box.
const PIXEL_TOLERANCE = 1;

// The colours D13 says this control must not wear, as a real page reports them: red for unsaved
// changes, amber for a refusal, the accent blue for keyboard focus and drag targeting. Chromium's own
// default checkbox is in the last family, which is why the control's grey has to be measured and not
// assumed.
const RESERVED = [
  [220, 40, 40], [190, 35, 35], // unsaved changes
  [255, 193, 7], [255, 176, 0], [150, 100, 0], [255, 196, 80], // a refusal
  [0, 120, 215], [18, 91, 142], // keyboard focus and drag targeting
];

// Installed before the app boots: a browser that has a folder dialog and refuses every ask, the way
// an author pressing Escape makes it refuse, and a handle store that cannot leak into the real one.
// This is what lets the check reach the unavailable state by the author's own road — a real click on
// the control — rather than by setting `disabled` by hand.
const REFUSING_FOLDER = `(() => {
  window.__folder = { asks: [] };
  window.showDirectoryPicker = () => {
    window.__folder.asks.push({
      fromAGesture: Boolean(navigator.userActivation && navigator.userActivation.isActive),
    });
    return Promise.reject(new DOMException('The author pressed Escape.', 'AbortError'));
  };
  const store = new Map();
  let created = false;
  // window.indexedDB is a getter on Window, so assigning to it does nothing: the app would quietly use
  // the browser's real store. Shadow it, so the boot mode is the same in every run.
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
})()`;

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

/**
 * A budget for whether to keep looking, not a pause the assertions rest on: each claim below reads
 * the page until it reaches the state the author’s action was meant to cause, and says which promise
 * went unkept if the budget runs out.
 */
async function until(what, read, tries = 120) {
  for (let i = 0; i < tries; i += 1) {
    if (await page.evaluate(read)) return true;
    await wait(50);
  }
  throw new Error(`the page never ${what} (after ${tries * 50}ms of looking)`);
}

/** A press, as the author presses it: real key events through CDP, never a synthetic event. */
async function pressKey({ key, code, keyCode, modifiers = 0 }) {
  const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'rawKeyDown' });
  await client.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

const pressTab = (extra = {}) => pressKey({ key: 'Tab', code: 'Tab', keyCode: 9, ...extra });

/** A real pointer click at a viewport point. */
async function clickAt(x, y) {
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 1,
  });
}

/** Page-side readers: each is serialised into the page on its own and closes over nothing here. */
async function installReaders() {
  await page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };

    // The control and the Save button beside it, as painted: the colours the page computes for each,
    // the boxes they measure, and the state each is in.
    window.__painted = () => {
      const control = document.getElementById('auto-save-toggle');
      const save = document.getElementById('save-btn');
      const style = getComputedStyle(control);
      const saveStyle = getComputedStyle(save);
      return {
        appearance: document.documentElement.dataset.theme,
        accentColorSupported: CSS.supports('accent-color', 'rgb(80, 86, 90)'),
        control: {
          colour: style.color,
          accent: style.accentColor,
          opacity: style.opacity,
          cursor: style.cursor,
          fontSize: style.fontSize,
          box: box(control),
          rects: control.getClientRects().length,
          display: style.display,
          checked: control.checked,
          disabled: control.disabled,
          title: control.title,
        },
        save: {
          colour: saveStyle.color,
          opacity: saveStyle.opacity,
          fontSize: saveStyle.fontSize,
          box: box(save),
          rects: save.getClientRects().length,
          text: save.textContent,
        },
        // The em the toolbar itself is drawn in — the em the control inherits, and the em its box is
        // sized in. Read from the toolbar rather than from one button, so a later ticket that restyles
        // the toolbar moves this claim along with it instead of breaking it.
        toolbarFont: getComputedStyle(document.getElementById('toolbar')).fontSize,
        // The authored content, which the print rendering must keep while it drops the toolbar.
        content: { rects: document.getElementById('evidence').getClientRects().length },
      };
    };

    // What a real Tab press leaves focused, and the focus indication the browser draws for it. The app
    // adds no ring of its own to any toolbar control, so what is measured here is the browser's.
    window.__focused = () => {
      const el = document.activeElement;
      const style = getComputedStyle(el);
      return {
        id: el && el.id ? el.id : null,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
      };
    };
    window.__startAppearance = document.documentElement.dataset.theme;
    window.__focusSave = () => { document.getElementById('save-btn').focus(); };
    window.__focusControl = () => { document.getElementById('auto-save-toggle').focus(); };
    window.__themeSwitch = () => document.getElementById('theme-toggle').click();
    window.__centre = () => {
      const r = document.getElementById('auto-save-toggle').getBoundingClientRect();
      return [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    };
  });
}

/** "Is this the grey the toolbar is drawn in?" — asked of a colour a live page reported. */
function channels(colour) {
  const match = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)/.exec(colour);
  if (!match) assert.fail(`a live page reported ${JSON.stringify(colour)}, which is not a colour`);
  return { rgb: [Number(match[1]), Number(match[2]), Number(match[3])], alpha: match[4] === undefined ? 1 : Number(match[4]) };
}

const isGrey = (rgb) => Math.max(...rgb) - Math.min(...rgb) <= 12;

/**
 * The control and the Save button read as one pair of toolbar controls: same grey, no hue, and none of
 * the three colours this palette has already spent.
 */
function assertMuted(painted, where) {
  const control = channels(painted.control.colour);
  const accent = channels(painted.control.accent);
  const save = channels(painted.save.colour);
  assert.deepEqual(control.rgb, save.rgb,
    `${where}: the control is drawn in the same grey as the Save button beside it `
    + `(${painted.control.colour} against ${painted.save.colour})`);
  for (const [name, colour] of [['edge', control], ['box, tick and focus ring', accent]]) {
    assert.ok(isGrey(colour.rgb), `${where}: its ${name} carries no hue (${JSON.stringify(colour.rgb)})`);
    for (const reserved of RESERVED) {
      const distance = Math.max(...reserved.map((channel, i) => Math.abs(channel - colour.rgb[i])));
      assert.ok(distance > 24,
        `${where}: its ${name} (${JSON.stringify(colour.rgb)}) is not the reserved colour `
        + JSON.stringify(reserved));
    }
  }
  return { control, accent };
}

async function main() {
  try {
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: REFUSING_FOLDER });
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await until('boot the app and seat its Auto-save control in the toolbar',
      () => !!document.getElementById('auto-save-toggle'));
    await installReaders();
    // Wiring has finished when the control names its rule: that tooltip is what the app writes once it
    // has decided whether this page can save into a folder at all.
    await until('finish deciding whether this page can save into a folder',
      () => window.__painted().control.title !== '');

    // ---- A: the colour promise, in a browser that has to keep it --------------------------------
    const light = await page.evaluate(() => window.__painted());
    assert.equal(light.accentColorSupported, true,
      'this browser honours accent-color, which is the only way the app can colour a native checkbox '
      + 'and its focus ring without replacing the checkbox');
    assert.equal(light.control.checked, false, 'the page starts with the control unticked');
    assert.equal(light.control.disabled, false, 'and available');
    const lightColours = assertMuted(light, `the ${light.appearance} appearance`);

    await page.evaluate(() => window.__themeSwitch());
    await until('take the switch to the other appearance',
      () => document.documentElement.dataset.theme !== window.__startAppearance);
    const dark = await page.evaluate(() => window.__painted());
    assert.notEqual(dark.appearance, light.appearance, 'the author switched appearance');
    const darkColours = assertMuted(dark, `the ${dark.appearance} appearance`);
    assert.notDeepEqual(darkColours.control.rgb, lightColours.control.rgb,
      'each appearance draws it in its own grey, on the toolbar’s muted tone, rather than one value '
      + 'left to survive into the other appearance');
    // The ticked box is the other way round from the edge in each appearance: dark enough for a light
    // tick in the light appearance, light enough for a dark tick in the dark one.
    assert.ok(darkColours.accent.rgb[0] > darkColours.control.rgb[0],
      `in the dark appearance the ticked box (${darkColours.accent.rgb}) sits lighter than its edge `
      + `(${darkColours.control.rgb}), so the tick reads dark inside it`);
    await page.evaluate(() => window.__themeSwitch());

    // ---- B: the box, measured ---------------------------------------------------------------------
    const square = await page.evaluate(() => window.__painted());
    const fontSize = Number.parseFloat(square.control.fontSize);
    assert.equal(square.control.fontSize, square.toolbarFont,
      'the control inherits the toolbar’s own type, so the em its box is sized in is the em the line '
      + 'it sits on is drawn in');
    assert.ok(Math.abs(square.control.box.width - fontSize) <= PIXEL_TOLERANCE
      && Math.abs(square.control.box.height - fontSize) <= PIXEL_TOLERANCE,
      `and its box measures one em of that type (${JSON.stringify(square.control.box)} at ${fontSize}px)`);
    assert.ok(Math.abs(square.control.box.width - square.control.box.height) <= PIXEL_TOLERANCE,
      'and it is a square, not a smudge stretched across the line');
    assert.ok(square.control.box.height <= square.save.box.height + PIXEL_TOLERANCE,
      `no taller than the Save button it shares the line with `
      + `(${square.control.box.height} against ${square.save.box.height})`);
    console.log(`measured control box: ${JSON.stringify(square.control.box)} at font ${fontSize}px`);

    // ---- C: the focus indication, from a real Tab press -------------------------------------------
    // Both controls are reached the same way an author reaches them — a Tab press from wherever the
    // focus already is — because a ring only appears for the keyboard, and the claim is that the
    // control is not singled out next to the app's oldest toolbar control.
    await page.evaluate(() => window.__focusSave());
    await pressTab();
    // Waiting on the press having moved the focus at all — where it lands is the claim, asserted below,
    // not something the wait is allowed to assume.
    await until('move the keyboard off the Save button after the Tab press',
      () => window.__focused().id !== 'save-btn');
    const controlRing = await page.evaluate(() => window.__focused());
    assert.equal(controlRing.id, 'auto-save-toggle', 'Tab from the Save button lands on the control');
    assert.notEqual(controlRing.outlineStyle, 'none',
      `and the keyboard-focused control shows a ring (${JSON.stringify(controlRing)})`);
    assert.notEqual(controlRing.outlineWidth, '0px', 'with a width of its own');
    const ringAccent = channels(controlRing.outlineColor);
    for (const reserved of RESERVED) {
      const distance = Math.max(...reserved.map((channel, i) => Math.abs(channel - ringAccent.rgb[i])));
      assert.ok(distance > 24,
        `the ring it shows (${controlRing.outlineColor}) is not drawn in the reserved colour `
        + JSON.stringify(reserved));
    }

    // The Save button, reached the same road in reverse. (CDP's modifier bits: Shift is 8.)
    await page.evaluate(() => window.__focusControl());
    await pressTab({ modifiers: 8 });
    await until('move the keyboard off the control after the Shift+Tab press',
      () => window.__focused().id !== 'auto-save-toggle');
    const saveRing = await page.evaluate(() => window.__focused());
    assert.equal(saveRing.id, 'save-btn', 'Shift+Tab from the control lands back on the Save button');
    assert.notEqual(saveRing.outlineStyle, 'none', 'which shows a ring of its own');
    assert.equal(controlRing.outlineStyle, saveRing.outlineStyle,
      'and the two are ringed the same way: the app suppresses neither ring, and draws no custom one '
      + 'for the control');
    assert.equal(controlRing.outlineWidth, saveRing.outlineWidth, 'at the same thickness');
    assert.equal(controlRing.outlineColor, saveRing.outlineColor,
      'and in the same colour — both rings follow the toolbar text, and neither control is given a ring of its own');
    console.log(`focus ring — control: ${JSON.stringify(controlRing)}; Save button: ${JSON.stringify(saveRing)}`);

    // ---- D: the unavailable state, reached by the author's own click ------------------------------
    const [cx, cy] = await page.evaluate(() => window.__centre());
    const beforeRefusal = await page.evaluate(() => window.__painted());
    await clickAt(cx, cy);
    await until('grey the control once the folder it was offered refused to be picked',
      () => window.__painted().control.disabled);
    const asked = await page.evaluate(() => window.__folder.asks);
    assert.equal(asked.length, 1, 'the click asked the browser for a folder');
    assert.equal(asked[0].fromAGesture, true, 'while the browser was holding the author’s click');
    const greyed = await page.evaluate(() => window.__painted());
    assert.equal(greyed.control.disabled, true, 'the refused folder leaves the control unavailable');
    assert.equal(greyed.control.checked, false, 'and unticked, so its box cannot read as on');
    // The reason the app gives here is the one for a folder it was refused, not the one for a browser
    // with no folder dialog at all: the check reached this state by the author's own road.
    assert.match(greyed.control.title, /Auto-save needs a folder/, 'and it says why in its tooltip');
    assert.match(greyed.control.title, /saving by download/, 'in the words D6 gives that reason');
    const faded = Number.parseFloat(greyed.control.opacity);
    assert.ok(faded < 1 && faded >= 0.25 && faded <= 0.7,
      `a greyed control is drawn faded (${greyed.control.opacity}), not hidden and not merely dimmed`);
    assert.notEqual(greyed.control.opacity, beforeRefusal.control.opacity,
      'and that is a visible step down from the same control a moment ago');
    assert.equal(greyed.control.cursor, 'not-allowed', 'with a cursor that says what the pointer finds');
    assert.ok(greyed.control.rects > 0, 'it is still laid out — greyed, not removed');
    assert.ok(Math.abs(greyed.control.box.width - beforeRefusal.control.box.width) <= PIXEL_TOLERANCE
      && Math.abs(greyed.control.box.height - beforeRefusal.control.box.height) <= PIXEL_TOLERANCE,
      'greyed in the same box it had while it was available');

    // ---- E: paper ---------------------------------------------------------------------------------
    await client.send('Emulation.setEmulatedMedia', { media: 'print' });
    await until('apply the print media, as shown by the toolbar it hides with leaving the page',
      () => document.getElementById('toolbar').getClientRects().length === 0);
    const printed = await page.evaluate(() => window.__painted());
    assert.equal(printed.control.display, 'none', 'the print rendering draws no Auto-save checkbox');
    assert.equal(printed.control.rects, 0, 'it takes no room on the page');
    assert.equal(printed.save.rects, 0, 'along with the toolbar it lives in');
    assert.ok(printed.content.rects > 0, 'while the authored content is all still there to print');
    await client.send('Emulation.setEmulatedMedia', { media: '' });
    await until('apply the screen media again, as shown by the toolbar coming back to the page',
      () => document.getElementById('toolbar').getClientRects().length > 0);
    const back = await page.evaluate(() => window.__painted());
    assert.ok(back.control.rects > 0, 'and on screen it is back where it was');

    console.log('Chromium Auto-save appearance check passed');
    console.log(`greys — ${light.appearance}: edge ${lightColours.control.rgb} / box ${lightColours.accent.rgb}; `
      + `${dark.appearance}: edge ${darkColours.control.rgb} / box ${darkColours.accent.rgb}`);
  } finally {
    // Drops this check's tab and its throwaway browser context; the browser itself stays up.
    await page.close();
  }
}

await main();
