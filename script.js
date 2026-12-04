/**
 * AnyFilm Web - Interactive Scripts & DevTools Protection
 * Modeled after NetPlay & Hikari
 */

// ============================================================================
// 🔒 DevTools Blocker (Silent Key/Click Blocking + 3-Dot Menu Detector)
// ============================================================================
(function() {
  'use strict';

  let isDevToolsOpen = false;
  let undockedOpen = false;

  // 1. Create Lockout Screen Element (ONLY for when DevTools is actually open)
  const blockerOverlay = document.createElement('div');
  blockerOverlay.id = 'devtools-lockout-overlay';
  blockerOverlay.innerHTML = `
    <div class="lockout-box">
      <div class="lockout-icon">⛔</div>
      <h2>Developer Tools Disabled</h2>
      <p>Inspection, source viewing, and debugging tools are not permitted on this site.</p>
      <div class="lockout-instruction">
        <strong>Please close Developer Tools to continue.</strong>
      </div>
    </div>
  `;

  function applyLockout(isOpen) {
    if (isOpen) {
      if (!isDevToolsOpen) {
        isDevToolsOpen = true;
        document.body.classList.add('devtools-locked');
        if (!document.getElementById('devtools-lockout-overlay')) {
          document.body.appendChild(blockerOverlay);
        }
      }
    } else {
      if (isDevToolsOpen) {
        isDevToolsOpen = false;
        document.body.classList.remove('devtools-locked');
        if (blockerOverlay.parentNode) {
          blockerOverlay.parentNode.removeChild(blockerOverlay);
        }
      }
    }
  }

  // 2. Real DevTools Detection (Catch opened from Chrome 3-Dot menu or elsewhere)
  function checkDevTools() {
    // When docked to Right / Left: DevTools takes at least 160px width
    const widthDiff = window.outerWidth - window.innerWidth;
    // When docked to Bottom: DevTools takes at least 200px height (excluding browser chrome)
    const heightDiff = window.outerHeight - window.innerHeight;

    const isDocked = (widthDiff > 160) || (heightDiff > 200);

    if (isDocked || undockedOpen) {
      applyLockout(true);
    } else {
      applyLockout(false);
    }
  }

  // Undocked DevTools Console Evaluation Detector
  const consoleDetector = /./;
  consoleDetector.toString = function() {
    undockedOpen = true;
    applyLockout(true);
    return '';
  };

  const imgDetector = new Image();
  try {
    Object.defineProperty(imgDetector, 'id', {
      get: function() {
        undockedOpen = true;
        applyLockout(true);
        return '';
      }
    });
  } catch (e) {}

  // Periodic Check for DevTools State (Smooth, no scroll false-positives)
  setInterval(function() {
    undockedOpen = false;
    try {
      console.log('%c', consoleDetector);
      console.dir(imgDetector);
      console.clear();
    } catch (err) {}
    checkDevTools();
  }, 400);

  window.addEventListener('resize', checkDevTools);

  // Scroll to Bottom Action
  function triggerScrollToBottom() {
    window.scrollTo({
      top: document.documentElement.scrollHeight || document.body.scrollHeight,
      behavior: 'smooth'
    });
  }

  // 3. Keyboard Shortcut Interceptor -> Scrolls Down to Bottom
  document.addEventListener('keydown', function(e) {
    let shouldScroll = false;

    // F12
    if (e.key === 'F12' || e.keyCode === 123) {
      shouldScroll = true;
    }

    // Ctrl+Shift+I / J / C (Inspect, Console, Elements)
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'i', 'J', 'j', 'C', 'c'].includes(e.key)) {
      shouldScroll = true;
    }

    // Ctrl+U (View Source)
    if ((e.ctrlKey || e.metaKey) && (e.key === 'U' || e.key === 'u')) {
      shouldScroll = true;
    }

    // Ctrl+S (Save Page)
    if ((e.ctrlKey || e.metaKey) && (e.key === 'S' || e.key === 's')) {
      shouldScroll = true;
    }

    if (shouldScroll) {
      e.preventDefault();
      e.stopPropagation();
      triggerScrollToBottom();
      return false;
    }
  }, { capture: true });

  // 4. Right-Click Context Menu Blocking -> Scrolls Down to Bottom
  document.addEventListener('contextmenu', function(e) {
    e.preventDefault();
    triggerScrollToBottom();
    return false;
  }, { capture: true });

  // 5. Prevent Dragging Images
  document.addEventListener('dragstart', function(e) {
    e.preventDefault();
    return false;
  });

  // 6. Suppress Normal Console Output
  try {
    const noop = function() {};
    ['log', 'debug', 'info', 'warn', 'error', 'table', 'trace'].forEach(function(m) {
      console[m] = noop;
    });
  } catch (err) {}

})();

