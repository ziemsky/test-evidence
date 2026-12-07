// The three mock screens the demo document's screenshots are rendered from.
//
// The demo's sample pictures are PNG files (PNG is the one image format the app
// writes every screenshot in), and
// PNG bytes are nobody's idea of an editable fixture. What is editable lives
// here: three plain HTML pages that imitate the staging storefront the SHOP-204
// example walks through — the basket before the voucher, the basket with
// SPRING10 applied, and the confirmation for ORD-204. Every figure on them is
// the figure the demo document states in its own Test data section.
//
// `npm run fixture:screens` renders these pages in the shared headless Chromium
// and rewrites test/fixtures/default-content/assets/*.png.
//
// This module never touches a browser: it only describes the screens, so the
// checks in test/fixture-screens.test.js can read them as text.

import { createHash } from 'node:crypto';

export const SCREEN_SCALE = 2;

// A rendered PNG carries this note about where it came from, which is what lets
// a check tell a current render from a stale one: PNG bytes are not diffable and
// nobody looks at them, so an edited screen with an unrepainted screenshot
// beside it is otherwise invisible.
export const SCREEN_SOURCE_KEYWORD = 'Fixture screen source';

export function sourceStamp(html) {
  return createHash('sha256').update(html).digest('hex');
}

const FONT = '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif';

const STYLE = `
  * { box-sizing: border-box; }
  /* The capture box is the page: no scrollbars, and nothing that could spill
     past the viewport edge and get chopped out of the picture. */
  html, body { margin: 0; overflow: hidden; }
  body {
    font-family: ${FONT};
    font-size: 13px;
    line-height: 1.45;
    color: #1f2328;
    background: #eceef1;
    -webkit-font-smoothing: antialiased;
  }
  .chrome {
    display: flex; align-items: center; gap: 10px;
    height: 34px; padding: 0 12px;
    background: #e2e5e8; border-bottom: 1px solid #cfd3d7;
  }
  .chrome .dot { width: 9px; height: 9px; border-radius: 50%; background: #c3c8cd; }
  .chrome .addr {
    flex: 1; display: flex; align-items: center; gap: 7px;
    height: 22px; padding: 0 10px;
    background: #fff; border: 1px solid #cfd3d7; border-radius: 11px;
    font-size: 11px; color: #6b7178; white-space: nowrap; overflow: hidden;
  }
  .chrome .lock {
    font-size: 9px; letter-spacing: .06em; color: #55606b;
    border: 1px solid #c3c8cd; border-radius: 3px; padding: 1px 4px;
  }
  .chrome .stamp { font-size: 11px; color: #7b8188; font-variant-numeric: tabular-nums; }
  .stage { padding: 14px 18px 18px; }
  .masthead {
    display: flex; align-items: baseline; justify-content: space-between;
    padding-bottom: 10px; border-bottom: 1px solid #dcdfe3;
  }
  .brand { font-size: 15px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
  .masthead nav { font-size: 12px; color: #5b6168; }
  .masthead nav .basket { color: #1f2328; font-weight: 700; }
  .staging {
    display: inline-block; margin-left: 8px; padding: 1px 5px;
    font-size: 9px; letter-spacing: .1em; text-transform: uppercase;
    color: #8a5a12; background: #fbf0d9; border: 1px solid #e6d3ab; border-radius: 3px;
  }
  h1 { margin: 14px 0 2px; font-size: 19px; font-weight: 700; }
  .subline { margin: 0 0 12px; font-size: 12px; color: #6b7178; }
  .card {
    background: #fff; border: 1px solid #d8dbe0; border-radius: 7px;
    padding: 13px 15px 14px; box-shadow: 0 1px 2px rgba(16, 24, 40, .05);
  }
  .card + .card { margin-top: 10px; }
  .card h2 { margin: 0 0 10px; font-size: 12px; font-weight: 700; letter-spacing: .06em;
    text-transform: uppercase; color: #55606b; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 5px 0; vertical-align: top; font-size: 12.5px; }
  td.qty, td.amount { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  td.qty { color: #6b7178; width: 68px; }
  td.amount { width: 86px; }
  tr.item + tr.item td { border-top: 1px solid #eceef1; }
  .sku { display: block; font-size: 11px; color: #7b8188; }
  .voucher { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
  .field {
    flex: 1; height: 28px; padding: 0 9px;
    background: #fff; border: 1px solid #c9ced4; border-radius: 5px;
    font-size: 12.5px; color: #1f2328;
  }
  .field.empty { color: #9aa0a7; }
  .field.filled { border-color: #1f2328; font-weight: 700; letter-spacing: .08em; }
  .button {
    height: 28px; padding: 0 12px; border: 1px solid #1f2328; border-radius: 5px;
    background: #1f2328; color: #fff; font-size: 12px; font-weight: 700;
  }
  .hint { margin-top: 7px; font-size: 11.5px; color: #7b8188; }
  .applied {
    display: inline-block; margin-top: 7px; padding: 2px 7px;
    font-size: 11px; font-weight: 700; color: #14562f;
    background: #e6f4ea; border: 1px solid #b7d9c2; border-radius: 4px;
  }
  .totals { margin-top: 12px; border-top: 1px solid #d8dbe0; padding-top: 8px; }
  .totals tr td { padding: 3px 0; font-size: 12.5px; }
  .totals .credit { color: #14562f; }
  .totals .total td { padding-top: 8px; font-size: 15px; font-weight: 700; }
  .cta {
    display: flex; align-items: center; justify-content: space-between;
    margin-top: 12px; padding: 11px 14px;
    background: #14562f; border-radius: 6px; color: #fff;
    font-size: 13.5px; font-weight: 700;
  }
  .cta .price { font-variant-numeric: tabular-nums; }
  .confirm { display: flex; gap: 12px; align-items: flex-start; }
  .tick {
    flex: none; width: 30px; height: 30px; border-radius: 50%;
    background: #14562f; color: #fff; font-size: 17px; font-weight: 700;
    text-align: center; line-height: 30px;
  }
  dl { margin: 0; }
  dl div { display: flex; justify-content: space-between; gap: 14px; padding: 4px 0; }
  dl div + div { border-top: 1px solid #eceef1; }
  dt { font-size: 12.5px; color: #6b7178; }
  dd { margin: 0; font-size: 12.5px; text-align: right; font-variant-numeric: tabular-nums; }
  dd.total { font-weight: 700; }
`;

