import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDocument, DOCUMENT_FILE } from '../scripts/create-test-document.js';
import { openPage, wait } from './browser.js';

// 0105 follow-up: in the populated fixture the third screenshot is authored
// standalone. A standalone shot in a row is a CSS GRID container whose
// image and drag handle share one grid area, so the handle's top/left inset
// resolves against the GRID AREA, not the item's padding box. The handle
// must still sit 2px inside the image's rendered top-left corner. This is a
// real-layout check: jsdom cannot evaluate grid geometry.
// Run with `npm run test:chromium:handles`; the jsdom suite stays portable.

const fixtureDir = createTestDocument(mkdtempSync(join(tmpdir(), 'test-evidence-fixture-')));
const appPath = join(fixtureDir, DOCUMENT_FILE);

// One shared headless Chromium for every Chromium test — see ./browser.js.
const page = await openPage({ width: 1280, height: 500 });
const client = page.client;

try {
  await client.send('Page.navigate', { url: `file://${appPath}` });
  await wait(300);

  const handles = await page.evaluate(async () => {
    // Wait until all three fixture images have rendered.
    const deadline = Date.now() + 10_000;
    for (;;) {
      const shots = [...document.querySelectorAll('#evidence .ev-screenshot')];
      if (shots.length >= 3 && shots.every((s) => {
        const image = s.querySelector('img');
        return image && image.complete && image.naturalWidth > 0;
      })) break;
      if (Date.now() > deadline) throw new Error('fixture screenshots did not render');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // Let load handlers and a paint settle.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    return [...document.querySelectorAll('#evidence .ev-screenshot')].map((shot, index) => {
      const image = shot.querySelector(':scope > img.ev-img').getBoundingClientRect();
      const handle = shot.querySelector(':scope > .ev-drag-handle').getBoundingClientRect();
      return {
        index: index + 1,
        standalone: shot.hasAttribute('data-standalone'),
        leftOffset: handle.left - image.left,
        topOffset: handle.top - image.top,
      };
    });
  });

  assert.equal(handles.length, 3, 'the fixture has three screenshots');
  assert.equal(handles[2].standalone, true, 'the third fixture screenshot is standalone');
  for (const shot of handles) {
    assert.ok(
      Math.abs(shot.leftOffset - 2) < 1 && Math.abs(shot.topOffset - 2) < 1,
      `screenshot ${shot.index} (standalone=${shot.standalone}) handle is 2px inside the image top-left corner, got (${shot.leftOffset}, ${shot.topOffset})`,
    );
  }

  console.log('ok — fixture drag handles align to the image top-left corner');
} finally {
  // Drops this test's tab and its throwaway browser context; the browser
  // itself stays up for the next test.
  await page.close();
  rmSync(fixtureDir, { recursive: true, force: true });
}
