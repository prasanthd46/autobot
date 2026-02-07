// renderer.js
// Responsible for: camera enumeration, camera switching, Mediapipe model load,
// landmark drawing, gesture -> system actions (move, leftClick), debug helpers.

(function () {
  // ---- UI elements assumed to exist in index.html ----
  const video = document.getElementById('webcam');
  const canvas = document.getElementById('output_canvas');
  const ctx = canvas.getContext('2d');

  const cameraSelect = document.getElementById('camera-select');
  const refreshBtn = document.getElementById('refresh-cameras');
  const restartBtn = document.getElementById('restart');
  const runChecksBtn = document.getElementById('run-checks');
  const openDevtoolsBtn = document.getElementById('open-devtools');

  const logDiv = document.getElementById('logs');
  const sysStatusEl = document.getElementById('sys-status');
  const gestureText = document.getElementById('gesture-text');

  const setModelStatus = s => {
    const el = document.getElementById('model-status');
    if (el) el.innerText = s;
  };
  const setCameraStatus = s => {
    const el = document.getElementById('camera-status');
    if (el) el.innerText = s;
  };
  const setDeviceInfo = s => {
    const el = document.getElementById('device-info');
    if (el) el.innerText = s;
  };
  const setPermInfo = s => {
    const el = document.getElementById('perm-info');
    if (el) el.innerText = s;
  };
  const setLastError = s => {
    const el = document.getElementById('last-error');
    if (el) el.innerText = s;
  };

  function log(msg) {
    const t = new Date().toLocaleTimeString();
    if (logDiv) logDiv.innerHTML = `<div>[${t}] ${msg}</div>` + logDiv.innerHTML;
    console.log('[APP]', msg);
    if (window.sys && window.sys.log) window.sys.log(msg);
  }

  // ---- state ----
  let currentStream = null;
  let handLandmarker = null;
  let lastMoveSentAt = 0;
  let lastClickAt = 0;
  const MOVE_MIN_MS = 8;         // throttle mouse move IPCs
  const CLICK_DEBOUNCE_MS = 500; // debounce clicks (ms)
  const PINCH_VOLUME_THROTTLE_MS = 50; // min ms between volume updates
  const PINCH_SENSITIVITY = 220;       // volume change per unit dist (dist is 0..1)
  const PINCH_DIST_MIN = 0.04;         // below this = click, not pinch
  const PINCH_DIST_MAX = 0.5;          // above this = move, not pinch
  const PINCH_DELTA_MIN = 0.006;       // ignore smaller movement (jitter)
  let currentDeviceId = null;
  let lastPinchDist = null;
  let lastVolumeAt = 0;
  let cachedVolume = null;            // avoid getVolume round-trip every frame
  let volumeUpdateInFlight = false;

  // ---- utils ----
  const nowMs = () => (new Date()).getTime();
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---- device & permissions ----
  async function enumerateDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter(d => d.kind === 'videoinput');
      setDeviceInfo(`${cams.length} (${cams.map(d => d.label || 'unnamed').join(', ')})`);
      log(`enumerateDevices: ${cams.length} cameras found`);
      return cams;
    } catch (e) {
      setDeviceInfo('enum failed');
      setLastError(e.message || String(e));
      log('enumerateDevices error: ' + (e && e.message ? e.message : String(e)));
      return [];
    }
  }

  async function permissionState() {
    try {
      const p = await navigator.permissions.query({ name: 'camera' });
      setPermInfo(p.state);
      p.onchange = () => setPermInfo(p.state);
      log('permission state: ' + p.state);
    } catch (e) {
      setPermInfo('query not supported');
      log('permission query not supported: ' + (e && e.message ? e.message : String(e)));
    }
  }

  async function populateCameraList(preferredDeviceId) {
    const cams = await enumerateDevices();
    if (!cameraSelect) return cams;
    cameraSelect.innerHTML = '';
    cams.forEach(cam => {
      const opt = document.createElement('option');
      opt.value = cam.deviceId;
      opt.text = cam.label || cam.deviceId;
      cameraSelect.appendChild(opt);
    });

    // choose preferred: explicit, non-front external, or first
    let chosen = null;
    if (preferredDeviceId) chosen = cams.find(c => c.deviceId === preferredDeviceId) || null;
    if (!chosen) chosen = cams.find(c => c.label && !/front|integrated|laptop|face/i.test(c.label)) || cams[0] || null;
    if (chosen) cameraSelect.value = chosen.deviceId;

    return cams;
  }

  // ---- camera control ----
  async function stopCurrentStream() {
    if (currentStream) {
      try {
        currentStream.getTracks().forEach(t => t.stop());
        currentStream = null;
        log('Stopped previous camera stream.');
      } catch (e) {
        console.warn('Error stopping stream', e);
      }
    }
    if (video) video.srcObject = null;
  }

  async function switchCameraTo(deviceId) {
    try {
      setCameraStatus('switching');
      setLastError('none');
      await stopCurrentStream();

      log('Switching to device: ' + deviceId);
      const constraints = {
        video: {
          deviceId: { exact: deviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);

      // HARD reset pipeline: detach, short wait, attach (fixes hung frames)
      video.srcObject = null;
      await sleep(150);
      video.srcObject = stream;
      await video.play();

      currentStream = stream;
      currentDeviceId = deviceId;

      video.onloadeddata = () => {
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
      };

      setCameraStatus('streaming');
      log('Camera streaming OK for device: ' + deviceId);
      return true;
    } catch (e) {
      setCameraStatus('error');
      setLastError(e.message || String(e));
      log('switchCameraTo failed: ' + (e && e.message ? e.message : String(e)));
      throw e;
    }
  }

  // ---- Mediapipe model loading ----
  const { FilesetResolver, HandLandmarker } = window.mediapipe?.tasks?.vision || {};

  async function loadModel() {
    if (!FilesetResolver || !HandLandmarker) {
      throw new Error('mediapipe.tasks.vision not available (check network)');
    }
    setModelStatus('loading');
    log('Loading model ...');
    try {
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/wasm"
      );

      // CPU delegate for reliability on Windows
      handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
          delegate: "CPU"
        },
        runningMode: "VIDEO",
        numHands: 1
      });

      setModelStatus('ready');
      log('Model loaded OK.');
      return true;
    } catch (e) {
      setModelStatus('error');
      setLastError('model:' + (e.message || String(e)));
      log('Model load error: ' + (e && e.stack ? e.stack : e));
      throw e;
    }
  }

  // ---- drawing ----
  function drawLandmarks(landmarks) {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#00f2ff';
    for (const p of landmarks) {
      const x = p.x * canvas.width;
      const y = p.y * canvas.height;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, 2 * Math.PI);
      ctx.fill();
    }
  }

  // ---- detection loop ----
  async function detectionLoop() {
    try {
      if (!handLandmarker || video.readyState < 2) {
        requestAnimationFrame(detectionLoop);
        return;
      }

      const results = handLandmarker.detectForVideo(video, performance.now());

      if (results && results.landmarks && results.landmarks.length > 0) {
        const lm = results.landmarks[0];

        drawLandmarks(lm);

        // fingertip landmarks: index tip = 8, thumb tip = 4
        const index = lm[8];
        const thumb = lm[4];

        // convert to target coords (mirror correction): x = 1 - index.x
        const targetX = 1 - index.x;
        const targetY = index.y;

        const now = nowMs();
        if (now - lastMoveSentAt > MOVE_MIN_MS) {
          lastMoveSentAt = now;
          if (window.sys && window.sys.move) {
            window.sys.move({ x: targetX, y: targetY }).catch(err => {/* ignore */});
          }
        }

        // thumb–index distance: used for click and pinch-to-volume
        const dist = Math.hypot(index.x - thumb.x, index.y - thumb.y);

        if (dist < PINCH_DIST_MIN) {
          // Fingers touching → click (one-shot)
          lastPinchDist = null;
          cachedVolume = null;
          if (now - lastClickAt > CLICK_DEBOUNCE_MS) {
            lastClickAt = now;
            gestureText.innerText = 'CLICK';
            gestureText.style.color = '#00f2ff';
            if (window.sys && window.sys.leftClick) {
              window.sys.leftClick().catch(() => {});
            }
          }
        } else if (dist >= PINCH_DIST_MIN && dist <= PINCH_DIST_MAX) {
          // Pinch zone: change in distance adjusts volume (pinch in = quieter, pinch out = louder)
          const delta = lastPinchDist !== null ? dist - lastPinchDist : 0;
          const canUpdate = (now - lastVolumeAt) >= PINCH_VOLUME_THROTTLE_MS &&
            Math.abs(delta) >= PINCH_DELTA_MIN &&
            !volumeUpdateInFlight &&
            window.sys && window.sys.setVolume;

          if (canUpdate) {
            const applyDelta = (currentVol) => {
              const change = Math.round(delta * PINCH_SENSITIVITY);
              if (change === 0) return currentVol;
              return Math.max(0, Math.min(100, currentVol + change));
            };

            volumeUpdateInFlight = true;
            lastVolumeAt = now;

            const doSet = (vol) => {
              window.sys.setVolume({ value: vol }).then(() => {
                cachedVolume = vol;
                volumeUpdateInFlight = false;
              }).catch(() => { volumeUpdateInFlight = false; });
            };

            if (cachedVolume !== null && typeof cachedVolume === 'number') {
              doSet(applyDelta(cachedVolume));
            } else {
              window.sys.getVolume().then((res) => {
                const v = (res && typeof res.value === 'number') ? res.value : 50;
                cachedVolume = v;
                doSet(applyDelta(v));
              }).catch(() => { volumeUpdateInFlight = false; });
            }
          }
          lastPinchDist = dist;
          gestureText.innerText = 'PINCH (volume)';
          gestureText.style.color = '#ffb347';
        } else {
          lastPinchDist = null;
          cachedVolume = null;
          gestureText.innerText = 'MOVE';
          gestureText.style.color = '#fff';
        }
      } else {
        // nothing detected
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        lastPinchDist = null;
        cachedVolume = null;
        gestureText.innerText = 'NO HAND';
        gestureText.style.color = '#bbb';
      }
    } catch (err) {
      setLastError('loop:' + (err && err.message ? err.message : String(err)));
      log('Detection loop error: ' + (err && err.stack ? err.stack : err));
    }
    requestAnimationFrame(detectionLoop);
  }

  // ---- quick checks ----
  async function runQuickChecks() {
    log('Running quick checks...');
    await enumerateDevices();
    await permissionState();
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      log('Quick check: getUserMedia OK (raw).');
      s.getTracks().forEach(t => t.stop());
    } catch (e) {
      log('Quick check: raw getUserMedia failed: ' + (e && e.message ? e.message : e));
    }
  }

  // ---- event wiring ----
  if (refreshBtn) refreshBtn.addEventListener('click', async () => { await populateCameraList(currentDeviceId); });
  if (restartBtn) restartBtn.addEventListener('click', () => location.reload());
  if (runChecksBtn) runChecksBtn.addEventListener('click', runQuickChecks);
  if (openDevtoolsBtn) openDevtoolsBtn.addEventListener('click', () => alert('Open DevTools with Ctrl+Shift+I'));

  if (cameraSelect) cameraSelect.addEventListener('change', async (e) => {
    const id = e.target.value;
    try {
      await switchCameraTo(id);
    } catch (err) {
      log('Switch camera error: ' + (err && err.message ? err.message : err));
    }
  });

  // ---- boot sequence ----
  (async function boot() {
    try {
      sysStatusEl.innerText = 'STARTING';
      log('Boot: starting up');

      await permissionState();
      await populateCameraList();

      // try to use selected camera
      if (cameraSelect && cameraSelect.value) {
        try {
          await switchCameraTo(cameraSelect.value);
        } catch (err) {
          log('Initial camera switch failed: ' + (err && err.message ? err.message : err));
        }
      }

      // Load model (do not block camera display)
      try {
        await loadModel();
      } catch (e) {
        log('Model load failed (you can still see camera): ' + (e && e.message ? e.message : e));
      }

      sysStatusEl.innerText = 'ONLINE';
      sysStatusEl.style.color = '#8f8';
      setModelStatus(handLandmarker ? 'ready' : 'not loaded');

      requestAnimationFrame(detectionLoop);
      log('System ONLINE — detection loop started (if model ready).');
      // expose debug helper
      window.__handmouse_debug = {
        enumerateDevices,
        permissionState,
        populateCameraList,
        switchCameraTo,
        handLandmarkerExists: () => !!handLandmarker,
        currentDeviceId: () => currentDeviceId
      };
    } catch (e) {
      setLastError(e.message || String(e));
      sysStatusEl.innerText = 'ERROR';
      sysStatusEl.style.color = '#ff6b6b';
      log('Startup error: ' + (e && e.stack ? e.stack : e));
    }
  })();

})();
