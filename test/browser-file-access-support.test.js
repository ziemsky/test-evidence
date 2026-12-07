import test from 'node:test';
import assert from 'node:assert/strict';
import { appSource, createFileSystemEnv, dispatchContextMenu, loadApp, waitFor } from './helpers.js';

const NON_CHROMIUM_DOCUMENT = `<!doctype html>
<html><head><title>Test Evidence</title></head><body>
<main id="evidence">
  <h1 class="ev-doc-title"><span class="ev-doc-title-text">Review</span></h1>
  <section class="ev-section">
    <h2 class="ev-title"><span class="ev-title-text">Checkout</span></h2>
    <div class="ev-body">
      <div class="ev-file"><a href="assets/report.pdf">report.pdf</a></div>
      <div class="ev-shot-row">
        <div class="ev-screenshot"><img class="ev-img" src="assets/shot.png" alt=""></div>
      </div>
      <div class="ev-shot-row">
        <div class="ev-screenshot"><img class="ev-img" src="data:image/png;base64,AA==" alt=""></div>
      </div>
    </div>
  </section>
</main>
</body></html>`;

function unsupportedBrowserApp() {
  const alerts = [];
  const template = appSource();
  const templateRoot = '<main id="evidence"><h1 class="ev-doc-title"><span class="ev-text ev-doc-title-text"></span></h1></main>';
  const app = loadApp(template.replace(templateRoot, NON_CHROMIUM_DOCUMENT.match(/<main id="evidence">[\s\S]*?<\/main>/)[0]), {
    fileSystemAccess: false,
    beforeParse(window) {
      window.alert = (message) => alerts.push(message);
    },
  });
  return { ...app, alerts };
}

test('unsupported browser warns on start and disables save with a useful tooltip', () => {
  const { document, window, alerts, downloads } = unsupportedBrowserApp();
  const save = document.getElementById('save-btn');

  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /saving changes.+Chromium/i);
  assert.equal(save.disabled, true);
  assert.match(save.title, /Chromium/i);
  save.click();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  assert.equal(downloads.length, 0, 'a disabled Save action does not silently download a copy');
});

test('declining the folder picker in a supported browser keeps download fallback available', async () => {
  const fs = createFileSystemEnv();
  const { document, downloads } = loadApp(undefined, { fs });
  fs.env.declineNextPicker = true;
  const save = document.getElementById('save-btn');
  const addScreenshot = document.querySelector('[data-action="add-screenshot"]');

  assert.equal(save.disabled, false);
  assert.equal(addScreenshot.disabled, false);
  save.click();
  await waitFor(() => downloads.some((entry) => entry.name));

  assert.equal(fs.env.pickerCalls.length, 1);
  assert.equal(save.disabled, false, 'the supported browser may still download after declining the picker');
  assert.equal(addScreenshot.disabled, false, 'screenshot capture remains available in download fallback');
});

test('unsupported browsers disable screenshot and filesystem dependent controls with tooltips', () => {
  const { document, window } = unsupportedBrowserApp();
  const addScreenshotButtons = document.querySelectorAll('[data-action="add-screenshot"]');
  assert.ok(addScreenshotButtons.length >= 2, 'the end toolbox and section toolbox expose + screenshot');
  for (const button of addScreenshotButtons) {
    assert.equal(button.disabled, true);
    assert.match(button.title, /Adding screenshots requires File System Access/);
  }
  document.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'o', ctrlKey: true, bubbles: true,
  }));
  assert.equal(document.querySelector('.ev-screenshot-pending'), null, 'Ctrl+O cannot bypass the disabled button');

  const addFileButtons = document.querySelectorAll('[data-action="add-file"]');
  assert.ok(addFileButtons.length >= 2, 'the end toolbox and file row toolbox expose + file');
  for (const button of addFileButtons) {
    assert.equal(button.disabled, true);
    assert.match(button.title, /File attachments require File System Access/);
  }

  const fileRow = document.querySelector('.ev-file');
  const rename = fileRow.querySelector('[data-action="rename-file"]');
  const deleteFile = fileRow.querySelector('[data-action="delete"]');
  assert.equal(rename.disabled, true);
  assert.match(rename.title, /Renaming requires File System Access/);
  assert.equal(deleteFile.disabled, true);
  assert.match(deleteFile.title, /Deleting attachments requires File System Access/);

  // .scratch/remove-screenshot-copy-tool: a screenshot has no copy tool, so
  // fallback mode has no screenshot copy to disable and no tooltip to explain.
  assert.ok(document.querySelectorAll('.ev-screenshot').length >= 2, 'asset and inline screenshots both present');
  for (const screenshot of document.querySelectorAll('.ev-screenshot')) {
    assert.ok(screenshot.querySelector('[data-action="delete"]'), 'the shot renders its toolbox');
    assert.equal(screenshot.querySelector('[data-action="copy"]'), null,
      'no copy tool to disable, for a named or an inline screenshot');
  }
});

// .scratch/auto-save/02 (spec D6, first grey reason): the control is shown even in a browser that
// can never offer it, so the author finds the missing feature and its reason instead of hunting for
// it — and the reason sits in the tooltip, exactly as every other control here explains itself.
test('unsupported browsers grey the Auto-save control and say why', () => {
  const { document } = unsupportedBrowserApp();
  const controls = document.querySelectorAll('#auto-save-toggle');

  assert.equal(controls.length, 1, 'the toolbar shows the control once, even where it cannot work');
  const control = controls[0];
  assert.equal(control.type, 'checkbox', 'the same checkbox the supported browser gets');
  assert.equal(control.checked, false, 'off, and not merely unavailable');
  assert.equal(control.disabled, true, 'greyed, so the author cannot reach for it');
  assert.equal(control.title,
    'Auto-save requires a Chromium-based browser with File System Access',
    'and the tooltip says exactly why (D6, verbatim)');
  control.click();
  assert.equal(control.checked, false, 'a greyed control does not come on to a click');

  assert.equal(document.getElementById('save-btn').disabled, true,
    'the control arriving changes nothing about the Save button next to it');
});

test('the shared toolbox updates disabled states for the selected file and asset screenshot', () => {
  const { document, window } = unsupportedBrowserApp();
  const fileRow = document.querySelector('.ev-file');
  dispatchContextMenu(window, fileRow.querySelector('a'));

  let palette = document.querySelector('#evidence > .ev-section-palette');
  assert.equal(palette.querySelector('[data-action="delete"]').disabled, true);
  assert.match(palette.querySelector('[data-action="delete"]').title, /Deleting attachments requires File System Access/);

  const assetScreenshot = document.querySelector('.ev-screenshot');
  dispatchContextMenu(window, assetScreenshot.querySelector('img'));
  palette = document.querySelector('#evidence > .ev-section-palette');
  assert.equal(palette.querySelector('[data-action="copy"]'), null,
    'the toolbox over an asset screenshot carries no copy tool, disabled or otherwise');
  assert.equal(palette.querySelector('[data-action="rename-file"]').disabled, true);
  assert.match(palette.querySelector('[data-action="rename-file"]').title, /Renaming requires File System Access/);
});
