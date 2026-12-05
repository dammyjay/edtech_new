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

  // Same utterance config as views/student/dashboard.ejs's existing
  // speakText (lang/rate/pitch, cancel-before-speak) — that function
  // stays as-is for the dashboard's own call sites; this is for the lab
  // tutor, which has no local equivalent to call.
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
    if (opts && opts.onend) utterance.onend = opts.onend;
    window.speechSynthesis.speak(utterance);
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
  };
})();
