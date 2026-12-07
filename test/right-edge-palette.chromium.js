import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, evaluate, wait } from './browser.js';

// 0078/0082: a dependency-free Chromium smoke check for the real CSS/event seam.
// Run with `npm run test:chromium`; the regular jsdom suite remains portable.
//
// The section toolbox is fixed and centred on the activation point, with the
// point clamped by half the rendered panel size plus PALETTE_VIEWPORT_PADDING_PX
// (8px in test-evidence.html) so the whole toolbox stays in the viewport. So a
// roomy viewport pins both halves of that contract: an anchor the panel fits
// around centres on the pointer, and an anchor it cannot fit around stops short
// at the padding instead of overflowing.

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// One shared headless Chromium for every Chromium test — see ./browser.js.
const page = await openPage({ width: 320, height: 100 });
const client = page.client;
try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    // 640 rather than the 500 this check shipped with: a settled section toolbox is a 483.2px panel
    // today, and a 500px viewport leaves it no anchor at all to centre on — every anchor clamps, so the
    // check could only ever exercise the clamped half of the rule. This height leaves room for both.
    height: 640,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const roomy = await evaluate(client, async () => {
    // The add toolbox at the foot of the document, not the section toolbox: `add-section-top` is an
    // action of both toolboxes now, and this step only exists to give the document a section to work on.
    const add = document.querySelector('[data-add-toolbox] [data-action="add-section-top"]');
    add.click();
    const outer = document.querySelector('#evidence > .ev-section');
    const title = outer.querySelector(':scope > .ev-title');
    const palette = document.querySelector('#evidence > .ev-section-palette');
    const PAD = 8; // PALETTE_VIEWPORT_PADDING_PX in test-evidence.html
    const menuAt = (x, y) => title.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
    }));
    // The toolbox radiates open and its box animates, so read its geometry only
    // once the app reports the settled phase. The poll is bounded: a toolbox that
    // never settles is read mid-flight and the assertions below go red.
    const settle = async () => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (palette.getAttribute('data-palette-phase') === 'settled') return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    // A settled section toolbox is a fixed-size panel — today 144.3 x 483.2 px across its fourteen
    // tools (the twelve it lists by name plus the two system paste targets) and three separators. The
    // anchors below are worked from the box the panel actually takes rather than written out by hand:
    // the tool list grows and shrinks (.scratch/section-add-family/03 added a third separator and moved
    // tools across this panel), and what this check pins is the arithmetic of clamping, not the height
    // of the panel. Open it once at the viewport centre to measure it, then at an anchor inside the
    // window of anchors it can centre on — off the centre, so a panel that ignored the pointer and
    // centred itself in the viewport would still go red here — and finally at one outside that window,
    // which it has to clamp.
    const FIT_X = 480;
    menuAt(FIT_X, Math.round(window.innerHeight / 2));
    await settle();
    const measured = palette.getBoundingClientRect();
    const highestCentre = PAD + measured.height / 2;
    const lowestCentre = window.innerHeight - PAD - measured.height / 2;
    const FIT_Y = Math.round(lowestCentre - (lowestCentre - highestCentre) / 4);
    const CLAMP_Y = Math.round(highestCentre - 70);
    // The panel holds its place for as long as it stays open, so measuring it and opening it again at
    // an anchor have to be separated by a close — the same click outside the panel the check already
    // uses below for its own closing claim.
    document.querySelector('#toolbar').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    menuAt(FIT_X, FIT_Y);
    await settle();
    const firstRect = palette.getBoundingClientRect();

    palette.querySelector('[data-action="add-comment"]').click();
    const row = outer.querySelector(':scope > .ev-body > .ev-comment');
    const rowControlsRect = row.querySelector(':scope > .ev-controls').getBoundingClientRect();
    const actionClosed = !outer.hasAttribute('data-palette-active') &&
      !palette.hasAttribute('data-palette-visible');

    menuAt(FIT_X, FIT_Y);
    document.querySelector('#toolbar').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const outsideClosed = !outer.hasAttribute('data-palette-active') &&
      !palette.hasAttribute('data-palette-visible');

    // Near the top edge the panel would overflow to centre on the pointer, so it
    // stops short: the anchor clamps to PAD + h/2 and the panel's top edge lands
    // on the padding, while its horizontal centre still follows the pointer.
    menuAt(FIT_X, CLAMP_Y);
    await settle();
    const clampedRect = palette.getBoundingClientRect();

    document.querySelector('.ev-add-section-btn').click();
    const second = [...document.querySelectorAll('#evidence > .ev-section')][1];
    const secondTitle = second.querySelector(':scope > .ev-title');
    secondTitle.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 250,
    }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const secondRect = palette.getBoundingClientRect();

    const clampCentreY = clampedRect.top + clampedRect.height / 2;
    return {
      viewportWidth: window.innerWidth,
      firstAnchorInsideTheWindowItCanCentreOn: FIT_Y > highestCentre && FIT_Y < lowestCentre,
      clampAnchorOutsideThatWindow: CLAMP_Y < highestCentre,
      firstCentersOnAnAnchorItFits: Math.abs((firstRect.left + firstRect.width / 2) - FIT_X) < 1 &&
        Math.abs((firstRect.top + firstRect.height / 2) - FIT_Y) < 1,
      firstClampsAtAnAnchorItCannotReach: CLAMP_Y < PAD + clampedRect.height / 2,
      firstClampedInsideViewport: clampedRect.left >= PAD - 1 &&
        clampedRect.top >= PAD - 1 &&
        clampedRect.right <= window.innerWidth - PAD + 1 &&
        clampedRect.bottom <= window.innerHeight - PAD + 1,
      firstClampedToPadding: Math.abs(clampCentreY - (PAD + clampedRect.height / 2)) < 1,
      firstStoppedShortOfAnchor: clampCentreY > CLAMP_Y + 1,
      firstStaysCentredHorizontally:
        Math.abs((clampedRect.left + clampedRect.width / 2) - FIT_X) < 1,
      actionClosed,
      outsideClosed,
      secondCentered: Math.abs((secondRect.left + secondRect.width / 2) - 100) < 1 &&
        Math.abs((secondRect.top + secondRect.height / 2) - 250) < 1,
      samePalette: palette === document.querySelector('#evidence > .ev-section-palette'),
      rowControlsInsidePane: rowControlsRect.right <= document.getElementById('evidence').getBoundingClientRect().right + 1,
      noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    };
  });
  assert.deepEqual(roomy, {
    viewportWidth: 1280,
    firstAnchorInsideTheWindowItCanCentreOn: true,
    clampAnchorOutsideThatWindow: true,
    firstCentersOnAnAnchorItFits: true,
    firstClampsAtAnAnchorItCannotReach: true,
    firstClampedInsideViewport: true,
    firstClampedToPadding: true,
    firstStoppedShortOfAnchor: true,
    firstStaysCentredHorizontally: true,
    actionClosed: true,
    outsideClosed: true,
    secondCentered: true,
    samePalette: true,
    rowControlsInsidePane: true,
    noHorizontalOverflow: true,
  });

  const screenshotToolboxes = await evaluate(client, async () => {
    const section = document.querySelector('#evidence > .ev-section');
    const body = section.querySelector(':scope > .ev-body');
    const row = document.createElement('div');
    row.className = 'ev-shot-row';
    const rowHandle = document.createElement('span');
    rowHandle.className = 'ev-drag-handle';
    rowHandle.setAttribute('data-chrome', '');
    const rowControls = document.createElement('div');
    rowControls.className = 'ev-row-controls';
    rowControls.setAttribute('data-chrome', '');
    const rowButton = document.createElement('button');
    rowButton.dataset.action = 'row-valign-middle';
    rowControls.appendChild(rowButton);
    const screenshot = document.createElement('div');
    screenshot.className = 'ev-screenshot';
    screenshot.dataset.size = 'medium';
    const image = document.createElement('img');
    image.className = 'ev-img';
    image.src = 'data:image/png;base64,iVBORw0KGgo=';
    const caption = document.createElement('span');
    caption.className = 'ev-caption';
    caption.textContent = 'Browser screenshot';
    const legacyControls = document.createElement('span');
    legacyControls.className = 'ev-controls';
    legacyControls.setAttribute('data-chrome', '');
    screenshot.append(image, caption, legacyControls);
    row.append(rowHandle, rowControls, screenshot);
    body.appendChild(row);

    const palette = document.querySelector('#evidence > .ev-section-palette');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 700));
    const menu = (target, x = 640, y = 180) => {
      target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
      }));
    };
    menu(image);
    await settle();
    const screenshotOpen = palette.querySelector(':scope > .ev-section-palette-header').textContent === 'Screenshot' &&
      palette.querySelector('[data-action="size-medium"]').hasAttribute('data-active') &&
      palette.querySelector('[data-action="rename-file"]') === null;
    const screenshotPosition = palette.getBoundingClientRect();
    const screenshotControlsHidden = getComputedStyle(legacyControls).display === 'none';

    menu(row, 100, 250);
    await settle();
    const rowOpen = palette.querySelector(':scope > .ev-section-palette-header').textContent === 'Screenshot row' &&
      palette.querySelectorAll(':scope > button[data-action^="row-"]').length === 6;
    palette.querySelector('[data-action="row-valign-middle"]').click();
    const rowState = row.dataset.valign === 'middle';
    menu(image);
    await settle();
    image.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const ownerClickKeepsOpen = screenshot.hasAttribute('data-palette-active') &&
      palette.hasAttribute('data-palette-visible');
    menu(row.querySelector(':scope > .ev-row-controls button'), 40, 40);
    await settle();
    const rowControlsOwns = palette.querySelector(':scope > .ev-section-palette-header').textContent === 'Screenshot row' &&
      row.hasAttribute('data-palette-active') && !screenshot.hasAttribute('data-palette-active');
    menu(image);
    await settle();
    const beforeHandle = palette.style.cssText;
    menu(rowHandle, 40, 40);
    const handleIgnored = palette.style.cssText === beforeHandle &&
      screenshot.hasAttribute('data-palette-active') && !row.hasAttribute('data-palette-active');
    menu(image);
    await settle();
    const beforeOverlayControl = palette.style.cssText;
    menu(palette.querySelector(':scope > button'), 40, 40);
    const overlayControlIgnored = palette.style.cssText === beforeOverlayControl &&
      screenshot.hasAttribute('data-palette-active') && !row.hasAttribute('data-palette-active');
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    const escapeClosed = !screenshot.hasAttribute('data-palette-active') &&
      !palette.hasAttribute('data-palette-visible');
    return {
      screenshotOpen,
      screenshotCentered: Math.abs((screenshotPosition.left + screenshotPosition.width / 2) - 640) < 1,
      screenshotControlsHidden,
      rowOpen,
      rowState,
      ownerClickKeepsOpen,
      rowControlsOwns,
      handleIgnored,
      overlayControlIgnored,
      escapeClosed,
    };
  });
  assert.deepEqual(screenshotToolboxes, {
    screenshotOpen: true,
    screenshotCentered: true,
    screenshotControlsHidden: true,
    rowOpen: true,
    rowState: true,
    ownerClickKeepsOpen: true,
    rowControlsOwns: true,
    handleIgnored: true,
    overlayControlIgnored: true,
    escapeClosed: true,
  });

  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 100,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const result = await evaluate(client, async () => {
    window.dispatchEvent(new Event('resize'));
    const outer = document.querySelector('#evidence > .ev-section');
    const second = document.querySelectorAll('#evidence > .ev-section')[1];
    const palette = document.querySelector('#evidence > .ev-section-palette');
    const outerTitle = outer.querySelector(':scope > .ev-title');
    let activeOwner = document.querySelector('[data-palette-active]');
    if (!activeOwner) {
      outerTitle.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 30,
      }));
      await new Promise((resolve) => setTimeout(resolve, 700));
      activeOwner = document.querySelector('[data-palette-active]');
    }
    const settledRect = palette.getBoundingClientRect();
    let closingFades = false;
    if (activeOwner) {
      activeOwner.dispatchEvent(new MouseEvent('mouseout', {
        bubbles: true, relatedTarget: document.querySelector('#toolbar'),
      }));
      await new Promise((resolve) => setTimeout(resolve, 220));
      const closingRect = palette.getBoundingClientRect();
      const closingOpacity = Number.parseFloat(getComputedStyle(palette).opacity);
      closingFades = palette.getAttribute('data-palette-phase') === 'closing' &&
        closingOpacity > 0 && closingOpacity < 1 &&
        closingRect.width === settledRect.width && closingRect.height === settledRect.height;
      await new Promise((resolve) => setTimeout(resolve, 500));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    const atRest = {
      opacity: getComputedStyle(palette).opacity,
      visibility: getComputedStyle(palette).visibility,
      pointerEvents: getComputedStyle(palette).pointerEvents,
    };
    const hiddenButton = palette.querySelector('[data-action="copy"]');
    hiddenButton.focus();
    const hiddenControlNotFocusable = document.activeElement !== hiddenButton;

    outerTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const hoverStaysHidden = !outer.hasAttribute('data-palette-active');
    const openAtEdge = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 4, clientY: 4,
    });
    outerTitle.dispatchEvent(openAtEdge);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const edgeRect = palette.getBoundingClientRect();
    const keyboardMenu = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20,
    });
    outerTitle.dispatchEvent(keyboardMenu);
    const keyboardIgnored = outer.hasAttribute('data-palette-active');
    const mouseVisible = outer.hasAttribute('data-palette-active') &&
      palette.hasAttribute('data-palette-visible') && getComputedStyle(palette).opacity === '1';
    outerTitle.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: palette }));
    palette.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: outerTitle }));
    const travelVisible = outer.hasAttribute('data-palette-active');
    palette.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.querySelector('#toolbar') }));
    await new Promise((resolve) => setTimeout(resolve, 350));
    const leftHidden = !outer.hasAttribute('data-palette-active');

    outerTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    outerTitle.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 30,
    }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    palette.querySelector('[data-action="add-section-sub"]').click();
    const inner = outer.querySelector(':scope > .ev-body > .ev-section');
    const innerTitle = inner.querySelector(':scope > .ev-title');
    innerTitle.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 70,
    }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const nestedOwned = inner.hasAttribute('data-palette-active') && !outer.hasAttribute('data-palette-active');

    innerTitle.dispatchEvent(new MouseEvent('mouseout', {
      bubbles: true, relatedTarget: document.querySelector('#toolbar'),
    }));
    await new Promise((resolve) => setTimeout(resolve, 350));
    innerTitle.focus();
    const focusDoesNotOpen = !inner.hasAttribute('data-palette-active');
    const toolbarMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    document.querySelector('#toolbar').dispatchEvent(toolbarMenu);

    const narrowPalette = document.querySelector('#evidence > .ev-section-palette');
    const paletteRect = narrowPalette.getBoundingClientRect();
    const evidenceRect = document.getElementById('evidence').getBoundingClientRect();
    const narrowLayout = {
      viewportWidth: window.innerWidth,
      actionCount: narrowPalette.querySelectorAll('button').length,
      iconCount: narrowPalette.querySelectorAll(':scope > button > svg.ev-action-icon').length,
      iconsDecorative: [...narrowPalette.querySelectorAll(':scope > button > svg.ev-action-icon')]
        .every((icon) => icon.getAttribute('aria-hidden') === 'true' &&
          icon.getAttribute('focusable') === 'false' &&
          icon.getAttribute('stroke') === 'currentColor'),
      labelsVisible: [...narrowPalette.querySelectorAll(':scope > button > .ev-action-label')]
        .every((label) => label.textContent && label.textContent === label.parentElement.textContent),
      labelAlignment: getComputedStyle(narrowPalette.querySelector('button')).textAlign,
      rowPadding: getComputedStyle(narrowPalette.querySelector('button')).paddingTop,
      shadowed: getComputedStyle(narrowPalette).boxShadow !== 'none',
      rightEdgeClamped: paletteRect.right <= window.innerWidth - 8,
      noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      scrollable: narrowPalette.scrollHeight > narrowPalette.clientHeight,
      overflowY: getComputedStyle(narrowPalette).overflowY,
      maxHeight: getComputedStyle(narrowPalette).maxHeight,
    };

    const saved = window.__evidence.serialize();
    const savedDocument = new DOMParser().parseFromString(saved, 'text/html');
    return {
      atRest,
      closingFades,
      hoverStaysHidden,
      mouseVisible,
      edgeClamped: edgeRect.left >= 0 && edgeRect.top >= 0 &&
        edgeRect.right <= window.innerWidth - 8 && edgeRect.bottom <= window.innerHeight - 8,
      keyboardIgnored,
      travelVisible,
      leftHidden,
      nestedOwned,
      focusDoesNotOpen,
      toolbarMenuNotSuppressed: !toolbarMenu.defaultPrevented,
      hiddenControlNotFocusable,
      narrowLayout,
      savedHasMarker: !!savedDocument.querySelector('[data-palette-active]'),
      savedHasControls: !!savedDocument.querySelector('.ev-controls'),
    };
  });

  assert.deepEqual(result, {
    atRest: { opacity: '0', visibility: 'hidden', pointerEvents: 'none' },
    closingFades: true,
    hoverStaysHidden: true,
    mouseVisible: true,
    edgeClamped: true,
    keyboardIgnored: true,
    travelVisible: true,
    leftHidden: true,
    nestedOwned: true,
    focusDoesNotOpen: true,
    toolbarMenuNotSuppressed: true,
    hiddenControlNotFocusable: true,
    narrowLayout: {
      viewportWidth: 320,
      // The last-opened owner is the nested subsection, and a section toolbox
      // carries all 14 section actions — the 12 SECTION_ACTIONS, the section add
      // family included, plus the two system paste targets — as hidden chrome even
      // once it is out of view. test/right-edge-palette.test.js pins that same list by name.
      actionCount: 14,
      iconCount: 14,
      iconsDecorative: true,
      labelsVisible: true,
      labelAlignment: 'left',
      rowPadding: '4px',
      shadowed: true,
      rightEdgeClamped: true,
      noHorizontalOverflow: true,
      scrollable: false,
      overflowY: 'auto',
      maxHeight: '84px',
    },
    savedHasMarker: false,
    savedHasControls: false,
  });
  console.log('Chromium right-edge palette check passed');
} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
}
