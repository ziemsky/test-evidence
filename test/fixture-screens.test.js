import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { SCREENS, SCREEN_SOURCE_KEYWORD, sourceStamp } from '../scripts/fixture-screens.js';
import { readTextChunk } from '../scripts/png-text-chunk.js';

// The demo document's screenshots are PNG (the app's copy action is PNG-only), so
// their legibility cannot be checked from the fixture's text. What can be checked
// is the source they are rendered from: the mock storefront screens in
// scripts/fixture-screens.js have to say the same things the SHOP-204 demo says in
// words, they have to be the screens the demo actually points at, and the
// committed pictures have to be renders of them rather than older ones.

function textOf(html) {
  return new JSDOM(html).window.document.body.textContent.replace(/\s+/g, ' ');
}

const screens = Object.fromEntries(SCREENS.map((screen) => [screen.file, textOf(screen.html)]));

test('the demo references exactly the three mock screens, and they are all PNG', () => {
  const document = readFileSync(new URL('./fixtures/default-content/main.html', import.meta.url), 'utf8');
  const sources = [...document.matchAll(/<img class="ev-img"[^>]*src="assets\/([^"]+)"/g)].map((match) => match[1]);

  assert.deepEqual(sources, SCREENS.map((screen) => screen.file),
    'every mock screen is used by the demo, in document order');
  assert.ok(sources.every((name) => name.endsWith('.png')),
    'the sample screenshots are PNG, the only format the copy action accepts');
});

test('the basket screen before the voucher matches the demo data', () => {
  const text = screens['example-shop-order-204-before.png'];

  for (const stated of ['BASKET-204', 'CUS-204', 'Canvas backpack', 'SKU-BAG-24', 'Stoneware mug',
    'SKU-MUG-26', '£24.00', '£26.00', '£50.00', '£3.50', 'SPRING10', '£40.00']) {
    assert.ok(text.includes(stated), `the basket before the voucher shows ${stated}`);
  }
  assert.ok(text.includes('Enter voucher code'), 'the voucher field is still empty');
  assert.ok(text.includes('£53.50'), 'the total is the undiscounted £53.50');
  assert.ok(!text.includes('£48.50'), 'nothing is discounted yet');
});

test('the basket screen after the voucher matches the demo data', () => {
  const text = screens['example-shop-order-204-after.png'];

  assert.ok(text.includes('SPRING10 applied'), 'the voucher reads as applied');
  assert.ok(text.includes('10% off items'), 'with the discount rule the demo states for SPRING10');
  assert.ok(text.includes('−£5.00'), 'the £5.00 discount is a line of its own');
  assert.ok(text.includes('£48.50'), 'the total is the discounted £48.50');
  assert.ok(!text.includes('£53.50'), 'the undiscounted total is gone');
});

test('the confirmation screen matches the demo data', () => {
  const text = screens['example-shop-order-204-confirmation.png'];

  for (const stated of ['ORD-204', 'AUTH-204', 'BASKET-204', 'SPRING10', '£48.50', '£50.00',
    '£3.50', 'Alex Morgan', '14 High Street, Exampleton', 'example.org/orders/ORD-204']) {
    assert.ok(text.includes(stated), `the confirmation shows ${stated}`);
  }
  assert.ok(text.includes('confirmed'), 'and states the order is confirmed');
});

test('each committed screenshot is a render of the screen it is filed as', () => {
  for (const screen of SCREENS) {
    const png = readFileSync(new URL(`./fixtures/default-content/assets/${screen.file}`, import.meta.url));

    assert.equal(readTextChunk(png, SCREEN_SOURCE_KEYWORD), sourceStamp(screen.html),
      `${screen.file} is stale — repaint it with \`npm run fixture:screens\` and commit the result`);
  }
});

test('no screen invents a figure the demo document does not state', () => {
  const document = textOf(readFileSync(new URL('./fixtures/default-content/main.html', import.meta.url), 'utf8'));

  for (const [name, text] of Object.entries(screens)) {
    for (const amount of new Set(text.match(/£\d+\.\d{2}/g) ?? [])) {
      assert.ok(document.includes(amount), `${name} shows ${amount}, which the demo document never mentions`);
    }
  }
});
