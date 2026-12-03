/**
 * Bundle Variant Detector
 * Uses comprehensive variant selector patterns from pumper.js to detect variant changes
 * and update bundle displays accordingly
 */
(function () {
  'use strict';

  // Prevent multiple initializations
  if (window.BUNDLE_VARIANT_DETECTOR_INITIALIZED) {
    return;
  }
  window.BUNDLE_VARIANT_DETECTOR_INITIALIZED = true;

  // Variant selector patterns from pumper.js
  const VARIANT_SELECTOR_PATTERNS = [
    // Direct variant selectors
    'select[name="id"]',
    'input[name="id"]',
    'input[type="radio"][name^="options"]',
    '[data-variant-id]',
    '[data-product-variant]',
    '[name="id"][value]',
    'input[type="radio"][name*="variant"]',
    'select[data-variant-selector]',
    '.product-form__input--dropdown select',
    '.tae-product-details-variant-btn',
    // Additional patterns from pumper.js default_variants_tags
    '.variant-wrapper select',
    '.variant-picker__form select',
    '.variant-option__select-wrapper select',
    '.product-variant__container input',
    '.option-selectors input',
    'options-selection fieldset input',
    'variant-picker__option-values input',
    '.product__selectors fieldset input',
    '.product-form__option-selector input',
    '.product-form__option input',
    '.form__selectors input',
    '.swatch_options input',
    'variant-radios fieldset input',
    'variant-selects fieldset input',
    '.product-form__input.product-form__input--pills input',
    '.product-form__input--dropdown select',
    'variant-button input',
    '.block-swatch-list input',
    'variant-selection select',
    'block-variant-picker fieldset input',
    'product-variant-selector input',
    '.swatch-items-wrapper input',
    '.swatch.selectors input',
    '.variant-wrapper fieldset input',
    'product-variants select',
    '.radio-wrapper.js.product-form__item fieldset input',
    'fieldset .variant-picker__option-values input',
    'fieldset select',
    '.product-form__controls-group select',
    '.selector-wrapper select',
    '.product-option-selector input',
    '.option-selector input',
    '.variant-input-wrap input',
    '.radio__fieldset input',
    '.product-form__option input',
    '.product__option select',
    '.swatch-options input',
    '.product-options select',
    '.single-option-selector',
    '.f8pr-variant-selection select',
    '.best-custom-product-options select',
    '.ProductForm__Variants input',
    'variant-radios-detail fieldset input',
    'variant-picker fieldset input',
    'div[data-product-option] fieldset input',
    '.selector-wrapper .single-option-radio input'
  ];

  // Variant parent containers to watch for clicks
  const VARIANT_CLICK_SELECTORS = [
    '[data-variant-id]',
    '[data-product-variant]',
    '[data-option-value]',
    '.swatch',
    '.variant-input',
    '.variant-option',
    '.product-option',
    '.color-swatch',
    '.option-selector__btns button',
    '.m-product-option--content',
    '.block-swatch',
    '.swatch-element',
    '.variant-picker__option-values label',
    '.product-form__input label'
  ];

  /**
   * Get current selected variant ID from various sources
   */
  function getCurrentVariantId() {

    // Try to get from select[name="id"]
    const variantSelect = document.querySelector('select[name="id"]');
    if (variantSelect && variantSelect.value) {
            return variantSelect.value;
    }

    // Try to get from checked radio input[name="id"]
    const variantRadio = document.querySelector('input[name="id"]:checked');
    if (variantRadio && variantRadio.value) {
            return variantRadio.value;
    }

    // Try to get from URL parameter
    const urlParams = new URLSearchParams(window.location.search);
    const variantParam = urlParams.get('variant');
    if (variantParam) {
            return variantParam;
    }

    // Try to get from product-details selected variant button (handles custom variant selector)
    const selectedVariantBtn = document.querySelector('.tae-product-details-variant-btn.is-selected');
    if (selectedVariantBtn) {
      const variantId = selectedVariantBtn.getAttribute('data-variant-id');
      if (variantId) {
                return variantId;
      }
    }

    // Try to get from product form
    const productForm = document.querySelector('form[action*="/cart/add"]');
    if (productForm) {
      const formVariantInput = productForm.querySelector('input[name="id"]:checked, select[name="id"], input[type="hidden"][name="id"]');
      if (formVariantInput && formVariantInput.value) {
                return formVariantInput.value;
      }
    }

    // Try to get from Shopify theme variant object
    if (window.Shopify && window.Shopify.variants) {
      const selectedVariant = window.Shopify.variants.find(v => v.selected);
      if (selectedVariant) {
                return String(selectedVariant.id);
      }
    }

    return document.querySelector('[data-variant-id]')?.getAttribute('data-variant-id') || null;
  }

  // Cache for product data to avoid repeated fetches
  let productDataCache = null;
  let productHandleCache = null;

  /**
   * Get variant price from Shopify product data
   * Now fetches from product JSON endpoint if needed
   */
  async function getVariantPrice(variantId) {
    if (!variantId) {
            return null;
    }


    // Try to get from Shopify theme variant object
    if (window.Shopify && window.Shopify.variants) {
      const variant = window.Shopify.variants.find(v => String(v.id) === String(variantId));
      if (variant && variant.price != null) {
                return variant.price;
      }
    }

    // Try to get from variant element data attributes
    const id = CSS.escape(String(variantId));
    const variantElement = document.querySelector(`[data-variant-id="${id}"][data-price], [data-variant-id="${id}"][data-variant-price], [value="${id}"][data-price], [value="${id}"][data-variant-price]`);
    if (variantElement) {
      const price = variantElement.getAttribute('data-price') || variantElement.getAttribute('data-variant-price');
      if (price) {
        const priceInt = parseInt(price);
                return priceInt;
      }
    }

    // Try to get from product JSON cache
    if (productDataCache) {
      const variant = productDataCache.variants?.find(v => String(v.id) === String(variantId));
      if (variant && variant.price != null) {
                return variant.price;
      }
    }

    // Try to get from window.productJson
    if (window.productJson) {
      const variant = window.productJson.variants?.find(v => String(v.id) === String(variantId));
      if (variant && variant.price != null) {
                return variant.price;
      }
    }

    // Fetch from product JSON endpoint
    try {
      // Get product handle from BUNDLE_DATA or try to extract from page
      let productHandle = null;

      if (window.BUNDLE_DATA && window.BUNDLE_DATA.productHandle) {
        productHandle = window.BUNDLE_DATA.productHandle;
              } else {
        // Try to extract from URL or page
        const urlMatch = window.location.pathname.match(/\/products\/([^\/]+)/);
        if (urlMatch) {
          productHandle = urlMatch[1];
                  } else {
          // Try to get from meta tag or data attribute
          const productHandleMeta = document.querySelector('meta[property="product:handle"], [data-product-handle]');
          if (productHandleMeta) {
            productHandle = productHandleMeta.getAttribute('content') || productHandleMeta.getAttribute('data-product-handle');
                      }
        }
      }

      if (!productHandle) {
                return null;
      }

      // Use cached product data if handle matches
      if (productHandleCache === productHandle && productDataCache) {
                const variant = productDataCache.variants?.find(v => String(v.id) === String(variantId));
        if (variant && variant.price != null) {
                    return variant.price;
        }
      }

      // Fetch product data from JSON endpoint
      const response = await fetch('/products/' + productHandle + '.js');

      if (!response.ok) {
                return null;
      }

      const productData = await response.json();

      // Cache the product data
      productDataCache = productData;
      productHandleCache = productHandle;

      // Find the selected variant
      const selectedVariant = productData.variants?.find(v => String(v.id) === String(variantId));

      if (selectedVariant) {

        if (selectedVariant.price != null) {
          // Shopify product JSON returns price in cents as a number
          const price = typeof selectedVariant.price === 'number' ? selectedVariant.price : parseInt(selectedVariant.price);
                    return price;
        } else {
                  }
      } else {
                      }
    } catch (error) {
            return null;
    }

        return null;
  }

  /**
   * Handle variant change
   */
  let timer, revision = 0;
  function handleVariantChange(event) {
    const detail = event?.detail?.variant || event?.detail;
    const announcedId = detail?.variantId || detail?.id;
    const request = ++revision;
    clearTimeout(timer);
    timer = setTimeout(async () => {

      const variantId = announcedId ? String(announcedId).split('/').pop() : getCurrentVariantId();
      if (!variantId) return;

      const variantPrice = (announcedId ? detail.price ?? detail.variantPrice : null) ?? await getVariantPrice(variantId);
      if (request !== revision) return;

      document.querySelectorAll('.bundle-box').forEach(box => {
        box.setAttribute('data-current-variant-id', variantId);
      });

      // Dispatch custom event for other scripts
      const eventDetail = { variantId, variantPrice };
      // Quantity bundles own price, strikethrough and savings rendering.
      document.dispatchEvent(new CustomEvent('bundle:variant-changed', {
        bubbles: true, detail: eventDetail
      }));
    }, 50);
  }

  /**
   * Setup variant change listeners
   */
  function setupVariantListeners() {

    // Theme controls retain their original nodes, state and listeners on reload.
    const changeSelector = VARIANT_SELECTOR_PATTERNS.join(',');
    const clickSelector = [...VARIANT_CLICK_SELECTORS, ...VARIANT_SELECTOR_PATTERNS.filter(s => /button|btn/.test(s))].join(',');
    document.addEventListener('change', event => {
      if (event.target.matches(changeSelector)) handleVariantChange();
    }, true);
    document.addEventListener('click', event => {
      if (event.target.closest(clickSelector)) handleVariantChange();
    }, true);

    // 3. Listen for URL changes (variant parameter)
    let lastVariant = new URLSearchParams(window.location.search).get('variant');

    const urlObserver = new MutationObserver(() => {
      const currentVariant = new URLSearchParams(window.location.search).get('variant');
      if (currentVariant !== lastVariant) {
        lastVariant = currentVariant;
        handleVariantChange();
      }
    });
    urlObserver.observe(document, { childList: true, subtree: true });

    // 4. Listen for popstate (browser back/forward)
    window.addEventListener('popstate', handleVariantChange);

    // 5. Intercept history.pushState and history.replaceState
    ['pushState', 'replaceState'].forEach(fn => {
      const orig = history[fn];
      history[fn] = function () {
        const ret = orig.apply(this, arguments);
        handleVariantChange();
        return ret;
      };
    });

    // 6. Listen for custom variant change events
    const customEvents = ['variantChanged', 'variant:change', 'shopify:variant:change'];
    customEvents.forEach(eventName => {
      document.addEventListener(eventName, handleVariantChange);
    });

    // 7. Listen for Shopify theme variant change events
    if (window.Shopify && window.Shopify.onVariantChange) {
      const originalOnVariantChange = window.Shopify.onVariantChange;
      window.Shopify.onVariantChange = function (...args) {
        const result = originalOnVariantChange.apply(this, args);
        handleVariantChange();
        return result;
      };
    }
  }

  /**
   * Initialize variant detector
   */
  function init() {
    setupVariantListeners();
    handleVariantChange();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
