// public/js/voiceTutor.js
//
// Shared voice I/O for the AI tutor chat — used by both the dashboard's
// lesson tutor (views/student/dashboard.ejs) and the lab tutor
// (public/labs/js/labAiTutor.js), which are two separate, non-shared
// widgets hitting the same /student/ai/ask backend. No backend changes:
// this is purely alternate input (speech-to-text via the mic) and output
// (text-to-speech reading the answer aloud) around the existing chat.
//
// SpeechRecognition (the mic) only works reliably in Chrome/Edge/Chromium
// — no Firefox support, inconsistent on iOS Safari — so callers must
// feature-detect with isSpeechRecognitionSupported() and simply not
// render the mic button where it returns false, same as this codebase
// already does for other browser-restricted Web APIs (e.g. Arduino Lab's
// Web Serial upload). speechSynthesis (read-aloud) works broadly
// everywhere and needs no such gating.
(function () {
  function isSpeechRecognitionSupported() {
    return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function isSpeechSynthesisSupported() {
    return "speechSynthesis" in window;
  }

  // Strips markdown syntax so raw AI answer text (which still contains
  // markdown before MarkdownLite.render turns it into display HTML)
  // doesn't get read aloud with stray symbols like "asterisk asterisk".
  function stripMarkdownForSpeech(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, "") // fenced code blocks
      .replace(/`([^`]+)`/g, "$1") // inline code
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "") // images
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // [text](url) -> text
      .replace(/^#{1,6}\s+/gm, "") // headings
      .replace(/(\*\*|__)(.*?)\1/g, "$2") // bold
      .replace(/(\*|_)(.*?)\1/g, "$2") // italic
      .replace(/^\s*[-*+]\s+/gm, "") // bullet list markers
      .replace(/^\s*\d+\.\s+/gm, "") // numbered list markers
      .replace(/\n{2,}/g, ". ")
      .replace(/\n/g, " ")
      .trim();
  }

  // --- Voice selection ---------------------------------------------
  // getVoices() is often empty until the browser asynchronously
  // populates its voice list (same quirk already handled elsewhere in
  // this codebase for Blockly's "Text to Speech" blocks,
  // public/labs/js/blockly/engine.js). onVoicesReady fires immediately
  // if voices are already available, and again once they load.
  function getAvailableVoices() {
    return isSpeechSynthesisSupported() ? window.speechSynthesis.getVoices() : [];
  }

  function onVoicesReady(callback) {
    if (!isSpeechSynthesisSupported()) return;
    const existing = getAvailableVoices();
    if (existing.length) callback(existing);
    window.speechSynthesis.addEventListener("voiceschanged", () => callback(getAvailableVoices()));
  }

  const VOICE_PREF_KEY = "aiVoiceURI";
  function getPreferredVoiceURI() {
    try {
      return localStorage.getItem(VOICE_PREF_KEY) || "";
    } catch {
      return "";
    }
  }
  function setPreferredVoiceURI(voiceURI) {
    try {
      localStorage.setItem(VOICE_PREF_KEY, voiceURI || "");
    } catch {
      /* ignore */
    }
  }

  // Same utterance config as views/student/dashboard.ejs's existing
  // speakText (lang/rate/pitch, cancel-before-speak) — that function
  // stays as-is for its own quiz-review call site; every tutor-chat
  // response (greeting, voice-assistant fallback, per-message playback)
  // goes through this one instead, so the chosen voice preference
  // applies everywhere consistently.
  // opts.onend (optional) fires once speech playback actually finishes —
  // used to auto-start listening right after a spoken greeting, so a
  // user can just start talking instead of having to click the mic.
  function speak(text, opts) {
    if (!isSpeechSynthesisSupported() || !text) {
      if (opts && opts.onend) opts.onend();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = (opts && opts.lang) || "en-US";
    utterance.rate = (opts && opts.rate) || 1;
    utterance.pitch = (opts && opts.pitch) || 1.5;

    const preferredURI = getPreferredVoiceURI();
    if (preferredURI) {
      const voice = getAvailableVoices().find((v) => v.voiceURI === preferredURI);
      if (voice) utterance.voice = voice;
    }

    if (opts && opts.onend) utterance.onend = opts.onend;
    window.speechSynthesis.speak(utterance);
  }

  // Drives one 🔊 button through idle -> playing -> paused -> playing...
  // states for a SPECIFIC piece of text (one per chat message), using
  // real pause()/resume() (not re-synthesizing) so playback picks up
  // where it left off. Clicking a different message's button stops
  // whatever else is playing first — only one utterance plays at a
  // time, same as speak() already assumes everywhere else.
  function attachVoiceButton(btn, getText) {
    if (!isSpeechSynthesisSupported()) {
      btn.style.display = "none";
      return;
    }
    btn.classList.add("ai-voice-btn");
    btn.dataset.state = "idle";

    btn.onclick = () => {
      const state = btn.dataset.state;

      if (state === "playing") {
        window.speechSynthesis.pause();
        btn.textContent = "▶️";
        btn.dataset.state = "paused";
        return;
      }
      if (state === "paused") {
        window.speechSynthesis.resume();
        btn.textContent = "⏸️";
        btn.dataset.state = "playing";
        return;
      }

      // idle -> start playing this message; reset every other message's
      // button back to idle first, since starting a new utterance
      // always cancels whatever was playing.
      document.querySelectorAll(".ai-voice-btn").forEach((other) => {
        if (other !== btn) {
          other.textContent = "🔊";
          other.dataset.state = "idle";
        }
      });

      btn.textContent = "⏸️";
      btn.dataset.state = "playing";
      speak(getText(), {
        onend: () => {
          btn.textContent = "🔊";
          btn.dataset.state = "idle";
        },
      });
    };
  }

  // One-shot listen: press, speak, auto-stops on the first final result.
  // Not a toggle-to-mute mic — matches "press mic, ask a question" rather
  // than a dictation-style continuous listen. `onInterim` (optional) fires
  // repeatedly with the in-progress, not-yet-final transcript, so a UI
  // can show live "what you're saying" captions while listening.
  function startListening(onResult, onError, onInterim) {
    if (!isSpeechRecognitionSupported()) {
      if (onError) onError(new Error("SpeechRecognition not supported"));
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new Recognition();
    recognition.lang = "en-US";
    recognition.interimResults = !!onInterim;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      const transcript = result[0].transcript;
      if (result.isFinal) {
        if (onResult) onResult(transcript);
      } else if (onInterim) {
        onInterim(transcript);
      }
    };
    recognition.onerror = (event) => {
      if (onError) onError(event.error);
    };

    try {
      recognition.start();
    } catch (err) {
      if (onError) onError(err);
    }

    return recognition;
  }

  window.VoiceTutor = {
    isSpeechRecognitionSupported,
    isSpeechSynthesisSupported,
    stripMarkdownForSpeech,
    speak,
    startListening,
    getAvailableVoices,
    onVoicesReady,
    getPreferredVoiceURI,
    setPreferredVoiceURI,
    attachVoiceButton,
  };
})();
