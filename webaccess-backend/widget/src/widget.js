// WebAccess Widget - injected on customer websites
// Loaded as: <script src="https://api.webaccess.io/widget.js" data-site-key="wa_..." async></script>

(function () {
  'use strict';
  if (window.__webaccess_loaded) return;
  window.__webaccess_loaded = true;

  // Discover own script tag and site key
  const scripts = document.getElementsByTagName('script');
  let scriptEl = null, siteKey = null, apiBase = null;
  for (let i = scripts.length - 1; i >= 0; i--) {
    if (scripts[i].src && scripts[i].src.indexOf('/widget.js') !== -1) {
      scriptEl = scripts[i];
      siteKey = scriptEl.getAttribute('data-site-key');
      const u = new URL(scriptEl.src);
      apiBase = u.origin;
      break;
    }
  }
  if (!siteKey) {
    console.warn('[WebAccess] No data-site-key attribute on widget script');
    return;
  }

  // Inject CSS
  const cssText = "__INLINE_CSS__";
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-webaccess', '1');
  styleEl.textContent = cssText;
  document.head.appendChild(styleEl);

  // State (persisted per site_key)
  const STORAGE_KEY = 'webaccess_state_' + siteKey;
  const defaultState = {
    textSize: 0, lineHeight: 0, letterSpacing: 0,
    features: {},
  };
  let state = loadState();

  function loadState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return Object.assign({}, defaultState, JSON.parse(saved));
    } catch (e) {}
    return Object.assign({}, defaultState);
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  // Detect bot
  const isBot = /bot|crawl|spider|google|bing|baidu|yandex|duckduck/i.test(navigator.userAgent || '');

  // Fetch config and AI fixes
  let config = null;
  fetch(apiBase + '/v1/widget/config?key=' + encodeURIComponent(siteKey))
    .then(r => r.json())
    .then(c => {
      if (c.error) return console.warn('[WebAccess]', c.error);
      config = c;
      if (config.hide_from_bots && isBot) return;
      bootWidget();
      applyState(); // re-apply persisted features
      sendEvent('pageview');

      // Load AI fixes and apply
      if (config.ai_fixes_enabled) loadAndApplyFixes();
    })
    .catch(err => console.warn('[WebAccess] config fetch failed:', err));

  function loadAndApplyFixes() {
    fetch(apiBase + '/v1/widget/fixes?key=' + encodeURIComponent(siteKey))
      .then(r => r.json())
      .then(d => {
        if (!d.fixes) return;
        applyFixes(d.fixes);
        // Re-apply when DOM changes
        const obs = new MutationObserver(() => applyFixes(d.fixes));
        obs.observe(document.body, { childList: true, subtree: true });
      })
      .catch(() => {});
  }

  function applyFixes(fixes) {
    for (const f of fixes) {
      try {
        if (!f.selector) continue;
        const els = document.querySelectorAll(f.selector);
        els.forEach(el => {
          if (f.fix_type === 'alt_text') {
            if (el.tagName === 'IMG' && !el.alt) el.alt = f.fixed_value;
          } else if (f.fix_type === 'aria_label') {
            if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', f.fixed_value);
          } else if (f.fix_type === 'role') {
            if (!el.getAttribute('role')) el.setAttribute('role', f.fixed_value);
          }
        });
      } catch (e) {}
    }
  }

  function sendEvent(eventType, feature) {
    if (!siteKey) return;
    try {
      fetch(apiBase + '/v1/widget/event?key=' + encodeURIComponent(siteKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_type: eventType, feature: feature || null }),
        keepalive: true,
      });
    } catch (e) {}
  }

  // Feature definitions
  const FEATURES = {
    text_size: { label: 'Text Size', type: 'step', icon: 'Aa' },
    line_height: { label: 'Line Height', type: 'step', icon: '☰' },
    letter_spacing: { label: 'Letter Spacing', type: 'step', icon: '⇆' },
    readable_font: { label: 'Readable Font', icon: 'F', html: '<span style="font-family:Arial">F</span>' },
    dyslexia_font: { label: 'Dyslexia Friendly', icon: 'D' },
    high_contrast: { label: 'High Contrast', icon: '◐' },
    dark_mode: { label: 'Dark Mode', icon: '🌙' },
    light_mode: { label: 'Light Mode', icon: '☀' },
    monochrome: { label: 'Monochrome', icon: '⬜' },
    sepia: { label: 'Sepia', icon: '◧' },
    highlight_links: { label: 'Highlight Links', icon: '🔗' },
    highlight_headings: { label: 'Highlight Headings', icon: 'H' },
    big_cursor: { label: 'Big Cursor', icon: '➤' },
    reading_guide: { label: 'Reading Guide', icon: '⊏' },
    reading_mask: { label: 'Reading Mask', icon: '▤' },
    pause_animations: { label: 'Pause Animations', icon: '⏸' },
    mute_sounds: { label: 'Mute Sounds', icon: '🔇' },
    hide_images: { label: 'Hide Images', icon: '🖼' },
    text_to_speech: { label: 'Text to Speech', icon: '🔊' },
    keyboard_nav: { label: 'Keyboard Nav', icon: '⌨' },
    screen_reader: { label: 'Screen Reader', icon: '👁' },
  };

  // Build trigger + panel
  function bootWidget() {
    const pos = config.position || 'bottom-right';
    const size = config.icon_size || 'medium';
    const color = config.primary_color || '#F1C349';
    document.documentElement.style.setProperty('--wa-primary', color);

    // Trigger button
    const trigger = document.createElement('button');
    trigger.className = 'wa-trigger wa-pos-' + pos + ' wa-size-' + size;
    trigger.setAttribute('aria-label', 'Open accessibility menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = wheelchairIcon();
    document.body.appendChild(trigger);

    // Panel
    const panel = document.createElement('div');
    panel.className = 'wa-panel wa-panel-pos-' + pos;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Accessibility menu');
    panel.innerHTML = renderPanelHTML();
    document.body.appendChild(panel);

    trigger.addEventListener('click', () => togglePanel(trigger, panel));
    panel.querySelector('.wa-close').addEventListener('click', () => togglePanel(trigger, panel));

    panel.addEventListener('click', (e) => {
      const t = e.target.closest('[data-wa-feature]');
      if (!t) return;
      const f = t.getAttribute('data-wa-feature');
      const action = t.getAttribute('data-wa-action');
      if (action === 'inc' || action === 'dec') {
        adjustStep(f, action === 'inc' ? 1 : -1);
      } else {
        toggleFeature(f);
      }
      applyState();
      saveState();
      sendEvent('feature_toggle', f);
      updateUI(panel);
    });

    panel.querySelector('.wa-reset').addEventListener('click', () => {
      state = Object.assign({}, defaultState);
      applyState();
      saveState();
      updateUI(panel);
      sendEvent('reset');
    });

    // Keyboard skip-to-main
    document.addEventListener('keydown', (e) => {
      if (e.altKey && e.key === '/') {
        const main = document.querySelector('main, [role="main"], #main, #content');
        if (main) { main.tabIndex = -1; main.focus(); }
      }
      if (e.key === 'Escape' && panel.classList.contains('wa-open')) togglePanel(trigger, panel);
    });

    updateUI(panel);
  }

  function togglePanel(trigger, panel) {
    const open = !panel.classList.contains('wa-open');
    panel.classList.toggle('wa-open', open);
    trigger.setAttribute('aria-expanded', String(open));
    if (open) sendEvent('widget_open');
  }

  function renderPanelHTML() {
    const enabled = new Set(config.enabled_features || []);
    const stepFeatures = ['text_size', 'line_height', 'letter_spacing'].filter(f => enabled.has(f));
    const toggleFeatures = Object.keys(FEATURES).filter(f => 
      enabled.has(f) && !['text_size', 'line_height', 'letter_spacing'].includes(f)
    );

    const stepsHTML = stepFeatures.map(f => `
      <div class="wa-step-control" data-feature="${f}">
        <div class="wa-step-label">${FEATURES[f].label}</div>
        <button class="wa-step-btn" data-wa-feature="${f}" data-wa-action="dec" aria-label="Decrease ${FEATURES[f].label}">−</button>
        <div class="wa-step-value" data-step-val="${f}">0</div>
        <button class="wa-step-btn" data-wa-feature="${f}" data-wa-action="inc" aria-label="Increase ${FEATURES[f].label}">+</button>
      </div>
    `).join('');

    const togglesHTML = toggleFeatures.map(f => `
      <button class="wa-toggle" data-wa-feature="${f}" role="switch" aria-checked="false" aria-label="${FEATURES[f].label}">
        <span aria-hidden="true">${FEATURES[f].icon || '•'}</span>
        <span>${FEATURES[f].label}</span>
      </button>
    `).join('');

    const statement = config.statement_url ? `<a href="${escapeHtml(config.statement_url)}" target="_blank" rel="noopener">Accessibility Statement</a>` : '';

    return `
      <div class="wa-header">
        <h2>Accessibility</h2>
        <button class="wa-close" aria-label="Close menu">${closeIcon()}</button>
      </div>
      <div class="wa-body">
        ${stepFeatures.length ? `<div class="wa-section"><div class="wa-section-title">Text Adjust</div>${stepsHTML}</div>` : ''}
        <div class="wa-section">
          <div class="wa-section-title">Features</div>
          <div class="wa-grid">${togglesHTML}</div>
        </div>
      </div>
      <div class="wa-footer">
        <button class="wa-reset">Reset</button>
        <span>${statement || 'Powered by WebAccess'}</span>
      </div>
    `;
  }

  function updateUI(panel) {
    // Update step values
    panel.querySelectorAll('[data-step-val]').forEach(el => {
      const f = el.getAttribute('data-step-val');
      const key = f === 'text_size' ? 'textSize' : f === 'line_height' ? 'lineHeight' : 'letterSpacing';
      el.textContent = state[key] || 0;
    });
    // Update toggle active states
    panel.querySelectorAll('.wa-toggle').forEach(el => {
      const f = el.getAttribute('data-wa-feature');
      const active = !!state.features[f];
      el.classList.toggle('wa-active', active);
      el.setAttribute('aria-checked', String(active));
    });
  }

  function adjustStep(f, delta) {
    const key = f === 'text_size' ? 'textSize' : f === 'line_height' ? 'lineHeight' : 'letterSpacing';
    state[key] = Math.max(-3, Math.min(5, (state[key] || 0) + delta));
  }

  function toggleFeature(f) {
    state.features[f] = !state.features[f];
    // Mutually exclusive groups
    if (state.features[f]) {
      const contrastGroup = ['high_contrast', 'dark_mode', 'light_mode', 'monochrome', 'sepia'];
      if (contrastGroup.includes(f)) {
        contrastGroup.forEach(g => { if (g !== f) state.features[g] = false; });
      }
      const fontGroup = ['readable_font', 'dyslexia_font'];
      if (fontGroup.includes(f)) {
        fontGroup.forEach(g => { if (g !== f) state.features[g] = false; });
      }
    }
  }

  function applyState() {
    const html = document.documentElement;
    // Text size, line height, letter spacing
    if (state.textSize) {
      html.style.fontSize = (100 + state.textSize * 15) + '%';
    } else html.style.fontSize = '';
    if (state.lineHeight) {
      const lhVals = [1, 1.3, 1.5, 1.7, 2, 2.3, 2.6];
      html.style.lineHeight = lhVals[Math.min(state.lineHeight, lhVals.length - 1)] || '';
    } else html.style.lineHeight = '';
    if (state.letterSpacing) {
      html.style.letterSpacing = (state.letterSpacing * 0.05) + 'em';
    } else html.style.letterSpacing = '';

    // Feature classes
    const featureClassMap = {
      readable_font: 'wa-f-readable',
      dyslexia_font: 'wa-f-dyslexia',
      big_cursor: 'wa-f-bigcursor',
      highlight_links: 'wa-f-highlight-links',
      highlight_headings: 'wa-f-highlight-headings',
      pause_animations: 'wa-f-pause-animations',
      hide_images: 'wa-f-hide-images',
      high_contrast: 'wa-f-contrast-high',
      dark_mode: 'wa-f-contrast-dark',
      light_mode: 'wa-f-contrast-light',
      monochrome: 'wa-f-monochrome',
      sepia: 'wa-f-sepia',
    };
    Object.entries(featureClassMap).forEach(([f, cls]) => {
      html.classList.toggle(cls, !!state.features[f]);
    });

    // Reading guide
    handleReadingGuide(!!state.features.reading_guide);
    // Reading mask
    handleReadingMask(!!state.features.reading_mask);
    // Mute sounds
    if (state.features.mute_sounds) muteAllSounds(); else unmuteAllSounds();
    // Text to speech (toggle on/off)
    if (state.features.text_to_speech) enableTextToSpeech(); else disableTextToSpeech();
    // Keyboard nav: add focus outlines
    html.classList.toggle('wa-f-keyboard', !!state.features.keyboard_nav);
    if (state.features.keyboard_nav) addKeyboardOutlines();
  }

  let readingGuideEl = null, readingGuideMove = null;
  function handleReadingGuide(on) {
    if (on && !readingGuideEl) {
      readingGuideEl = document.createElement('div');
      readingGuideEl.className = 'wa-reading-guide';
      document.body.appendChild(readingGuideEl);
      readingGuideMove = (e) => { if (readingGuideEl) readingGuideEl.style.top = (e.clientY - 20) + 'px'; };
      document.addEventListener('mousemove', readingGuideMove);
    } else if (!on && readingGuideEl) {
      readingGuideEl.remove(); readingGuideEl = null;
      document.removeEventListener('mousemove', readingGuideMove);
    }
  }

  let readingMaskEls = null, readingMaskMove = null;
  function handleReadingMask(on) {
    if (on && !readingMaskEls) {
      const top = document.createElement('div');
      top.className = 'wa-reading-mask top';
      const bot = document.createElement('div');
      bot.className = 'wa-reading-mask bottom';
      document.body.appendChild(top);
      document.body.appendChild(bot);
      readingMaskEls = { top, bot };
      readingMaskMove = (e) => {
        if (!readingMaskEls) return;
        readingMaskEls.top.style.height = Math.max(0, e.clientY - 80) + 'px';
        readingMaskEls.bot.style.height = Math.max(0, window.innerHeight - e.clientY - 80) + 'px';
      };
      document.addEventListener('mousemove', readingMaskMove);
    } else if (!on && readingMaskEls) {
      readingMaskEls.top.remove(); readingMaskEls.bot.remove();
      readingMaskEls = null;
      document.removeEventListener('mousemove', readingMaskMove);
    }
  }

  let mutedMedia = [];
  function muteAllSounds() {
    document.querySelectorAll('audio, video').forEach(m => {
      if (!m.muted) { m.muted = true; mutedMedia.push(m); }
    });
  }
  function unmuteAllSounds() {
    mutedMedia.forEach(m => m.muted = false);
    mutedMedia = [];
  }

  let ttsListener = null;
  function enableTextToSpeech() {
    if (ttsListener) return;
    if (!window.speechSynthesis) return;
    ttsListener = (e) => {
      const el = e.target;
      if (el.closest && el.closest('.wa-panel, .wa-trigger')) return;
      const text = (el.innerText || el.textContent || '').trim();
      if (!text || text.length > 1000) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = (config && config.language) || 'en-US';
      window.speechSynthesis.speak(u);
    };
    document.addEventListener('click', ttsListener);
    document.body.style.cursor = 'help';
  }
  function disableTextToSpeech() {
    if (ttsListener) {
      document.removeEventListener('click', ttsListener);
      ttsListener = null;
      document.body.style.cursor = '';
      window.speechSynthesis && window.speechSynthesis.cancel();
    }
  }

  let kbStyleEl = null;
  function addKeyboardOutlines() {
    if (kbStyleEl) return;
    kbStyleEl = document.createElement('style');
    kbStyleEl.textContent = `*:focus-visible, *:focus { outline: 3px solid #2563EB !important; outline-offset: 2px !important; }`;
    document.head.appendChild(kbStyleEl);
  }

  function wheelchairIcon() {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 4a2 2 0 100-4 2 2 0 000 4zm6.5 14H17l-1.45-3.97a2 2 0 00-1.89-1.33H11v-2h4v-2h-4V7.5a1.5 1.5 0 00-3 0V14a2 2 0 002 2h5l1.5 4 2-.5zM7 17a4 4 0 108 0c0-.31-.04-.61-.1-.9l-1.93.48A2 2 0 0111 19a2 2 0 01-2-2c0-.83.5-1.54 1.23-1.83l-.48-1.93A4 4 0 007 17z"/></svg>`;
  }

  function closeIcon() {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`;
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
})();
