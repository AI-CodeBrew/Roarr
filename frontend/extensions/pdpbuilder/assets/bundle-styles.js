/**
 * Bundle Styles - Injects CSS variables for bundle UI from data attributes
 */
(function () {
  if (window.__roarrBundleStyles) return;
  window.__roarrBundleStyles = true;
  const owned = new Map();
  function unregister(container) {
    const previous = owned.get(container);
    if (!previous) return;
    const index = previous.list.indexOf(previous.entry);
    if (index >= 0) previous.list.splice(index, 1);
    owned.delete(container);
  }
  function register(container, entry) {
    unregister(container);
    const list = window.BUNDLE_DATA?.bundles;
    if (!Array.isArray(list)) return;
    list.push(entry);
    owned.set(container, { list, entry });
  }
  const DEFAULT_PRIMARY = { r: 163, g: 78, b: 78 };
  const DEFAULT_BADGE = { r: 245, g: 158, b: 11 };
  const DEFAULT_LIMITED_OFFER = { r: 17, g: 24, b: 39 };
  const DEFAULT_TIER_NAME = { r: 51, g: 51, b: 51 };
  const DEFAULT_TIER_FILL = { r: 255, g: 255, b: 255 };

  function hexToRgb(hex, fallback) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return m
      ? {
          r: parseInt(m[1], 16),
          g: parseInt(m[2], 16),
          b: parseInt(m[3], 16),
        }
      : fallback || DEFAULT_PRIMARY;
  }

  function initDiscountedBundles() {
    const containers = document.querySelectorAll(
      '.bundle-save-container[data-bundle-type="discounted"]'
    );
    containers.forEach((container) => {
      const primaryColor =
        container.getAttribute('data-primary-color') || '#a34e4e';
      const badgeColor =
        container.getAttribute('data-most-popular-badge-color') || '#F59E0B';
      const limitedOfferBadgeColor =
        container.getAttribute('data-limited-offer-badge-color') || '#111827';
      const tierNameColor =
        container.getAttribute('data-tier-name-color') || '#333333';
      const tierCardFillColor =
        container.getAttribute('data-tier-card-fill-color') || '#FFFFFF';
      const cornerRoundness =
        parseInt(container.getAttribute('data-corner-roundness'), 10) || 9;
      const breathingSpace =
        parseInt(container.getAttribute('data-breathing-space'), 10) || 14;

      const rgb = hexToRgb(primaryColor, DEFAULT_PRIMARY);
      const badgeRgb = hexToRgb(badgeColor, DEFAULT_BADGE);
      const limitedOfferRgb = hexToRgb(
        limitedOfferBadgeColor,
        DEFAULT_LIMITED_OFFER
      );
      const tierNameRgb = hexToRgb(tierNameColor, DEFAULT_TIER_NAME);
      const tierFillRgb = hexToRgb(tierCardFillColor, DEFAULT_TIER_FILL);

      container.style.setProperty('--bundle-primary-color', primaryColor);
      container.style.setProperty(
        '--bundle-primary-color-rgb',
        `${rgb.r},${rgb.g},${rgb.b}`
      );
      container.style.setProperty(
        '--bundle-corner-roundness',
        `${cornerRoundness}px`
      );
      container.style.setProperty(
        '--bundle-breathing-space',
        `${breathingSpace}px`
      );
      container.style.setProperty(
        '--bundle-most-popular-badge-color',
        badgeColor
      );
      container.style.setProperty(
        '--bundle-most-popular-badge-color-rgb',
        `${badgeRgb.r},${badgeRgb.g},${badgeRgb.b}`
      );
      container.style.setProperty(
        '--bundle-limited-offer-badge-color',
        limitedOfferBadgeColor
      );
      container.style.setProperty(
        '--bundle-limited-offer-badge-color-rgb',
        `${limitedOfferRgb.r},${limitedOfferRgb.g},${limitedOfferRgb.b}`
      );
      container.style.setProperty('--bundle-tier-name-color', tierNameColor);
      container.style.setProperty(
        '--bundle-tier-name-color-rgb',
        `${tierNameRgb.r},${tierNameRgb.g},${tierNameRgb.b}`
      );
      container.style.setProperty(
        '--bundle-tier-card-fill-color',
        tierCardFillColor
      );
      container.style.setProperty(
        '--bundle-tier-card-fill-color-rgb',
        `${tierFillRgb.r},${tierFillRgb.g},${tierFillRgb.b}`
      );

      if (window.BUNDLE_DATA) {
        register(container, {
          id: container.getAttribute('data-bundle-id'),
          type: 'discounted',
          productId: container.getAttribute('data-product-id'),
          variantId: container.getAttribute('data-current-variant-id'),
          variantPrice: parseInt(
            container.getAttribute('data-current-variant-price') || '0',
            10
          ),
          styleSettings: {
            primaryColor,
            cornerRoundness,
            breathingSpace,
            mostPopularBadgeColor: badgeColor,
            limitedOfferBadgeColor,
            tierNameColor,
            tierCardFillColor,
          },
        });
      }
    });
  }

  function initUpsellingBundles() {
    const containers = document.querySelectorAll(
      '.bundle-box[data-bundle-type="upselling"]'
    );
    containers.forEach((container) => {
      const primaryColor =
        container.getAttribute('data-primary-color') || '#a34e4e';
      const rgb = hexToRgb(primaryColor, DEFAULT_PRIMARY);

      container.style.setProperty('--bundle-primary-color', primaryColor);
      container.style.setProperty(
        '--bundle-primary-color-rgb',
        `${rgb.r},${rgb.g},${rgb.b}`
      );

      if (window.BUNDLE_DATA) {
        register(container, {
          id: container.getAttribute('data-bundle-id'),
          type: 'upselling',
          productId: container.getAttribute('data-product-id'),
          variantId: container.getAttribute('data-current-variant-id'),
          variantPrice: parseInt(
            container.getAttribute('data-current-variant-price') || '0',
            10
          ),
        });
      }
    });
  }

  function init() {
    for (const container of owned.keys()) if (!container.isConnected) unregister(container);
    initDiscountedBundles();
    initUpsellingBundles();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  ['shopify:section:load', 'shopify:block:select'].forEach(function (evt) {
    document.addEventListener(evt, init);
  });
  document.addEventListener('shopify:section:unload', e => {
    for (const container of owned.keys()) if (e.target.contains(container)) unregister(container);
  });
  const selector = '.bundle-save-container, .bundle-box';
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
      node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))
    ))) init();
  }).observe(document, { childList: true, subtree: true });
})();
