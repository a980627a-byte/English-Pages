const $ = (id) => document.getElementById(id);

function escapeHtml(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// 朗讀時讓背景音樂（如 Spotify）變小聲而不是被中斷；唸完恢復
let speakToken = 0;
function duckMusic(on) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = on ? "transient" : "auto";
  } catch {}
}

async function waitSpotifyCheck() {
  if (!window.SpotifyResume) return;
  await Promise.race([
    SpotifyResume.beforeSpeech(),
    new Promise((r) => setTimeout(r, 800)),
  ]);
}
if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
async function speakEnglish(text) {
  if (!text || !("speechSynthesis" in window)) return;
  const token = ++speakToken;
  await waitSpotifyCheck();
  if (token !== speakToken) return;
  duckMusic(true);
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-US";
  utter.rate = 0.92;
  let restored = false;
  const restore = () => {
    if (restored || token !== speakToken) return;
    restored = true;
    duckMusic(false);
    if (window.SpotifyResume) SpotifyResume.afterSpeech();
  };
  utter.onstart = () => { if (window.SpotifyResume) SpotifyResume.resumeEarly(); };
  utter.onend = restore;
  utter.onerror = restore;
  window.speechSynthesis.speak(utter);
  const startedAt = Date.now();
  const watchdog = setInterval(() => {
    if (token !== speakToken || restored) { clearInterval(watchdog); return; }
    const busy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (!busy && Date.now() - startedAt > 1000) { clearInterval(watchdog); restore(); }
    if (Date.now() - startedAt > 120000) clearInterval(watchdog);
  }, 300);
}
window.speakQuizWord = speakEnglish;

const quiz = {
  mode: "en2zh",
  count: 10,
  pool: [],
  order: [],
  index: 0,
  score: 0,
  picked: null,
  wrong: [],
  current: null,
};

function shuffle(list) {
  return list
    .map((x) => [Math.random(), x])
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);
}

function usableCards() {
  return VocabStore.getCards().filter(
    (c) => (c.term || "").trim() && (c.meaning_zh || "").trim()
  );
}

function makeQuestion() {
  const card = quiz.order[quiz.index];
  if (quiz.mode === "confusable") {
    const others = VocabStore.confusableOthers(card);
    const other = others[Math.floor(Math.random() * others.length)];
    const fake = { id: `confusable-${other.term}`, term: other.term, pos: other.pos, meaning_zh: other.meaning };
    quiz.current = { card, dir: "confusable", options: shuffle([card, fake]) };
    return;
  }
  const dir =
    quiz.mode === "mix" ? (quiz.index % 2 ? "zh2en" : "en2zh") : quiz.mode;
  const others = quiz.pool.filter(
    (c) =>
      c.id !== card.id &&
      (dir === "en2zh"
        ? c.meaning_zh.trim() !== card.meaning_zh.trim()
        : c.term.trim().toLowerCase() !== card.term.trim().toLowerCase())
  );
  const sameLevel = shuffle(
    others.filter((c) => c.ceec_level && c.ceec_level === card.ceec_level)
  );
  const rest = shuffle(others.filter((c) => !sameLevel.includes(c)));
  const distractors = [...sameLevel, ...rest].slice(0, 3);
  quiz.current = { card, dir, options: shuffle([card, ...distractors]) };
}

function startQuiz(cards) {
  quiz.pool = usableCards();
  if (quiz.mode === "confusable") {
    const confPool = quiz.pool.filter((c) => VocabStore.confusableOthers(c).length);
    if (!confPool.length) {
      $("quizStage").innerHTML = `
      <div class="card panel quiz-empty">
        <p>目前沒有有易混淆字的卡片，先拍照加字或換其他模式。</p>
        <a class="btn btn-primary" href="./index.html">去拍照加字</a>
      </div>`;
      return;
    }
    const source = cards && cards.length ? cards.filter((c) => VocabStore.confusableOthers(c).length) : confPool;
    const shuffled = shuffle(source.length ? source : confPool);
    quiz.order =
      quiz.count > 0 ? shuffled.slice(0, Math.min(quiz.count, shuffled.length)) : shuffled;
    quiz.index = 0;
    quiz.score = 0;
    quiz.picked = null;
    quiz.wrong = [];
    quiz.autoPlayedIndex = -1;
    makeQuestion();
    renderQuiz();
    return;
  }
  if (quiz.pool.length < 4) {
    $("quizStage").innerHTML = `
      <div class="card panel quiz-empty">
        <p>字庫至少要有 4 個字才能出題，目前只有 ${quiz.pool.length} 個。</p>
        <a class="btn btn-primary" href="./index.html">去拍照加字</a>
      </div>`;
    return;
  }
  const source = cards && cards.length ? cards : quiz.pool;
  const shuffled = shuffle(source);
  quiz.order =
    quiz.count > 0 ? shuffled.slice(0, Math.min(quiz.count, shuffled.length)) : shuffled;
  quiz.index = 0;
  quiz.score = 0;
  quiz.picked = null;
  quiz.wrong = [];
  quiz.autoPlayedIndex = -1;
  makeQuestion();
  renderQuiz();
}

