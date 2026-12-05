// public/labs/js/labAiTutor.js
//
// Floating AI tutor widget for the coding labs (Web Lab, Blockly Lab, …).
// Talks to the same backend endpoint and daily-free/coin economy as
// views/student/dashboard.ejs's lesson AI tutor (/student/ai/ask,
// controllers/studentController.js's askAITutor) — just with a `labContext`
// payload instead of a `lessonId`, so the tutor answers about the
// student's in-progress code instead of a lesson.
//
// This file has zero lab-specific knowledge: each lab page defines
// `window.getLabAIContext()` returning `{ labType, code }` before this
// script runs, and that's the only integration point. That keeps this
// widget droppable into any future lab editor unchanged.
//
// Reuses the shared .ai-tutor/.ai-messages/.ai-msg/.ai-input-row/.ai-float
// CSS already defined globally in public/css/styles2.css (built for the
// dashboard's lesson tutor) instead of shipping its own stylesheet, and
// the shared public/js/markdownLite.js (loaded by each lab editor view
// alongside this file) to render replies — see that file for why it's a
// small local renderer instead of a CDN-hosted markdown library.

(function () {
  const escapeHtml = window.MarkdownLite.escapeHtml;
  const renderInline = window.MarkdownLite.renderInline;
  const renderMarkdown = window.MarkdownLite.render;

  function buildWidget() {
    const title = window.LAB_AI_TUTOR_TITLE || "🤖 Lab Tutor";

    const wrap = document.createElement("div");
    wrap.id = "labAiTutor";
    wrap.className = "ai-tutor";
    wrap.style.display = "none";
    wrap.innerHTML = `
      <div class="ai-tutor-header">
        <span>${title}</span>
        <div class="ai-controls">
          <select id="labAiVoiceSelect" class="ai-voice-select" title="Choose a voice" style="display:none; font-size:11px; max-width:100px;"></select>
          <button type="button" id="labAiAutoRead" class="ai-circle-btn" title="Read answers aloud" style="display:none;">🔊</button>
          <button type="button" id="labAiFullscreen" class="ai-circle-btn" title="Fullscreen">⛶</button>
          <button type="button" id="labAiToggle" class="ai-circle-btn" title="Minimize">–</button>
        </div>
      </div>
      <div id="labAiMessages" class="ai-messages"></div>
      <div class="ai-input-row">
        <button type="button" id="labAiMic" class="ai-circle-btn" title="Ask by voice" style="display:none;">🎤</button>
        <input id="labAiQuestion" type="text" placeholder="Ask about your code…" />
        <button type="button" id="labAiSend">Send</button>
      </div>
    `;
    document.body.appendChild(wrap);

    const float = document.createElement("div");
    float.id = "labAiFloat";
    float.className = "ai-float";
    float.title = "Ask the AI tutor about your code";
    float.textContent = "🤖";
    float.style.display = "flex";
    document.body.appendChild(float);

    return { wrap, float };
  }

  function initWidget() {
    const { wrap, float } = buildWidget();
    const messages = wrap.querySelector("#labAiMessages");
    const input = wrap.querySelector("#labAiQuestion");
    const sendBtn = wrap.querySelector("#labAiSend");
    const toggleBtn = wrap.querySelector("#labAiToggle");
    const fullscreenBtn = wrap.querySelector("#labAiFullscreen");
    const micBtn = wrap.querySelector("#labAiMic");
    const autoReadBtn = wrap.querySelector("#labAiAutoRead");
    const voiceSelect = wrap.querySelector("#labAiVoiceSelect");

    // Voice I/O — same shared helper and localStorage key convention as
    // views/student/dashboard.ejs's lesson tutor (public/js/voiceTutor.js).
    const AUTO_READ_KEY = "aiTutorAutoRead";
    let autoReadOn = localStorage.getItem(AUTO_READ_KEY) === "true";

    function renderAutoReadBtn() {
      autoReadBtn.textContent = autoReadOn ? "🔊" : "🔇";
      autoReadBtn.title = autoReadOn ? "Auto-read answers: on" : "Auto-read answers: off";
    }

    if (window.VoiceTutor && VoiceTutor.isSpeechSynthesisSupported()) {
      autoReadBtn.style.display = "";
      renderAutoReadBtn();
      autoReadBtn.onclick = () => {
        autoReadOn = !autoReadOn;
        localStorage.setItem(AUTO_READ_KEY, String(autoReadOn));
        renderAutoReadBtn();
        if (!autoReadOn) window.speechSynthesis.cancel();
      };

      // Voice picker — filtered to English voices since every utterance's
      // lang is fixed to en-US; shares the same localStorage preference
      // key as the dashboard's lesson tutor (public/js/voiceTutor.js),
      // so picking a voice here also applies there and vice versa.
      voiceSelect.style.display = "";
      VoiceTutor.onVoicesReady((voices) => {
        const englishVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
        const preferred = VoiceTutor.getPreferredVoiceURI();
        voiceSelect.innerHTML = englishVoices
          .map((v) => `<option value="${v.voiceURI}" ${v.voiceURI === preferred ? "selected" : ""}>${v.name}</option>`)
          .join("");
      });
      voiceSelect.onchange = () => VoiceTutor.setPreferredVoiceURI(voiceSelect.value);
    }

    if (window.VoiceTutor && VoiceTutor.isSpeechRecognitionSupported()) {
      micBtn.style.display = "";
      micBtn.onclick = () => {
        micBtn.disabled = true;
        micBtn.textContent = "🎙️";
        VoiceTutor.startListening(
          (transcript) => {
            micBtn.disabled = false;
            micBtn.textContent = "🎤";
            input.value = transcript;
            sendQuestion(transcript);
          },
          () => {
            micBtn.disabled = false;
            micBtn.textContent = "🎤";
          }
        );
      };
    }

    // `rawTextForSpeech` (bot messages only) adds a small 🔊 button driven
    // by VoiceTutor.attachVoiceButton, letting this specific message be
    // played/paused/stopped independently of any other.
    function pushMsg(html, who, rawTextForSpeech) {
      const msg = document.createElement("div");
      msg.className = "ai-msg " + who;
      msg.innerHTML = html;
      if (who === "bot" && rawTextForSpeech && window.VoiceTutor && VoiceTutor.isSpeechSynthesisSupported()) {
        const voiceBtn = document.createElement("button");
        voiceBtn.type = "button";
        voiceBtn.textContent = "🔊";
        voiceBtn.title = "Play this response";
        voiceBtn.style.cssText = "margin-left:6px; border:none; background:none; cursor:pointer; font-size:14px; vertical-align:middle;";
        VoiceTutor.attachVoiceButton(voiceBtn, () => VoiceTutor.stripMarkdownForSpeech(rawTextForSpeech));
        msg.appendChild(voiceBtn);
      }
      messages.appendChild(msg);
      messages.scrollTop = messages.scrollHeight;
      return msg;
    }

    async function sendQuestion(raw) {
      const q = (raw || "").trim();
      if (!q) return;
      // Inline formatting only (no <p>/list/heading wrapping) — this is
      // the student's own short typed question, not a full reply.
      pushMsg(renderInline(escapeHtml(q)), "user");
      input.value = "";

      const thinking = pushMsg("…", "bot");

      let labContext = null;
      try {
        labContext = typeof window.getLabAIContext === "function" ? window.getLabAIContext() : null;
      } catch (e) {
        console.error("getLabAIContext error:", e);
      }

      try {
        const res = await fetch("/student/ai/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: q, labContext }),
        });
        const data = await res.json();
        thinking.remove();

        if (data.ok) {
          const botMsgEl = pushMsg(renderMarkdown(data.answer), "bot", data.answer);
          // Auto-read == automatically "click" this message's own voice
          // button, so manual playback and auto-read share one code path
          // and one visual state instead of two separate ones.
          if (autoReadOn) {
            const voiceBtn = botMsgEl.querySelector(".ai-voice-btn");
            if (voiceBtn) voiceBtn.click();
          }
          if (data.coinsSpent && typeof window.showToast === "function") {
            window.showToast(`💰 -${data.coinsSpent} coins — extra question`, "info");
          }
        } else if (data.needsCoins) {
          pushMsg(`<em>🪙 ${data.message}</em>`, "bot");
        } else {
          pushMsg("<em>⚠️ Tutor unavailable right now.</em>", "bot");
        }
      } catch (err) {
        thinking.remove();
        console.error("Lab AI tutor error:", err);
        pushMsg("<em>❌ Couldn't reach the tutor. Check your connection.</em>", "bot");
      }
    }

    sendBtn.onclick = () => sendQuestion(input.value);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        sendQuestion(input.value);
      }
    });

    function open() {
      wrap.style.display = "flex";
      wrap.classList.remove("collapsed");
      float.style.display = "none";
      if (!messages.childElementCount) {
        pushMsg(
          "Hi! Ask me anything about the code you're writing here — stuck on a bug, not sure what a block does, or just want a hint.",
          "bot"
        );
      }
      input.focus();
    }

    float.onclick = open;
    toggleBtn.onclick = () => {
      wrap.classList.add("collapsed");
      wrap.style.display = "none";
      float.style.display = "flex";
    };
    fullscreenBtn.onclick = () => wrap.classList.toggle("fullscreen");
  }

  function start() {
    initWidget();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
