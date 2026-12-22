// public/labs/js/arduinoRecorder.js — record the running simulation (the
// circuit, or the 3D view if that's what's showing) together with the
// Serial Monitor, as a sharp, high-bitrate video.
//
// The circuit is live HTML/SVG, not a canvas, so the only faithful way to
// film it is the browser's own tab capture (getDisplayMedia, "this tab").
// While recording, the page switches to a clean "recording layout": the
// component palette and code editor are hidden, so the Serial Monitor fills
// the right column with large text. The video is cropped to the lab area:
// via Region Capture (track.cropTo) where supported (Chrome/Edge), which
// also proves the student picked THIS tab, otherwise by cropping each frame
// ourselves on a canvas.
(function () {
  const $ = (id) => document.getElementById(id);
  const btn = $("recordLabBtn");
  const menu = $("recordLabMenu");
  const body = document.querySelector(".lab-body");
  if (!btn || !menu || !body) return;

  const PREF_KEY = "arduinoLab.recordPrefs";
  const prefs = (() => {
    const def = { mode: "serial", run: true, audio: true };
    try { return Object.assign(def, JSON.parse(localStorage.getItem(PREF_KEY) || "{}")); } catch (_) { return def; }
  })();
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (_) {} };

  let rec = null; // the recording in progress

  function toast(msg) {
    let t = $("recToast");
    if (!t) { t = document.createElement("div"); t.id = "recToast"; t.className = "v3d-toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // ---- menu -------------------------------------------------------------
  function syncMenu() {
    menu.querySelectorAll("input[name=recMode]").forEach((r) => { r.checked = r.value === prefs.mode; });
    $("recRunSim").checked = !!prefs.run;
    $("recAudio").checked = !!prefs.audio;
  }
  function openMenu(open) {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) syncMenu();
  }
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (rec) { stop(); return; }
    openMenu(menu.hidden);
  });
  document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) openMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) openMenu(false); });
  menu.addEventListener("change", () => {
    const m = menu.querySelector("input[name=recMode]:checked");
    if (m) prefs.mode = m.value;
    prefs.run = $("recRunSim").checked;
    prefs.audio = $("recAudio").checked;
    savePrefs();
  });
  $("recStartBtn").addEventListener("click", () => { openMenu(false); start(); });

  // ---- layout -----------------------------------------------------------
  const LAYOUT = { serial: "lab-rec lab-rec--serial", circuit: "lab-rec lab-rec--circuit", whole: "" };
  function setLayout(mode) {
    document.body.classList.remove("lab-rec", "lab-rec--serial", "lab-rec--circuit");
    if (mode && LAYOUT[mode]) document.body.classList.add(...LAYOUT[mode].split(" "));
    window.dispatchEvent(new Event("resize")); // let Monaco, Blockly and the 3D view re-fit
  }
  // The element whose on-screen box is filmed.
  const regionEl = (mode) => (mode === "whole" ? null : body);

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  // ---- start / stop ------------------------------------------------------
  async function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !window.MediaRecorder || !window.LabVideo) {
      toast("Recording the lab needs Chrome or Edge on a computer.");
      return;
    }
    const mode = prefs.mode;
    setLayout(mode);
    await nextFrame();

    // Ask for a capture larger than the tab: Chrome then renders the tab at
    // a higher device scale (sharper text and wires) instead of upscaling.
    const dpr = window.devicePixelRatio || 1;
    const k = Math.min(Math.max(dpr, 2), 3840 / window.innerWidth, 2160 / window.innerHeight, 3);
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: LabVideo.FPS, max: LabVideo.FPS },
          width: { ideal: Math.round(window.innerWidth * k) },
          height: { ideal: Math.round(window.innerHeight * k) },
          displaySurface: "browser",
        },
        audio: prefs.audio ? { suppressLocalAudioPlayback: false } : false,
        preferCurrentTab: true,
        selfBrowserSurface: "include",
        surfaceSwitching: "exclude",
        systemAudio: "exclude",
        monitorTypeSurfaces: "exclude",
      });
    } catch (err) {
      setLayout(null);
      if (err && err.name !== "NotAllowedError") toast("Couldn't start recording: " + err.message);
      return;
    }

    const vTrack = stream.getVideoTracks()[0];
    try { vTrack.contentHint = "detail"; } catch (_) {}
    const settings = vTrack.getSettings ? vTrack.getSettings() : {};
    const isTab = !settings.displaySurface || settings.displaySurface === "browser";

    // Region Capture: Chrome crops the frames for us and refuses if the
    // student shared some other tab.
    const target = regionEl(mode);
    let cropped = false;
    if (target && isTab && window.CropTarget && vTrack.cropTo) {
      try { await vTrack.cropTo(await CropTarget.fromElement(target)); cropped = true; } catch (_) { cropped = false; }
    }

    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([vTrack]);
    // Chrome pauses muted videos that aren't on the page, so keep it in the
    // page as an invisible 2px dot (it never shows up in the recording).
    video.style.cssText = "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1";
    document.body.appendChild(video);
    video.play().catch(() => {});
    // Wait for the first frame, but never hang in the recording layout.
    // Tab capture only sends a frame when the page repaints, so nudge one
    // (an invisible 1px dot changing opacity) in case nothing is moving.
    const nudge = document.createElement("div");
    nudge.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;z-index:1;background:#000;opacity:0.01";
    document.body.appendChild(nudge);
    // Give the first frame up to 3 s, but don't depend on it: the frame
    // size is known from the track settings, and frames are drawn as they come.
    await new Promise((res) => {
      const t0 = performance.now();
      const poll = () => {
        nudge.style.opacity = nudge.style.opacity === "0.01" ? "0.02" : "0.01";
        if (video.paused) video.play().catch(() => {});
        if (video.videoWidth > 0 || performance.now() - t0 > 3000) { nudge.remove(); return res(); }
        setTimeout(poll, 50);
      };
      poll();
    });
    if (vTrack.readyState === "ended") {
      video.remove();
      stream.getTracks().forEach((t) => t.stop());
      setLayout(null);
      toast("Sharing stopped before recording began.");
      return;
    }
    const live = vTrack.getSettings ? vTrack.getSettings() : {};
    const frameW = () => video.videoWidth || live.width || window.innerWidth;
    const frameH = () => video.videoHeight || live.height || window.innerHeight;

    // Manual crop is only safe when the frame really is this tab (same shape).
    const aspectOk = Math.abs(frameW() / frameH() - window.innerWidth / window.innerHeight) < 0.03;
    const manualCrop = !!target && !cropped && isTab && aspectOk;

    // Source rectangle inside the captured frame, recomputed every frame so
    // a resized window keeps the right region. Letterbox-safe.
    function srcRect() {
      const vw = frameW(), vh = frameH();
      if (!manualCrop) return [0, 0, vw, vh];
      const iw = window.innerWidth, ih = window.innerHeight;
      const s = Math.min(vw / iw, vh / ih);
      const ox = (vw - iw * s) / 2, oy = (vh - ih * s) / 2;
      const r = target.getBoundingClientRect();
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      const w = Math.min(iw, r.right) - x, h = Math.min(ih, r.bottom) - y;
      return [ox + x * s, oy + y * s, w * s, h * s];
    }

    const [, , sw0, sh0] = srcRect();
    const fit = Math.min(1, 3840 / sw0, 2160 / sh0);
    const canvas = document.createElement("canvas");
    canvas.width = LabVideo.even(sw0 * fit);
    canvas.height = LabVideo.even(sh0 * fit);
    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.imageSmoothingQuality = "high";
    // Draw at a steady frame rate (not only when the tab repaints), so
    // still moments stay in the video at their real length.
    const draw = () => {
      if (!rec) return;
      if (video.paused) video.play().catch(() => {});
      if (!video.videoWidth) return; // no frame from the tab yet
      const [sx, sy, sw, sh] = srcRect();
      if (sw > 0 && sh > 0) ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    };

    const out = canvas.captureStream(LabVideo.FPS);
    const aTrack = stream.getAudioTracks()[0];
    if (aTrack) out.addTrack(aTrack);

    let mr;
    try {
      mr = LabVideo.record(out, {
        width: canvas.width, height: canvas.height, withAudio: !!aTrack, prefix: "arduino-lab",
        onSaved: (blob, name) => toast(`Saved ${name} (${canvas.width}×${canvas.height}, ${LabVideo.mb(blob.size)}) 🎬`),
        onEmpty: () => toast("Nothing was recorded. " + LabVideo.STALL_MSG),
        onStall: () => toast(LabVideo.STALL_MSG),
      });
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      setLayout(null);
      toast("Couldn't start recording: " + err.message);
      return;
    }

    const startedAt = performance.now();
    const label = btn.querySelector(".rec-label");
    const tick = () => { if (label) label.textContent = LabVideo.mmss(performance.now() - startedAt); };
    rec = { mr, stream, out, video, timer: setInterval(tick, 500), drawTimer: setInterval(draw, 1000 / LabVideo.FPS) };
    tick();
    draw();
    btn.classList.add("lab-icon-btn--rec");
    btn.title = "Stop recording and save the video";
    vTrack.addEventListener("ended", stop); // "Stop sharing" in the browser bar

    if (target && !cropped && !manualCrop) toast("Recording the whole shared screen (it wasn't this tab, so it couldn't be cropped).");

    // Start the simulation too, if asked and it isn't already running.
    if (prefs.run) {
      const stopBtn = $("stopBtn"), runBtn = $("runBtn");
      if (runBtn && stopBtn && stopBtn.disabled) runBtn.click();
    }
  }

  function stop() {
    if (!rec) return;
    const r = rec;
    rec = null;
    clearInterval(r.timer);
    clearInterval(r.drawTimer);
    if (r.mr.state !== "inactive") r.mr.stop();
    setTimeout(() => {
      r.stream.getTracks().forEach((t) => t.stop());
      r.out.getTracks().forEach((t) => t.stop());
      r.video.srcObject = null;
      r.video.remove();
    }, 1500);
    btn.classList.remove("lab-icon-btn--rec");
    btn.title = "Record the simulation and Serial Monitor";
    const label = btn.querySelector(".rec-label");
    if (label) label.textContent = "";
    setLayout(null);
  }

  window.addEventListener("beforeunload", () => { if (rec) stop(); });
  window.ArduinoLabRecorder = { start, stop, isRecording: () => !!rec };
})();