function posHtml(card) {
  return card.pos ? `<span class="quiz-pos">${escapeHtml(card.pos)}</span>` : "";
}

function renderQuiz() {
  const stage = $("quizStage");
  if (quiz.index >= quiz.order.length) {
    stage.innerHTML = `
      <div class="card panel quiz-result">
        <div class="quiz-result-label">測驗完成</div>
        <div class="quiz-score">${quiz.score} / ${quiz.order.length}</div>
        ${
          quiz.wrong.length
            ? `<div class="quiz-wrong-list">${quiz.wrong
                .map(
                  (c) =>
                    `<div class="quiz-wrong-item"><strong>${escapeHtml(c.term)}</strong>${posHtml(c)}<span>${escapeHtml(c.meaning_zh)}</span></div>`
                )
                .join("")}</div>`
            : `<p class="hint">全對！</p>`
        }
        <div class="quiz-result-actions">
          ${quiz.wrong.length >= 1 ? `<button type="button" class="btn btn-outline" id="quizRetryWrongBtn">只重測錯題</button>` : ""}
          <button type="button" class="btn btn-primary" id="quizAgainBtn">再來一輪</button>
        </div>
      </div>`;
    const again = $("quizAgainBtn");
    if (again) again.addEventListener("click", () => startQuiz());
    const retry = $("quizRetryWrongBtn");
    if (retry) retry.addEventListener("click", () => startQuiz(quiz.wrong));
    return;
  }

  const { card, dir, options } = quiz.current;
  const questionText = dir === "en2zh" ? card.term : card.meaning_zh;
  stage.innerHTML = `
    <div class="card panel quiz-card">
      <div class="quiz-top">
        <span>第 ${quiz.index + 1} / ${quiz.order.length} 題</span>
        <span>得分 ${quiz.score}</span>
      </div>
      <div class="quiz-bar"><i style="width:${(quiz.index / quiz.order.length) * 100}%"></i></div>
      <div class="quiz-mode-label">${dir === "en2zh" ? "這個字是什麼意思？" : dir === "confusable" ? "易混淆二選一：哪個英文是這個意思？" : "哪個英文是這個意思？"}</div>
      <div class="quiz-question">
        <span>${escapeHtml(questionText)}</span>${posHtml(card)}
        ${dir === "en2zh" ? `<button type="button" class="quiz-speak" aria-label="朗讀" onclick="speakQuizWord('${escapeHtml(card.term).replaceAll("'", "\\'")}')">🔊</button>` : ""}
      </div>
      <div class="quiz-sub">${dir === "en2zh" ? escapeHtml(card.phonetic || "") : ""}</div>
      <div class="quiz-options">
        ${options
          .map((o, k) => {
            let cls = "";
            if (quiz.picked !== null) {
              if (o.id === card.id) cls = "right";
              else if (k === quiz.picked) cls = "wrong";
            }
            const label = dir === "en2zh" ? o.meaning_zh : o.term;
            return `<button type="button" class="quiz-option ${cls}" data-pick="${k}">${escapeHtml(label)}${posHtml(o)}</button>`;
          })
          .join("")}
      </div>
      ${
        quiz.picked !== null
          ? `<button type="button" class="btn btn-primary quiz-next" id="quizNextBtn">${quiz.index + 1 >= quiz.order.length ? "看結果" : "下一題"}</button>`
          : ""
      }
    </div>`;

  if (dir === "en2zh" && quiz.picked === null && quiz.autoPlayedIndex !== quiz.index) {
    quiz.autoPlayedIndex = quiz.index;
    speakEnglish(card.term);
  }
  stage.querySelectorAll("[data-pick]").forEach((btn) => {
    btn.addEventListener("click", () => pickOption(Number(btn.dataset.pick)));
  });
  const next = $("quizNextBtn");
  if (next) {
    next.addEventListener("click", () => {
      quiz.index += 1;
      quiz.picked = null;
      if (quiz.index < quiz.order.length) makeQuestion();
      renderQuiz();
    });
  }
}

function pickOption(k) {
  if (quiz.picked !== null) return;
  quiz.picked = k;
  const correct = quiz.current.options[k].id === quiz.current.card.id;
  VocabStore.recordQuiz(quiz.current.card.id, correct);
  if (correct) {
    quiz.score += 1;
  } else {
    quiz.wrong.push(quiz.current.card);
  }
  renderQuiz();
}

function bindSeg(id, key, parse) {
  $(id).querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      $(id).querySelectorAll("button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      quiz[key] = parse(btn.dataset[key === "mode" ? "mode" : "count"]);
      startQuiz();
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  VocabStore.init("guest");
  bindSeg("quizModeSeg", "mode", (v) => v);
  bindSeg("quizCountSeg", "count", (v) => Number(v));
  startQuiz();
});
