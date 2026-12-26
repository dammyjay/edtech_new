// public/labs/js/offlineSync.js
//
// Shared by both lab editors (public/labs/js/webLab.js and blocklyLab.js)
// — a generic "save this, or queue it if we're offline" helper, so a
// student who loses connectivity mid-lesson doesn't just see silent save
// failures. Deliberately scoped to saving progress only (the one thing
// that's safe/idempotent to replay later) — Submit still requires being
// online, since grading/XP/unlocks are real server-side side effects that
// shouldn't fire from a stale queued request.
//
// Offline detection here doesn't rely on navigator.onLine (unreliable —
// true just means "connected to a network", not "can reach this server")
// — it's purely "did this fetch() reject", which is what actually matters.
//
// Exposes window.OfflineSync = { saveOrQueue, flushQueue, onStatusChange,
// initProject } — initProject (bottom of this file) reopens the last
// project kept on the device when there's no connection.

(function () {
  const QUEUE_KEY = "labOfflineSyncQueue";
  const statusListeners = [];

  function readQueue() {
    try {
      return JSON.parse(localStorage.getItem(QUEUE_KEY) || "{}");
    } catch (e) {
      return {};
    }
  }

  function writeQueue(queue) {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } catch (e) {
      // localStorage can throw (private mode, quota) — the save itself
      // already went through or failed above; losing the offline queue
      // just means this one save won't auto-retry, not a hard error.
      console.error("OfflineSync: failed to persist queue:", e);
    }
  }

  function emitStatus() {
    const queue = readQueue();
    const pendingCount = Object.keys(queue).length;
    statusListeners.forEach((cb) => {
      try {
        cb({ pendingCount });
      } catch (e) {
        console.error("OfflineSync status listener error:", e);
      }
    });
  }

  function onStatusChange(cb) {
    statusListeners.push(cb);
  }

  // Attempts the real POST; on a genuine network failure (fetch rejects —
  // essentially only happens offline/DNS-down, not on HTTP error statuses,
  // which still resolve normally), queues it instead and returns a
  // synthetic success so the caller can treat it as "saved locally".
  async function saveOrQueue(url, payload, dedupeKey) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      // This save reached the server — any earlier queued (now stale)
      // save for the same slot is superseded by it.
      const queue = readQueue();
      if (queue[dedupeKey]) {
        delete queue[dedupeKey];
        writeQueue(queue);
        emitStatus();
      }

      return { ...data, queued: false };
    } catch (err) {
      const queue = readQueue();
      queue[dedupeKey] = { url, payload, queuedAt: Date.now() };
      writeQueue(queue);
      emitStatus();
      return { success: true, queued: true };
    }
  }

  // Replays every queued save, in no particular order — each is keyed by
  // dedupeKey (one per project slot), so this is at most a handful of
  // requests, not one per offline edit.
  async function flushQueue() {
    const queue = readQueue();
    const keys = Object.keys(queue);
    if (!keys.length) return;

    for (const key of keys) {
      const entry = queue[key];
      try {
        const res = await fetch(entry.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry.payload),
        });
        if (res.ok) {
          delete queue[key];
        }
      } catch (err) {
        // Still offline (or the request genuinely failed again) — leave
        // it queued, try again next time flushQueue runs.
      }
    }
    writeQueue(queue);
    emitStatus();
  }

  window.addEventListener("online", flushQueue);
  // Also try once on load — covers the case where the student closed the
  // tab while offline and reopened it after connectivity was back, so
  // the 'online' event (which only fires on a state *transition*) never
  // had a chance to.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", flushQueue);
  } else {
    flushQueue();
  }

  // ---------------------------------------------------------------------
  // Opening a project with no internet. Every successful
  // /labs/project/init response is kept on the device (and its
  // project_data is refreshed on every save, queued or not), so the lab
  // can reopen the student's last-loaded project offline instead of
  // failing with "Couldn't load your project". Saves made offline go
  // through saveOrQueue above and reach the server once back online.
  // ---------------------------------------------------------------------
  const PROJECT_PREFIX = "labOfflineProject:";
  const SLOT_PREFIX = "labOfflineSlot:";

  function slotKey(body) {
    return SLOT_PREFIX + [body.labType || "", body.labId || "", body.projectId || ""].join(":");
  }
  function readProject(id) {
    try { return JSON.parse(localStorage.getItem(PROJECT_PREFIX + id) || "null"); } catch (e) { return null; }
  }
  function writeProject(data) {
    try {
      localStorage.setItem(PROJECT_PREFIX + data.project.id, JSON.stringify(data));
    } catch (e) {
      console.error("OfflineSync: couldn't keep the project for offline use:", e);
    }
  }
  function rememberSaved(payload) {
    if (!payload || !payload.projectId || !payload.projectData) return;
    const cached = readProject(payload.projectId);
    if (!cached) return;
    cached.project.project_data = payload.projectData;
    writeProject(cached);
  }
  // Newer work still waiting in the queue for this project, if any.
  function queuedDataFor(projectId) {
    const queue = readQueue();
    for (const k of Object.keys(queue)) {
      const p = queue[k] && queue[k].payload;
      if (p && String(p.projectId) === String(projectId) && p.projectData) return p.projectData;
    }
    return null;
  }

  async function initProject(body) {
    let data;
    try {
      const res = await fetch("/labs/project/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      data = await res.json();
    } catch (err) {
      // No connection (or the server answered with a login/error page):
      // reopen the copy kept on this device.
      const id = body.projectId || localStorage.getItem(slotKey(body));
      const cached = id && readProject(id);
      if (!cached) throw err;
      const queued = queuedDataFor(cached.project.id);
      if (queued) cached.project.project_data = queued;
      return Object.assign({}, cached, { offline: true });
    }
    if (data && data.success && data.project && data.project.id) {
      // Work saved offline that hasn't reached the server yet is newer
      // than what the server just sent — show it (the queue sends it).
      const queued = queuedDataFor(data.project.id);
      if (queued) data.project.project_data = queued;
      writeProject(data);
      try { localStorage.setItem(slotKey(body), String(data.project.id)); } catch (e) {}
    }
    return data;
  }

  // Keep the device copy current with every save attempt.
  const baseSaveOrQueue = saveOrQueue;
  async function saveOrQueueAndRemember(url, payload, dedupeKey) {
    if (url === "/labs/project/save") rememberSaved(payload);
    return baseSaveOrQueue(url, payload, dedupeKey);
  }

  window.OfflineSync = { saveOrQueue: saveOrQueueAndRemember, flushQueue, onStatusChange, initProject };
})();
