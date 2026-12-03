(function() {
  'use strict';

  if (window.__roarrImageGallery) return;
  window.__roarrImageGallery = true;
  const selector = '.tae-image-gallery [data-carousel]';
  const instances = new WeakMap();

  function initImageGallery(root) {
    const carousels = root.matches?.(selector) ? [root] : root.querySelectorAll(selector);
    carousels.forEach(carousel => {
      if (instances.has(carousel)) return;
      const track = carousel.querySelector('[data-track]');
      if (!track) return;
      const slides = track.querySelectorAll('.tae-image-gallery-slide');
      const dotsContainer = carousel.querySelector('[data-dots]');
      
      if (slides.length === 0) return;
      const controller = new AbortController();
      const options = { signal: controller.signal };
      let resizeTimeout;
      instances.set(carousel, () => {
        controller.abort();
        clearTimeout(resizeTimeout);
        instances.delete(carousel);
      });
      
      let currentIndex = 0;
      let slidesToShow = getSlidesToShow();
      
      // Function to get number of slides to show based on viewport
      function getSlidesToShow() {
        const width = window.innerWidth;
        if (width >= 768) return 3; // Desktop and Tablet
        return 1; // Mobile
      }
      
      // Calculate number of dots needed based on slides and slidesToShow
      function getDotsCount() {
        if (slidesToShow >= slides.length) return 0;
        // For mobile (1 slide), we need one dot per slide
        // For tablet (2 slides), we need dots for each possible position
        // For desktop (3 slides), no dots needed
        if (slidesToShow === 1) {
          return slides.length;
        } else if (slidesToShow === 2) {
          // With 3 images showing 2 at a time, we can show: [1,2] and [2,3] or just [1,2] and [3]
          // Let's show: [1,2] and [3] = 2 dots
          return Math.max(1, slides.length - slidesToShow + 1);
        }
        return 0;
      }
      
      // Create dots dynamically
      function createDots() {
        if (!dotsContainer) return;
        
        // Clear existing dots
        dotsContainer.innerHTML = '';
        
        const dotsCount = getDotsCount();
        
        // Only show dots if carousel is needed
        if (dotsCount <= 1) {
          dotsContainer.style.display = 'none';
          return;
        }
        
        dotsContainer.style.display = 'flex';
        
        for (let i = 0; i < dotsCount; i++) {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'tae-image-gallery-dot';
          if (i === 0) dot.classList.add('is-active');
          dot.setAttribute('data-index', i);
          dot.setAttribute('aria-label', `Go to slide ${i + 1}`);
          dotsContainer.appendChild(dot);
        }
      }
      
      // Function to go to specific slide group
      function goToSlide(index) {
        currentIndex = Math.max(0, Math.min(index, getDotsCount() - 1));
        updateCarousel();
      }
      
      // Function to update carousel position
      function updateCarousel() {
        slidesToShow = getSlidesToShow();
        
        // Update dots if needed
        createDots();
        
        // If all slides are visible, no need to transform
        if (slidesToShow >= slides.length) {
          track.style.transform = 'translateX(0)';
          return;
        }
        
        // Calculate how many slides we need to move
        // For mobile (1 slide): move by 1 slide per dot (100% per slide)
        // For tablet (2 slides): move by 1 slide per dot (so we see different pairs)
        const slideWidth = 100 / slidesToShow;
        const translateX = -(currentIndex * slideWidth);
        track.style.transform = `translateX(${translateX}%)`;
        
        // Update dots active state
        if (!dotsContainer) return;
        const dots = dotsContainer.querySelectorAll('.tae-image-gallery-dot');
        dots.forEach((dot, index) => {
          dot.classList.toggle('is-active', index === currentIndex);
        });
      }
      
      dotsContainer?.addEventListener('click', event => {
        const dot = event.target.closest('button[data-index]');
        if (dot) goToSlide(Number(dot.dataset.index));
      }, options);

      // Handle window resize
      window.addEventListener('resize', () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => {
          const oldSlidesToShow = slidesToShow;
          slidesToShow = getSlidesToShow();
          
          // Recalculate current index if slides to show changed
          if (oldSlidesToShow !== slidesToShow) {
            currentIndex = 0;
          }
          
          updateCarousel();
        }, 250);
      }, options);
      
      // Touch/swipe support for mobile
      let startX = 0;
      let currentX = 0;
      let isDragging = false;
      
      track.addEventListener('touchstart', (e) => {
        if (slidesToShow >= slides.length) return;
        startX = currentX = e.touches[0].clientX;
        isDragging = true;
        track.style.transition = 'none';
      }, options);
      
      track.addEventListener('touchmove', (e) => {
        if (!isDragging) return;
        currentX = e.touches[0].clientX;
        const diff = startX - currentX;
        const slideWidth = track.offsetWidth;
        const slideWidthPercent = 100 / slidesToShow;
        const baseTranslate = -(currentIndex * slideWidthPercent);
        const translatePercent = baseTranslate - (diff / slideWidth * 100);
        track.style.transform = `translateX(${translatePercent}%)`;
      }, options);
      
      track.addEventListener('touchend', () => {
        if (!isDragging) return;
        isDragging = false;
        track.style.transition = 'transform 0.4s ease';
        
        const diff = startX - currentX;
        const slideWidth = track.offsetWidth;
        const threshold = slideWidth * 0.3;
        
        if (Math.abs(diff) > threshold) {
          if (diff > 0 && currentIndex < getDotsCount() - 1) {
            currentIndex++;
          } else if (diff < 0 && currentIndex > 0) {
            currentIndex--;
          }
        }
        
        updateCarousel();
      }, options);
      
      // Initialize
      updateCarousel();
    });
  }
  
  function unload(root) {
    // Detached subtrees may no longer match their original ancestor selector.
    if (root.nodeType !== 1) return;
    instances.get(root)?.();
    root.querySelectorAll('[data-carousel]').forEach(node => instances.get(node)?.());
  }
  document.addEventListener('shopify:section:unload', e => unload(e.target));
  for (const event of ['shopify:section:load', 'shopify:block:select']) {
    document.addEventListener(event, e => initImageGallery(e.target));
  }
  const parts = '[data-track], [data-prev], [data-next], [data-dots], .tae-image-gallery-slide';
  const observer = new MutationObserver(records => {
    const changed = new Set();
    for (const record of records) {
      const carousel = record.target.closest?.(selector);
      if (carousel?.isConnected && [...record.addedNodes, ...record.removedNodes].some(node =>
        node.nodeType === 1 && (node.matches(parts) || node.querySelector(parts))
      )) changed.add(carousel);
      record.removedNodes.forEach(node => { if (!node.isConnected) unload(node); });
      record.addedNodes.forEach(node => {
        if (node.nodeType !== 1 || !node.isConnected) return;
        initImageGallery(node.closest(selector) || node);
      });
    }
    for (const carousel of changed) {
      instances.get(carousel)?.();
      initImageGallery(carousel);
    }
  });
  observer.observe(document, { childList: true, subtree: true });
  initImageGallery(document);
})();