// ============================================================================
// 🎬 Website UI & Interactive Features
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  const downloadTriggers = document.querySelectorAll('[data-download]');
  const downloadModal = document.getElementById('download-modal');
  const closeModalBtn = document.getElementById('close-modal');
  const mobileToggle = document.getElementById('mobile-toggle');
  const navLinks = document.getElementById('nav-links');
  const faqToggles = document.querySelectorAll('.faq-toggle');
  const qrBox = document.getElementById('qrcode-box');

  const versionLabels = document.querySelectorAll('[data-version]');
  const manualDownloadLink = document.getElementById('manual-download-link');
  const downloadStatus = document.getElementById('download-status');
  const VERSION_MANIFEST_URL = new URL('./version.json', document.baseURI);
  let latestRelease = null;

  async function loadLatestRelease() {
    try {
      const response = await fetch(VERSION_MANIFEST_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Manifest request failed (${response.status})`);

      const manifest = await response.json();
      if (!manifest.versionName || !manifest.downloadUrl) {
        throw new Error('Manifest is missing versionName or downloadUrl');
      }

      const downloadUrl = new URL(manifest.downloadUrl, window.location.href);
      if (downloadUrl.protocol !== 'https:') throw new Error('APK URL must use HTTPS');

      latestRelease = { ...manifest, downloadUrl: downloadUrl.href };
      versionLabels.forEach(label => { label.textContent = latestRelease.versionName; });
      if (manualDownloadLink) manualDownloadLink.href = latestRelease.downloadUrl;
      if (downloadStatus) downloadStatus.textContent = 'Latest APK ready to download.';
      renderQr();
      return latestRelease;
    } catch (error) {
      if (downloadStatus) downloadStatus.textContent = 'Could not load the latest release. Please try again.';
      return null;
    }
  }

  // 1. Mobile Menu
  if (mobileToggle && navLinks) {
    mobileToggle.addEventListener('click', () => {
      navLinks.classList.toggle('active');
    });

    navLinks.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => {
        navLinks.classList.remove('active');
      });
    });
  }

  // 2. Download Triggers
  downloadTriggers.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      openModal();
      const release = latestRelease || await loadLatestRelease();
      if (!release) return;
      triggerDownload();
    });
  });

  function triggerDownload() {
    if (!latestRelease) return;
    const a = document.createElement('a');
    a.href = latestRelease.downloadUrl;
    a.setAttribute('download', `AnyFilm-v${latestRelease.versionName}.apk`);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (downloadStatus) downloadStatus.textContent = `AnyFilm v${latestRelease.versionName} download started.`;
  }

  function openModal() {
    renderQr();
    if (downloadModal) {
      downloadModal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModal() {
    if (downloadModal) {
      downloadModal.classList.remove('active');
      document.body.style.overflow = '';
    }
  }

  if (closeModalBtn) {
    closeModalBtn.addEventListener('click', closeModal);
  }

  if (downloadModal) {
    downloadModal.addEventListener('click', (e) => {
      if (e.target === downloadModal) {
        closeModal();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  // 3. QR Code Generator
  function renderQr() {
    if (!qrBox || !latestRelease) return;
    if (qrBox.dataset.downloadUrl === latestRelease.downloadUrl) return;
    qrBox.replaceChildren();
    const img = document.createElement('img');
    img.src = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(latestRelease.downloadUrl)}&margin=4`;
    img.alt = `Scan to download AnyFilm version ${latestRelease.versionName}`;
    qrBox.appendChild(img);
    qrBox.dataset.downloadUrl = latestRelease.downloadUrl;
  }

  loadLatestRelease();

  // 4. FAQ Accordion
  faqToggles.forEach(btn => {
    btn.addEventListener('click', () => {
      const parentCard = btn.closest('.faq-card');
      const content = parentCard.querySelector('.faq-content');
      const isOpen = parentCard.classList.contains('active');

      document.querySelectorAll('.faq-card').forEach(card => {
        card.classList.remove('active');
        card.querySelector('.faq-content').style.maxHeight = null;
      });

      if (!isOpen) {
        parentCard.classList.add('active');
        content.style.maxHeight = content.scrollHeight + 'px';
      }
    });
  });
});
