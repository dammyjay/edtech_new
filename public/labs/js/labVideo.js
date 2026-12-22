// public/labs/js/labVideo.js — shared video settings for the Arduino Lab's
// recorders (the 3D view in arduino3d.js, the circuit + Serial Monitor in
// arduinoRecorder.js): best codec the browser can record, a bitrate high
// enough for sharp text and edges, and saving the file.
(function () {
  const FPS = 30;

  // H.264 High profile (avc1.64…) first: MP4 plays everywhere (WhatsApp,
  // PowerPoint, phones) and High profile allows large frames. VP9 WebM is
  // the fallback (Firefox).
  function pickType(withAudio) {
    if (!window.MediaRecorder) return "";
    const list = withAudio
      ? ["video/mp4;codecs=avc1.640033,mp4a.40.2", "video/mp4;codecs=avc1.640033,opus", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4",
         "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      : ["video/mp4;codecs=avc1.640033", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
    return list.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  }

  // ~0.16 bits per pixel per frame: crisp for diagrams, wires and code
  // text. 1080p ≈ 10 Mbps, 1440p ≈ 18 Mbps, capped at 32 Mbps.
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

  // Starts a MediaRecorder on `stream`; onSaved(blob, name) after stop.
  // onStall fires once if ~4 s pass with no encoded data (some GPU drivers
  // silently produce nothing), so the student hears about it right away.
  function record(stream, { width, height, withAudio, prefix, onSaved, onEmpty, onStall }) {
    const type = pickType(withAudio);
    const opts = { videoBitsPerSecond: bitrate(width, height) };
    if (type) opts.mimeType = type;
    if (withAudio) opts.audioBitsPerSecond = 192000;
    const mr = new MediaRecorder(stream, opts);
    const chunks = [];
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stallTimer = setTimeout(() => { if (!chunks.length && mr.state === "recording" && onStall) onStall(); }, 4000);
    mr.onstop = () => {
      clearTimeout(stallTimer);
      const mime = mr.mimeType || type || "video/webm";
      const blob = new Blob(chunks, { type: mime });
      if (!blob.size) { onEmpty && onEmpty(); return; }
      const name = fileName(prefix) + (mime.includes("mp4") ? ".mp4" : ".webm");
      download(blob, name);
      onSaved && onSaved(blob, name);
    };
    mr.start(1000);
    return mr;
  }

  const mmss = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const mb = (bytes) => (bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1) + " MB";

  const STALL_MSG = "Your browser isn't producing video frames. Update Chrome/Edge and make sure \"Use graphics acceleration\" is on in its settings, then try again.";

  window.LabVideo = { STALL_MSG, FPS, pickType, bitrate, even, fileName, download, record, mmss, mb };
})();
