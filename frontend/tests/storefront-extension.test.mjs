import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { Liquid } from 'liquidjs';

let browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
});
after(async () => { await browser?.close(); });

async function fixture(t, markup = '') {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('https://store.test/**', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><body>${markup}</body>`,
  }));
  await page.goto('https://store.test/products/test');
  return {
    page, errors,
    load: name => page.addScriptTag({ path: fileURLToPath(new URL(`../extensions/pdpbuilder/assets/${name}.js`, import.meta.url)) }),
  };
}

test('delivery estimator: distinct tags, late section and reconnect', async t => {
  const tag = n => `<delivery-estimator-${n} class="de-fe"><div class="de-fe__step"><i data-date-target></i></div><div data-service-accordion><button data-service-toggle="a">toggle</button><div data-service-content="a"></div></div></delivery-estimator-${n}>`;
  const { page, errors, load } = await fixture(t, tag('one') + tag('two'));
  await load('delivery-estimator');
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), tag('three'));
  await page.locator('delivery-estimator-three').dispatchEvent('shopify:section:load');
  await load('delivery-estimator');
  const dates = await page.locator('[data-date-target]').allTextContents();
  assert.deepEqual(errors, []);
  assert.ok(dates.length === 3 && dates.every(Boolean));
  const estimator = page.locator('delivery-estimator-one');
  await estimator.evaluate(el => { el.remove(); document.body.append(el); });
  await estimator.locator('button').click();
  assert.equal(await estimator.locator('button').getAttribute('aria-expanded'), 'true');
});

const tiers = [
  { discountType: 'percentage', discountPercentage: 25, discountBadge: 'Offre spéciale' },
  { discountType: 'flat', flatAmount: 3.75, discountBadge: 'Lieblingsangebot' },
  { discountType: 'specificPrice', specificPrice: 12.35, discountBadge: 'Prix du lot' },
  { discountType: 'bogo', buyX: 2, getYFree: 1, showDiscountBadge: false },
  { discountType: 'percentage', discountValue: 0, discountBadge: '99% OFF' },
  { discountType: 'specificPrice', specificPrice: 0, showDiscountBadge: false },
];
function renderBundle(unitPrice) {
  const liquid = new Liquid();
  liquid.registerFilter('asset_url', file => `/assets/${file}`);
  liquid.registerFilter('money', cents => (Number(cents) / 100).toFixed(2));
  const template = readFileSync(new URL('../extensions/pdpbuilder/blocks/bundle.liquid', import.meta.url), 'utf8').split(/{%-?\s*schema/)[0];
  return liquid.parseAndRenderSync(template, {
    block: { id: 'price-test' }, product: { id: 1, selected_or_first_available_variant: { id: 10, price: unitPrice, available: true } },
    shop: { metafields: { roarr_bundle: { bundles: { value: { bundles: [{ id: 'offer', productSelectionType: 'global',
      quantityDiscountTiers: tiers.map(t => ({ quantity: 2, showDiscountBadge: true, ...t })) }] } } } } },
  }).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
}

for (const legacy of [false, true]) {
  test(`bundle variant pricing: ${legacy ? 'legacy markup' : 'rendered Liquid attributes'} with localized or absent badges`, async t => {
    let markup = renderBundle(1000);
    if (legacy) {
      markup = markup.replace(/ data-(?:discount-value|flat-cents|specific-price-cents)="[^"]*"/g, '')
        .replace('99% OFF', 'Sin descuento');
    }
    const { page, errors, load } = await fixture(t, `<select name="id"><option value="10">First</option><option value="11">Second</option><option value="12">Third</option></select>${markup}`);
    const values = () => page.locator('.bundle-option-price').allTextContents();
    assert.deepEqual(await values(), ['15.00', '16.25', '12.35', '20.00', '20.00', '0.00']);
    await page.evaluate(() => { window.Shopify = { variants: [{ id: 10, price: 1000 }, { id: 11, price: 400 }, { id: 12, price: 2000 }] }; });
    await load('bundle-quantity-update');
    assert.deepEqual(await values(), ['15.00', '16.25', '12.35', '20.00', '20.00', '0.00']);
    // The theme can announce an ID before it knows the price.
    await page.evaluate(() => {
      for (const detail of [{ variantId: 11 }, { variantId: 11, price: 400 }])
        document.dispatchEvent(new CustomEvent('variantChanged', { detail }));
    });
    assert.deepEqual(await values(), ['6.00', '4.25', '8.00', '8.00', '8.00', '0.00']);
    await load('bundle-variant-detector');
    await page.evaluate(() => window.addEventListener('bundle:variant-changed', e => { window.detected = e.detail.variantPrice; }));
    await page.locator('select').selectOption('12');
    await page.waitForFunction(() => window.detected === 2000);
    assert.deepEqual(await values(), ['30.00', '36.25', '12.35', '40.00', '40.00', '0.00']);
    assert.deepEqual(await page.locator('.bundle-option').evaluateAll(options => options.map(o =>
      Number(o.querySelector('.bundle-option-savings:not([style*="display: none"])')?.dataset.saveCents || 0)
    )), [1000, 375, 2765, 2000, 0, 4000]);
    // Theme event is authoritative even when its select has not been rerendered yet.
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 13, price: 99 } })));
    await page.waitForFunction(() => window.detected === 99);
    assert.deepEqual(await values(), ['1.49', '0.00', '1.98', '1.98', '1.98', '0.00']);
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 14, price: 0 } })));
    await page.waitForFunction(() => window.detected === 0);
    assert.deepEqual(await values(), Array(6).fill('0.00'));
    assert.deepEqual(errors, []);
  });
}

test('legacy badge-only tiers retain percentage, flat and specific-price behavior', async t => {
  const { page, load, errors } = await fixture(t, `<div class="bundle-save-container" data-current-variant-id="1" data-product-id="1" data-current-variant-price="1000">
    ${[['percentage', '10,5 % de réduction'], ['flat', 'Flat $2.50 OFF'], ['specificPrice', '$4.25']].map(([type, badge]) =>
      `<div class="bundle-option" data-discount-type="${type}" data-quantity="2"><span class="bundle-option-discount">${badge}</span><div class="bundle-option-price"></div></div>`
    ).join('')}</div>`);
  await load('bundle-quantity-update');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 2, price: 500 } })));
  assert.deepEqual(await page.locator('.bundle-option-price').allTextContents(), ['8.95', '7.50', '4.25']);
  assert.deepEqual(errors, []);
});

for (const [asset, root, item] of [
  ['image-gallery', 'tae-image-gallery', 'tae-image-gallery-slide'],
  ['four-blocks', 'tae-four-blocks', 'tae-four-blocks-item'],
]) {
  test(`${asset}: late insert, duplicate scripts, unload, same-node reload`, async t => {
    const markup = `<section class="${root}"><div data-carousel><div data-track style="display:flex;position:relative">${Array.from({ length: 4 }, () => `<div class="${item}" style="min-width:100px">slide</div>`).join('')}</div><div data-dots></div><button data-next>next</button></div></section>`;
    const { page, errors, load } = await fixture(t);
    await load(asset);
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), markup);
    const track = page.locator('[data-track]');
    await page.waitForFunction(() => !!document.querySelector('[data-track]').style.transform, null, { timeout: 1500 });
    await load(asset);
    await page.locator('section').dispatchEvent('shopify:section:load');
    const next = asset === 'image-gallery' ? page.locator('[data-index="1"]') : page.locator('[data-next]');
    await next.click();
    assert.match(await track.evaluate(el => el.style.transform), /-100(%|px)/);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('resize'));
      const el = document.querySelector('section');
      el.dispatchEvent(new CustomEvent('shopify:section:unload', { bubbles: true }));
      el.remove();
      window.old = el;
      el.querySelector('[data-track]').style.transform = 'none';
    });
    await page.waitForTimeout(300); // allow a previously scheduled 250ms resize to fire
    assert.equal(await page.evaluate(() => old.querySelector('[data-track]').style.transform), 'none');
    await page.evaluate(() => { document.body.append(old); old.dispatchEvent(new CustomEvent('shopify:section:load', { bubbles: true })); });
    await next.click();
    assert.match(await track.evaluate(el => el.style.transform), /-100(%|px)/);
    await page.locator('[data-carousel]').evaluate(el => { el.innerHTML = el.innerHTML; });
    await next.click();
    assert.match(await track.evaluate(el => el.style.transform), /-100(%|px)/);
    assert.deepEqual(errors, []);
  });
}

const form = `<form id="buy-now-form-test"><input name="id" value="10"><input name="quantity" value="1"><button type="button" class="tae-buy-now-quantity-plus">+</button><button name="add" class="tae-add-to-cart-submit">Add</button><button id="buy">Buy</button></form>`;
for (const failure of ['http', 'network', 'malformed']) {
  test(`buy button: ${failure} rejection stays put; retry only adds once`, async t => {
    const { page, errors, load } = await fixture(t, `<div id="shopify-section-header"><header>Cart</header></div>${form}`);
    await load('buy-now-button');
    await load('buy-now-button');
    let attempts = 0;
    await page.route('**/cart/add.js', async route => {
      assert.deepEqual(route.request().postDataJSON(), { id: '22', quantity: 2 });
      if (++attempts === 1) {
        if (failure === 'network') return route.abort();
        return failure === 'http' ? route.fulfill({ status: 422, json: { description: 'Sold out' } }) : route.fulfill({ body: 'not JSON' });
      }
      return route.fulfill({ json: { id: 22 } });
    });
    let headerAttempts = 0;
    await page.route('**/test?section_id=header', route => { headerAttempts++; return route.fulfill({ status: 503 }); });
    await page.evaluate(html => {
      document.querySelector('form').outerHTML = html;
      document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 22 } }));
      window.updates = 0;
      document.addEventListener('cart:updated', () => window.updates++);
    }, form);
    await page.locator('.tae-buy-now-quantity-plus').click();
    await page.locator(failure === 'http' ? '#buy' : '[name=add]').click();
    await page.locator('[role=alert]').waitFor({ timeout: 1500 });
    assert.ok(await page.locator('[role=alert]').textContent());
    assert.equal(await page.evaluate(() => window.updates), 0);
    await page.evaluate(() => {
      const form = document.querySelector('form');
      form.requestSubmit(form.querySelector('[name=add]'));
      form.requestSubmit(form.querySelector('[name=add]'));
    });
    await page.waitForFunction(() => window.updates === 1, null, { timeout: 1500 });
    assert.equal(await page.locator('[name=add]').isEnabled(), true);
    assert.equal(attempts, 2);
    assert.equal(headerAttempts, 1);
    assert.equal(page.url(), 'https://store.test/products/test');
    assert.deepEqual(errors, []);
  });
}

test('frequently bought: two script copies, failed add, successful retry', async t => {
  const { page, load, errors } = await fixture(t);
  await load('frequently-bought');
  await load('frequently-bought');
  let requests = 0;
  await page.route('**/cart/add.js', route => {
    assert.deepEqual(route.request().postDataJSON(), { items: [{ id: 33, quantity: 2 }] });
    return ++requests === 1 ? route.fulfill({ status: 422, json: {} }) : route.fulfill({ json: { items: [{ id: 33 }] } });
  });
  await page.evaluate(() => {
    document.body.innerHTML = `<div class="fbt-widget-wrapper"><div class="fbt-card" data-variant-id="33"><div class="fbt-qty-control"><input class="fbt-qty-input" value="1"><button class="fbt-qty-btn plus">+</button></div><button class="fbt-add-btn"><span class="txt">Add</span><span class="loader"></span></button></div></div>`;
    window.added = [];
    document.addEventListener('cart:item-added', e => window.added.push(e.detail.item.id));
  });
  await page.locator('.plus').click();
  assert.equal(await page.locator('input').inputValue(), '2');
  await page.locator('.fbt-add-btn').click();
  await page.getByText('Error', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.added), []);
  await page.locator('.fbt-add-btn').click();
  await page.getByText('Added', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.added), [33]);
  assert.equal(requests, 2);
  assert.deepEqual(errors, []);
});

test('buy now: localized successful add proceeds to checkout', async t => {
  const { page, load, errors } = await fixture(t, form);
  await page.evaluate(() => { window.Shopify = { routes: { root: '/fr/' } }; });
  await load('buy-now-button');
  let adds = 0;
  await page.route('**/fr/cart/add.js', route => { adds++; return route.fulfill({ json: { id: 10 } }); });
  await page.locator('#buy').click();
  await page.waitForURL('**/fr/checkout');
  assert.equal(adds, 1);
  assert.deepEqual(errors, []);
});

test('bundle reload applies quantity and prices without replacing theme controls or retaining registry entries', async t => {
  const { page, load, errors } = await fixture(t, '<form action="/cart/add"><input name="id" value="10"><input name="quantity" value="1"></form>');
  await page.evaluate(() => {
    window.BUNDLE_DATA = { bundles: [{ id: 'foreign' }] };
    window.themeInput = document.querySelector('[name=id]');
  });
  for (const asset of ['bundle-styles', 'bundle-variant-detector', 'bundle-quantity-update']) await load(asset);
  assert.ok(await page.evaluate(() => themeInput === document.querySelector('[name=id]')));
  const markup = '<section class="bundle-save-container" data-bundle-type="discounted" data-bundle-id="b" data-product-id="1" data-current-variant-id="10" data-current-variant-price="100"><div class="bundle-option" data-quantity="2"><input type="radio" class="bundle-quantity-radio" checked><span class="bundle-option-price"></span></div></section>';
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), markup);
  const bundle = page.locator('section');
  await bundle.dispatchEvent('shopify:section:load');
  await bundle.dispatchEvent('shopify:block:select');
  assert.equal(await page.locator('[name=quantity]').inputValue(), '2');
  assert.equal(await page.locator('.bundle-option-price').textContent(), '2.00');
  assert.deepEqual(await page.evaluate(() => BUNDLE_DATA.bundles.map(b => b.id)), ['foreign', 'b']);
  await bundle.evaluate(el => { window.old = el; el.remove(); });
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 99 } })));
  assert.deepEqual(await page.evaluate(() => [old.dataset.currentVariantId, BUNDLE_DATA.bundles.length]), ['10', 1]);
  await page.evaluate(() => document.body.append(old));
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('variantChanged', { detail: { variantId: 22, price: 250 } })));
  assert.equal(await page.locator('.bundle-option-price').textContent(), '5.00');
  assert.deepEqual(errors, []);
});

test('late product details selection updates the actual variant submitted by the theme', async t => {
  const { page, load, errors } = await fixture(t, '<form action="/cart/add"><input type="hidden" name="id" value="10"></form>');
  await load('product-details');
  await load('product-details');
  await page.evaluate(() => {
    window.events = 0;
    document.addEventListener('variantChanged', () => window.events++);
    document.body.insertAdjacentHTML('beforeend', '<div class="tae-product-details"><button class="tae-product-details-variant-btn" data-variant-id="22">Blue</button></div>');
  });
  await page.getByText('Blue').click();
  assert.deepEqual(await page.evaluate(() => [new FormData(document.querySelector('form')).get('id'), events]), ['22', 1]);
  assert.deepEqual(errors, []);
});

test('before/after ignores detached drags; impact dials animate after insertion', async t => {
  const { page, load, errors } = await fixture(t);
  for (const name of ['before-after', 'impact-stat']) { await load(name); await load(name); }
  await page.evaluate(() => {
    document.body.innerHTML = '<div data-ba-container style="width:200px"><i data-ba-over></i><i data-ba-divider></i><i data-ba-handle></i></div><div class="impact"><div class="impact__dial" data-percent="47"><svg class="impact__svg"><circle class="impact__track"/><circle class="impact__progress"/></svg><span class="impact__dial-text"></span></div></div>';
  });
  const slider = page.locator('[data-ba-container]');
  await slider.dispatchEvent('mousedown', { clientX: 58 });
  assert.equal(await page.locator('[data-ba-over]').evaluate(el => el.style.getPropertyValue('--split')), '25%');
  await slider.evaluate(el => { window.old = el; el.remove(); });
  await page.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50 })));
  assert.equal(await page.evaluate(() => old.querySelector('[data-ba-over]').style.getPropertyValue('--split')), '25%');
  await page.waitForFunction(() => document.querySelector('.impact__dial-text').textContent === '47%', null, { timeout: 3000 });
  assert.deepEqual(errors, []);
});
