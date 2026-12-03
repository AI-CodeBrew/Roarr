(function() {
  'use strict';
  if (window.__roarrBeforeAfter) return;
  window.__roarrBeforeAfter = true;
  const active = new Map();

  function initBeforeAfter() {
    const containers = document.querySelectorAll('[data-ba-container]');
    
    containers.forEach(container => {
      // Skip containers already wired up (re-runs after theme editor events)
      if (active.has(container)) return;

      const over = container.querySelector('[data-ba-over]');
      const divider = container.querySelector('[data-ba-divider]');
      const handle = container.querySelector('[data-ba-handle]');
      
      if (!over || !divider || !handle) return;
      const controller = new AbortController();
      const options = { signal: controller.signal };
      const touchOptions = { ...options, passive: false };
      let resizeTimeout;
      active.set(container, () => {
        controller.abort();
        clearTimeout(resizeTimeout);
        container.classList.remove('is-dragging');
        container.style.cursor = '';
        active.delete(container);
      });
      
      let isDragging = false;
      let startX = 0;
      let currentSplit = 50;
      
      // Get initial split from CSS variable or inline style
      function getInitialSplit() {
        const style = window.getComputedStyle(over);
        const splitValue = style.getPropertyValue('--split').trim();
        if (splitValue) {
          // Remove % sign if present
          const numValue = parseFloat(splitValue.replace('%', ''));
          if (!isNaN(numValue)) {
            return numValue;
          }
        }
        // Fallback: try to read from inline style
        const inlineStyle = over.getAttribute('style');
        if (inlineStyle) {
          const match = inlineStyle.match(/--split:\s*([\d.]+)%/);
          if (match) {
            return parseFloat(match[1]);
          }
        }
        return 50;
      }
      
      // Update split position
      function updateSplit(percent) {
        percent = Math.max(0, Math.min(100, percent));
        currentSplit = percent;
        
        // Update CSS variable
        over.style.setProperty('--split', percent + '%');
        
        // Update divider and handle position (no transitions)
        const containerWidth = container.offsetWidth;
        const dividerWidth = parseFloat(window.getComputedStyle(divider).width) || 2;
        const handleSize = parseFloat(window.getComputedStyle(handle).width) || 40;
        
        // Disable transitions for instant movement
        divider.style.transition = 'none';
        handle.style.transition = 'none';
        over.style.transition = 'none';
        
        divider.style.left = `calc(${percent}% - ${dividerWidth}px / 2)`;
        handle.style.left = `calc(${percent}% - ${handleSize}px / 2)`;
      }
      
      // Calculate split from mouse/touch position
      function getSplitFromEvent(e) {
        const rect = container.getBoundingClientRect();
        const x = (e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX) - rect.left;
        const percent = (x / rect.width) * 100;
        return percent;
      }
      
      // Mouse events
      function handleStart(e) {
        e.preventDefault();
        isDragging = true;
        startX = e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX;
        container.classList.add('is-dragging');
        container.style.cursor = 'ew-resize';
        handle.style.cursor = 'ew-resize';
      }
      
      function handleMove(e) {
        if (!isDragging) return;
        e.preventDefault();
        const percent = getSplitFromEvent(e);
        updateSplit(percent);
      }
      
      function handleEnd(e) {
        if (!isDragging) return;
        e.preventDefault();
        isDragging = false;
        container.classList.remove('is-dragging');
        container.style.cursor = '';
        handle.style.cursor = 'ew-resize';
      }
      
      // Attach event listeners to handle
      handle.addEventListener('mousedown', handleStart, options);
      handle.addEventListener('touchstart', handleStart, touchOptions);
      
      // Attach to document for mouse move/end (to handle dragging outside container)
      document.addEventListener('mousemove', handleMove, options);
      document.addEventListener('mouseup', handleEnd, options);
      document.addEventListener('touchmove', handleMove, touchOptions);
      document.addEventListener('touchend', handleEnd, options);
      
      // Also allow clicking/dragging on the container itself
      container.addEventListener('mousedown', (e) => {
        if (e.target === handle || handle.contains(e.target)) return;
        handleStart(e);
        handleMove(e);
      }, options);
      
      container.addEventListener('touchstart', (e) => {
        if (e.target === handle || handle.contains(e.target)) return;
        handleStart(e);
        handleMove(e);
      }, touchOptions);
      
      // Initialize with default split
      currentSplit = getInitialSplit();
      updateSplit(currentSplit);
      
      // Handle window resize
      window.addEventListener('resize', () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => {
          updateSplit(currentSplit);
        }, 100);
      }, options);
    });
  }
  
  // "Try it yourself" button: when it points at the current product page,
  // scroll to the theme's add-to-cart form instead of reloading the page.
  function onButtonClick(e) {
    const btn = e.target.closest && e.target.closest('.tae-before-after [data-ba-to-form]');
    if (!btn) return;
    let target;
    try {
      target = new URL(btn.href, window.location.href);
    } catch (err) {
      return;
    }
    if (target.pathname.replace(/\/$/, '') !== window.location.pathname.replace(/\/$/, '')) return;
    const form = document.querySelector('form[action*="/cart/add"]');
    if (!form) return;
    e.preventDefault();
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const submit = form.querySelector('[type="submit"], button[name="add"]');
    if (submit && typeof submit.focus === 'function') {
      submit.focus({ preventScroll: true });
    }
  }

  // Expose for dynamic content (e.g. React preview)
  window.initBeforeAfter = initBeforeAfter;

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBeforeAfter);
  } else {
    initBeforeAfter();
  }

  document.addEventListener('click', onButtonClick);
  document.addEventListener('shopify:section:unload', e => {
    for (const [node, cleanup] of active) if (e.target.contains(node)) cleanup();
  });
  new MutationObserver(records => {
    for (const [node, cleanup] of active) if (!node.isConnected) cleanup();
    if (records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 &&
      (node.closest('[data-ba-container]') || node.querySelector('[data-ba-container]'))
    ))) initBeforeAfter();
  }).observe(document, { childList: true, subtree: true });

  // Theme editor: re-initialize when sections/blocks are added, reloaded or selected
  ['shopify:section:load', 'shopify:block:select', 'shopify:section:select'].forEach(evt => {
    document.addEventListener(evt, initBeforeAfter);
  });
})();
