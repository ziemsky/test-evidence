import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { evaluateExpression, openPage, wait } from './browser.js';

// .scratch/image-add-tools/01 (spec D8): a summoned toolbox already knows the
// state of the element it was opened on — `standalone`, the size presets and a
// row's six alignment tools all carry a `data-active` marker — and painted none
// of it. The two rules that draw the band keyed off the literal value
// `[data-active="true"]`, while the toolbox writes the marker with
// `toggleAttribute`, which writes `data-active=""`. A tool lit because the
// author had just clicked it *did* paint, because that path writes `'true'`, so
// the panel read as randomly inconsistent.
//
// Every existing check reads the marker (`hasAttribute('data-active')`), and
// every one of them passed over the defect. This check reads what the author
// sees instead: the button's computed paint in a real browser — an active tool
// against an inactive sibling of the same panel — in both appearances, plus the
// state changing under the author's own click.
//
// Coverage is by sweep, so no stateful tool is proven off only: each size preset
// is put in force in turn, and each of a row's six alignment tools is, and each
// sweep reads the panel afresh after the click that changed the state. Run with
// `npm run test:chromium:palette-active`.
// One shared headless Chromium for every Chromium check — see ./browser.js.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-palette-active-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

// The band the spec fixed for an active tool, reviewed in a real browser against
// both appearances: a translucent grey fill, a grey edge, and a label raised to
// the panel's own text colour. The inactive tool beside it is the plain control,
// which has no fill and no edge at all.
const BAND = { background: 'rgba(128, 128, 128, 0.16)', borderColor: 'rgba(128, 128, 128, 0.6)' };
const NO_BAND = { background: 'rgba(0, 0, 0, 0)', borderColor: 'rgba(0, 0, 0, 0)' };

// The stateful tools of a summoned toolbox, in the order the panel lists them.
// Tools inside one exclusive group are mutually exclusive: exactly one of them
// reports state at a time.
const SIZE_PRESETS = ['size-small', 'size-medium', 'size-large', 'size-page-width', 'size-original'];
const ROW_VALIGN = ['row-valign-top', 'row-valign-middle', 'row-valign-bottom'];
const ROW_HALIGN = ['row-halign-left', 'row-halign-center', 'row-halign-right'];
// The two steppers nudge the size; they never report one, so they never mark.
const SIZE_STEPPERS = ['size-smaller', 'size-larger'];

// Page-side helpers are their own expressions: browser.js serialises the
// function text, so they close over nothing from this module — which is why the
// tool lists travel to them as arguments rather than as free variables.

/**
 * Open the toolbox over a picture that is standalone at a known size and over a
 * second picture of the same size whose `standalone` is off, and read each
 * stateful tool's computed paint against an inactive sibling of the same panel —
 * including the moment the author presses `standalone` and presses it again.
 */
