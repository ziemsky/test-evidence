import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { openPage, wait } from './browser.js';

// 0105 follow-up: the file row carries a "• " list marker as the row's first
// inline box (.ev-file::before, outside the underlined link per 0075/0076).
// That marker can never sit before an IN-FLOW handle, so the file handle is
// pinned out of flow in the gutter like the code and url handles — and must
// still land flush with the row's left edge, exactly like every other leaf
// row's handle. jsdom cannot evaluate layout; run under headless Chromium
// via CDP (`npm run test:chromium:file-handle`).

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// One shared headless Chromium for every Chromium test — see ./browser.js.
// The viewport this check needs is wider than the app's default column, so
// the leaf rows all exist side by side.
const page = await openPage({ width: 1280, height: 900 });
const client = page.client;

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);

  const rows = await page.evaluate(async () => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const files = [...document.querySelectorAll('#evidence .ev-file')];
      if (files.length && files.every((row) => row.querySelector(':scope > .ev-drag-handle'))) break;
      if (Date.now() > deadline) throw new Error('file rows did not appear');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    return [...document.querySelectorAll(
      '#evidence .ev-title, #evidence .ev-comment, #evidence .ev-code, ' +
      '#evidence .ev-property, #evidence .ev-file, #evidence .ev-url, #evidence .ev-shot-row',
    )].map((row) => {
      const handle = row.querySelector(':scope > .ev-drag-handle');
      if (!handle) return null;
      const rowBox = row.getBoundingClientRect();
      const handleBox = handle.getBoundingClientRect();
      return {
        kind: row.tagName.toLowerCase() + '.' + row.classList[0],
        leftOffset: Math.round((handleBox.left - rowBox.left) * 100) / 100,
        topOffset: Math.round((handleBox.top - rowBox.top) * 100) / 100,
      };
    }).filter(Boolean);
  });

  const fileRows = rows.filter((row) => row.kind === 'div.ev-file');
  assert.ok(fileRows.length, 'the fixture contains at least one file row');
  for (const row of rows) {
    assert.equal(
      row.leftOffset, 0,
      `${row.kind} drag handle is flush with the row's left edge, got ${row.leftOffset}px`,
    );
  }
  for (const row of fileRows) {
    assert.equal(
      row.topOffset, 0,
      `file row drag handle is flush with the row's top edge, got ${row.topOffset}px`,
    );
  }

  console.log(`ok — ${rows.length} leaf row handles flush with their rows; ` +
    `file row handle at (0, ${fileRows[0].topOffset})`);
} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
