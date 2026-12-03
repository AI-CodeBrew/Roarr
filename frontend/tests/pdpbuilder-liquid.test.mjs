import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Liquid } from 'liquidjs';

const root = fileURLToPath(new URL('../extensions/pdpbuilder/', import.meta.url));
const read = file => readFileSync(path.join(root, file), 'utf8');
const files = readdirSync(path.join(root, 'blocks'));
const assets = new Set(readdirSync(path.join(root, 'assets')));
const engine = new Liquid({ strictFilters: true });
engine.registerFilter('asset_url', name => {
  assert.ok(assets.has(name), `Missing asset ${name}`);
  return `/assets/${name}`;
});
engine.registerFilter('image_url', image => { assert.ok(image?.src, 'Missing image'); return image.src; });
engine.registerFilter('money', cents => { assert.ok(Number.isFinite(Number(cents))); return `$${(cents / 100).toFixed(2)}`; });
engine.registerFilter('color_modify', color => color);
engine.registerFilter('json', value => JSON.stringify(value ?? null));
engine.registerFilter('placeholder_svg_tag', (_, cls) => `<svg class="${cls}"></svg>`);
engine.registerFilter('payment_button', () => '<button>Checkout</button>');
const image = { src: '/products/photo.jpg', alt: 'Product photo' };
const variant = { id: 1001, price: 2500, compare_at_price: 3000, available: true, option1: 'Small' };
const product = {
  id: 42, title: 'Configured product', url: '/products/configured', featured_image: image,
  description: 'Configured description', selected_or_first_available_variant: variant,
  variants: [variant, { ...variant, id: 1002, option1: 'Large' }],
  options_with_values: [{ name: 'Size', position: 1, values: ['Small', 'Large'] }],
  metafields: { roarr: { stats_section_heading: { value: 'Custom stats' },
    product_question_1: { value: 'Configured question' }, high_impacting_product_heading: { value: 'Custom heading' } } },
};
const offer = { id: 'offer', type: 'discounted', isActive: true, productSelectionType: 'global',
  quantityDiscountTiers: [{ title: 'Two items', quantity: 2, discountType: 'percentage', discountPercentage: 10 }] };
const shop = bundles => ({ metafields: { roarr_bundle: { bundles: { value: { bundles } } } } });
const blocks = new Map(files.map(file => {
  const src = read(`blocks/${file}`);
  const schemaTag = /\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/g;
  const matches = [...src.matchAll(schemaTag)];
  assert.equal(matches.length, 1, file);
  const schema = JSON.parse(matches[0][1]);
  // Shopify supplies these two tags; keep their Liquid bodies and branch logic intact.
  const body = src.replace(schemaTag, '').replace(/{%-?\s*form 'product', product,[^%]*?-?%}/g, '<form>')
    .replace(/{%-?\s*endform\s*-?%}/g, '</form>').replace(/{% style %}/g, '<style>').replace(/{% endstyle %}/g, '</style>');
  return [path.basename(file, '.liquid'), { schema, parsed: engine.parse(body), src }];
}));
function render(name, { pageProduct, editor = false, store = {}, configured = false, settings = {} } = {}) {
  const { schema, parsed } = blocks.get(name);
  const defaults = {};
  for (const setting of schema.settings || []) {
    if ('default' in setting) defaults[setting.id] = setting.default;
    if (configured && setting.type === 'image_picker') defaults[setting.id] = image;
    if (configured && setting.type === 'product_list') defaults[setting.id] = [product];
  }
  return engine.renderSync(parsed, { product: pageProduct, shop: store, request: { design_mode: editor },
    block: { id: 'test-123', shopify_attributes: 'data-test-block', settings: { ...defaults, ...settings } },
    routes: { all_products_collection_url: '/collections/all' } });
}

for (const name of blocks.keys()) {
  for (const [state, inputs] of [
    ['no product', {}], ['fresh product', { pageProduct: { ...product, metafields: {} } }],
    ['configured', { pageProduct: product, store: shop([offer]), configured: true }],
  ]) {
    for (const editor of [false, true]) {
      test(`${name}: ${state} in ${editor ? 'editor' : 'storefront'}`, () => {
        const html = render(name, { ...inputs, editor });
        assert.doesNotMatch(html, /Liquid (error|syntax error)|src=""|undefined|NaN/);
        if (name === 'app-embed') return assert.match(html, /<script>/);
        assert.match(html, /id="[^"]*test-123"/);
        assert.match(html, /data-test-block/);
        const body = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
        assert.ok(body.replace(/<[^>]+>/g, '').trim() || /<(svg|img)\b/.test(body), 'Block contains no customer-visible content');
        if (state === 'configured' && name === 'buy-now-button') assert.match(body, /<form>[\s\S]*Checkout/);
        if (state === 'configured' && name === 'frequently-bought') assert.match(body, /data-variant-id="1001"/);
        if (state === 'configured' && name === 'product-details') {
          assert.match(body, /Configured product/);
          const json = html.match(/data-product-variants-json>([\s\S]*?)<\/script>/)[1];
          assert.equal(JSON.parse(json).length, 2);
        }
        if (state === 'configured' && name === 'accordion') assert.match(body, /Configured question/);
        if (state === 'configured' && name === 'impact-stat') assert.match(body, /Custom stats/);
        if (state === 'configured' && name === 'heading-subheading') assert.match(body, /Custom heading/);
      });
    }
  }
}

