(function () {
  if (window.__roarrBuyButton) return;
  window.__roarrBuyButton = true;
  const formSelector = 'form[id^="buy-now-form-"]';
  const pending = new WeakSet();

  /**
   * Resolves the theme header section_id for Shopify's Section Rendering API (?section_id=…).
   * Reads the live DOM: header is wrapped in #shopify-section-{section_id}.
   */
  function getHeaderSectionId() {
    /** Dawn / Horizon / Sense / Craft / Spotlight-style themes and common third-party patterns */
    var headerSelectors = [
      'header',
      '[role="banner"]',
      '#header',
      '#Header',
      '#SiteHeader',
      '#site-header',
      '#main-header',
      '#MainHeader',
      '.site-header',
      '.main-header',
      '.shopify-section-header',
      '[data-header]',
      '[data-main-header]',
      '[data-section-type="header"]',
      '[data-shopify="header"]',
      'sticky-header',
      'shopify-header',
      '.header-wrapper',
      '.header__wrapper',
      '.header--wrapper',
      '.header-group',
      '.header-section',
      '.shopify-section-group-header-group',
      '.header',
    ];
    var section = null;
    for (var h = 0; h < headerSelectors.length; h++) {
      var headerEl = document.querySelector(headerSelectors[h]);
      if (!headerEl) {
        continue;
      }
      section = headerEl.closest('[id^="shopify-section-"]');
      if (section && section.id) {
        return section.id.replace(/^shopify-section-/, '');
      }
    }
    var nodes = document.querySelectorAll('[id^="shopify-section-"]');
    for (var i = 0; i < nodes.length; i++) {
      var sid = nodes[i].id.replace(/^shopify-section-/, '');
      if (/header/i.test(sid)) {
        return sid;
      }
    }
    return null;
  }

  function replaceSectionFromFetchedHtml(sectionId, htmlString) {
    var wrapperId = 'shopify-section-' + sectionId;
    var parser = new DOMParser();
    var doc = parser.parseFromString(htmlString, 'text/html');
    var incoming = doc.getElementById(wrapperId);
    var current = document.getElementById(wrapperId);
    if (incoming && current) {
      current.innerHTML = incoming.innerHTML;
      return true;
    }
    incoming = doc.querySelector('[id^="shopify-section-"]');
    if (incoming && current) {
      current.innerHTML = incoming.innerHTML;
      return true;
    }
    return false;
  }

  function setAddToCartLoading(button, loading) {
    if (!button || !button.classList || !button.classList.contains('tae-add-to-cart-submit')) {
      return;
    }
    if (loading) {
      button.classList.add('tae-add-to-cart-submit--loading');
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    } else {
      button.classList.remove('tae-add-to-cart-submit--loading');
      button.disabled = false;
      button.setAttribute('aria-busy', 'false');
    }
  }

  function fetchAndReplaceHeaderSection() {
    var sectionId = getHeaderSectionId();
    if (!sectionId) {
      return Promise.resolve(false);
    }
    var url = new URL(window.location.href);
    url.searchParams.set('section_id', sectionId);
    return fetch(url.toString(), {
      credentials: 'same-origin',
      headers: { Accept: 'text/html' },
    })
      .then(function (res) {
        if (!res.ok) {
          throw new Error('Section fetch failed');
        }
        return res.text();
      })
      .then(function (html) {
        return replaceSectionFromFetchedHtml(sectionId, html);
      })
      .catch(function () {
        return false;
      });
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('.tae-buy-now-quantity-minus, .tae-buy-now-quantity-plus');
    const input = button?.closest(formSelector)?.querySelector('input[name="quantity"]');
    if (!input) return;
    event.preventDefault();
    const step = button.classList.contains('tae-buy-now-quantity-plus') ? 1 : -1;
    input.value = Math.max(1, (parseInt(input.value, 10) || 1) + step);
  });
  document.addEventListener('change', ({target}) => {
    if (target.matches(`${formSelector} input[name="quantity"]`)) {
      target.value = Math.max(1, parseInt(target.value, 10) || 1);
    }
  });
  document.addEventListener('variantChanged', ({detail}) => {
    if (detail?.variantId) document.querySelectorAll(`${formSelector} input[name="id"]`)
      .forEach(input => { input.value = detail.variantId; });
  });

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches(formSelector) || event.defaultPrevented) return;
    event.preventDefault();
    if (pending.has(form)) return;
    pending.add(form);
    const button = event.submitter;
    const adding = button?.classList.contains('tae-add-to-cart-submit');
    const root = window.Shopify?.routes?.root || '/';
    let alert = form.querySelector('[data-roarr-cart-error]');
    if (alert) alert.remove();
    setAddToCartLoading(button, true);
    try {
      const data = new FormData(form);
      const response = await fetch(root + 'cart/add.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id: data.get('id'), quantity: Math.max(1, parseInt(data.get('quantity'), 10) || 1) }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.description || 'Could not add this item to your cart.');
      }
      const item = await response.json().catch(() => null);
      if (!item || !(item.id || item.items?.length)) {
        throw new Error('Could not confirm the add. Check your cart before retrying.');
      }
    } catch (error) {
      alert = document.createElement('p');
      alert.dataset.roarrCartError = '';
      alert.setAttribute('role', 'alert');
      alert.textContent = error instanceof TypeError ? 'Could not confirm the add. Check your cart before retrying.' : error.message;
      form.append(alert);
      pending.delete(form);
      setAddToCartLoading(button, false);
      return;
    }
    // The add succeeded. A header refresh failure must never prompt a second add.
    try {
      if (!adding) window.location.assign(root + 'checkout');
      else {
        await fetchAndReplaceHeaderSection();
        document.dispatchEvent(new CustomEvent('cart:updated', { bubbles: true }));
      }
    } finally {
      pending.delete(form);
      setAddToCartLoading(button, false);
    }
  });
})();

