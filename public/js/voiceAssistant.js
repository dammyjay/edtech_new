// public/js/voiceAssistant.js
//
// Platform-wide tap-to-activate voice assistant — NOT true hands-free
// "Hey Google" wake-word detection (that needs a continuously-listening
// background engine; the browser's SpeechRecognition isn't built for
// that, and a real wake-word engine means a third-party vendor/account
// and likely a recurring cost — a deliberate, confirmed scope decision,
// not a limitation slipped in quietly). Press the button, say what you
// want, and it either navigates there or — for students, who already
// have a real AI Q&A backend — asks the tutor directly.
//
// Shares the suggestions/role fetched once by public/js/dailyGreeting.js
// (window.__assistantContext) rather than making a second request.
(function () {
  function buildButton() {
    const btn = document.createElement("button");
    btn.id = "voiceAssistantBtn";
    btn.type = "button";
    btn.title = "Ask the voice assistant";
    btn.textContent = "🎙️";
    btn.style.cssText =
      "position:fixed; bottom:20px; left:20px; z-index:9998; width:52px; height:52px; " +
      "border-radius:50%; border:none; background:linear-gradient(135deg,#4A90D9,#2C5FA8); " +
      "color:#fff; font-size:22px; cursor:pointer; box-shadow:0 4px 14px rgba(0,0,0,0.25);";
    document.body.appendChild(btn);
    return btn;
  }

  // Simple keyword-overlap match against each suggestion's label — this
  // is intentionally a plain word match, not real NLU, so it only
  // promises what it can actually do: get you to one of a short list of
  // real destinations.
  function matchSuggestion(transcript, suggestions) {
    const words = transcript.toLowerCase().split(/\W+/).filter(Boolean);
    let best = null;
    let bestScore = 0;
    for (const s of suggestions) {
      const labelWords = s.label.toLowerCase().split(/\W+/).filter(Boolean);
      const score = labelWords.filter((w) => words.includes(w)).length;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return bestScore > 0 ? best : null;
  }

  async function askStudentTutor(question) {
    try {
      const res = await fetch("/student/ai/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      const data = await res.json();
      if (data.ok) {
        if (window.VoiceTutor && VoiceTutor.isSpeechSynthesisSupported()) {
          VoiceTutor.speak(VoiceTutor.stripMarkdownForSpeech(data.answer));
        }
        if (typeof window.showAlert === "function") window.showAlert(data.answer);
      } else if (typeof window.showAlert === "function") {
        window.showAlert(data.message || "Tutor unavailable right now.");
      }
    } catch (err) {
      console.error("voiceAssistant: tutor request failed:", err);
    }
  }

  function showSuggestionsFallback(suggestions) {
    if (typeof window.showActionDialog !== "function") return;
    const buttons = suggestions.map((s, i) => ({
      label: s.label,
      value: s.url,
      className: i === 0 ? "ui-alert-btn-primary" : "ui-alert-btn-secondary",
    }));
    buttons.push({ label: "Cancel", value: null, className: "ui-alert-btn-secondary" });
    window
      .showActionDialog("I'm not sure about that — here's what I can take you to:", "info", buttons, null)
      .then((url) => {
        if (url) window.location.href = url;
      });
  }

  function handleCommand(transcript) {
    const ctx = window.__assistantContext || { suggestions: [], role: null };
    const match = matchSuggestion(transcript, ctx.suggestions);
    if (match) {
      window.location.href = match.url;
      return;
    }
    if (ctx.role === "student" || ctx.role === "user" || ctx.role === "individual_student") {
      askStudentTutor(transcript);
    } else {
      showSuggestionsFallback(ctx.suggestions);
    }
  }

  let btnRef = null;

  // Shared by the button's own click handler AND
  // public/js/dailyGreeting.js (auto-triggered right after the daily
  // greeting finishes speaking, so a user can just start talking instead
  // of having to click anything) — exposed on window.VoiceAssistant
  // below, defined synchronously (not gated behind DOMContentLoaded) so
  // it's safe to call from the greeting's async flow regardless of
  // which script's page-load handler happens to run first.
  function startListeningUI() {
    if (!window.VoiceTutor || !VoiceTutor.isSpeechRecognitionSupported()) return;
    if (btnRef) {
      btnRef.disabled = true;
      btnRef.textContent = "🎙️…";
    }
    VoiceTutor.startListening(
      (transcript) => {
        if (btnRef) {
          btnRef.disabled = false;
          btnRef.textContent = "🎙️";
        }
        handleCommand(transcript);
      },
      () => {
        if (btnRef) {
          btnRef.disabled = false;
          btnRef.textContent = "🎙️";
        }
      }
    );
  }

  window.VoiceAssistant = { handleCommand, startListeningUI };

  function init() {
    if (!window.VoiceTutor || !VoiceTutor.isSpeechRecognitionSupported()) return;
    btnRef = buildButton();
    btnRef.onclick = startListeningUI;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
