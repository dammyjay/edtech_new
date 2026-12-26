// public/js/offlineLessons.js — offline learning on the student's device.
// Loaded on every page that uses partials/header.ejs, and on
// public/offline.html.
//
//  * Save offline: OfflineLessons.saveModule(id) downloads a module
//    (GET /student/offline/module/:id — notes, slide deck, resources,
//    quiz questions) into IndexedDB, and its pictures/GIFs and slide
//    files into the "jkt-offline-content" cache, which public/sw.js
//    serves when there's no connection.
//  * Quizzes answered offline wait in an outbox and are sent through the
//    normal POST /student/lessons/:id/quiz/submit when back online — and
//    only while the SAME student who downloaded the module is logged in
//    (shared school computers).
//  * Registers the service worker, shows an "offline" bar, and offers
//    "Install app" (any element with data-install-app).
//  * Wires any button with data-offline-module="<moduleId>".
(function () {
  if (window.OfflineLessons) return;

  const DB_NAME = "jkt-offline";
  const DB_VERSION = 1;
  const CONTENT_CACHE = "jkt-offline-content";
  let dbPromise = null;

  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains("modules")) d.createObjectStore("modules", { keyPath: "key" });
          if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "key" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let result;
      Promise.resolve(fn(s)).then((r) => { result = r; });
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const reqP = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const getAll = (store) => tx(store, "readonly", (s) => reqP(s.getAll()));
  const getOne = (store, key) => tx(store, "readonly", (s) => reqP(s.get(key)));
  const putOne = (store, value) => tx(store, "readwrite", (s) => reqP(s.put(value)));
  const delOne = (store, key) => tx(store, "readwrite", (s) => reqP(s.delete(key)));

  // A module saved by one student is a separate record from the same
  // module saved by another on the same device.
  const moduleKey = (ownerId, moduleId) => ownerId + ":" + moduleId;

  // ---------- downloading ----------

  function assetUrlsOf(bundle) {
    const urls = new Set();
    const addUrl = (u) => {
      if (!u || typeof u !== "string") return;
      if (/^(data|blob):/i.test(u)) return;
      try { urls.add(new URL(u, location.href).href); } catch (e) {}
    };
    const parser = new DOMParser();
    for (const l of bundle.lessons) {
      if (l.content) {
        const doc = parser.parseFromString(l.content, "text/html");
        doc.querySelectorAll("img[src]").forEach((img) => addUrl(img.getAttribute("src")));
      }
      addUrl(l.lesson_file_url);
      const qs = (l.quiz && l.quiz.questions) || [];
      qs.forEach((q) => {
        addUrl(q.question_image_url);
        const oi = q.option_images;
        if (Array.isArray(oi)) oi.forEach(addUrl);
        else if (oi && typeof oi === "object") Object.values(oi).forEach(addUrl);
      });
    }
    return [...urls];
  }

  // Readable (CORS) copy when the host allows it — needed to open a slide
  // deck offline — else an opaque copy, which is still fine for <img>.
  async function cacheAsset(cache, url) {
    let res = null;
    try { res = await fetch(url, { mode: "cors", credentials: "omit" }); } catch (e) { res = null; }
    if (!res || !res.ok) {
      try { res = await fetch(url, { mode: "no-cors", credentials: "omit" }); } catch (e) { return { url, ok: false, size: 0 }; }
    }
    let size = 0;
    if (res.type !== "opaque") {
      try { size = (await res.clone().blob()).size; } catch (e) {}
    }
    await cache.put(url, res);
    return { url, ok: true, size, readable: res.type !== "opaque" };
  }

  async function saveModule(moduleId, onProgress) {
    const res = await fetch(`/student/offline/module/${encodeURIComponent(moduleId)}`, { credentials: "same-origin" });
    let bundle;
    try { bundle = await res.json(); } catch (e) { throw new Error("You need to be online and logged in to save lessons for offline."); }
    if (!bundle.success) throw new Error(bundle.message || "Couldn't save this module.");

    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    const urls = assetUrlsOf(bundle);
    const cache = await caches.open(CONTENT_CACHE);
    const assets = [];
    let done = 0;
    for (const url of urls) {
      assets.push(await cacheAsset(cache, url));
      done++;
      if (onProgress) onProgress(done, urls.length);
    }
    const key = moduleKey(bundle.owner.id, bundle.module.id);
    const previous = await getOne("modules", key);
    // Keep the result of quizzes already answered offline on this device.
    const keepQuiz = {};
    if (previous) previous.lessons.forEach((l) => { if (l.quiz && l.quiz.local) keepQuiz[l.id] = l.quiz.local; });
    bundle.lessons.forEach((l) => { if (l.quiz && keepQuiz[l.id] && l.quiz.status === "open") l.quiz.local = keepQuiz[l.id]; });

    const record = {
      key,
      ownerId: bundle.owner.id,
      ownerName: bundle.owner.name,
      module: bundle.module,
      lessons: bundle.lessons,
      savedAt: bundle.savedAt,
      assets,
      bytes: assets.reduce((n, a) => n + (a.size || 0) + 0, 0) + JSON.stringify(bundle.lessons).length,
      failedAssets: assets.filter((a) => !a.ok).length,
    };
    await putOne("modules", record);
    if (previous) await pruneAssets();
    emit();
    return record;
  }

  // Drop cached files no saved module uses any more.
  async function pruneAssets() {
    const mods = await getAll("modules");
    const inUse = new Set();
    mods.forEach((m) => (m.assets || []).forEach((a) => inUse.add(a.url)));
    const cache = await caches.open(CONTENT_CACHE);
    const keys = await cache.keys();
    await Promise.all(keys.filter((r) => !inUse.has(r.url)).map((r) => cache.delete(r)));
  }

  async function removeModule(key) {
    await delOne("modules", key);
    await pruneAssets();
    emit();
  }

  // ---------- slide decks ----------

  // Opens a saved slide deck: PDFs in the browser's own viewer, anything
  // else (PowerPoint…) downloaded for the device's app to open.
  async function openSavedFile(url, title) {
    const res = await caches.match(url);
    if (!res || res.type === "opaque") return false;
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const name = (title || "slides").replace(/[^\w\- ]+/g, "").trim() || "slides";
    const ext = (url.split("?")[0].match(/\.(\w{2,5})$/) || [])[1] || (blob.type.includes("pdf") ? "pdf" : "");
    if (blob.type.includes("pdf") || ext === "pdf") {
      window.open(objectUrl, "_blank");
    } else {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = name + (ext ? "." + ext : "");
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    return true;
  }

  // ---------- quiz answers taken offline ----------

  async function queueQuiz(moduleRecordKey, lessonId, answers) {
    const mod = await getOne("modules", moduleRecordKey);
    if (!mod) throw new Error("This module isn't saved on this device.");
    await putOne("outbox", {
      key: mod.ownerId + ":quiz:" + lessonId,
      kind: "quiz",
      ownerId: mod.ownerId,
      moduleKey: moduleRecordKey,
      lessonId,
      answers,
      queuedAt: new Date().toISOString(),
    });
    const lesson = mod.lessons.find((l) => String(l.id) === String(lessonId));
    if (lesson && lesson.quiz) {
      lesson.quiz.local = { state: "waiting", answers, queuedAt: new Date().toISOString() };
      await putOne("modules", mod);
    }
    emit();
    flush().catch(() => {});
  }

  async function syncIdentity() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    try {
      const r = await fetch("/student/offline/token", { credentials: "same-origin", headers: { Accept: "application/json" } });
      const data = await r.json();
      if (data && data.success) return { token: data.token || (meta && meta.content), userId: data.userId };
    } catch (e) {}
    return null; // offline, or not logged in
  }

  let flushing = null;
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      const items = await getAll("outbox");
      if (!items.length) return { sent: 0, waiting: 0 };
      const who = await syncIdentity();
      if (!who) return { sent: 0, waiting: items.length };
      let sent = 0;
      let changed = false;
      for (const item of items) {
        if (String(item.ownerId) !== String(who.userId)) continue; // someone else's — wait for their login
        let res;
        try {
          res = await fetch(`/student/lessons/${item.lessonId}/quiz/submit`, {
            method: "POST",
            credentials: "same-origin",
            headers: Object.assign({ "Content-Type": "application/json" }, who.token ? { "X-CSRF-Token": who.token } : {}),
            body: JSON.stringify({ lessonId: item.lessonId, answers: item.answers }),
          });
        } catch (e) {
          break; // connection dropped again — keep the rest queued
        }
        let data = null;
        try { data = await res.json(); } catch (e) {}
        if (!data) continue; // unexpected reply (e.g. a login page) — retry later
        const mod = await getOne("modules", item.moduleKey);
        const lesson = mod && mod.lessons.find((l) => String(l.id) === String(item.lessonId));
        if (data.success) {
          if (lesson && lesson.quiz) {
            lesson.quiz.status = "submitted";
            lesson.quiz.score = data.score;
            lesson.quiz.passed = data.passed;
            lesson.quiz.local = { state: "graded", score: data.score, passed: data.passed };
          }
          sent++;
          notify(`✅ Quiz for "${lesson ? lesson.title : "a lesson"}" was sent and graded: ${data.score}%`);
        } else {
          // The server refused it for good (attempts used up, course
          // locked…) — say why instead of retrying forever.
          if (lesson && lesson.quiz) lesson.quiz.local = { state: "refused", message: data.message || "The quiz couldn't be submitted." };
          notify(`⚠️ Quiz for "${lesson ? lesson.title : "a lesson"}" couldn't be submitted: ${data.message || "refused by the server"}`);
        }
        if (mod) await putOne("modules", mod);
        await delOne("outbox", item.key);
        changed = true;
      }
      if (changed) emit(); // only re-draw when something actually changed
      return { sent };
    })();
    try { return await flushing; } finally { flushing = null; }
  }

  // ---------- page helpers ----------

  const listeners = [];
  function onChange(cb) { listeners.push(cb); }
  function emit() { listeners.forEach((cb) => { try { cb(); } catch (e) {} }); refreshButtons(); }

  function notify(msg) {
    if (typeof window.showToast === "function") { try { window.showToast(msg); return; } catch (e) {} }
    let el = document.getElementById("offlineLessonsToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "offlineLessonsToast";
      el.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1f2937;color:#fff;padding:10px 16px;border-radius:10px;font:14px system-ui,sans-serif;z-index:100000;max-width:90vw;box-shadow:0 6px 20px rgba(0,0,0,.25)";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = "none"; }, 7000);
  }

  function formatBytes(n) {
    if (!n) return "";
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  // "⬇ Save offline" buttons: data-offline-module="<moduleId>".
  async function refreshButtons() {
    const buttons = document.querySelectorAll("[data-offline-module]");
    if (!buttons.length) return;
    let mods = [];
    try { mods = await getAll("modules"); } catch (e) { return; }
    buttons.forEach((btn) => {
      if (btn.dataset.busy) return;
      const saved = mods.find((m) => String(m.module.id) === String(btn.dataset.offlineModule));
      btn.textContent = saved ? "✓ Saved offline · update" : "⬇ Save offline";
      btn.title = saved ? `Saved ${new Date(saved.savedAt).toLocaleString()} — click to download the latest version` : "Download this module's lessons to study without internet";
    });
  }
  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-offline-module]");
    if (!btn || btn.dataset.busy) return;
    e.preventDefault();
    e.stopPropagation();
    btn.dataset.busy = "1";
    const label = btn.textContent;
    btn.textContent = "Saving…";
    try {
      const rec = await saveModule(btn.dataset.offlineModule, (d, n) => { btn.textContent = `Saving… ${d}/${n}`; });
      const avail = rec.lessons.filter((l) => l.available).length;
      notify(`📥 "${rec.module.title}" saved for offline (${avail} lesson${avail === 1 ? "" : "s"}${rec.bytes ? ", " + formatBytes(rec.bytes) : ""}). Open it any time from "My offline lessons".`);
    } catch (err) {
      notify("⚠️ " + (err.message || "Couldn't save for offline."));
      btn.textContent = label;
    } finally {
      delete btn.dataset.busy;
      refreshButtons();
    }
  }, true);

  // Offline bar.
  function renderBanner() {
    let bar = document.getElementById("offlineBar");
    if (navigator.onLine) { if (bar) bar.remove(); return; }
    if (bar) return;
    bar = document.createElement("div");
    bar.id = "offlineBar";
    bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:100001;background:#b45309;color:#fff;text-align:center;padding:6px 12px;font:13px/1.4 system-ui,sans-serif";
    const onOfflinePage = location.pathname === "/offline.html";
    bar.innerHTML = "📡 You're offline." + (onOfflinePage ? " Showing what's saved on this device." : ' <a href="/offline.html" style="color:#fff;font-weight:700;text-decoration:underline">Open my offline lessons</a>');
    document.body.appendChild(bar);
  }
  window.addEventListener("offline", renderBanner);
  window.addEventListener("online", () => { renderBanner(); flush().catch(() => {}); });

  // "Install app".
  let installEvent = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installEvent = e;
    document.querySelectorAll("[data-install-app]").forEach((el) => { el.hidden = false; el.style.display = ""; });
  });
  window.addEventListener("appinstalled", () => {
    installEvent = null;
    document.querySelectorAll("[data-install-app]").forEach((el) => { el.hidden = true; });
  });
  document.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-install-app]");
    if (!el) return;
    e.preventDefault();
    if (!installEvent) {
      notify("To install: open your browser menu (⋮) and choose “Install app” or “Add to Home screen”.");
      return;
    }
    // The after-login prompt (public/js/installPrompt.js) shares this same
    // event; once either has used it, prompt() throws — fall back to the
    // menu instructions instead of failing silently.
    try {
      installEvent.prompt();
      await installEvent.userChoice;
    } catch (err) {
      notify("To install: open your browser menu (⋮) and choose “Install app” or “Add to Home screen”.");
    }
    installEvent = null;
  });

  function start() {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    renderBanner();
    refreshButtons();
    if (navigator.onLine) flush().catch(() => {});
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  window.OfflineLessons = {
    saveModule, removeModule, listModules: () => getAll("modules"), getModule: (key) => getOne("modules", key),
    queueQuiz, flush, pending: () => getAll("outbox"), openSavedFile, onChange, formatBytes, notify,
  };
})();