test('only eligible, usable bundles initialize; empty states never initialize cart code', () => {
  const offers = (bundles, p = product) => render('bundle', { pageProduct: p, store: shop(bundles) });
  for (const rejected of [
    ...[false, 'false', 0, '0'].map(isActive => ({ ...offer, isActive })),
    { ...offer, productSelectionType: 'include', productIds: ['gid://shopify/Product/99'] },
    { ...offer, productSelectionType: 'exclude', productIds: ['gid://shopify/Product/42'] },
    { ...offer, quantityDiscountTiers: [] }, { ...offer, type: 'upselling' },
  ]) {
    assert.doesNotMatch(offers([rejected]), /bundle\.js|bundle-save-container|type="radio"/);
  }
  for (const pageProduct of [null, { ...product, selected_or_first_available_variant: { ...variant, available: false } }]) {
    assert.doesNotMatch(offers([offer], pageProduct), /bundle\.js|bundle-save-container/);
  }
  for (const valid of [
    offer, { ...offer, productSelectionType: 'include', productIds: ['gid://shopify/Product/42'] },
    { ...offer, productSelectionType: 'exclude', productIds: [99] },
    { ...offer, productSelectionType: undefined, scope: 'global', isActive: undefined },
  ]) assert.match(offers([valid]), /data-bundle-id="offer"/);
  assert.match(offers([{ ...offer, createdAt: '2025' }, { ...offer, createdAt: '2026', id: 'newer' }]), /data-bundle-id="newer"/);
  assert.doesNotMatch(offers([{ ...offer, createdAt: '2025' }, { ...offer, type: 'upselling', createdAt: '2026' }]), /bundle\.js/);
  const tier = fields => offers([{ ...offer, quantityDiscountTiers: [fields] }]);
  assert.match(tier({ discountType: 'bogo', buyX: 2, getYFree: 3 }), /data-quantity="5"[\s\S]*?\$50\.00[\s\S]*?\$125\.00/);
  assert.match(tier({ discountType: 'specificPrice', specificPrice: 40, quantity: 2 }), /\$40\.00/);
  assert.match(tier({ discountType: 'percentage', discountPercentage: 10, quantity: 2, showSavings: false }), /data-show-savings="false"[\s\S]*?\$45\.00/);
});

test('extension schemas, referenced assets and Shopify package limits', () => {
  assert.ok(files.length <= 30);
  const all = readdirSync(root, { recursive: true }).filter(file => statSync(path.join(root, file)).isFile());
  const bytes = files => files.reduce((total, file) => total + statSync(path.join(root, file)).size, 0);
  assert.ok(bytes(all) <= 10_000_000);
  assert.ok(bytes(all.filter(file => file.endsWith('.liquid'))) <= 100_000);
  const locales = all.filter(file => file.startsWith('locales/'));
  assert.ok(locales.length > 0 && locales.length <= 100);
  for (const file of locales) { assert.ok(bytes([file]) <= 15_000); JSON.parse(read(file)); }
  for (const [name, { schema, src }] of blocks) {
    assert.equal(schema.target, name === 'app-embed' ? 'body' : 'section');
    if (['bundle', 'buy-now-button', 'product-details'].includes(name)) assert.deepEqual(schema.enabled_on.templates, ['product']);
    const ids = (schema.settings || []).map(s => s.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `${name}: duplicate setting ID`);
    for (const s of schema.settings || []) {
      if (s.type === 'range') assert.ok(s.default >= s.min && s.default <= s.max && (s.default - s.min) % s.step === 0, s.id);
      if (s.type === 'select') assert.ok(s.options.some(o => o.value === s.default), s.id);
    }
    for (const file of [schema.javascript, schema.stylesheet, ...[...src.matchAll(/['"]([^'"\s]+)['"]\s*\|\s*asset_url/g)].map(m => m[1])].filter(Boolean)) {
      if (file !== '.svg') assert.ok(assets.has(file), `${name}: ${file}`);
    }
    for (const [tag] of src.matchAll(/<script\b[^>]*\bsrc=[^>]+>/g)) assert.match(tag, /\b(defer|async)\b/);
  }
  for (const option of blocks.get('product-details').schema.settings.find(s => s.id === 'icon_set').options) {
    render('product-details', { pageProduct: product, settings: { icon_set: option.value, show_features: true, features_text: 'a#b#c' } });
  }
});
