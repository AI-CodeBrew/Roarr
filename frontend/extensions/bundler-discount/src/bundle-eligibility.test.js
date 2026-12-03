import { describe, expect, it } from 'vitest';
import { cartLinesDiscountsGenerateRun } from './cart_lines_discounts_generate_run';

const main = 'gid://shopify/Product/1';
const gift = 'gid://shopify/Product/2';
const variant = id => id.replace('/Product/', '/ProductVariant/');
const line = (product, quantity) => ({
  id: product.replace('/Product/', '/CartLine/'),
  quantity,
  merchandise: { __typename: 'ProductVariant', id: variant(product), product: { id: product } },
  cost: { amountPerQuantity: { amount: '10' } },
  freeBundlesAttribute: product === gift ? { key: '_free_bundles', value: 'true' } : null,
});
const bundle = (isActive, percent = 15) => ({
  isActive, type: 'discounted', productSelectionType: 'include', productIds: [main],
  quantityDiscountTiers: [{ quantity: 2, discountType: 'percentage', discountPercentage: percent }],
  upsellItems: [{ upsellVariantId: variant(gift), upsellQuantity: 1, discountPercentage: 100 }],
});
const checkout = bundles => cartLinesDiscountsGenerateRun({
  cart: { lines: [line(main, 2), line(gift, 1)] },
  discount: { discountClasses: ['PRODUCT'] },
  shop: { metafield: { value: JSON.stringify({ bundles }) } },
}).operations;

describe('checkout bundle activation matches storefront Liquid', () => {
  for (const flag of [false, 0, 'false', '0']) {
    it(`excludes ${JSON.stringify(flag)} from both quantity and gift discounts`, () => {
      expect(checkout([bundle(flag)])).toEqual([]);
    });
  }

  for (const flag of [true, 1, 'true', '1', undefined, null, '']) {
    it(`keeps ${JSON.stringify(flag)} eligible, including legacy unspecified flags`, () => {
      const candidates = checkout([bundle(flag)])[0].productDiscountsAdd.candidates;
      expect(candidates.map(c => [c.targets[0].cartLine.id, c.value.percentage.value])).toEqual([
        [line(gift, 1).id, 100], [line(main, 2).id, 15],
      ]);
    });
  }

  it('does not let a newer inactive bundle supersede an eligible bundle', () => {
    const active = { ...bundle(true, 10), createdAt: '2026-01-01' };
    const inactive = { ...bundle('false', 90), createdAt: '2026-02-01' };
    expect(checkout([active, inactive])).toEqual(checkout([active]));
  });
});
