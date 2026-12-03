(function() {
  if (window.__roarrDeliveryEstimator) return;
  window.__roarrDeliveryEstimator = true;
  class DeliveryEstimator extends HTMLElement {
    connectedCallback() {
      this.renderDates();
      this.stagger();
      this.addEventListener('click', this.onToggle);
    }
    disconnectedCallback() {
      this.removeEventListener('click', this.onToggle);
    }
    renderDates() {
      const today = new Date();
      const formatDate = (dt) => {
        const opts = { month: 'short', day: 'numeric' };
        if (dt.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
        return dt.toLocaleDateString('en-US', opts);
      };

      const simpleLine = this.querySelector('.de-fe__simple-line');
      if (simpleLine) {
        const processingDays = parseInt(this.dataset.processingDays || '2', 10);
        const deliveryDaysAfter = parseInt(this.dataset.deliveryDaysAfter || '3', 10);
        const todayDate = new Date(today);
        const processingDate = new Date(today);
        processingDate.setDate(today.getDate() + processingDays);
        const deliveredDate = new Date(today);
        deliveredDate.setDate(today.getDate() + processingDays + deliveryDaysAfter);
        const todayEl = simpleLine.querySelector('[data-date-today]');
        const processingEl = simpleLine.querySelector('[data-date-processing]');
        const deliveredEl = simpleLine.querySelector('[data-date-delivered]');
        if (todayEl) todayEl.textContent = formatDate(todayDate);
        if (processingEl) processingEl.textContent = formatDate(processingDate);
        if (deliveredEl) deliveredEl.textContent = formatDate(deliveredDate);
        return;
      }

      const steps = this.querySelectorAll('.de-fe__step');
      steps.forEach(step => {
        const days = parseInt(step.dataset.days || '0', 10);
        const dt = new Date(today);
        dt.setDate(today.getDate() + days);
        const el = step.querySelector('[data-date-target]');
        if (el) el.textContent = formatDate(dt);
      });
    }
    stagger() {
      const wraps = this.querySelectorAll('.de-fe__iconWrap');
      wraps.forEach((w, i) => {
        w.style.animationDelay = (i * 0.18) + 's';
      });
    }

    onToggle(event) {
      const toggle = event.target.closest('[data-service-toggle]');
      const accordion = toggle?.closest('[data-service-accordion]');
      if (!accordion || !this.contains(accordion)) return;
      const toggles = accordion.querySelectorAll('[data-service-toggle]');
      const contents = accordion.querySelectorAll('[data-service-content]');
      const target = [...contents].find(node => node.dataset.serviceContent === toggle.dataset.serviceToggle);
      const open = target && !target.classList.contains('active');
      contents.forEach(node => node.classList.toggle('active', !!open && node === target));
      toggles.forEach(btn => {
        btn.setAttribute('aria-expanded', String(!!open && btn === toggle));
        btn.classList.toggle('is-active', !!open && btn === toggle);
      });
    }
  }

  // Initialize on DOM ready
  function initializeAll(root) {
    const estimators = root.matches?.('.de-fe') ? [root] : root.querySelectorAll('.de-fe');
    estimators.forEach(function(estimator) {
      const tagName = estimator.tagName.toLowerCase();
      if (tagName.startsWith('delivery-estimator-')) {
        // Define the custom element with the specific tag name if not already defined
        if (!customElements.get(tagName)) {
          customElements.define(tagName, class extends DeliveryEstimator {});
        }
      }
    });
  }

  initializeAll(document);
  new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || !node.isConnected) continue;
        initializeAll(node);
        const host = node.parentElement?.closest('.de-fe');
        if (host instanceof DeliveryEstimator) changed.add(host);
      }
    }
    // A previously registered tag can connect before its children are parsed.
    for (const host of changed) { host.renderDates(); host.stagger(); }
  }).observe(document, { childList: true, subtree: true });
  ['shopify:section:load', 'shopify:block:select'].forEach(function (evt) {
    document.addEventListener(evt, e => initializeAll(e.target));
  });
})();

