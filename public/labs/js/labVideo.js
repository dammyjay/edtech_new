// public/labs/js/labVideo.js — shared video recorder for the Arduino Lab
// (the 3D view in arduino3d.js, the circuit + Serial Monitor in
// arduinoRecorder.js).
//
// Main path: WebCodecs. We encode each frame ourselves (H.264 High profile)
// and pack the result into an .mp4 with mp4-muxer. This does NOT depend on
// the browser's MediaRecorder, which on some computers (weak or missing
// graphics card, certain drivers) silently records nothing. It also gives
// full control of sharpness: frame size, bitrate and keyframes.
// Fallback: MediaRecorder (browsers without WebCodecs, e.g. older Firefox).
(function () {
  const FPS = 30;
  const MUXER_URL = "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js";

  // ~0.16 bits per pixel per frame: crisp for diagrams, wires and code
  // text. 1080p ≈ 10 Mbps, 1440p ≈ 18 Mbps, capped at 32 Mbps. Still
  // scenes come out far smaller: the encoder only spends bits on change.
  function bitrate(w, h, fps) {
    return Math.round(Math.min(32e6, Math.max(10e6, w * h * (fps || FPS) * 0.16)));
  }

  // Encoders want even frame sizes.
  const even = (n) => Math.max(2, Math.round(n) - (Math.round(n) % 2));

  function fileName(prefix) {
    const raw = (document.getElementById("projectNameInput") || {}).value || prefix || "arduino";
    const name = raw.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 50) || "arduino";
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    return `${name}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function download(blob, filename) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  // ---- logo watermark ------------------------------------------------------
  // Stamped onto every recorded frame (top-right): the JK Technology logo on
  // a soft, see-through white badge so it reads on light and dark scenes.
  const LOGO_URL = "/images/JKT%20logo.png"; // same origin: the canvas stays readable
  let logoPromise = null;
  function loadLogo() {
    if (!logoPromise) {
      logoPromise = new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null); // no logo is better than no video
        img.src = LOGO_URL;
      });
    }
    return logoPromise;
  }
  function stampLogo(canvas, img) {
    if (!img) return;
    const ctx = canvas.getContext("2d");
    const w = Math.round(Math.min(220, Math.max(64, canvas.width * 0.075)));
    const h = Math.round(w * img.naturalHeight / img.naturalWidth);
    const pad = Math.round(w * 0.1), m = Math.round(Math.max(10, canvas.width * 0.012));
    const bw = w + pad * 2, bh = h + pad * 2, r = Math.round(pad * 1.2);
    const x = canvas.width - m - bw, y = m;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0); // some canvases (html2canvas) keep a zoom applied
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, bw, bh, r); else ctx.rect(x, y, bw, bh);
    ctx.fill();
    ctx.globalAlpha = 0.8;
    ctx.drawImage(img, x + pad, y + pad, w, h);
    ctx.restore();
  }

  // A copy of `source` (canvas/image) with the logo stamped on: for
  // screenshots and image exports.
  async function stampedCopy(source, w, h) {
    const img = await loadLogo();
    const c = document.createElement("canvas");
    c.width = w || source.width;
    c.height = h || source.height;
    c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
    stampLogo(c, img);
    return c;
  }

  // ---- sound: your voice + the lab's own sounds ----------------------------
  // The microphone, tuned for speech. Rejects if the student says no.
  function getMic() {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  }

  // One audio track from several (voice + tab sound), mixed with Web Audio.
  // Returns { track, stop() } or null when there is nothing to mix.
  function mixAudio(tracks) {
    tracks = tracks.filter(Boolean);
    if (!tracks.length) return null;
    if (tracks.length === 1) return { track: tracks[0], stop() {} };
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const dest = ac.createMediaStreamDestination();
    for (const t of tracks) ac.createMediaStreamSource(new MediaStream([t])).connect(dest);
    if (ac.state === "suspended") ac.resume().catch(() => {});
    return { track: dest.stream.getAudioTracks()[0], stop() { ac.close().catch(() => {}); } };
  }

  let muxerPromise = null;
  function loadMuxer() {
    if (window.Mp4Muxer) return Promise.resolve(window.Mp4Muxer);
    if (!muxerPromise) {
      muxerPromise = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = MUXER_URL;
        s.onload = () => (window.Mp4Muxer ? resolve(window.Mp4Muxer) : reject(new Error("mp4-muxer missing")));
        s.onerror = () => { muxerPromise = null; reject(new Error("Couldn't load the video packer.")); };
        document.head.appendChild(s);
      });
    }
    return muxerPromise;
  }

  // First H.264 setup this computer can encode at this size: hardware if it
  // works, otherwise software (no graphics card needed).
  async function pickVideoConfig(width, height) {
    if (!window.VideoEncoder || !window.VideoFrame) return null;
    const codecs = ["avc1.640033", "avc1.4d0033", "avc1.42e033"]; // High, Main, Baseline (level 5.1)
    for (const accel of ["no-preference", "prefer-software"]) {
      for (const codec of codecs) {
        const cfg = { codec, width, height, bitrate: bitrate(width, height), framerate: FPS, hardwareAcceleration: accel, latencyMode: "quality", avc: { format: "avc" } };
        try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (_) {}
      }
    }
    return null;
  }

  // AAC (plays everywhere), else Opus, at the rate and channel count the
  // audio really arrives in (a mismatch makes the encoder fail silently).
  async function pickAudioConfig(sampleRate, numberOfChannels) {
    if (!window.AudioEncoder || numberOfChannels < 1 || numberOfChannels > 2) return null;
    for (const [codec, mux] of [["mp4a.40.2", "aac"], ["opus", "opus"]]) {
      const cfg = { codec, sampleRate, numberOfChannels, bitrate: numberOfChannels === 1 ? 128000 : 192000 };
      try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch (_) {}
    }
    return null;
  }

  // Collects the muxer's output as Blobs (which the browser can keep on
  // disk, so long recordings don't eat memory). Writes normally append;
  // the few that go back (header sizes) are kept as patches.
  function blobSink() {
    const parts = [], patches = [];
    let size = 0;
    return {
      write(data, pos) {
        if (pos >= size) { parts.push({ pos, blob: new Blob([data]) }); size = pos + data.byteLength; }
        else patches.push({ pos, bytes: data.slice() });
      },
      finish(type) {
        const out = [];
        for (const p of parts) {
          const start = p.pos, end = p.pos + p.blob.size;
          let cur = start;
          for (const q of patches.filter((q) => q.pos < end && q.pos + q.bytes.length > start).sort((a, b) => a.pos - b.pos)) {
            const a = Math.max(q.pos, cur), b = Math.min(q.pos + q.bytes.length, end);
            if (b <= a) continue;
            if (a > cur) out.push(p.blob.slice(cur - start, a - start));
            out.push(q.bytes.slice(a - q.pos, b - q.pos));
            cur = b;
          }
          if (cur < end) out.push(p.blob.slice(cur - start));
        }
        return new Blob(out, { type });
      },
    };
  }

  // ---- WebCodecs recorder ------------------------------------------------
  async function webCodecsRecorder(o, vcfg) {
    const Mux = await loadMuxer();
    const t0 = performance.now();
    const nowUs = () => Math.round((performance.now() - t0) * 1000);

    // Audio: wait (briefly) for the first real samples and set the encoder
    // up from them.
    let acfg = null, reader = null, firstAudio = null, offset = 0;
    if (o.audioTrack && window.MediaStreamTrackProcessor && window.AudioEncoder) {
      reader = new MediaStreamTrackProcessor({ track: o.audioTrack }).readable.getReader();
      const r = await Promise.race([reader.read().catch(() => null), new Promise((res) => setTimeout(() => res(null), 2500))]);
      if (r && !r.done && r.value) {
        firstAudio = r.value;
        offset = nowUs() - firstAudio.timestamp;
        acfg = await pickAudioConfig(firstAudio.sampleRate, firstAudio.numberOfChannels);
      }
      if (!acfg) {
        if (firstAudio) firstAudio.close();
        firstAudio = null;
        reader.cancel().catch(() => {});
        reader = null;
      }
    }
    const sink = blobSink();
    const muxer = new Mux.Muxer({
      target: new Mux.StreamTarget({ onData: (data, pos) => sink.write(data, pos), chunked: true }),
      video: { codec: "avc", width: vcfg.width, height: vcfg.height, frameRate: FPS },
      audio: acfg ? { codec: acfg.mux, sampleRate: acfg.cfg.sampleRate, numberOfChannels: acfg.cfg.numberOfChannels } : undefined,
      fastStart: false,
      firstTimestampBehavior: "cross-track-offset",
    });

    let chunks = 0, failed = null, stopped = false;
    let enc, needKey = true, lastKey = -1e9, lastTs = -1e9;
    const makeEncoder = (cfg) => {
      const e = new VideoEncoder({
        output: (chunk, meta) => { chunks++; muxer.addVideoChunk(chunk, meta); },
        error: (err) => {
          // A hardware encoder that gives up mid-way: retry in software once.
          if (cfg.hardwareAcceleration !== "prefer-software" && !stopped) {
            try { enc = makeEncoder(Object.assign({}, cfg, { hardwareAcceleration: "prefer-software" })); needKey = true; return; } catch (_) {}
          }
          failed = err;
        },
      });
      e.configure(cfg);
      return e;
    };
    enc = makeEncoder(vcfg);

    // Audio: read the raw samples from the track, encode, and line the
    // timestamps up with the video clock.
    let aenc = null;
    if (acfg) {
      aenc = new AudioEncoder({
        output: (chunk, meta) => {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          const ts = chunk.timestamp + offset;
          if (ts < 0) return;
          muxer.addAudioChunk(new EncodedAudioChunk({ type: chunk.type, timestamp: ts, duration: chunk.duration || undefined, data }), meta);
        },
        error: () => { aenc = null; },
      });
      aenc.configure(acfg.cfg);
      const encodeAudio = (ad) => { try { if (aenc && aenc.state === "configured" && !stopped) aenc.encode(ad); } catch (_) {} ad.close(); };
      encodeAudio(firstAudio);
      (async () => {
        for (;;) {
          let r;
          try { r = await reader.read(); } catch (_) { break; }
          if (r.done) break;
          encodeAudio(r.value);
        }
      })();
    }

    const stallTimer = setTimeout(() => { if (!chunks && !stopped && o.onStall) o.onStall(); }, 4000);

    return {
      mode: "webcodecs",
      width: vcfg.width,
      height: vcfg.height,
      audio: !!acfg,
      // Call right after the source canvas was drawn.
      frame() {
        if (stopped || failed || enc.state !== "configured") return;
        const ts = nowUs();
        if (ts - lastTs < 1e6 / FPS - 2000) return; // at most ~30 fps
        if (enc.encodeQueueSize > 6) return;      // slow computer: drop, don't pile up
        stampLogo(o.canvas, o.logo);
        const keyFrame = needKey || ts - lastKey >= 2e6;
        const f = new VideoFrame(o.canvas, { timestamp: ts, duration: Math.round(1e6 / FPS) });
        try { enc.encode(f, { keyFrame }); } finally { f.close(); }
        lastTs = ts;
        if (keyFrame) { lastKey = ts; needKey = false; }
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        clearTimeout(stallTimer);
        try { if (reader) await reader.cancel(); } catch (_) {}
        try { if (enc.state === "configured") await enc.flush(); } catch (_) {}
        try { if (aenc && aenc.state === "configured") await aenc.flush(); } catch (_) {}
        try { enc.close(); } catch (_) {}
        try { if (aenc) aenc.close(); } catch (_) {}
        if (!chunks) { if (o.onEmpty) o.onEmpty(); return; }
        muxer.finalize();
        const blob = sink.finish("video/mp4");
        const name = fileName(o.prefix) + ".mp4";
        download(blob, name);
        if (o.onSaved) o.onSaved(blob, name);
      },
    };
  }

  // ---- MediaRecorder fallback --------------------------------------------
  function pickType(withAudio) {
    if (!window.MediaRecorder) return "";
    const list = withAudio
      ? ["video/mp4;codecs=avc1.640033,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      : ["video/mp4;codecs=avc1.640033", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
    return list.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  }

  function mediaRecorderRecorder(o) {
    const stream = o.canvas.captureStream(FPS);
    if (o.audioTrack) stream.addTrack(o.audioTrack);
    const type = pickType(!!o.audioTrack);
    const opts = { videoBitsPerSecond: bitrate(o.canvas.width, o.canvas.height) };
    if (type) opts.mimeType = type;
    if (o.audioTrack) opts.audioBitsPerSecond = 192000;
    const mr = new MediaRecorder(stream, opts);
    const chunks = [];
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stallTimer = setTimeout(() => { if (!chunks.length && mr.state === "recording" && o.onStall) o.onStall(); }, 4000);
    let done;
    const finished = new Promise((r) => (done = r));
    mr.onstop = () => {
      clearTimeout(stallTimer);
      stream.getVideoTracks().forEach((t) => t.stop());
      const mime = mr.mimeType || type || "video/webm";
      const blob = new Blob(chunks, { type: mime });
      if (!blob.size) { if (o.onEmpty) o.onEmpty(); }
      else {
        const name = fileName(o.prefix) + (mime.includes("mp4") ? ".mp4" : ".webm");
        download(blob, name);
        if (o.onSaved) o.onSaved(blob, name);
      }
      done();
    };
    mr.start(1000);
    return {
      mode: "mediarecorder", width: o.canvas.width, height: o.canvas.height, audio: !!o.audioTrack,
      frame() { stampLogo(o.canvas, o.logo); }, // the stream picks up the stamped canvas
      stop() { if (mr.state !== "inactive") mr.stop(); return finished; },
    };
  }

  // Record `canvas` (a 2D canvas the caller redraws, calling rec.frame()
  // after each draw). Options: audioTrack, prefix, onSaved(blob, name),
  // onEmpty(), onStall(). Set window.LAB_VIDEO_MODE = "mediarecorder" to
  // force the fallback (testing).
  async function createRecorder(o) {
    o = Object.assign({}, o, { logo: await loadLogo() });
    const vcfg = window.LAB_VIDEO_MODE === "mediarecorder" ? null : await pickVideoConfig(o.canvas.width, o.canvas.height);
    if (vcfg) {
      try { return await webCodecsRecorder(o, vcfg); } catch (err) { console.warn("WebCodecs recorder unavailable, using MediaRecorder:", err); }
    }
    if (!window.MediaRecorder || !o.canvas.captureStream) throw new Error("This browser can't record video. Use Chrome or Edge.");
    return mediaRecorderRecorder(o);
  }

  const STALL_MSG = "Your browser isn't producing video frames. Update Chrome/Edge, then try again.";
  const mmss = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const mb = (bytes) => (bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1) + " MB";

  // Fetch the logo and the MP4 packer while the page is idle, so pressing
  // record starts at once.
  (window.requestIdleCallback || ((f) => setTimeout(f, 3000)))(() => { loadLogo(); if (window.VideoEncoder) loadMuxer().catch(() => {}); });

  window.LabVideo = { STALL_MSG, FPS, bitrate, even, fileName, download, createRecorder, loadMuxer, loadLogo, stampLogo, stampedCopy, getMic, mixAudio, mmss, mb };
})();
