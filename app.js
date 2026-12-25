(() => {
  "use strict";

  const DATA_URL = "./data/questions.json";
  const FREE_PER_LEVEL = 10;
  const LICENSE_STORAGE_KEY = "eiken_quiz_license_v1";
  const ALLOWED_LICENSE_SOURCES = new Set(["stripe_checkout", "unlock_code", "demo"]);
  // TODO: 本番決済URL（Stripe Payment Link 等）に差し替える
  const CHECKOUT_URL = "";
  const STORAGE_KEYS = {
    settings: "eiken_quiz_v1_settings",
    wrongIds: "eiken_quiz_v1_wrong_ids",
    history: "eiken_quiz_v1_history",
  };
  const MAX_HISTORY_ITEMS = 20;

  // 文部科学省 小学校学習指導要領 第一学年配当漢字（80字）
  const GRADE_1_KANJI = new Set(
    "一右雨円王音下火花貝学気九休玉金空月犬見" +
      "五口校左三山子四糸字耳七車手十出女小上森" +
      "人水正生青夕石赤千川先早草足村大男竹中虫" +
      "町天田土二日入年白八百文木本名目立力林六"
  );

  const KANJI_REGEX =
    /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2CEAF}]/u;

  const DEFAULT_SETTINGS = {
    level: "all", // "3" | "pre2" | "2" | "all"
    kanjiGrade: 2, // 1 | 2
    rubyOn: true, // true | false
    count: 5, // 5 | 10
  };

  const LEVEL_LABELS = {
    "3": "3きゅう",
    pre2: "じゅん2きゅう",
    "2": "2きゅう",
    all: "すべて",
  };

  const state = {
    allQuestions: [],
    questionsById: new Map(),
    settings: { ...DEFAULT_SETTINGS },
    license: {
      unlocked: false,
      plan: null,
      unlocked_at: null,
      source: null,
    },
    wrongIds: [],
    history: [],
    session: {
      mode: "normal", // "normal" | "review" | "retry"
      questions: [],
      currentIndex: 0,
      answered: false,
      correctCount: 0,
      sessionWrongQuestions: [],
    },
    speechSupported:
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.SpeechSynthesisUtterance === "function",
  };

  // DOM 参照
  const el = {
    body: document.body,
    brandBtn: document.getElementById("brand-btn"),
    headerRubyToggle: document.getElementById("header-ruby-toggle"),
    statusBanner: document.getElementById("status-banner"),
    screenStart: document.getElementById("screen-start"),
    screenQuiz: document.getElementById("screen-quiz"),
    screenResult: document.getElementById("screen-result"),
    poolNote: document.getElementById("pool-note"),
    startBtn: document.getElementById("start-btn"),
    reviewSavedBtn: document.getElementById("review-saved-btn"),
    reviewSavedCount: document.getElementById("review-saved-count"),
    historyPanel: document.getElementById("history-panel"),
    historyList: document.getElementById("history-list"),
    quizModeBadge: document.getElementById("quiz-mode-badge"),
    quizLevelBadge: document.getElementById("quiz-level-badge"),
    quizPosBadge: document.getElementById("quiz-pos-badge"),
    quizProgressText: document.getElementById("quiz-progress-text"),
    quizProgressBar: document.getElementById("quiz-progress-bar"),
    quizQuestionEn: document.getElementById("quiz-question-en"),
    speakBtn: document.getElementById("speak-btn"),
    speechStatus: document.getElementById("speech-status"),
    hintWrap: document.getElementById("hint-wrap"),
    hintToggleBtn: document.getElementById("hint-toggle-btn"),
    hintBody: document.getElementById("hint-body"),
    choicesContainer: document.getElementById("choices-container"),
    feedbackPanel: document.getElementById("feedback-panel"),
    feedbackTitle: document.getElementById("feedback-title"),
    translationOutput: document.getElementById("translation-output"),
    explanationOutput: document.getElementById("explanation-output"),
    nextBtn: document.getElementById("next-btn"),
    resultScore: document.getElementById("result-score"),
    resultRate: document.getElementById("result-rate"),
    resultMessage: document.getElementById("result-message"),
    wrongList: document.getElementById("wrong-list"),
    noWrongMessage: document.getElementById("no-wrong-message"),
    retryWrongBtn: document.getElementById("retry-wrong-btn"),
    backTopBtn: document.getElementById("back-top-btn"),
    licenseLockedView: document.getElementById("license-locked-view"),
    licenseUnlockedView: document.getElementById("license-unlocked-view"),
    licenseFreeCount: document.getElementById("license-free-count"),
    licenseTotalCount: document.getElementById("license-total-count"),
    licenseLockedCount: document.getElementById("license-locked-count"),
    unlockBtnTotal: document.getElementById("unlock-btn-total"),
    unlockedBadgeTotal: document.getElementById("unlocked-badge-total"),
    openUnlockBtn: document.getElementById("open-unlock-btn"),
    inlineResetLicenseBtn: document.getElementById("inline-reset-license-btn"),
    unlockModal: document.getElementById("unlock-modal"),
    unlockModalClose: document.getElementById("unlock-modal-close"),
    unlockModalLater: document.getElementById("unlock-modal-later"),
    modalTotalCount: document.getElementById("modal-total-count"),
    unlockModalDesc: document.getElementById("unlock-modal-desc"),
    unlockModalStatus: document.getElementById("unlock-modal-status"),
    checkoutLinkBtn: document.getElementById("checkout-link-btn"),
    demoUnlockBtn: document.getElementById("demo-unlock-btn"),
    resetLicenseBtn: document.getElementById("reset-license-btn"),
  };

  // 静的UIのルビ要素で「小1モード時にひらがなへ切り替える」ための元テキスト保持
  const staticRubyNodes = Array.from(document.querySelectorAll("ruby")).map((rubyEl) => {
    const rbEl = rubyEl.querySelector("rb");
    const rtEl = rubyEl.querySelector("rt");
    return {
      rubyEl,
      rbText: rbEl ? rbEl.textContent : "",
      rtText: rtEl ? rtEl.textContent : "",
    };
  });

  // -------- LocalStorage 安全ラッパー --------
  function readStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return fallback;
      const parsed = JSON.parse(raw);
      return parsed;
    } catch (_err) {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_err) {
      // 容量超過・プライベートブラウジング等の制限では動作を継続する
    }
  }

  function loadPersistedState() {
    const savedSettings = readStorage(STORAGE_KEYS.settings, null);
    if (savedSettings && typeof savedSettings === "object") {
      if (["3", "pre2", "2", "all"].includes(savedSettings.level)) {
        state.settings.level = savedSettings.level;
      }
      if (savedSettings.kanjiGrade === 1 || savedSettings.kanjiGrade === 2) {
        state.settings.kanjiGrade = savedSettings.kanjiGrade;
      }
      if (typeof savedSettings.rubyOn === "boolean") {
        state.settings.rubyOn = savedSettings.rubyOn;
      }
      if (savedSettings.count === 5 || savedSettings.count === 10) {
        state.settings.count = savedSettings.count;
      }
    }

    const savedWrong = readStorage(STORAGE_KEYS.wrongIds, []);
    if (Array.isArray(savedWrong)) {
      const unique = [];
      const seen = new Set();
      for (const id of savedWrong) {
        if (typeof id === "string" && id.trim() !== "" && !seen.has(id)) {
          seen.add(id);
          unique.push(id);
        }
      }
      state.wrongIds = unique;
    }

    const savedHistory = readStorage(STORAGE_KEYS.history, []);
    if (Array.isArray(savedHistory)) {
      state.history = savedHistory
        .filter((item) => item && typeof item === "object")
        .slice(0, MAX_HISTORY_ITEMS);
    }

    state.license = loadLicense();
  }

  // -------- ライセンス管理（無料体験 / 買い切り解放） --------
  function createLockedLicense() {
    return {
      unlocked: false,
      plan: null,
      unlocked_at: null,
      source: null,
    };
  }

  function loadLicense() {
    const raw = readStorage(LICENSE_STORAGE_KEY, null);
    if (!raw || typeof raw !== "object") {
      return createLockedLicense();
    }
    if (
      raw.unlocked === true &&
      raw.plan === "lifetime" &&
      typeof raw.unlocked_at === "string" &&
      ALLOWED_LICENSE_SOURCES.has(raw.source)
    ) {
      return {
        unlocked: true,
        plan: "lifetime",
        unlocked_at: raw.unlocked_at,
        source: raw.source,
      };
    }
    return createLockedLicense();
  }

  function saveLicense(license) {
    writeStorage(LICENSE_STORAGE_KEY, license);
  }

  function isUnlocked() {
    return Boolean(state.license && state.license.unlocked === true);
  }

  function unlockLicense(source) {
    const safeSource = ALLOWED_LICENSE_SOURCES.has(source) ? source : "demo";
    state.license = {
      unlocked: true,
      plan: "lifetime",
      unlocked_at: new Date().toISOString(),
      source: safeSource,
    };
    saveLicense(state.license);
  }

  // TODO: 本番前に削除/非表示（開発確認用リセット）
  function resetLicense() {
    state.license = createLockedLicense();
    try {
      window.localStorage.removeItem(LICENSE_STORAGE_KEY);
    } catch (_err) {
      // LocalStorage 制限時はメモリ上の状態のみ更新して継続
    }
  }

  function handleUrlUnlockParam() {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("unlocked") === "1") {
        unlockLicense("stripe_checkout");
        url.searchParams.delete("unlocked");
        const nextUrl = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState({}, "", nextUrl);
      }
    } catch (_err) {
      // URL API / history 非対応環境でも進行を止めない
    }
  }

  function saveSettings() {
    writeStorage(STORAGE_KEYS.settings, state.settings);
  }

  function saveWrongIds() {
    writeStorage(STORAGE_KEYS.wrongIds, state.wrongIds);
  }

  function saveHistory() {
    writeStorage(STORAGE_KEYS.history, state.history.slice(0, MAX_HISTORY_ITEMS));
  }

  function addWrongId(id) {
    if (!state.wrongIds.includes(id)) {
      state.wrongIds.push(id);
      saveWrongIds();
    }
  }

  function removeWrongId(id) {
    const next = state.wrongIds.filter((item) => item !== id);
    if (next.length !== state.wrongIds.length) {
      state.wrongIds = next;
      saveWrongIds();
    }
  }

  // -------- 漢字レベル & ルビ描画 --------
  function isAllowedInGrade1(text) {
    for (const ch of text) {
      if (KANJI_REGEX.test(ch) && !GRADE_1_KANJI.has(ch)) {
        return false;
      }
    }
    return true;
  }

  function createRubyElement(base, rt, lang) {
    const ruby = document.createElement("ruby");
    if (lang) {
      ruby.setAttribute("lang", lang);
    }
    const rb = document.createElement("rb");
    rb.textContent = base;
    const rtEl = document.createElement("rt");
    rtEl.textContent = rt;
    ruby.appendChild(rb);
    ruby.appendChild(rtEl);
    return ruby;
  }

  function renderSegments(container, segments) {
    container.textContent = "";
    if (!Array.isArray(segments)) return;

    const useGrade1 = state.settings.kanjiGrade === 1;
    for (const seg of segments) {
      try {
        if (!seg || typeof seg !== "object") continue;

        if (seg.type === "text") {
          const value = typeof seg.value === "string" ? seg.value : "";
          if (seg.lang === "en") {
            const span = document.createElement("span");
            span.className = "seg-en";
            span.setAttribute("lang", "en");
            span.textContent = value;
            container.appendChild(span);
          } else {
            container.appendChild(document.createTextNode(value));
          }
        } else if (seg.type === "ruby") {
          const base = typeof seg.base === "string" ? seg.base : "";
          const rt = typeof seg.rt === "string" ? seg.rt : "";
          // 小1モード時は、小1配当外の漢字を含む語をひらがな（rt）で表示する
          if (useGrade1 && rt && !isAllowedInGrade1(base)) {
            container.appendChild(document.createTextNode(rt));
          } else {
            container.appendChild(createRubyElement(base, rt, seg.lang));
          }
        }
      } catch (_err) {
        // 1セグメントの異常で「つぎへ」進行が止まらないようスキップ
      }
    }
  }

  function applyStaticKanjiAndRuby() {
    el.body.classList.toggle("ruby-on", state.settings.rubyOn);
    el.body.classList.toggle("ruby-off", !state.settings.rubyOn);
    el.body.classList.toggle("kanji-g1", state.settings.kanjiGrade === 1);
    el.body.classList.toggle("kanji-g2", state.settings.kanjiGrade === 2);

    el.headerRubyToggle.setAttribute("aria-pressed", String(state.settings.rubyOn));
    el.headerRubyToggle.textContent = state.settings.rubyOn ? "ルビ: ON" : "ルビ: OFF";

    const useGrade1 = state.settings.kanjiGrade === 1;
    for (const item of staticRubyNodes) {
      const rbEl = item.rubyEl.querySelector("rb");
      const rtEl = item.rubyEl.querySelector("rt");
      if (!rbEl || !rtEl) continue;

      if (useGrade1 && item.rtText && !isAllowedInGrade1(item.rbText)) {
        rbEl.textContent = item.rtText;
        rtEl.classList.add("hidden");
      } else {
        rbEl.textContent = item.rbText;
        rtEl.classList.remove("hidden");
      }
    }
  }

  // -------- Web Speech API --------
  function cancelSpeech() {
    if (!state.speechSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch (_err) {
      // 読み上げ停止時の例外は無視して進行を止めない
    }
  }

  function getSpeechText(question) {
    if (typeof question.speech_text === "string" && question.speech_text.trim() !== "") {
      return question.speech_text.trim();
    }
    const raw = typeof question.question_en === "string" ? question.question_en : "";
    // 空欄記号（_____）を自然な読み上げ語へ置換
    return raw.replace(/_{2,}/g, " blank ");
  }

  function speakEnglish(text, statusTarget) {
    if (!state.speechSupported) {
      if (statusTarget) {
        statusTarget.textContent = "このブラウザは おんせいに たいおう していません。";
      }
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = "en-US";
      utterance.rate = 0.92;

      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const enVoice =
        voices.find((v) => v.lang && v.lang.toLowerCase() === "en-us") ||
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("en"));
      if (enVoice) {
        utterance.voice = enVoice;
      }

      if (statusTarget) {
        statusTarget.textContent = "よみあげちゅう...";
      }
      utterance.onend = () => {
        if (statusTarget) statusTarget.textContent = "";
      };
      utterance.onerror = () => {
        if (statusTarget) {
          statusTarget.textContent = "おんせいを さいせい できませんでした。";
        }
      };

      window.speechSynthesis.speak(utterance);
    } catch (_err) {
      if (statusTarget) {
        statusTarget.textContent = "おんせいを さいせい できませんでした。";
      }
    }
  }

  // -------- ユーティリティ --------
  function showScreen(screenName) {
    cancelSpeech();
    el.screenStart.classList.toggle("hidden", screenName !== "start");
    el.screenQuiz.classList.toggle("hidden", screenName !== "quiz");
    el.screenResult.classList.toggle("hidden", screenName !== "result");
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function showErrorBanner(message) {
    el.statusBanner.textContent = message;
    el.statusBanner.classList.remove("hidden");
  }

  function clearErrorBanner() {
    el.statusBanner.textContent = "";
    el.statusBanner.classList.add("hidden");
  }

  function shuffleArray(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function formatDateTime(isoString) {
    try {
      const d = new Date(isoString);
      if (Number.isNaN(d.getTime())) return "";
      const m = String(d.getMonth() + 1);
      const day = String(d.getDate());
      const h = String(d.getHours()).padStart(2, "0");
      const min = String(d.getMinutes()).padStart(2, "0");
      return `${m}/${day} ${h}:${min}`;
    } catch (_err) {
      return "";
    }
  }

  function getAccessibleQuestions() {
    if (isUnlocked()) {
      return state.allQuestions.slice();
    }
    const counts = { "3": 0, pre2: 0, "2": 0 };
    const result = [];
    for (const q of state.allQuestions) {
      if (Object.prototype.hasOwnProperty.call(counts, q.level)) {
        if (counts[q.level] < FREE_PER_LEVEL) {
          counts[q.level] += 1;
          result.push(q);
        }
      }
    }
    return result;
  }

  function getFilteredQuestions() {
    const accessible = getAccessibleQuestions();
    if (state.settings.level === "all") {
      return accessible;
    }
    return accessible.filter((q) => q.level === state.settings.level);
  }

  function getSavedWrongQuestions() {
    const accessibleIds = new Set(getAccessibleQuestions().map((q) => q.id));
    const list = [];
    for (const id of state.wrongIds) {
      if (!accessibleIds.has(id)) continue;
      const q = state.questionsById.get(id);
      if (q) list.push(q);
    }
    return list;
  }

  function renderLicenseUI() {
    const total = state.allQuestions.length;
    const freeCount = (() => {
      if (total === 0) return FREE_PER_LEVEL * 3;
      const counts = { "3": 0, pre2: 0, "2": 0 };
      let n = 0;
      for (const q of state.allQuestions) {
        if (Object.prototype.hasOwnProperty.call(counts, q.level) && counts[q.level] < FREE_PER_LEVEL) {
          counts[q.level] += 1;
          n += 1;
        }
      }
      return n;
    })();
    const displayTotal = total > 0 ? total : 100;
    const lockedCount = Math.max(0, displayTotal - freeCount);

    el.licenseFreeCount.textContent = String(freeCount);
    el.licenseTotalCount.textContent = String(displayTotal);
    el.licenseLockedCount.textContent = String(lockedCount);
    el.unlockBtnTotal.textContent = String(displayTotal);
    el.unlockedBadgeTotal.textContent = String(displayTotal);
    el.modalTotalCount.textContent = String(displayTotal);

    const unlocked = isUnlocked();
    el.licenseLockedView.classList.toggle("hidden", unlocked);
    el.licenseUnlockedView.classList.toggle("hidden", !unlocked);
  }

  function openUnlockModal(reason) {
    el.unlockModalStatus.textContent = "";
    if (isUnlocked()) {
      el.unlockModalStatus.textContent = "ぜんもんだい が かいほうずみ です。";
    } else if (reason === "limit") {
      el.unlockModalStatus.textContent = "むりょうたいけん を ときおわりました！";
    }
    el.unlockModal.classList.remove("hidden");
    el.unlockModalClose.focus({ preventScroll: true });
  }

  function closeUnlockModal() {
    el.unlockModal.classList.add("hidden");
  }

  // -------- スタート画面 --------
  function renderStartScreen() {
    applyStaticKanjiAndRuby();
    renderLicenseUI();

    document.querySelectorAll("[data-level]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.level === state.settings.level));
    });
    document.querySelectorAll("[data-kanji-grade]").forEach((btn) => {
      btn.setAttribute(
        "aria-pressed",
        String(Number(btn.dataset.kanjiGrade) === state.settings.kanjiGrade)
      );
    });
    document.querySelectorAll("[data-ruby-mode]").forEach((btn) => {
      const isOn = btn.dataset.rubyMode === "on";
      btn.setAttribute("aria-pressed", String(isOn === state.settings.rubyOn));
    });
    document.querySelectorAll("[data-count]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.count) === state.settings.count));
    });

    const pool = getFilteredQuestions();
    if (state.allQuestions.length === 0) {
      el.poolNote.textContent = "もんだいデータを よみこんでいます...";
      el.startBtn.disabled = true;
    } else if (pool.length === 0) {
      el.poolNote.textContent = "えらんだ きゅうの もんだいが ありません。";
      el.startBtn.disabled = true;
    } else if (pool.length < state.settings.count) {
      const prefix = isUnlocked() ? "いまの もんだいは" : "むりょうたいけんの もんだいは";
      el.poolNote.textContent = `${prefix} ${pool.length}もん なので、ぜんぶ（${pool.length}もん）だします。`;
      el.startBtn.disabled = false;
    } else {
      const prefix = isUnlocked() ? "" : "むりょうたいけん ";
      el.poolNote.textContent = `${prefix}${pool.length}もんの なかから ${state.settings.count}もん だします。`;
      el.startBtn.disabled = false;
    }

    const savedWrong = getSavedWrongQuestions();
    if (savedWrong.length > 0) {
      el.reviewSavedCount.textContent = String(savedWrong.length);
      el.reviewSavedBtn.classList.remove("hidden");
    } else {
      el.reviewSavedBtn.classList.add("hidden");
    }

    renderHistory();
  }

  function renderHistory() {
    el.historyList.textContent = "";
    const recent = state.history.slice(0, 5);
    if (recent.length === 0) {
      el.historyPanel.classList.add("hidden");
      return;
    }

    el.historyPanel.classList.remove("hidden");
    for (const item of recent) {
      const li = document.createElement("li");
      li.className = "history-item";

      const meta = document.createElement("span");
      meta.className = "history-meta";
      const levelText = item.mode === "review"
        ? "にがてふくしゅう"
        : item.mode === "retry"
          ? "まちがいさいちょうせん"
          : (LEVEL_LABELS[item.level] || "すべて");
      const dateText = formatDateTime(item.timestamp);
      const kanjiText = item.kanjiGrade === 1 ? "しょう1" : "しょう2";
      const rubyText = item.rubyOn ? "ルビON" : "ルビOFF";
      meta.textContent = `${dateText} / ${levelText} / ${kanjiText}・${rubyText}`;

      const score = document.createElement("span");
      score.className = "history-score";
      const total = Number(item.total) || 0;
      const correct = Number(item.correct) || 0;
      const rate = Number(item.rate) || 0;
      score.textContent = `${correct}/${total} (${rate}%)`;

      li.appendChild(meta);
      li.appendChild(score);
      el.historyList.appendChild(li);
    }
  }

  // -------- クイズ画面 --------
  function startQuiz(questions, mode) {
    if (!Array.isArray(questions) || questions.length === 0) {
      return;
    }
    state.session = {
      mode,
      questions: shuffleArray(questions),
      currentIndex: 0,
      answered: false,
      correctCount: 0,
      sessionWrongQuestions: [],
    };
    showScreen("quiz");
    renderCurrentQuestion();
  }

  function renderCurrentQuestion() {
    cancelSpeech();
    const { questions, currentIndex, mode } = state.session;
    const question = questions[currentIndex];
    if (!question) {
      showResultScreen();
      return;
    }

    state.session.answered = false;

    // バッジ & 進捗
    if (mode === "review" || mode === "retry") {
      el.quizModeBadge.textContent = mode === "review" ? "にがてふくしゅう" : "もういちど";
      el.quizModeBadge.classList.remove("hidden");
    } else {
      el.quizModeBadge.classList.add("hidden");
    }
    el.quizLevelBadge.textContent = LEVEL_LABELS[question.level] || question.level;
    el.quizPosBadge.textContent = question.pos;
    el.quizProgressText.textContent = `${currentIndex + 1} / ${questions.length}`;

    const pct = Math.round(((currentIndex + 1) / questions.length) * 100);
    el.quizProgressBar.style.width = `${pct}%`;

    // 問題文 & 音声ボタン
    el.quizQuestionEn.textContent = question.question_en;
    el.speakBtn.disabled = !state.speechSupported;
    el.speechStatus.textContent = state.speechSupported
      ? ""
      : "このブラウザは おんせいに たいおう していません。";

    // ヒント（任意フィールド）
    if (Array.isArray(question.hint_segments) && question.hint_segments.length > 0) {
      el.hintWrap.classList.remove("hidden");
      el.hintToggleBtn.setAttribute("aria-expanded", "false");
      el.hintToggleBtn.textContent = "ヒントをみる";
      el.hintBody.classList.add("hidden");
      renderSegments(el.hintBody, question.hint_segments);
    } else {
      el.hintWrap.classList.add("hidden");
      el.hintBody.textContent = "";
    }

    // 4択ボタン
    el.choicesContainer.textContent = "";
    question.choices_en.forEach((choiceText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice-btn";
      btn.dataset.choiceIndex = String(idx);

      const indexBadge = document.createElement("span");
      indexBadge.className = "choice-index";
      indexBadge.setAttribute("aria-hidden", "true");
      indexBadge.textContent = String(idx + 1);

      const label = document.createElement("span");
      label.className = "choice-label";
      label.setAttribute("lang", "en");
      label.textContent = choiceText;

      btn.appendChild(indexBadge);
      btn.appendChild(label);
      btn.addEventListener("click", () => handleChoiceSelect(idx));
      el.choicesContainer.appendChild(btn);
    });

    // フィードバック非表示
    el.feedbackPanel.classList.add("hidden");
    el.feedbackPanel.classList.remove("is-correct", "is-wrong");
    el.translationOutput.textContent = "";
    el.explanationOutput.textContent = "";
  }

  function handleChoiceSelect(selectedIndex) {
    if (state.session.answered) return;
    state.session.answered = true;

    const question = state.session.questions[state.session.currentIndex];
    const isCorrect = selectedIndex === question.answer_index;

    const buttons = el.choicesContainer.querySelectorAll(".choice-btn");
    buttons.forEach((btn) => {
      const idx = Number(btn.dataset.choiceIndex);
      btn.disabled = true;
      if (idx === question.answer_index) {
        btn.classList.add("is-correct");
      } else if (idx === selectedIndex && !isCorrect) {
        btn.classList.add("is-wrong");
      } else {
        btn.classList.add("is-dimmed");
      }
    });

    if (isCorrect) {
      state.session.correctCount += 1;
      removeWrongId(question.id);
      el.feedbackPanel.classList.add("is-correct");
      el.feedbackTitle.textContent = "⭕ せいかい！";
    } else {
      state.session.sessionWrongQuestions.push(question);
      addWrongId(question.id);
      const correctWord = question.choices_en[question.answer_index];
      el.feedbackPanel.classList.add("is-wrong");
      el.feedbackTitle.textContent = `✕ ざんねん！ せいかいは「${correctWord}」`;
    }

    try {
      renderSegments(el.translationOutput, question.translation_ja_segments);
      renderSegments(el.explanationOutput, question.explanation_segments);
    } catch (_err) {
      // 描画失敗時でもフィードバックと「つぎへ」を表示して進行を維持
    }

    el.feedbackPanel.classList.remove("hidden");
    try {
      el.nextBtn.focus({ preventScroll: false });
    } catch (_err) {
      // フォーカスオプション非対応環境向けフォールバック
    }
  }

  function handleNext() {
    if (!state.session.answered) return;
    const isLast = state.session.currentIndex + 1 >= state.session.questions.length;
    if (isLast) {
      finishSession();
    } else {
      state.session.currentIndex += 1;
      renderCurrentQuestion();
    }
  }

  // -------- リザルト画面 --------
  function finishSession() {
    const total = state.session.questions.length;
    const correct = state.session.correctCount;
    const rate = total > 0 ? Math.round((correct / total) * 100) : 0;

    state.history.unshift({
      timestamp: new Date().toISOString(),
      mode: state.session.mode,
      level: state.settings.level,
      kanjiGrade: state.settings.kanjiGrade,
      rubyOn: state.settings.rubyOn,
      countSetting: state.settings.count,
      total,
      correct,
      rate,
    });
    if (state.history.length > MAX_HISTORY_ITEMS) {
      state.history = state.history.slice(0, MAX_HISTORY_ITEMS);
    }
    saveHistory();

    showResultScreen();

    // 無料体験の通常クイズを解き終えた直後に解放モーダルを表示する
    if (!isUnlocked() && state.session.mode === "normal") {
      openUnlockModal("limit");
    }
  }

  function showResultScreen() {
    const { questions, correctCount, sessionWrongQuestions } = state.session;
    const total = questions.length;
    const rate = total > 0 ? Math.round((correctCount / total) * 100) : 0;

    el.resultScore.textContent = `${correctCount} / ${total}`;
    el.resultRate.textContent = `${rate}%`;

    if (rate === 100) {
      el.resultMessage.textContent = "ぜんもん せいかい！ すごい ですね。";
    } else if (rate >= 70) {
      el.resultMessage.textContent = "とても よく できました。まちがえた もんだいを ふくしゅうしよう！";
    } else {
      el.resultMessage.textContent = "なんども やって おぼえよう！ まずは 1つずつ ふくしゅうしよう。";
    }

    el.wrongList.textContent = "";
    if (sessionWrongQuestions.length === 0) {
      el.noWrongMessage.classList.remove("hidden");
      el.retryWrongBtn.classList.add("hidden");
    } else {
      el.noWrongMessage.classList.add("hidden");
      el.retryWrongBtn.classList.remove("hidden");

      for (const question of sessionWrongQuestions) {
        const li = document.createElement("li");
        li.className = "wrong-card";

        const head = document.createElement("div");
        head.className = "wrong-card-head";

        const levelBadge = document.createElement("span");
        levelBadge.className = "badge badge-primary";
        levelBadge.textContent = LEVEL_LABELS[question.level] || question.level;

        const miniSpeak = document.createElement("button");
        miniSpeak.type = "button";
        miniSpeak.className = "mini-speech-btn";
        miniSpeak.textContent = "🔊 きく";
        miniSpeak.disabled = !state.speechSupported;
        miniSpeak.setAttribute("aria-label", `${question.question_en} を きく`);
        miniSpeak.addEventListener("click", () => {
          speakEnglish(getSpeechText(question), null);
        });

        head.appendChild(levelBadge);
        head.appendChild(miniSpeak);

        const enP = document.createElement("p");
        enP.className = "wrong-en";
        enP.setAttribute("lang", "en");
        enP.textContent = question.question_en;

        const ansP = document.createElement("p");
        ansP.className = "wrong-answer";
        ansP.appendChild(document.createTextNode("せいかい: "));
        const ansWord = document.createElement("span");
        ansWord.className = "wrong-answer-en";
        ansWord.setAttribute("lang", "en");
        ansWord.textContent = question.choices_en[question.answer_index];
        ansP.appendChild(ansWord);

        const transP = document.createElement("p");
        transP.className = "ja-text";
        renderSegments(transP, question.translation_ja_segments);

        li.appendChild(head);
        li.appendChild(enP);
        li.appendChild(ansP);
        li.appendChild(transP);
        el.wrongList.appendChild(li);
      }
    }

    showScreen("result");
  }

  // -------- イベント設定 --------
  function bindEvents() {
    el.brandBtn.addEventListener("click", () => {
      renderStartScreen();
      showScreen("start");
    });

    el.headerRubyToggle.addEventListener("click", () => {
      state.settings.rubyOn = !state.settings.rubyOn;
      saveSettings();
      applyStaticKanjiAndRuby();
      document.querySelectorAll("[data-ruby-mode]").forEach((btn) => {
        const isOn = btn.dataset.rubyMode === "on";
        btn.setAttribute("aria-pressed", String(isOn === state.settings.rubyOn));
      });
    });

    document.querySelectorAll("[data-level]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.level = btn.dataset.level;
        saveSettings();
        renderStartScreen();
      });
    });

    document.querySelectorAll("[data-kanji-grade]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.kanjiGrade = Number(btn.dataset.kanjiGrade);
        saveSettings();
        renderStartScreen();
      });
    });

    document.querySelectorAll("[data-ruby-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.rubyOn = btn.dataset.rubyMode === "on";
        saveSettings();
        renderStartScreen();
      });
    });

    document.querySelectorAll("[data-count]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.count = Number(btn.dataset.count);
        saveSettings();
        renderStartScreen();
      });
    });

    el.startBtn.addEventListener("click", () => {
      const pool = getFilteredQuestions();
      if (pool.length === 0) return;
      const selected = shuffleArray(pool).slice(0, state.settings.count);
      startQuiz(selected, "normal");
    });

    el.reviewSavedBtn.addEventListener("click", () => {
      const savedWrong = getSavedWrongQuestions();
      if (savedWrong.length === 0) return;
      startQuiz(savedWrong, "review");
    });

    el.speakBtn.addEventListener("click", () => {
      const question = state.session.questions[state.session.currentIndex];
      if (!question) return;
      speakEnglish(getSpeechText(question), el.speechStatus);
    });

    el.hintToggleBtn.addEventListener("click", () => {
      const isHidden = el.hintBody.classList.toggle("hidden");
      el.hintToggleBtn.setAttribute("aria-expanded", String(!isHidden));
      el.hintToggleBtn.textContent = isHidden ? "ヒントをみる" : "ヒントをとじる";
    });

    el.nextBtn.addEventListener("click", handleNext);

    el.retryWrongBtn.addEventListener("click", () => {
      const wrongs = state.session.sessionWrongQuestions.slice();
      if (wrongs.length === 0) return;
      startQuiz(wrongs, "retry");
    });

    el.backTopBtn.addEventListener("click", () => {
      renderStartScreen();
      showScreen("start");
    });

    el.openUnlockBtn.addEventListener("click", () => {
      openUnlockModal("manual");
    });

    el.unlockModalClose.addEventListener("click", closeUnlockModal);
    el.unlockModalLater.addEventListener("click", closeUnlockModal);
    el.unlockModal.addEventListener("click", (event) => {
      if (event.target === el.unlockModal) {
        closeUnlockModal();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !el.unlockModal.classList.contains("hidden")) {
        closeUnlockModal();
      }
    });

    el.checkoutLinkBtn.addEventListener("click", () => {
      if (CHECKOUT_URL) {
        window.location.href = CHECKOUT_URL;
      } else {
        el.unlockModalStatus.textContent =
          "けっさいページは じゅんびちゅう です。どうさかくにんには したの かりかいほうを つかってください。";
      }
    });

    // TODO: 本番前に削除/非表示（動作確認用の仮解放）
    el.demoUnlockBtn.addEventListener("click", () => {
      unlockLicense("demo");
      renderStartScreen();
      el.unlockModalStatus.textContent = "かりかいほう（demo）しました！ ぜんぶの もんだいが あそべます。";
    });

    // TODO: 本番前に削除/非表示（開発確認用の解放リセット）
    const handleResetLicense = () => {
      resetLicense();
      renderStartScreen();
      el.unlockModalStatus.textContent = "かいほうを リセット しました（むりょうたいけん 30もん）。";
    };
    el.resetLicenseBtn.addEventListener("click", handleResetLicense);
    el.inlineResetLicenseBtn.addEventListener("click", handleResetLicense);
  }

  // -------- データ読み込み & 初期化 --------
  async function loadQuestions() {
    try {
      const response = await fetch(DATA_URL, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error("Empty question list");
      }

      const validQuestions = data.filter(
        (q) =>
          q &&
          typeof q === "object" &&
          typeof q.id === "string" &&
          typeof q.level === "string" &&
          typeof q.question_en === "string" &&
          Array.isArray(q.choices_en) &&
          q.choices_en.length === 4 &&
          Number.isInteger(q.answer_index) &&
          q.answer_index >= 0 &&
          q.answer_index <= 3
      );
      if (validQuestions.length === 0) {
        throw new Error("No valid questions");
      }

      state.allQuestions = validQuestions;
      state.questionsById = new Map();
      for (const q of validQuestions) {
        state.questionsById.set(q.id, q);
      }
      clearErrorBanner();
      renderStartScreen();
    } catch (_err) {
      el.poolNote.textContent = "もんだいデータを よみこめませんでした。";
      el.startBtn.disabled = true;
      showErrorBanner(
        "もんだいデータ（data/questions.json）を よみこめませんでした。" +
          " ローカルサーバーを たてて、http:// で ひらいてください。"
      );
    }
  }

  function init() {
    loadPersistedState();
    handleUrlUnlockParam();
    bindEvents();
    renderStartScreen();
    showScreen("start");
    loadQuestions();
  }

  init();
})();
