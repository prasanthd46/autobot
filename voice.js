// voice.js
// Voice control + command parser for the hand-mouse electron app.
// Save as voice.js and include it in index.html (before </body>) or require it via script tag.

(function () {
  // small helper to append the UI control to the sidebar if present
  function addVoiceUI() {
    try {
      const sidebar = document.querySelector('.sidebar');
      if (!sidebar) return null;

      const wrapper = document.createElement('div');
      wrapper.className = 'status';
      wrapper.style.display = 'flex';
      wrapper.style.flexDirection = 'column';
      wrapper.style.gap = '8px';

      const title = document.createElement('h1');
      title.innerText = 'VOICE';
      title.style.marginBottom = '6px';
      wrapper.appendChild(title);

      const controls = document.createElement('div');
      controls.style.display = 'flex';
      controls.style.gap = '8px';
      controls.style.alignItems = 'center';

      const btn = document.createElement('button');
      btn.id = 'voice-toggle';
      btn.innerText = 'Start Voice';
      btn.style.flex = '1';

      const status = document.createElement('div');
      status.id = 'voice-status';
      status.className = 'small';
      status.innerText = 'stopped';

      controls.appendChild(btn);
      controls.appendChild(status);
      wrapper.appendChild(controls);

      // optional transcription preview
      const preview = document.createElement('div');
      preview.id = 'voice-preview';
      preview.className = 'small';
      preview.style.marginTop = '6px';
      preview.style.color = '#9af';
      preview.innerText = '';
      wrapper.appendChild(preview);

      // insert at top of sidebar (after camera block)
      const firstStatus = sidebar.querySelector('.status');
      if (firstStatus && firstStatus.parentElement) {
        // insert before the first .status (not to replace)
        sidebar.insertBefore(wrapper, sidebar.children[1]);
      } else {
        sidebar.appendChild(wrapper);
      }

      return { btn, status, preview };
    } catch (e) {
      console.warn('voice UI add failed', e);
      return null;
    }
  }

  // ensure sys API exists
  if (typeof window === 'undefined' || !window) return;
  const sys = window.sys || null;

  const ui = addVoiceUI();

  // Speech recognition setup
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  if (!SpeechRecognition) {
    if (ui && ui.status) ui.status.innerText = 'Speech API not available';
    console.warn('Web Speech API not available in this Electron build.');
    // leave safely — you can integrate Vosk or external STT later
    return;
  }

  let recognizer = null;
  let listening = false;
  let lastCommandTime = 0;
  const COMMAND_DEBOUNCE_MS = 800; // avoid executing repeats

  function safeLog(...args) {
    console.log('[voice]', ...args);
    if (ui && ui.preview) ui.preview.innerText = String(args.join(' '));
    if (sys && sys.log) sys.log('[voice] ' + args.join(' '));
  }

  function startRecognition() {
    if (listening) return;
    recognizer = new SpeechRecognition();
    recognizer.lang = 'en-US';
    recognizer.interimResults = false;
    recognizer.continuous = true;
    recognizer.maxAlternatives = 1;

    recognizer.onresult = (ev) => {
      const last = ev.results[ev.results.length - 1];
      const txt = last[0].transcript.trim();
      safeLog('heard:', txt);
      if (ui && ui.preview) ui.preview.innerText = txt;
      handleVoiceCommand(txt.toLowerCase());
    };

    recognizer.onerror = (e) => {
      safeLog('recognition error', e && e.message ? e.message : e);
      // try to restart on recoverable errors
      if (e && e.error && e.error !== 'not-allowed') {
        try { recognizer.stop(); } catch {}
        setTimeout(() => { if (listening) recognizer.start(); }, 300);
      }
    };

    recognizer.onend = () => {
      safeLog('recognition ended');
      if (listening) {
        // auto-restart
        setTimeout(() => { try { recognizer.start(); } catch (e) { safeLog('restart fail', e); } }, 200);
      }
    };

    try {
      recognizer.start();
      listening = true;
      if (ui && ui.btn) ui.btn.innerText = 'Stop Voice';
      if (ui && ui.status) ui.status.innerText = 'listening';
      safeLog('recognition started');
    } catch (e) {
      safeLog('recognition start error', e);
    }
  }

  function stopRecognition() {
    if (!listening) return;
    try {
      recognizer.onend = null;
      recognizer.onerror = null;
      recognizer.stop();
    } catch (e) {}
    listening = false;
    if (ui && ui.btn) ui.btn.innerText = 'Start Voice';
    if (ui && ui.status) ui.status.innerText = 'stopped';
    safeLog('recognition stopped');
  }

  // Confirmation helper for risky actions
  async function confirmAction(promptText) {
    // prefer a visual confirmation to avoid voice spoofing
    try {
      if (window.confirm) {
        return window.confirm(promptText + ' — say YES or press OK to confirm.');
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  // Main command handler
  async function handleVoiceCommand(tx) {
    const now = Date.now();
    if (now - lastCommandTime < COMMAND_DEBOUNCE_MS) {
      safeLog('debounced command:', tx);
      return;
    }
    lastCommandTime = now;

    // quick normalizations
    const text = tx.toLowerCase().replace(/\s+/g, ' ').trim();
    // patterns:
    // "open chrome and type chatgpt"
    // "open chrome"
    // "type hello world"
    // "press enter"
    // "left click" / "right click"
    // "scroll up/down"
    // "set volume to 50" / "increase volume by 10"
    // "alt tab" / "show desktop" / "minimize" / "close app"
    // "drag start" / "drag end"

    try {
      // OPEN + TYPE pattern
      let m;
      if (/open (chrome|google chrome|chrome browser) and type (.+)/i.test(text)) {
        m = text.match(/open (?:chrome|google chrome|chrome browser) and type (.+)/i);
        const toType = m[1].trim();
        safeLog('open chrome and type ->', toType);
        // open chrome (best-effort)
        if (sys && sys.open) await sys.open('chrome').catch(()=>{});
        // small delay
        await new Promise(r => setTimeout(r, 900));
        if (sys && sys.type) await sys.type(toType).catch(()=>{});
        if (sys && sys.enter) await sys.enter().catch(()=>{});
        return;
      }

      // OPEN app/url
      if (/^open (https?:\/\/\S+|\S+\.\w{2,}|chrome|notepad|calculator|edge|firefox|spotify|discord)/i.test(text)) {
        m = text.match(/^open (.+)/i);
        const target = m[1].trim();
        safeLog('open ->', target);
        if (sys && sys.open) {
          // prefer full url if looks like one
          await sys.open(target).catch(e => safeLog('open failed', e));
        }
        return;
      }

      // TYPE (only) - typed into focused window
      if (/^type (.+)/i.test(text)) {
        m = text.match(/^type (.+)/i);
        const txt = m[1].trim();
        safeLog('type ->', txt);
        if (sys && sys.type) await sys.type(txt).catch(e => safeLog('type error', e));
        return;
      }

      // PRESS ENTER
      if (/press enter|press return|hit enter/i.test(text)) {
        safeLog('press enter');
        if (sys && sys.enter) await sys.enter().catch(()=>{});
        return;
      }

      // CLICK
      if (/^(left click|right click|click right|click left|click)/i.test(text)) {
        if (/right/i.test(text)) {
          safeLog('right click');
          if (sys && sys.rightClick) await sys.rightClick().catch(()=>{});
        } else {
          safeLog('left click');
          if (sys && sys.leftClick) await sys.leftClick().catch(()=>{});
        }
        return;
      }

      // SCROLL
      if (/scroll (up|down)/i.test(text)) {
        m = text.match(/scroll (up|down)/i);
        const dir = m[1] === 'down' ? 1 : -1;
        safeLog('scroll', dir);
        // small programmatic scroll via keyboard arrows
        if (sys && sys.type) {
          // fallback: use keyboard PageDown / ArrowDown via typing (not perfect)
          if (dir === 1) {
            // page down
            await sys.type(''); // no-op placeholder if needed
            // if you later add a scroll IPC, call it here
          } else {
            // page up
            await sys.type('');
          }
        }
        return;
      }

      // VOLUME SET
      if (/set volume to (\d{1,3})/i.test(text)) {
        m = text.match(/set volume to (\d{1,3})/i);
        const v = Math.max(0, Math.min(100, parseInt(m[1], 10)));
        safeLog('set volume ->', v);
        if (sys && sys.setVolume) await sys.setVolume(v).catch(e => safeLog('setVolume fail', e));
        return;
      }

      // INCREASE/DECREASE VOLUME
      if (/increase volume by (\d{1,3})/i.test(text) || /decrease volume by (\d{1,3})/i.test(text)) {
        m = text.match(/(increase|decrease) volume by (\d{1,3})/i);
        const dir = m[1] === 'increase' ? 1 : -1;
        const delta = parseInt(m[2], 10);
        safeLog('volume delta', dir * delta);
        if (sys && sys.getVolume && sys.setVolume) {
          const cur = await sys.getVolume();
          const newV = Math.max(0, Math.min(100, (cur && cur.value) ? cur.value + dir * delta : dir * delta));
          await sys.setVolume(newV).catch(e => safeLog('setVolume fail', e));
        }
        return;
      }

      // ALT-TAB
      if (/alt tab|alt-tab|switch application|switch app/i.test(text)) {
        safeLog('alt-tab');
        if (sys && sys.altTab) await sys.altTab().catch(()=>{});
        return;
      }

      // MINIMIZE / SHOW DESKTOP / CLOSE
      if (/minimize|show desktop|show the desktop/i.test(text)) {
        if (/minimize/i.test(text)) {
          safeLog('minimize window');
          if (sys && sys.minimize) await sys.minimize().catch(()=>{});
        } else {
          safeLog('show desktop');
          if (sys && sys.showDesktop) await sys.showDesktop().catch(()=>{});
        }
        return;
      }

      if (/close (app|window|application)|close app|close window/i.test(text)) {
        // confirm destructive action
        const ok = await confirmAction('Close the active application?');
        if (!ok) { safeLog('user cancelled close'); return; }
        safeLog('close active app');
        if (sys && sys.closeApp) await sys.closeApp().catch(()=>{});
        return;
      }

      // fallback: if not matched, show it visually
      safeLog('unhandled command:', text);
    } catch (err) {
      safeLog('command handler error', err && err.message ? err.message : err);
    }
  }

  // wire UI button
  if (ui && ui.btn) {
    ui.btn.addEventListener('click', () => {
      if (!listening) startRecognition();
      else stopRecognition();
    });
  }

  // Expose simple API for dev console
  window.__voice_control = {
    start: startRecognition,
    stop: stopRecognition,
    isListening: () => listening
  };

  // auto-start off (user presses button)
  safeLog('voice module loaded (press Start Voice).');
})();