function screen({ title, address, stamp, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="chrome">
  <span class="dot"></span><span class="dot"></span><span class="dot"></span>
  <span class="addr"><span class="lock">STAGING</span>${address}</span>
  <span class="stamp">${stamp}</span>
</div>
<div class="stage">
  <div class="masthead">
    <span class="brand">Example Shop</span>
    <nav>Alex Morgan<span class="staging">Sandbox payments</span></nav>
  </div>
${body}
</div>
</body>
</html>
`;
}

const ITEM_ROWS = `
      <tr class="item">
        <td>Canvas backpack<span class="sku">SKU-BAG-24</span></td>
        <td class="qty">1 × £24.00</td>
        <td class="amount">£24.00</td>
      </tr>
      <tr class="item">
        <td>Stoneware mug<span class="sku">SKU-MUG-26</span></td>
        <td class="qty">1 × £26.00</td>
        <td class="amount">£26.00</td>
      </tr>`;

function basketScreen({ stamp, voucherApplied }) {
  return screen({
    title: 'Example Shop — basket',
    address: 'staging.example-shop.example/checkout/basket/BASKET-204',
    stamp,
    body: `  <h1>Checkout</h1>
  <p class="subline">Basket BASKET-204 &middot; 2 items &middot; signed in as CUS-204</p>
  <div class="card">
    <h2>Order summary</h2>
    <table>
      <tbody>${ITEM_ROWS}
      </tbody>
    </table>
    <div class="voucher">
      <span class="field ${voucherApplied ? 'filled' : 'empty'}">${voucherApplied ? 'SPRING10' : 'Enter voucher code'}</span>
      <span class="button">${voucherApplied ? 'Remove' : 'Apply'}</span>
    </div>
    ${voucherApplied
      ? '<span class="applied">SPRING10 applied &middot; 10% off items</span>'
      : '<p class="hint">SPRING10 &mdash; 10% off items, minimum spend £40.00</p>'}
    <table class="totals">
      <tbody>
        <tr><td>Items subtotal</td><td class="amount">£50.00</td></tr>
        ${voucherApplied ? '<tr><td>Voucher SPRING10</td><td class="amount credit">−£5.00</td></tr>\n        ' : ''}        <tr><td>Delivery</td><td class="amount">£3.50</td></tr>
        <tr class="total"><td>Total</td><td class="amount">${voucherApplied ? '£48.50' : '£53.50'}</td></tr>
      </tbody>
    </table>
    <div class="cta"><span>Place order</span><span class="price">${voucherApplied ? '£48.50' : '£53.50'}</span></div>
  </div>`,
  });
}

const CONFIRMATION = screen({
  title: 'Example Shop — order confirmed',
  address: 'staging.example-shop.example/orders/ORD-204',
  stamp: '2026-09-14 14:31:26',
  body: `  <div class="confirm">
    <span class="tick">✓</span>
    <div>
      <h1>Order ORD-204 confirmed</h1>
      <p class="subline">Paid £48.50 with sandbox authorization AUTH-204 &middot; basket BASKET-204</p>
    </div>
  </div>
  <div class="card">
    <h2>Receipt</h2>
    <table>
      <tbody>${ITEM_ROWS}
      </tbody>
    </table>
    <dl>
      <div><dt>Items subtotal</dt><dd>£50.00</dd></div>
      <div><dt>Voucher SPRING10</dt><dd>−£5.00</dd></div>
      <div><dt>Delivery</dt><dd>£3.50</dd></div>
      <div><dt>Total paid</dt><dd class="total">£48.50</dd></div>
      <div><dt>Payment authorization</dt><dd>AUTH-204 — approved (sandbox)</dd></div>
      <div><dt>Delivery to</dt><dd>Alex Morgan, 14 High Street, Exampleton</dd></div>
      <div><dt>Order record</dt><dd>example.org/orders/ORD-204</dd></div>
    </dl>
  </div>`,
});

// One screen of the storefront as a capture target, laid out in the same box as
// its neighbours and painted at the shared scale: `cssWidth`/`cssHeight` is the
// viewport it is laid out in, `scale` the device pixel ratio it is captured at,
// and `width`/`height` the pixel size of the PNG it renders to.
function captured(file, html) {
  const cssWidth = 660;
  const cssHeight = 560;
  return {
    file,
    cssWidth,
    cssHeight,
    scale: SCREEN_SCALE,
    width: cssWidth * SCREEN_SCALE,
    height: cssHeight * SCREEN_SCALE,
    html,
  };
}

// The demo's screenshots, in document order; `file` is the asset name the demo
// document references.
export const SCREENS = [
  captured('example-shop-order-204-before.png', basketScreen({ stamp: '2026-09-14 14:28:47', voucherApplied: false })),
  captured('example-shop-order-204-after.png', basketScreen({ stamp: '2026-09-14 14:30:03', voucherApplied: true })),
  captured('example-shop-order-204-confirmation.png', CONFIRMATION),
];
