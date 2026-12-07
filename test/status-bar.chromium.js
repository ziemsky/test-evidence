import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openPage, wait } from './browser.js';

const appPath = fileURLToPath(new URL('../test-evidence.html', import.meta.url));

// 0104: a dependency-free Chromium check that the toolbar carries no status
// displays and that a real save still reports itself through the console alone.
// Run with `npm run test:chromium:status`.
//
// A save completes asynchronously: the in-place path awaits acquireHandle() →
// showDirectoryPicker(), which rejects in headless Chromium, so the app falls
// back to switchToFallback() and saveDownload(). Only "Operation started: Save"
// lands in the click's own turn and the finished line arrives a tick later, so
// the check waits for that line instead of reading the log buffer synchronously.
// The timeout is an upper bound only — the poll returns as soon as the line is
// there, so a slow machine waits longer rather than failing.
const SAVE_DEADLINE_MS = 2000;
const POLL_INTERVAL_MS = 20;
const FINISHED_PREFIX = 'Operation finished: Save';
const FINISHED_DOWNLOAD = /^Operation finished: Save — success — Downloaded /;

// Read the page's captured log lines until the save logs finishing, or until the
// deadline passes and the assertion below can say what was missing.
async function waitUntilSaveFinished(page) {
  const deadline = Date.now() + SAVE_DEADLINE_MS;
  for (;;) {
    const logs = await page.evaluate(() => window.__logs.slice());
    if (logs.some((line) => line.startsWith(FINISHED_PREFIX))) return;
    if (Date.now() >= deadline) return;
    await wait(POLL_INTERVAL_MS);
  }
}

async function main() {
  // One shared headless Chromium for every Chromium test — see ./browser.js.
  const page = await openPage({ width: 1280, height: 600 });
  const client = page.client;

  try {
    await client.send('Page.navigate', { url: `file://${appPath}` });
    await wait(300);
    // The log capture and the status-display reader stay installed for the whole
    // operation, so the click, the asynchronous fallback save, and its finished
    // line all land in one buffer a later evaluation can read.
    const saveClick = await page.evaluate(() => {
      const statusIds = ['operation-status', 'mode-indicator', 'save-status'];
      window.__statusDisplays = () => statusIds.filter((id) => document.getElementById(id));
      window.__logs = [];
      window.console.log = (...parts) => window.__logs.push(parts.join(' '));

      const displaysBefore = window.__statusDisplays();
      const saveLabel = document.getElementById('save-btn').textContent;
      document.getElementById('save-btn').click();
      return {
        displaysBefore,
        // Still nothing in the click's own turn: the fallback save has not had
        // a turn to run, so this is where the started line has to already be.
        displaysAtClick: window.__statusDisplays(),
        logsAtClick: window.__logs.slice(),
        saveLabel,
      };
    });
    await waitUntilSaveFinished(page);
    const afterSave = await page.evaluate(() => ({
      logs: window.__logs.slice(),
      displays: window.__statusDisplays(),
    }));

    assert.deepEqual(saveClick.displaysBefore, [], 'no status display before the save');
    assert.deepEqual(saveClick.displaysAtClick, [], 'no status display in the click turn');
    assert.deepEqual(afterSave.displays, [], 'no status display after the save');
    assert.equal(saveClick.saveLabel, 'Save', 'the save button starts labelled Save');
    // The started line is bookkeeping done in the click's own turn, not part of
    // the save's asynchronous completion.
    assert.deepEqual(
      saveClick.logsAtClick,
      ['Operation started: Save'],
      'the click logs the started line synchronously',
    );
    const finishedLine = afterSave.logs.find((line) => line.startsWith(FINISHED_PREFIX));
    assert.ok(
      finishedLine,
      `the save logged no "${FINISHED_PREFIX}" line within ${SAVE_DEADLINE_MS} ms — ` +
        `captured console.log: ${JSON.stringify(afterSave.logs)}`,
    );
    assert.deepEqual(
      afterSave.logs,
      ['Operation started: Save', finishedLine],
      'a save logs exactly two lines, started then finished',
    );
    assert.match(finishedLine, FINISHED_DOWNLOAD);
    console.log('Chromium bottom status removal check passed');
  } finally {
    // Drops this test's tab and its throwaway browser context; the browser
    // itself stays up for the next test.
    await page.close();
  }
}

await main();
