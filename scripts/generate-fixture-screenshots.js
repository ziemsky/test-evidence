// Render the demo's mock screens into test/fixtures/default-content/assets/*.png.
//
// The demo document's three sample screenshots are PNG (SPEC §9's copy action is
// PNG-only), and their source of truth is scripts/fixture-screens.js. This script
// paints those screens and overwrites the committed asset files:
//
//   npm run fixture:screens
//
//   npm run fixture:screens
//
// Each picture is stamped with the digest of the page it was painted from, which
// is what lets a check tell a current render from a stale one.
//
// Like every Chromium consumer in this repo it takes its page from openPage() in
// test/browser.js — the one shared headless Chromium — instead of spawning its
// own, which is what the docs/testing.md rule about leaked process trees is for.
// Run with `node scripts/generate-fixture-screenshots.js`.

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCREENS, SCREEN_SOURCE_KEYWORD, sourceStamp } from './fixture-screens.js';
import { writeTextChunk } from './png-text-chunk.js';
import { evaluateExpression, openPage } from '../test/browser.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const assetsDir = path.join(projectRoot, 'test/fixtures/default-content/assets');

async function render(screen) {
  const page = await openPage({ width: screen.cssWidth, height: screen.cssHeight });
  try {
    // The screen's own box, captured at its own device pixel ratio, so the PNG
    // is exactly `screen.width` × `screen.height` with no page scroll in it.
    await page.client.send('Emulation.setDeviceMetricsOverride', {
      width: screen.cssWidth,
      height: screen.cssHeight,
      deviceScaleFactor: screen.scale,
      mobile: false,
    });

    // A file:// URL rather than a data: one, so the page loads like any other
    // document and the fonts settle the same way.
    const scratch = mkdtempSync(path.join(tmpdir(), 'fixture-screen-'));
    const htmlPath = path.join(scratch, `${screen.file.replace(/\.png$/, '')}.html`);
    try {
      writeFileSync(htmlPath, screen.html);
      await page.client.send('Page.navigate', { url: `file://${htmlPath}` });
      // Loaded, fonts settled, and the screen itself on the page — an empty or
      // half-parsed document would capture as a blank plate.
      const loaded = await evaluateExpression(page.client, `(async () => {
        const deadline = Date.now() + 10000;
        for (;;) {
          if (document.readyState === 'complete' && document.fonts.status === 'loaded'
            && document.querySelectorAll('.chrome .addr, .stage h1').length === 2) return true;
          if (Date.now() > deadline) return false;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      })()`);
      if (!loaded) throw new Error(`${screen.file} never finished laying out`);

      const { data } = await page.client.send('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(data, 'base64');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    await page.close();
  }
}

for (const screen of SCREENS) {
  // The picture carries the digest of the page it was painted from, so a check
  // can tell this render from an older one (see test/fixture-screens.test.js).
  const png = writeTextChunk(await render(screen), SCREEN_SOURCE_KEYWORD, sourceStamp(screen.html));
  const target = path.join(assetsDir, screen.file);
  writeFileSync(target, png);
  console.log(`${path.relative(projectRoot, target)}: ${screen.width}×${screen.height}, ${png.length} bytes`);
}
