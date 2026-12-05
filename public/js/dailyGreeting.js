// public/js/dailyGreeting.js
//
// Once-per-day spoken greeting, loaded globally via
// views/partials/notificationBell.ejs so it reaches every role. Calls
// GET /assistant/context once per page load (routes/assistantRoutes.js);
// `greeting` is only non-null on the first page any given user loads
// each day (services/dailyGreetingService.js's claimDailyGreeting).
//
// Shares its fetched { suggestions, allDestinations, role } with
// public/js/voiceAssistant.js via window.__assistantContext so both
// scripts only need one request. `suggestions` (small, curated) powers
// ONLY this file's own greeting popup; voiceAssistant.js matches spoken
// commands against the much larger `allDestinations` instead.
(function () {
  async function init() {
    let data;
    try {
      const res = await fetch("/assistant/context");
      data = await res.json();
    } catch (err) {
      console.error("dailyGreeting: failed to load assistant context:", err);
      return;
    }
    if (!data || !data.success) return;

    window.__assistantContext = {
      suggestions: data.suggestions || [],
      allDestinations: data.allDestinations || data.suggestions || [],
      role: data.role,
    };
    window.dispatchEvent(new CustomEvent("assistant-context-ready"));

    if (!data.greeting) return;

    // Speak the greeting, then — once it actually finishes playing, not
    // before — start listening automatically, so the user can just say
    // what they want instead of having to click the mic button. (The
    // very first time ever, the browser will still show its own
    // one-time "allow microphone" permission prompt — unavoidable, not
    // something this code can skip.)
    const startAutoListen = () => {
      if (window.VoiceAssistant && typeof VoiceAssistant.startListeningUI === "function") {
        VoiceAssistant.startListeningUI();
      }
    };

    if (window.VoiceTutor && VoiceTutor.isSpeechSynthesisSupported()) {
      VoiceTutor.speak(data.greeting.text, { onend: startAutoListen });
    } else {
      startAutoListen();
    }

    if (typeof window.showActionDialog === "function") {
      const suggestionButtons = (data.suggestions || []).map((s, i) => ({
        label: s.label,
        value: s.url,
        className: i === 0 ? "ui-alert-btn-primary" : "ui-alert-btn-secondary",
      }));
      suggestionButtons.push({ label: "Maybe later", value: null, className: "ui-alert-btn-secondary" });

      window.showActionDialog(data.greeting.text, "info", suggestionButtons, null).then((url) => {
        if (url) window.location.href = url;
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
