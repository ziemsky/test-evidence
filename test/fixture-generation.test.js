import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { appSource, loadApp } from './helpers.js';
import { SCREENS } from '../scripts/fixture-screens.js';
import { DOCUMENT_FILE } from '../scripts/create-test-document.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const expectedAssets = [
  'example-shop-order-204-after.png',
  'example-shop-order-204-before.png',
  'example-shop-order-204-confirmation.png',
  'example-shop-order-204.json',
];

// The two header fields every PNG carries: the signature, and the IHDR chunk
// that states the picture's pixel size.
function pngHeader(bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  assert.equal(bytes.subarray(12, 16).toString('latin1'), 'IHDR', 'the IHDR chunk comes first');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('the fixture command creates a populated HTML document with real assets beside it', () => {
  const output = mkdtempSync(path.join(tmpdir(), 'test-evidence-fixture-'));
  try {
    const run = spawnSync(process.execPath, ['scripts/create-test-document.js', output], {
      cwd: projectRoot,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);

    const html = readFileSync(path.join(output, DOCUMENT_FILE), 'utf8');
    const saved = new JSDOM(html).window.document;
    const assetsDir = path.join(output, 'assets');
    assert.deepEqual(readdirSync(assetsDir).sort(), expectedAssets);
    assert.equal(saved.querySelectorAll('#evidence .ev-section').length, 16);
    assert.equal(saved.querySelector('#evidence > .ev-doc-title .ev-doc-title-text').textContent,
      'SHOP-204 — Shopper applies a voucher and places an order');
    for (const type of [
      '.ev-doc-title',
      '.ev-title',
      '.ev-section',
      '.ev-comment',
      '.ev-property',
      '.ev-code',
      '.ev-file',
      '.ev-url',
      '.ev-shot-row',
      '.ev-screenshot',
    ]) {
      assert.ok(saved.querySelector(`#evidence ${type}`), `the sample represents ${type}`);
    }
    const screenshotRows = [...saved.querySelectorAll('#evidence .ev-shot-row')];
    assert.equal(screenshotRows.length, 1, 'the three sample images stay together in one row');
    assert.deepEqual([...screenshotRows[0].children].map((shot) => shot.dataset.size),
      ['small', 'small', 'small'], 'each sample image keeps its compact size');
    assert.deepEqual([...screenshotRows[0].children].map((shot) => shot.hasAttribute('data-standalone')),
      [false, false, true], 'the final image keeps its standalone layout');
    assert.equal(saved.querySelectorAll('#evidence .ev-screenshot').length, 3);
    assert.equal(saved.getElementById('example-btn'), null);
    assert.equal(saved.getElementById('example-menu'), null);
    for (const image of saved.querySelectorAll('#evidence img')) {
      assert.ok(image.getAttribute('src').startsWith('assets/'));
      assert.ok(existsSync(path.join(output, image.getAttribute('src'))));
    }
    for (const link of saved.querySelectorAll('#evidence .ev-file > a')) {
      assert.ok(existsSync(path.join(output, link.getAttribute('href'))));
    }
    const receipt = JSON.parse(readFileSync(path.join(assetsDir, 'example-shop-order-204.json'), 'utf8'));
    assert.deepEqual(
      [receipt.orderId, receipt.itemsSubtotal, receipt.voucherCode, receipt.discount, receipt.delivery, receipt.total, receipt.status],
      ['ORD-204', '50.00', 'SPRING10', '5.00', '3.50', '48.50', 'confirmed'],
      'the attached order receipt agrees with the worked example',
    );
    // The three sample screenshots are PNG, not SVG: the app's copy action is
    // PNG-only, so the demo has to show pictures that can actually be copied.
    // Each one is the render of its mock screen at its declared pixel size.
    for (const screen of SCREENS) {
      const bytes = readFileSync(path.join(assetsDir, screen.file));
      assert.deepEqual(pngHeader(bytes), { width: screen.width, height: screen.height },
        `${screen.file} is the PNG this repo's mock screen renders at`);
    }

    const opened = loadApp(html).document;
    assert.equal(opened.querySelectorAll('#evidence .ev-section').length, 16);
    assert.ok(opened.querySelector('#evidence .ev-screenshot .ev-controls'));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('the shipped document boots empty and carries no sample content or Examples menu', () => {
  const source = appSource();
  const opened = loadApp(source).document;
  assert.equal(opened.querySelectorAll('#evidence .ev-section').length, 0);
  assert.equal(opened.getElementById('example-btn'), null);
  assert.equal(opened.getElementById('example-menu'), null);
});

test('the fixture command refuses to overwrite the tracked test-evidence.html', () => {
  const before = appSource();
  const run = spawnSync(process.execPath, ['scripts/create-test-document.js', '.'], {
    cwd: projectRoot,
    encoding: 'utf8',
  });

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Choose an output directory other than the project root/);
  assert.equal(appSource(), before);
});