async function readPictureToolboxInPage(theme, sizePresets, sizeSteppers) {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  if (document.documentElement.getAttribute('data-theme') !== theme) {
    document.getElementById('theme-toggle').click();
    await waitIn(150);
  }
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const row = document.querySelector('#evidence .ev-shot-row');
  const shots = [...row.querySelectorAll(':scope > .ev-screenshot')];
  const standaloneShot = shots.find((shot) => shot.hasAttribute('data-standalone'));
  const plainShot = shots.find((shot) => !shot.hasAttribute('data-standalone'));

  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  const openOn = async (element) => {
    await closePalette();
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
    }));
    return settled();
  };
  const tool = (action) => palette.querySelector(`:scope > button[data-action="${action}"]`);
  // The paint that decides what the author sees: the fill, the edge and the
  // label colour. The marker is read only to report which state the button
  // claims, never to decide the answer.
  const paint = (button) => {
    const painted = getComputedStyle(button);
    return {
      background: painted.backgroundColor,
      borderColor: painted.borderTopColor,
      label: painted.color,
      marker: button.getAttribute('data-active'),
      pressed: button.getAttribute('aria-pressed'),
    };
  };
  const band = (painted) => ({ background: painted.background, borderColor: painted.borderColor });
  // The claim this check exists for: an active tool differs from an inactive
  // sibling of the same panel on fill, edge and label alike, and the same tool
  // with its state off is indistinguishable from that sibling.
  const differs = (a, b) =>
    a.background !== b.background && a.borderColor !== b.borderColor && a.label !== b.label;
  const identical = (a, b) =>
    a.background === b.background && a.borderColor === b.borderColor && a.label === b.label;
  const panelText = getComputedStyle(palette).color;

  // A picture that is standalone at a known size: `standalone` and the preset
  // naming that size are both on, and the other four presets are off.
  const openedOnStandalone = await openOn(standaloneShot.querySelector(':scope > img.ev-img'));
  const pictureHeader = palette.querySelector(':scope > .ev-section-palette-header').textContent;
  const sibling = paint(tool('open-image'));
  const sizeOn = paint(tool('size-small'));
  const standaloneOn = paint(tool('standalone'));
  const sizeOff = paint(tool('size-medium'));
  const steppersQuiet = sizeSteppers.map((action) => paint(tool(action)));
  // Read here, while this is the panel on the table: every later read of `tool()`
  // answers for whichever picture the toolbox moved to.
  const otherSizePresetsQuiet = sizePresets
    .filter((action) => action !== 'size-small')
    .every((action) => identical(paint(tool(action)), sibling));

  // The same panel over a picture of the same size whose `standalone` is off:
  // the tool has to look exactly like the inactive tool beside it.
  const openedOnPlain = await openOn(plainShot.querySelector(':scope > img.ev-img'));
  const plainSibling = paint(tool('open-image'));
  const standaloneOff = paint(tool('standalone'));

  // The author's own click: pressing `standalone` puts the state on and the band
  // with it, pressing it again takes both away. A toolbox action may close the
  // panel, so each read opens it afresh on the picture the click landed for.
  const clickStandalone = async () => {
    tool('standalone').click();
    await waitIn(250);
    return openOn(plainShot.querySelector(':scope > img.ev-img'));
  };
  const reopenedAfterClickOn = await clickStandalone();
  const clickedStandaloneOn = paint(tool('standalone'));
  const shotNowStandalone = plainShot.hasAttribute('data-standalone');
  const reopenedAfterClickOff = await clickStandalone();
  const clickedStandaloneOff = paint(tool('standalone'));
  const shotRestored = plainShot.hasAttribute('data-standalone') === false;
  await closePalette();

  return {
    theme: document.documentElement.getAttribute('data-theme'),
    panelText,
    opened: { openedOnStandalone, openedOnPlain, reopenedAfterClickOn, reopenedAfterClickOff },
    header: pictureHeader,
    size: standaloneShot.getAttribute('data-size'),
    samples: {
      sibling: band(sibling),
      sizeOn: band(sizeOn),
      standaloneOn: band(standaloneOn),
      sizeOff: band(sizeOff),
      standaloneOff: band(standaloneOff),
      clickedStandaloneOn: band(clickedStandaloneOn),
      clickedStandaloneOff: band(clickedStandaloneOff),
      steppersQuiet: steppersQuiet.map(band),
    },
    labels: {
      activeAreThePanelText: [sizeOn, standaloneOn, clickedStandaloneOn]
        .every((painted) => painted.label === panelText),
      inactiveIsMuted: sibling.label !== panelText && plainSibling.label !== panelText &&
        sizeOff.label !== panelText && standaloneOff.label !== panelText,
    },
    claims: {
      standaloneOnDiffersFromSibling: differs(standaloneOn, sibling),
      sizePresetOnDiffersFromSibling: differs(sizeOn, sibling),
      otherSizePresetsQuiet,
      sizePresetOffMatchesSibling: identical(sizeOff, sibling),
      standaloneOffMatchesSibling: identical(standaloneOff, plainSibling),
      clickLightsStandalone: differs(clickedStandaloneOn, plainSibling) && shotNowStandalone,
      clickAgainTakesTheBandAway: identical(clickedStandaloneOff, plainSibling) && shotRestored,
      // The two steppers nudge a size rather than report one: they never carry
      // the marker, so nothing here may light them either.
      steppersReportNoState: steppersQuiet.every(
        (painted) => painted.marker === null && identical(painted, sibling),
      ),
      markersStillReportTheSameState:
        standaloneOn.marker !== null && sizeOn.marker !== null &&
        sizeOff.marker === null && standaloneOff.marker === null &&
        sibling.marker === null,
      ariaPressedUnmoved:
        standaloneOn.pressed === 'true' && sizeOn.pressed === 'true' &&
        standaloneOff.pressed === 'false' && sizeOff.pressed === 'false',
    },
  };
}

/**
 * Put each tool of one exclusive group in force in turn — through the toolbox's
 * own click — and after each, reopen the panel and read it: the clicked tool
 * looks unlike the inactive sibling, every other tool of that group looks
 * exactly like it, and the document says what the click said. One sweep proves
 * the band for every stateful tool the panel offers, not for a sample of them.
 */
