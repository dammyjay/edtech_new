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
// Matching is layered: (1) instant, free, plain keyword overlap against
// the role's real destinations; (2) if that finds nothing, an AI call
// (services/voiceCommandAIService.js, via POST /assistant/match-command)
// that can handle speech-to-text typos/mis-hearings and phrasing with no
// literal word overlap — still only ever allowed to return one of the
// same real, already-verified destinations, never an invented one;
// (3) for students only (who have a real AI Q&A backend), falling back
// to asking the tutor the raw question; everyone else gets an honest
// "here's what I can help you get to" rather than a guessed answer.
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

  // Live "what you're saying" caption bubble, shown just above the mic
  // button while listening — updated as interim speech-recognition
  // results come in, then holds the final transcript briefly so the
  // user can see exactly what was heard before it's acted on.
  function buildTranscriptBubble() {
    const el = document.createElement("div");
    el.id = "voiceAssistantTranscript";
    el.style.cssText =
      "position:fixed; bottom:82px; left:20px; z-index:9998; max-width:280px; " +
      "background:#fff; color:#2b2b2b; padding:10px 14px; border-radius:10px; " +
      "font-size:14px; line-height:1.4; box-shadow:0 4px 14px rgba(0,0,0,0.25); " +
      "display:none;";
    document.body.appendChild(el);
    return el;
  }

  let transcriptBubble = null;
  function showTranscript(text, opts) {
    if (!transcriptBubble) transcriptBubble = buildTranscriptBubble();
    transcriptBubble.textContent = text;
    transcriptBubble.style.display = text ? "block" : "none";
    transcriptBubble.style.opacity = (opts && opts.dim) ? "0.6" : "1";
  }
  function hideTranscript() {
    if (transcriptBubble) transcriptBubble.style.display = "none";
  }

  // Plain keyword-overlap match against each suggestion's label — fast,
  // free, no network round-trip. The AI fallback below handles anything
  // this misses.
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

  // Only called when the plain keyword match above finds nothing. Still
  // only ever resolves to one of the same real `suggestions` — the
  // server re-validates the AI's answer against that exact list too, so
  // this can never return a URL that isn't a real, already-verified
  // destination for this role.
  async function matchViaAI(transcript) {
    try {
      const res = await fetch("/assistant/match-command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript }),
      });
      const data = await res.json();
      return data && data.success ? data.match : null;
    } catch (err) {
      console.error("voiceAssistant: AI match request failed:", err);
      return null;
    }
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

  async function handleCommand(transcript) {
    // Matching reaches against the COMPREHENSIVE per-role destination
    // list (every verified-real page, not just the small greeting-popup
    // list) — "go to any page" means checking against everywhere the
    // user can actually go, not a handful of highlights.
    const ctx = window.__assistantContext || { suggestions: [], allDestinations: [], role: null };
    const destinations = ctx.allDestinations && ctx.allDestinations.length ? ctx.allDestinations : ctx.suggestions;

    let match = matchSuggestion(transcript, destinations);
    if (!match) {
      showTranscript(`"${transcript}" — thinking…`, { dim: true });
      match = await matchViaAI(transcript);
    }

    if (match) {
      hideTranscript();
      window.location.href = match.url;
      return;
    }

    hideTranscript();
    if (ctx.role === "student" || ctx.role === "user" || ctx.role === "individual_student") {
      askStudentTutor(transcript);
    } else {
      // The "I'm not sure" fallback still shows only the small curated
      // list, not all 28 admin pages at once — a wall of buttons isn't
      // actually more helpful than a short, scannable short list.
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
    showTranscript("Listening…", { dim: true });

    VoiceTutor.startListening(
      (transcript) => {
        if (btnRef) {
          btnRef.disabled = false;
          btnRef.textContent = "🎙️";
        }
        showTranscript(`"${transcript}"`);
        handleCommand(transcript);
      },
      () => {
        if (btnRef) {
          btnRef.disabled = false;
          btnRef.textContent = "🎙️";
        }
        hideTranscript();
      },
      (interimTranscript) => {
        showTranscript(`"${interimTranscript}"`, { dim: true });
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
