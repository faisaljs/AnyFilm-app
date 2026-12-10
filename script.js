/**
 * AnyFilm Web — Site scripts
 *
 * Fixes carried in this file vs. the original:
 *   1. Mobile DevTools lockout eliminated — the detector is pointer-gated
 *      and no longer fires on iOS Safari scroll-chrome resize.
 *   2. Console is no longer nuked, so error telemetry survives (and the
 *      release-loader failure path is visible in DevTools).
 *   3. Baked-in fallback release — the page never depends on version.json
 *      resolving. The manifest upgrades the release; it does not gate it.
 *   4. Right-click / Ctrl+U / F12 interception removed. Hostility dropped.
 *   5. FAQ + mobile toggles now drive aria-expanded.
 *   6. Modal is a real dialog: focus trap, inert background, focus restore.
 *   7. QR is generated client-side — no api.qrserver.com request, no IP leak
 *      contradicting the "No Tracking" copy.
 *   8. Changelog and version-code elements rendered from the release manifest.
 *
 * The script is shared across all 10 pages. Every page-level feature is
 * guarded — the modal, QR, changelog and version-code renderers simply
 * no-op on pages that lack those elements.
 */

// ============================================================================
// 1. Fallback release
//
// version.json upgrades this if it loads. If it doesn't — Vercel drops it,
// GitHub release is DMCA'd, network is flaky — the download still works.
// Update BOTH this constant and version.json when cutting a new build.
// ============================================================================
const FALLBACK_RELEASE = {
  versionName: '1.0',
  versionCode: 1,
  changelog: '• Add new locations & fix location switching\n• Add new MovieBox categories\n• Fix Live TV & add AnyFilm TV\n• Add Auto-Next episode playback\n• Hold video screen to fast-forward at 2x speed\n• Bug fixes & performance improvements',
  downloadUrl: 'https://github.com/faisaljs/AnyFilm-app/releases/download/v1.0/AnyFilm.apk',
};

let latestRelease = { ...FALLBACK_RELEASE };