async function sweepToolboxInPage(owner, actions, groups, siblingAction) {
  const waitIn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const palette = document.querySelector('#evidence > .ev-section-palette');
  const row = document.querySelector('#evidence .ev-shot-row');
  // .scratch/image-add-tools/02 (spec D7) moved ownership: a right-click on
  // the picture element itself now opens the ROW's toolbox — the empty band of
  // a picture box belongs to the row — so a sweep of the PICTURE's tools opens
  // the toolbox on the image, which still claims the picture's own.
  const subject = owner === 'row'
    ? row
    : [...row.querySelectorAll(':scope > .ev-screenshot')]
      .find((shot) => !shot.hasAttribute('data-standalone'));
  const openTarget = owner === 'row' ? row : subject.querySelector(':scope > .ev-img');

  const settled = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (palette.getAttribute('data-palette-phase') === 'settled') return true;
      await waitIn(50);
    }
    return false;
  };
  const closePalette = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    await waitIn(300);
  };
  const openOn = async (element) => {
    await closePalette();
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left + box.width / 2), clientY: Math.round(box.top + 12),
    }));
    return settled();
  };
  const tool = (action) => palette.querySelector(`:scope > button[data-action="${action}"]`);
  const paint = (button) => {
    const painted = getComputedStyle(button);
    return {
      background: painted.backgroundColor,
      borderColor: painted.borderTopColor,
      label: painted.color,
      marker: button.getAttribute('data-active'),
    };
  };
  const band = (painted) => ({ background: painted.background, borderColor: painted.borderColor });
  const differs = (a, b) =>
    a.background !== b.background && a.borderColor !== b.borderColor && a.label !== b.label;
  const identical = (a, b) =>
    a.background === b.background && a.borderColor === b.borderColor && a.label === b.label;
  // What the document itself says the state is, so a band that lit for a tool
  // the document does not report cannot pass for a sweep entry. A row's default
  // alignment is written nowhere, which is itself the state it reports.
  const stateOf = (action) => {
    if (owner !== 'row') return subject.getAttribute('data-size') === action.slice('size-'.length);
    const family = action.startsWith('row-valign') ? 'data-valign' : 'data-halign';
    const value = action.slice(action.lastIndexOf('-') + 1);
    const defaults = { 'data-valign': 'top', 'data-halign': 'center' };
    return (subject.getAttribute(family) || defaults[family]) === value;
  };
  const groupOf = (action) => groups.find((group) => group.includes(action)) || actions;

  const runs = [];
  for (const action of actions) {
    const opened = await openOn(openTarget);
    if (!opened) { runs.push({ action, opened: false, reopened: false }); continue; }
    tool(action).click();
    await waitIn(250);
    const reopened = await openOn(openTarget);
    if (!reopened) { runs.push({ action, opened: true, reopened: false }); continue; }
    const quiet = paint(tool(siblingAction));
    const lit = paint(tool(action));
    runs.push({
      action,
      opened: true,
      reopened: true,
      lit: band(lit),
      quiet: band(quiet),
      litLabel: lit.label,
      quietLabel: quiet.label,
      claims: {
        litDiffersFromSibling: differs(lit, quiet),
        otherToolsOfTheGroupQuiet: groupOf(action).filter((a) => a !== action)
          .every((a) => identical(paint(tool(a)), quiet)),
        litCarriesTheMarker: lit.marker !== null,
        siblingCarriesNone: quiet.marker === null,
        stateMatchesTheClick: stateOf(action),
      },
    });
  }
  await closePalette();
  return { panelText: getComputedStyle(palette).color, runs };
}

/**
 * The mounted control chrome of a picture and of its row. 0093/0095 moved these
 * rows' actions into the summoned toolbox, so this chrome stays out of the
 * layout (`display: none`, asserted below) while it goes on carrying the
 * delegated handlers and the authored markers. It paints no pixels today; what is
 * read here is the cascade those buttons resolve to, which is the half of the
 * stylesheet this ticket widens that no toolbox exercise can reach — the
 * `.ev-row-controls` rule and the mounted `.ev-controls` one. Both wrote their
 * marker with a literal `'true'`, so widening them to presence must leave these
 * values exactly where they were.
 */
