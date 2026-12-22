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
    const def = { circuit: true, v3d: false, serial: true, whole: false, run: true, audio: false, mic: false };
    let p = def, saved = {};
    try { saved = JSON.parse(localStorage.getItem(PREF_KEY) || "{}") || {}; p = Object.assign(def, saved); } catch (_) {}
    // The old single "Include sound" tick was meant for the voice: carry it over.
    if (saved.mic === undefined && saved.audio) p.mic = true;
    // Older saved choice (a single mode) → the matching ticks.
    if (p.mode) {
      Object.assign(p, { circuit: true, v3d: false, serial: p.mode === "serial", whole: p.mode === "whole" });
      delete p.mode;
    }
    return p;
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
    $("recPartCircuit").checked = !!prefs.circuit;
    $("recPart3d").checked = !!prefs.v3d;
    $("recPartSerial").checked = !!prefs.serial;
    $("recWhole").checked = !!prefs.whole;
    ["recPartCircuit", "recPart3d", "recPartSerial"].forEach((id) => { $(id).disabled = !!prefs.whole; });
    $("recRunSim").checked = !!prefs.run;
    $("recAudio").checked = !!prefs.audio;
    $("recMic").checked = !!prefs.mic;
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
    prefs.circuit = $("recPartCircuit").checked;
    prefs.v3d = $("recPart3d").checked;
    prefs.serial = $("recPartSerial").checked;
    prefs.whole = $("recWhole").checked;
    prefs.run = $("recRunSim").checked;
    prefs.audio = $("recAudio").checked;
    prefs.mic = $("recMic").checked;
    savePrefs();
    syncMenu();
  });
  $("recStartBtn").addEventListener("click", () => {
    if (!prefs.whole && !prefs.circuit && !prefs.v3d && !prefs.serial) { toast("Tick at least one: Circuit, 3D view or Serial Monitor."); return; }
    openMenu(false);
    start();
  });

  // ---- layout -----------------------------------------------------------
  // The workspace view (Circuit / 3D / Both in the top bar) is switched to
  // match the ticks while recording, and put back afterwards.
  const currentView = () => (document.querySelector("#viewModeSwitch [data-view].is-active") || {}).dataset?.view || "circuit";
  const switchView = (v) => {
    const b = document.querySelector(`#viewModeSwitch [data-view="${v}"]`);
    if (b && currentView() !== v) b.click();
  };
  function plan() {
    if (prefs.whole) return { whole: true };
    const p = { circuit: !!prefs.circuit, v3d: !!prefs.v3d, serial: !!prefs.serial };
    p.view = p.circuit && p.v3d ? "both" : p.v3d ? "3d" : p.circuit ? "circuit" : null; // null: Serial Monitor alone
    return p;
  }
  const REC_CLASSES = ["lab-rec", "lab-rec--serial", "lab-rec--circuit", "lab-rec--serialonly"];
  function setLayout(p) {
    document.body.classList.remove(...REC_CLASSES);
    if (p && !p.whole) {
      document.body.classList.add("lab-rec");
      if (!p.serial) document.body.classList.add("lab-rec--circuit");     // no right column
      else if (p.view) document.body.classList.add("lab-rec--serial");    // big Serial Monitor beside
      else document.body.classList.add("lab-rec--serial", "lab-rec--serialonly");
    }
    window.dispatchEvent(new Event("resize")); // let Monaco, Blockly and the 3D view re-fit
  }
  let restoreView = null;
  function restoreLayout() {
    setLayout(null);
    if (restoreView) switchView(restoreView);
    restoreView = null;
  }
  // The element whose on-screen box is filmed.
  const regionEl = (p) => (p.whole ? null : p.view ? body : body.querySelector(".right-panel"));
  // Wait (up to 6 s) for the 3D view to draw, so the video doesn't open on an empty panel.
  async function waitFor3d() {
    const t0 = performance.now();
    while (performance.now() - t0 < 6000) {
      if (document.querySelector("#view3dCanvasWrap canvas")) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  // ---- frames from the shared tab ------------------------------------------
  // Preferred: read frames straight off the track (MediaStreamTrackProcessor).
  // That skips the <video> element, whose playback pipeline on some
  // computers (no/weak graphics card) never receives a picture.
  function frameSource(track) {
    if (window.MediaStreamTrackProcessor && window.VideoFrame) {
      // Each frame is copied into `hold` and released at once: the capture
      // has only a few frame buffers, and keeping one open can stall it.
      const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      const hold = document.createElement("canvas");
      const hctx = hold.getContext("2d", { alpha: false });
      let got = 0, closed = false;
      (async () => {
        for (;;) {
          let r;
          try { r = await reader.read(); } catch (_) { break; }
          if (r.done) break;
          const f = r.value;
          if (!closed) {
            if (hold.width !== f.displayWidth || hold.height !== f.displayHeight) { hold.width = f.displayWidth; hold.height = f.displayHeight; }
            hctx.drawImage(f, 0, 0);
            got++;
          }
          f.close();
          if (closed) break;
        }
      })();
      return {
        w: () => (got ? hold.width : 0),
        h: () => (got ? hold.height : 0),
        image: () => hold,
        frames: () => got,
        wake() {},
        close() { closed = true; reader.cancel().catch(() => {}); },
      };
    }
    // Fallback: a <video> element. Chrome pauses muted videos that are not
    // on the page, so it sits in the page as an invisible 2px dot.
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    video.style.cssText = "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1";
    document.body.appendChild(video);
    video.play().catch(() => {});
    return {
      w: () => video.videoWidth,
      h: () => video.videoHeight,
      image: () => video,
      wake() { if (video.paused) video.play().catch(() => {}); },
      close() { video.srcObject = null; video.remove(); },
    };
  }

  function makeNudge(target) {
    const dot = document.createElement("div");
    dot.setAttribute("aria-hidden", "true");
    document.body.appendChild(dot);
    let on = false;
    const place = () => {
      const r = target ? target.getBoundingClientRect() : { right: window.innerWidth, bottom: window.innerHeight };
      dot.style.cssText = `position:fixed;left:${Math.max(0, r.right - 3)}px;top:${Math.max(0, r.bottom - 3)}px;width:2px;height:2px;pointer-events:none;z-index:2147483647;opacity:0.03;background:${on ? "#000" : "#111"}`;
    };
    const timer = setInterval(() => { on = !on; place(); }, 80);
    place();
    return { stop() { clearInterval(timer); dot.remove(); } };
  }

  // ---- start / stop ------------------------------------------------------
  let starting = false;
  async function start() {
    if (starting || rec) return;
    starting = true;
    try { await startInner(); } finally { starting = false; }
  }

  async function startInner() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !window.MediaRecorder || !window.LabVideo) {
      toast("Recording the lab needs Chrome or Edge on a computer.");
      return;
    }
    const p = plan();
    // Switch the view now (the 3D view loads while the share prompt is
    // open); getDisplayMedia must be called right after the click.
    restoreView = currentView();
    if (p.view) switchView(p.view);
    setLayout(p);
    await nextFrame();

    // Normal-quality tab capture (the tab's own resolution): the plain
    // request is the one that works on every computer tested.
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: LabVideo.FPS, max: LabVideo.FPS },
          width: { ideal: Math.round(window.innerWidth * (window.devicePixelRatio || 1)) },
          height: { ideal: Math.round(window.innerHeight * (window.devicePixelRatio || 1)) },
        },
        audio: !!prefs.audio,
        preferCurrentTab: true,
      });
    } catch (err) {
      restoreLayout();
      if (err && err.name !== "NotAllowedError") toast("Couldn't start recording: " + err.message);
      return;
    }

    const vTrack = stream.getVideoTracks()[0];
    const settings = vTrack.getSettings ? vTrack.getSettings() : {};
    const isTab = !settings.displaySurface || settings.displaySurface === "browser";

    // The lab area is cropped out of each frame here in the page.
    if (p.v3d) await waitFor3d();
    const target = regionEl(p);
    const cropped = false;

    const src = frameSource(vTrack);
    // Tab capture only sends a frame when the page repaints INSIDE the
    // filmed area, so a still circuit (nothing running yet, a blank LCD)
    // would send none at all. A practically invisible dot just inside the
    // area's bottom-right corner flickers between two near-identical shades
    // for the whole recording, so frames always keep coming.
    const nudge = makeNudge(target);
    // Give the first frame up to 3 s, but don't depend on it: the frame
    // size is known from the track settings, and frames are drawn as they come.
    await new Promise((res) => {
      const t0 = performance.now();
      const poll = () => {
        src.wake();
        if (src.w() > 0 || performance.now() - t0 > 3000) return res();
        setTimeout(poll, 50);
      };
      poll();
    });
    if (vTrack.readyState === "ended") {
      nudge.stop();
      src.close();
      stream.getTracks().forEach((t) => t.stop());
      restoreLayout();
      toast("Sharing stopped before recording began.");
      return;
    }
    const live = vTrack.getSettings ? vTrack.getSettings() : {};
    const frameW = () => src.w() || live.width || window.innerWidth;
    const frameH = () => src.h() || live.height || window.innerHeight;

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
      src.wake();
      if (!src.w()) return; // no frame from the tab yet
      const [sx, sy, sw, sh] = srcRect();
      if (sw > 0 && sh > 0) {
        ctx.drawImage(src.image(), sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        rec.vr.frame();
      }
    };

    // Sound: your voice (microphone) and/or the tab's own sounds, mixed.
    const notes = [];
    let mic = null;
    if (prefs.mic) {
      try { mic = await LabVideo.getMic(); }
      catch (_) { notes.push("Microphone blocked — recording without your voice (allow it in the address bar, then try again)."); }
    }
    const tabAudio = stream.getAudioTracks()[0] || null;
    if (prefs.audio && !tabAudio) notes.push("No lab sound: tick “Also share tab audio” in the share window next time.");
    const mix = LabVideo.mixAudio([mic && mic.getAudioTracks()[0], tabAudio]);
    let vr;
    try {
      vr = await LabVideo.createRecorder({
        canvas, audioTrack: mix && mix.track, prefix: "arduino-lab",
        onSaved: (blob, name) => toast(`Saved ${name} (${canvas.width}×${canvas.height}, ${LabVideo.mb(blob.size)}) 🎬`),
        onEmpty: () => toast("Nothing was recorded. " + LabVideo.STALL_MSG),
        onStall: () => toast(LabVideo.STALL_MSG),
      });
    } catch (err) {
      nudge.stop();
      src.close();
      stream.getTracks().forEach((t) => t.stop());
      if (mic) mic.getTracks().forEach((t) => t.stop());
      if (mix) mix.stop();
      restoreLayout();
      toast("Couldn't start recording: " + err.message);
      return;
    }

    const startedAt = performance.now();
    const label = btn.querySelector(".rec-label");
    const tick = () => { if (label) label.textContent = LabVideo.mmss(performance.now() - startedAt); };
    rec = { vr, stream, src, nudge, mic, mix, timer: setInterval(tick, 500), drawTimer: setInterval(draw, 1000 / LabVideo.FPS) };
    tick();
    draw();
    btn.classList.add("lab-icon-btn--rec");
    btn.title = "Stop recording and save the video";
    vTrack.addEventListener("ended", stop); // "Stop sharing" in the browser bar

    if (target && !cropped && !manualCrop) notes.push("Recording the whole shared screen (it wasn't this tab, so it couldn't be cropped).");
    if (mix && !vr.audio) notes.push("This browser couldn't record the sound; the video is silent.");
    if (notes.length) toast(notes.join(" "));
    else if (mic) toast("🎙 Recording with your voice — speak any time.");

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
    Promise.resolve(r.vr.stop()).finally(() => {
      r.stream.getTracks().forEach((t) => t.stop());
      if (r.mic) r.mic.getTracks().forEach((t) => t.stop());
      if (r.mix) r.mix.stop();
      r.src.close();
      r.nudge.stop();
    });
    btn.classList.remove("lab-icon-btn--rec");
    btn.title = "Record the simulation and Serial Monitor";
    const label = btn.querySelector(".rec-label");
    if (label) label.textContent = "";
    restoreLayout();
  }

  window.addEventListener("beforeunload", () => { if (rec) stop(); });
  window.ArduinoLabRecorder = {
    start, stop,
    isRecording: () => !!rec,
    // For support/debugging: frames received from the tab so far.
    stats: () => (rec ? { framesIn: rec.src.frames ? rec.src.frames() : null, track: rec.stream.getVideoTracks()[0].readyState } : null),
  };
})();