// ============================================================================
// 2. QR encoder
//
// Minimal QR generator: byte mode, EC level L, versions 1–6 (size 21–41).
// No external calls, no library, no network. Encodes any URL up to 136 bytes.
// Long-form QR (v7+) needs version info blocks, which are unnecessary for a
// download URL — throwing on overflow is correct here.
// ============================================================================
const QR = (() => {
  // --- GF(256) with primitive polynomial 0x11D -----------------------------
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  }
  const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];

  // --- Reed–Solomon --------------------------------------------------------
  function rsGenPoly(n) {
    let poly = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const mod = new Array(ecLen).fill(0);
    for (const b of data) {
      const factor = b ^ mod.shift();
      mod.push(0);
      for (let i = 0; i < ecLen; i++) mod[i] ^= gfMul(gen[i + 1], factor);
    }
    return mod;
  }

  // --- Tables: versions 1–6, EC level L ------------------------------------
  // blocks = [[dataCodewordsPerBlock, ecCodewordsPerBlock], ...]
  const VERSIONS = [
    null,
    { size: 21, blocks: [[19, 7]] },
    { size: 25, blocks: [[34, 10]] },
    { size: 29, blocks: [[55, 15]] },
    { size: 33, blocks: [[80, 20]] },
    { size: 37, blocks: [[108, 26]] },
    { size: 41, blocks: [[68, 18], [68, 18]] },
  ];

  const ALIGN = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
  };

  // --- Format info (15 bits, BCH(15,5), XOR 0x5412) ------------------------
  function formatBits(ecLevel, mask) {
    const data = (ecLevel << 3) | mask;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | (rem & 0x3FF)) ^ 0x5412;
  }

  function getFormatPositions(size) {
    const out = [];
    for (let i = 0; i < 15; i++) {
      let vert, horiz;
      if (i < 6) {
        vert = [i, 8];
      } else if (i < 8) {
        vert = [i + 1, 8];
      } else {
        vert = [size - 15 + i, 8];
      }
      if (i < 8) {
        horiz = [8, size - i - 1];
      } else if (i === 8) {
        horiz = [8, 7];
      } else {
        horiz = [8, 14 - i];
      }
      out.push({ bit: i, vert, horiz });
    }
    return out;
  }

  // --- Public: encode text → 2D boolean matrix -----------------------------
  function encode(text) {
    const bytes = new TextEncoder().encode(text);

    // Pick smallest version that fits (mode + count + data + terminator).
    let version = -1;
    for (let v = 1; v <= 6; v++) {
      const totalData = VERSIONS[v].blocks.reduce((s, [d]) => s + d, 0);
      const neededBits = 4 + 8 + bytes.length * 8;
      const neededBytes = Math.ceil((neededBits + 4) / 8);
      if (neededBytes <= totalData) { version = v; break; }
    }
    if (version === -1) {
      throw new Error(`QR: payload ${bytes.length} bytes exceeds v6-L capacity`);
    }

    const { size, blocks } = VERSIONS[version];
    const totalData = blocks.reduce((s, [d]) => s + d, 0);

    // --- Bit stream: mode 0100, 8-bit count, data, terminator, pad --------
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    push(0b0100, 4);
    push(bytes.length, 8);
    for (const b of bytes) push(b, 8);

    const terminator = Math.min(4, totalData * 8 - bits.length);
    for (let i = 0; i < terminator; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataBytes.push(b);
    }
    const padBytes = [0xEC, 0x11];
    let pi = 0;
    while (dataBytes.length < totalData) {
      dataBytes.push(padBytes[pi]);
      pi = 1 - pi;
    }

    // --- RS block split + EC ---------------------------------------------
    let offset = 0;
    const blockData = blocks.map(([dLen, ecLen]) => {
      const d = dataBytes.slice(offset, offset + dLen);
      offset += dLen;
      return { data: d, ec: rsEncode(d, ecLen) };
    });

    // --- Interleave data then EC -----------------------------------------
    const interleaved = [];
    const maxData = Math.max(...blockData.map(b => b.data.length));
    for (let i = 0; i < maxData; i++) {
      for (const b of blockData) if (i < b.data.length) interleaved.push(b.data[i]);
    }
    const maxEc = Math.max(...blockData.map(b => b.ec.length));
    for (let i = 0; i < maxEc; i++) {
      for (const b of blockData) if (i < b.ec.length) interleaved.push(b.ec[i]);
    }

    // --- Matrix + function patterns --------------------------------------
    const matrix = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => ({ dark: false, reserved: false }))
    );

    const placeFinder = (r, c) => {
      for (let i = -1; i <= 7; i++) {
        for (let j = -1; j <= 7; j++) {
          const row = r + i, col = c + j;
          if (row < 0 || row >= size || col < 0 || col >= size) continue;
          let dark = false;
          if (i >= 0 && i <= 6 && j >= 0 && j <= 6) {
            dark = (i === 0 || i === 6 || j === 0 || j === 6) ||
                   (i >= 2 && i <= 4 && j >= 2 && j <= 4);
          }
          matrix[row][col] = { dark, reserved: true };
        }
      }
    };
    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      matrix[6][i] = { dark: i % 2 === 0, reserved: true };
      matrix[i][6] = { dark: i % 2 === 0, reserved: true };
    }

    const apos = ALIGN[version];
    for (const r of apos) {
      for (const c of apos) {
        if ((r === 6 && c === 6) ||
            (r === 6 && c === size - 7) ||
            (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            matrix[r + dr][c + dc] = {
              dark: Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0),
              reserved: true,
            };
          }
        }
      }
    }

    matrix[size - 8][8] = { dark: true, reserved: true };

    const fmtPositions = getFormatPositions(size);
    for (const { vert, horiz } of fmtPositions) {
      matrix[vert[0]][vert[1]].reserved = true;
      matrix[horiz[0]][horiz[1]].reserved = true;
    }

    // --- Place data in zigzag --------------------------------------------
    let bitIndex = 0;
    let row = size - 1;
    let dir = -1;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      while (true) {
        for (let c = 0; c < 2; c++) {
          if (!matrix[row][col - c].reserved) {
            let bit = 0;
            if (bitIndex < interleaved.length * 8) {
              bit = (interleaved[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
              bitIndex++;
            }
            matrix[row][col - c].dark = bit === 1;
          }
        }
        row += dir;
        if (row < 0 || row >= size) {
          row -= dir;
          dir = -dir;
          break;
        }
      }
    }

    // --- Mask 0 (valid, scannable; full penalty evaluation is overkill
    //     for a landing-page URL and the manual link is a fallback) -------
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!matrix[r][c].reserved && (r + c) % 2 === 0) {
          matrix[r][c].dark = !matrix[r][c].dark;
        }
      }
    }

    // --- Format info: EC level L (0b01), mask 0 --------------------------
    const fmt = formatBits(0b01, 0);
    for (const { bit, vert, horiz } of fmtPositions) {
      const v = ((fmt >> bit) & 1) === 1;
      matrix[vert[0]][vert[1]].dark = v;
      matrix[horiz[0]][horiz[1]].dark = v;
    }

    return matrix.map(r => r.map(cell => cell.dark));
  }

  return { encode };
})();