function readMountedChromePaintInPage() {
  const row = document.querySelector('#evidence .ev-shot-row');
  const shot = [...row.querySelectorAll(':scope > .ev-screenshot')]
    .find((item) => item.hasAttribute('data-standalone'));
  const shotControls = shot.querySelector(':scope > .ev-controls');
  const rowControls = row.querySelector(':scope > .ev-row-controls');
  const read = (button) => {
    const painted = getComputedStyle(button);
    return {
      background: painted.backgroundColor,
      borderColor: painted.borderTopColor,
      label: painted.color,
      marker: button.getAttribute('data-active'),
    };
  };
  // Whichever alignment the sweeps left the row at, that is the alignment the
  // mounted strip has to mark and paint.
  const valign = row.getAttribute('data-valign') || 'top';
  const halign = row.getAttribute('data-halign') || 'center';
  const otherAlignment = (values, value) => values.find((candidate) => candidate !== value);
  const shotOn = read(shotControls.querySelector('[data-action="standalone"]'));
  const shotQuiet = read(shotControls.querySelector('[data-action="open-image"]'));
  const rowOn = read(rowControls.querySelector(`[data-action="row-valign-${valign}"]`));
  const rowQuiet = read(rowControls.querySelector(
    `[data-action="row-valign-${otherAlignment(['top', 'middle', 'bottom'], valign)}"]`,
  ));
  const differs = (a, b) =>
    a.background !== b.background && a.borderColor !== b.borderColor && a.label !== b.label;
  return {
    hiddenByDesign: getComputedStyle(shotControls).display === 'none' &&
      getComputedStyle(rowControls).display === 'none',
    alignment: { valign, halign },
    shotOn: { background: shotOn.background, borderColor: shotOn.borderColor },
    shotQuiet: { background: shotQuiet.background, borderColor: shotQuiet.borderColor },
    rowOn: { background: rowOn.background, borderColor: rowOn.borderColor },
    rowQuiet: { background: rowQuiet.background, borderColor: rowQuiet.borderColor },
    claims: {
      // The mounted chrome writes its marker with the literal 'true', which is
      // why it painted before this ticket; presence-based selectors keep it.
      shotChromeWritesTheLiteralMarker: shotOn.marker === 'true' && shotQuiet.marker === null,
      rowChromeWritesTheLiteralMarker: rowOn.marker === 'true' && rowQuiet.marker === null,
      shotChromeOnStillDiffersFromSibling: differs(shotOn, shotQuiet),
      rowChromeOnStillDiffersFromSibling: differs(rowOn, rowQuiet),
    },
  };
}

const movePointer = (x, y) => client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });

const SWEEP_CLAIMS = {
  litDiffersFromSibling: true,
  otherToolsOfTheGroupQuiet: true,
  litCarriesTheMarker: true,
  siblingCarriesNone: true,
  stateMatchesTheClick: true,
};

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(400);

  for (const theme of ['light', 'dark']) {
    const picture = await evaluateExpression(
      client,
      `(${readPictureToolboxInPage})(${JSON.stringify(theme)}, ${JSON.stringify(SIZE_PRESETS)},` +
      ` ${JSON.stringify(SIZE_STEPPERS)})`,
    );
    assert.equal(picture.theme, theme, `the ${theme} appearance is the live one`);
    assert.deepEqual(picture.opened, {
      openedOnStandalone: true, openedOnPlain: true,
      reopenedAfterClickOn: true, reopenedAfterClickOff: true,
    }, `the toolbox settled over the standalone picture, the plain one, and twice more after the
      author's own clicks on \`standalone\` (${theme})`);
    assert.equal(picture.header, 'Screenshot', `the panel read here is a picture's toolbox (${theme})`);
    assert.equal(picture.size, 'small', `the standalone picture is small (${theme})`);

    // The ticket's own claim, read first because it is what the app broke: an
    // active tool has to look unlike the inactive tool beside it, and a tool
    // reporting no state has to look exactly like it.
    assert.deepEqual(picture.claims, {
      standaloneOnDiffersFromSibling: true,
      sizePresetOnDiffersFromSibling: true,
      otherSizePresetsQuiet: true,
      sizePresetOffMatchesSibling: true,
      standaloneOffMatchesSibling: true,
      clickLightsStandalone: true,
      clickAgainTakesTheBandAway: true,
      steppersReportNoState: true,
      markersStillReportTheSameState: true,
      ariaPressedUnmoved: true,
    }, `every stateful tool in a picture's toolbox paints the state it reports — and only that state (${theme})`);

    // The recipe itself, unchanged by this ticket: the band the spec fixed, and
    // no fill or edge anywhere the state is off.
    assert.deepEqual(picture.samples.sizeOn, BAND, `size-small carries the band (${theme})`);
    assert.deepEqual(picture.samples.standaloneOn, BAND, `standalone carries the band (${theme})`);
    assert.deepEqual(picture.samples.clickedStandaloneOn, BAND,
      `standalone keeps the band once the author has clicked it (${theme})`);
    assert.deepEqual(picture.samples.sibling, NO_BAND, `an inactive tool carries no fill or edge (${theme})`);
    for (const action of ['sizeOff', 'standaloneOff', 'clickedStandaloneOff']) {
      assert.deepEqual(picture.samples[action], NO_BAND, `${action} carries no fill or edge (${theme})`);
    }
    SIZE_STEPPERS.forEach((action, i) => {
      assert.deepEqual(picture.samples.steppersQuiet[i], NO_BAND,
        `the size stepper ${action} carries no fill or edge (${theme})`);
    });
    assert.deepEqual(picture.labels, { activeAreThePanelText: true, inactiveIsMuted: true },
      `a lit label is the panel's own text and a quiet one is the muted control colour (${theme})`);

    // Every stateful tool, proven on: one sweep per exclusive group, the size
    // presets over a picture and the six alignment tools over their row.
    // One sweep at a time: both drive the one shared toolbox.
    for (const group of [
      { owner: 'picture', actions: SIZE_PRESETS, groups: [SIZE_PRESETS], sibling: 'open-image' },
      { owner: 'row', actions: [...ROW_VALIGN, ...ROW_HALIGN], groups: [ROW_VALIGN, ROW_HALIGN],
        sibling: 'add-comment' },
    ]) {
      const { owner, actions } = group;
      const { panelText, runs } = await evaluateExpression(
        client,
        `(${sweepToolboxInPage})(${JSON.stringify(owner)}, ${JSON.stringify(actions)},` +
        ` ${JSON.stringify(group.groups)}, ${JSON.stringify(group.sibling)})`,
      );
      assert.equal(runs.length, actions.length,
        `every stateful tool of the ${owner}'s toolbox was swept (${theme})`);
      for (const run of runs) {
        assert.deepEqual({ opened: run.opened, reopened: run.reopened }, { opened: true, reopened: true },
          `the toolbox settled before and after pressing ${run.action} (${theme})`);
        assert.deepEqual(run.claims, SWEEP_CLAIMS,
          `${run.action} alone paints the state it reports (${theme})`);
        assert.deepEqual(run.lit, BAND, `${run.action} carries the band when it is the state (${theme})`);
        assert.deepEqual(run.quiet, NO_BAND, `the tool beside ${run.action} does not (${theme})`);
        assert.equal(run.litLabel, panelText, `${run.action}'s label is raised to the panel text (${theme})`);
        assert.notEqual(run.quietLabel, panelText,
          `${run.action}'s inactive sibling keeps the muted control colour (${theme})`);
      }
    }

    const chrome = await evaluateExpression(client, `(${readMountedChromePaintInPage})()`);
    assert.equal(chrome.hiddenByDesign, true,
      `the picture's and the row's own control chrome stays out of the layout (0093/0095) (${theme})`);
    // The sweeps leave the row bottom-aligned and right-aligned; the mounted
    // strip has to mark that same alignment.
    assert.deepEqual(chrome.alignment, { valign: 'bottom', halign: 'right' },
      `the row's alignment is the one the sweeps left it at (${theme})`);
    // No pixels here — the chrome is hidden — but the band these buttons resolve
    // to is the band the summoned toolbox now shows, and it did not move.
    assert.deepEqual(chrome, {
      hiddenByDesign: true,
      alignment: { valign: 'bottom', halign: 'right' },
      shotOn: BAND,
      shotQuiet: NO_BAND,
      rowOn: BAND,
      rowQuiet: NO_BAND,
      claims: {
        shotChromeWritesTheLiteralMarker: true,
        rowChromeWritesTheLiteralMarker: true,
        shotChromeOnStillDiffersFromSibling: true,
        rowChromeOnStillDiffersFromSibling: true,
      },
    }, `the mounted chrome's active tool still resolves to the same band (${theme})`);

    // Park the pointer out of the way so a real hover never decides what the
    // next block sees.
    await movePointer(4, 4);
    await wait(150);
  }

  console.log('ok — a summoned toolbox paints the state it already knows, in both appearances');
} finally {
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