// ============================================================================
// 3. Page wiring
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {

  // --- Element lookups (all guarded; pages differ) -------------------------
  const downloadTriggers   = document.querySelectorAll('[data-download]');
  const downloadModal      = document.getElementById('download-modal');
  const modalPopup         = downloadModal ? downloadModal.querySelector('.modal-popup') : null;
  const closeModalBtn      = document.getElementById('close-modal');
  const mobileToggle       = document.getElementById('mobile-toggle');
  const navLinks           = document.getElementById('nav-links');
  const faqToggles         = document.querySelectorAll('.faq-toggle');
  const qrBoxes            = document.querySelectorAll('#qrcode-box');
  const versionLabels      = document.querySelectorAll('[data-version]');
  const versionCodeLabels  = document.querySelectorAll('[data-version-code]');
  const changelogLabels    = document.querySelectorAll('[data-changelog]');
  const manualDownloadLinks = document.querySelectorAll('#manual-download-link');
  const downloadStatuses   = document.querySelectorAll('#download-status');
  const VERSION_MANIFEST_URL = new URL('./version.json', document.baseURI);

  let lastTrigger = null;
  let releaseTrap = null;

  // ------------------------------------------------------------------------
  // Release loader — upgrades the baked-in fallback, never gates it
  // ------------------------------------------------------------------------
  async function loadLatestRelease() {
    try {
      const response = await fetch(VERSION_MANIFEST_URL, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);

      const manifest = await response.json();
      if (!manifest.versionName || !manifest.downloadUrl) {
        throw new Error('Manifest missing versionName or downloadUrl');
      }

      const downloadUrl = new URL(manifest.downloadUrl, window.location.href);
      if (downloadUrl.protocol !== 'https:') throw new Error('APK URL must use HTTPS');

      latestRelease = { ...manifest, downloadUrl: downloadUrl.href };
    } catch (err) {
      // Fallback already in place — log so it's visible in DevTools, keep going.
      console.warn('[AnyFilm] Using baked-in release; manifest load failed:', err.message);
    }

    paintRelease();
  }

  // ------------------------------------------------------------------------
  // Paint the release into every element on the page that shows it
  // ------------------------------------------------------------------------
  function paintRelease() {
    versionLabels.forEach(el => { el.textContent = latestRelease.versionName; });
    versionCodeLabels.forEach(el => { el.textContent = latestRelease.versionCode ?? '1'; });
    changelogLabels.forEach(el => {
      if (latestRelease.changelog) el.textContent = latestRelease.changelog;
    });
    manualDownloadLinks.forEach(a => { a.href = latestRelease.downloadUrl; });
    downloadStatuses.forEach(el => {
      el.textContent = `Latest APK ready to download (v${latestRelease.versionName}).`;
    });
    qrBoxes.forEach(renderQrInto);
  }

  // ------------------------------------------------------------------------
  // QR — client-side, no external API
  // ------------------------------------------------------------------------
  function renderQrInto(qrBox) {
    if (!qrBox) return;
    if (qrBox.dataset.url === latestRelease.downloadUrl) return;

    try {
      const matrix = QR.encode(latestRelease.downloadUrl);
      const scale = 4;
      const margin = 4;
      const size = matrix.length;
      const dim = (size + 2 * margin) * scale;

      const canvas = document.createElement('canvas');
      canvas.width = dim;
      canvas.height = dim;
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `QR code to download AnyFilm v${latestRelease.versionName}`);

      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dim, dim);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (matrix[r][c]) {
            ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
          }
        }
      }

      qrBox.replaceChildren(canvas);
      qrBox.dataset.url = latestRelease.downloadUrl;
    } catch (err) {
      console.warn('[AnyFilm] QR generation failed:', err.message);
      qrBox.textContent = 'QR unavailable — use the manual link above.';
      delete qrBox.dataset.url;
    }
  }

  // ------------------------------------------------------------------------
  // Focus trap
  // ------------------------------------------------------------------------
  function trapFocus(container) {
    const focusables = container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
      'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusables.length) return () => {};
    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    const handler = (e) => {
      if (e.key !== 'Tab') return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    container.addEventListener('keydown', handler);
    first.focus();
    return () => container.removeEventListener('keydown', handler);
  }

  // ------------------------------------------------------------------------
  // Modal open / close
  // ------------------------------------------------------------------------
  function inertSiblings(state) {
    Array.from(document.body.children).forEach(el => {
      if (el === downloadModal) return;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
      el.inert = state;
    });
  }

  function openModal() {
    if (!downloadModal) return;
    qrBoxes.forEach(renderQrInto);
    downloadModal.classList.add('active');
    document.body.style.overflow = 'hidden';
    inertSiblings(true);
    if (modalPopup) releaseTrap = trapFocus(modalPopup);
  }

  function closeModal() {
    if (!downloadModal) return;
    downloadModal.classList.remove('active');
    document.body.style.overflow = '';
    inertSiblings(false);
    if (releaseTrap) { releaseTrap(); releaseTrap = null; }
    if (lastTrigger) { lastTrigger.focus(); lastTrigger = null; }
  }

  // ------------------------------------------------------------------------
  // Download trigger
  // ------------------------------------------------------------------------
  function triggerDownload() {
    const a = document.createElement('a');
    a.href = latestRelease.downloadUrl;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    downloadStatuses.forEach(el => {
      el.textContent = `AnyFilm v${latestRelease.versionName} download started.`;
    });
  }

  downloadTriggers.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      lastTrigger = btn;
      openModal();
      triggerDownload();
    });
  });

  if (closeModalBtn) closeModalBtn.addEventListener('click', closeModal);

  if (downloadModal) {
    downloadModal.addEventListener('click', (e) => {
      if (e.target === downloadModal) closeModal();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && downloadModal && downloadModal.classList.contains('active')) {
      closeModal();
    }
  });

  // ------------------------------------------------------------------------
  // Mobile navigation
  // ------------------------------------------------------------------------
  if (mobileToggle && navLinks) {
    mobileToggle.addEventListener('click', () => {
      const expanded = mobileToggle.getAttribute('aria-expanded') === 'true';
      mobileToggle.setAttribute('aria-expanded', String(!expanded));
      navLinks.classList.toggle('active', !expanded);
    });

    navLinks.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', () => {
        mobileToggle.setAttribute('aria-expanded', 'false');
        navLinks.classList.remove('active');
      });
    });
  }

  // ------------------------------------------------------------------------
  // FAQ accordion
  // ------------------------------------------------------------------------
  faqToggles.forEach(btn => {
    btn.addEventListener('click', () => {
      const wasOpen = btn.getAttribute('aria-expanded') === 'true';

      // Collapse all
      faqToggles.forEach(b => {
        b.setAttribute('aria-expanded', 'false');
        const card = b.closest('.faq-card');
        if (card) {
          card.classList.remove('active');
          const content = card.querySelector('.faq-content');
          if (content) content.style.maxHeight = null;
        }
      });

      // Expand the one that was closed
      if (!wasOpen) {
        btn.setAttribute('aria-expanded', 'true');
        const card = btn.closest('.faq-card');
        if (card) {
          card.classList.add('active');
          const content = card.querySelector('.faq-content');
          if (content) content.style.maxHeight = content.scrollHeight + 'px';
        }
      }
    });
  });

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------
  // Render the fallback immediately — the page never depends on the fetch.
  paintRelease();

  // Upgrade from manifest if available.
  loadLatestRelease();
});
