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
  try { utter.lang = "en-US"; } catch (_) {}
  try { utter.rate = 0.92; } catch (_) {}
  let restored = false;
  const restore = () => {
    if (restored || token !== speakToken) return;
    restored = true;
    duckMusic(false);
    if (window.SpotifyResume) SpotifyResume.afterSpeech();
  };
  utter.addEventListener("start", () => { if (window.SpotifyResume) SpotifyResume.resumeEarly(); });
  utter.addEventListener("end", restore);
  utter.addEventListener("error", restore);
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

const QUIZ_PROGRESS_KEY = "gsat_quiz_progress_guest";
const QUIZ_ROUNDS_KEY = "gsat_quiz_rounds_guest";
const quiz = {
  mode: "en2zh",
  source: "all",
  count: 10,
  pool: [],
  order: [],
  index: 0,
  score: 0,
  picked: null,
  wrong: [],
  tab: "quiz",
  wrongScope: "today",
  current: null,
  roundKey: null,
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
function sourceCards(cards) {
  if (quiz.source === "phrase") return cards.filter((c) => VocabStore.isPhraseCard(c));
  if (quiz.source === "word") return cards.filter((c) => !VocabStore.isPhraseCard(c));
  return cards;
}
function loadQuizRounds() {
  try { return JSON.parse(localStorage.getItem(QUIZ_ROUNDS_KEY) || "{}") || {}; } catch { return {}; }
}
function saveQuizRounds(rounds) {
  try { localStorage.setItem(QUIZ_ROUNDS_KEY, JSON.stringify(rounds)); } catch {}
}
/* 一般測驗一輪：先隨機排好，答過的先不重複，全部測完才排新一輪。
   只在答題時記為測過，沒答完離開或改設定，未答的還會留在這一輪。 */
function drawRoundCards(poolCards) {
  const key = quiz.source + (quiz.mode === "confusable" ? ":confusable" : "");
  quiz.roundKey = key;
  const rounds = loadQuizRounds();
  const byId = new Map(poolCards.map((c) => [Number(c.id), c]));
  let round = rounds[key];
  if (!round || !Array.isArray(round.orderIds)) round = { orderIds: [], testedIds: [] };
  round.orderIds = [...new Set(round.orderIds.map(Number))].filter((id) => byId.has(id));
  round.testedIds = [...new Set((round.testedIds || []).map(Number))].filter((id) => byId.has(id));
  let remaining = round.orderIds.filter((id) => !round.testedIds.includes(id));
  if (!remaining.length) {
    round = { orderIds: shuffle(poolCards).map((c) => Number(c.id)), testedIds: [] };
    remaining = [...round.orderIds];
  } else {
    const known = new Set(round.orderIds);
    const fresh = poolCards.filter((c) => !known.has(Number(c.id)));
    for (const card of fresh) {
      const at = Math.floor(Math.random() * (remaining.length + 1));
      remaining.splice(at, 0, Number(card.id));
    }
    round.orderIds = [...round.testedIds, ...remaining];
  }
  rounds[key] = round;
  saveQuizRounds(rounds);
  const picked = quiz.count > 0 ? remaining.slice(0, quiz.count) : remaining;
  return picked.map((id) => byId.get(id)).filter(Boolean);
}
function markRoundTested(cardId) {
  if (!quiz.roundKey) return;
  const rounds = loadQuizRounds();
  const round = rounds[quiz.roundKey];
  if (!round) return;
  round.testedIds = [...new Set([...(round.testedIds || []).map(Number), Number(cardId)])];
  rounds[quiz.roundKey] = round;
  saveQuizRounds(rounds);
}
function renderQuizStats() {
  const el = $("quizStats"); if (!el) return;
  const st = VocabStore.getQuizStats();
  const autoReadOn = localStorage.getItem("gsat_auto_read_aloud") !== "0";
  el.innerHTML = `<strong>今天已測 ${st.today_total} 題</strong>（對 ${st.today_correct}・錯 ${st.today_wrong}）　累積 ${st.total} 題（對 ${st.correct}・錯 ${st.wrong}）<label style="display:inline-flex;align-items:center;gap:6px;margin-left:12px;font-size:0.92rem;white-space:nowrap;cursor:pointer;"><input id="autoReadToggle" type="checkbox"${autoReadOn ? " checked" : ""} /> 朗讀自動播放</label>`;
  const autoReadToggle = $("autoReadToggle");
  if (autoReadToggle) autoReadToggle.addEventListener("change", () => {
    localStorage.setItem("gsat_auto_read_aloud", autoReadToggle.checked ? "1" : "0");
  });
  renderQuizWrongPanel();
}
function renderQuizWrongPanel() {
  const el = $("quizWrongPanel"); if (!el) return;
  const todayRows = VocabStore.getQuizWrongCards("today");
  const allRows = VocabStore.getQuizWrongCards("all");
  const rows = quiz.wrongScope === "all" ? allRows : todayRows;
  const label = quiz.wrongScope === "all" ? "累積錯題" : "今日錯題";
  el.innerHTML = `
    <div class="quiz-wrong-head"><strong>錯題清單</strong><span>${label} ${rows.length} 個字</span></div>
    <div class="quiz-seg" role="group" aria-label="錯題範圍">
      <button type="button" data-wrong-scope="today" class="${quiz.wrongScope === "today" ? "active" : ""}">今日錯題（${todayRows.length}）</button>
      <button type="button" data-wrong-scope="all" class="${quiz.wrongScope === "all" ? "active" : ""}">累積錯題（${allRows.length}）</button>
    </div>
    ${quiz.wrongScope === "all" && rows.length ? `<div class="quiz-result-actions">
      <button type="button" class="btn btn-primary" data-frequent-wrong="10">測常錯10題</button>
      <button type="button" class="btn btn-outline" data-frequent-wrong="20">測常錯20題</button>
    </div>` : ""}
    ${rows.length ? `<div class="quiz-wrong-list quiz-wrong-scroll">${rows.map(({ card, wrong_count }) =>
      `<div class="quiz-wrong-item"><strong>${escapeHtml(card.term)}</strong>${posHtml(card)}<span>${escapeHtml(card.meaning_zh)}</span><span class="quiz-wrong-count">錯 ${wrong_count} 次</span></div>`).join("")}</div>
      <button type="button" class="btn btn-outline" id="quizRetestWrongListBtn">重測${label}</button>`
    : `<p class="hint">${quiz.wrongScope === "all" ? "還沒有累積錯題。" : "今天還沒有記錄到錯題。"}</p>`}`;
  el.querySelectorAll("[data-wrong-scope]").forEach((btn) => btn.addEventListener("click", () => {
    quiz.wrongScope = btn.dataset.wrongScope;
    renderQuizWrongPanel();
  }));
  el.querySelectorAll("[data-frequent-wrong]").forEach((btn) => btn.addEventListener("click", () => {
    const count = Number(btn.dataset.frequentWrong || 10);
    setQuizTab("quiz");
    startQuiz(allRows.slice(0, count).map((r) => r.card), { allCards: true });
  }));
  const retest = $("quizRetestWrongListBtn");
  if (retest) retest.addEventListener("click", () => {
    setQuizTab("quiz");
    startQuiz(rows.map((r) => r.card), { allCards: true });
  });
}
function setQuizTab(tab) {
  quiz.tab = tab === "wrong" ? "wrong" : "quiz";
  syncSeg("quizTabSeg", "tab", quiz.tab);
  const quizPanel = $("quizTabPanel");
  const wrongPanel = $("quizWrongTabPanel");
  if (quizPanel) quizPanel.hidden = quiz.tab !== "quiz";
  if (wrongPanel) wrongPanel.hidden = quiz.tab !== "wrong";
  if (quiz.tab === "wrong") renderQuizWrongPanel();
}
function saveQuizProgress() {
  if (!quiz.order.length || quiz.index >= quiz.order.length) { localStorage.removeItem(QUIZ_PROGRESS_KEY); return; }
  localStorage.setItem(QUIZ_PROGRESS_KEY, JSON.stringify({
    mode: quiz.mode, source: quiz.source, count: quiz.count, roundKey: quiz.roundKey,
    orderIds: quiz.order.map((c) => c.id), index: quiz.index, score: quiz.score,
    picked: quiz.picked, wrongIds: quiz.wrong.map((c) => c.id),
    current: quiz.current ? { cardId: quiz.current.card.id, dir: quiz.current.dir,
      options: quiz.current.options.map((o) => ({ id: o.id, term: o.term, pos: o.pos || "", meaning_zh: o.meaning_zh })) } : null,
    savedAt: new Date().toISOString(),
  }));
}
function loadQuizProgress() {
  try { return JSON.parse(localStorage.getItem(QUIZ_PROGRESS_KEY) || "null"); } catch { return null; }
}
function syncSeg(id, attr, value) {
  $(id)?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", String(b.dataset[attr]) === String(value)));
}
function resumeQuiz(saved) {
  const byId = new Map(usableCards().map((c) => [Number(c.id), c]));
  quiz.mode = saved.mode || "en2zh"; quiz.source = saved.source || "all"; quiz.count = Number(saved.count ?? 10); quiz.roundKey = saved.roundKey || null;
  quiz.pool = usableCards();
  quiz.order = (saved.orderIds || []).map((id) => byId.get(Number(id))).filter(Boolean);
  quiz.index = Math.min(Number(saved.index || 0), Math.max(0, quiz.order.length - 1));
  quiz.score = Number(saved.score || 0); quiz.picked = saved.picked ?? null;
  quiz.wrong = (saved.wrongIds || []).map((id) => byId.get(Number(id))).filter(Boolean);
  quiz.autoPlayedIndex = quiz.index;
  syncSeg("quizModeSeg", "mode", quiz.mode); syncSeg("quizSourceSeg", "source", quiz.source); syncSeg("quizCountSeg", "count", quiz.count);
  const card = quiz.order[quiz.index];
  if (!card) { startQuiz(); return; }
  if (saved.current && Number(saved.current.cardId) === Number(card.id) && Array.isArray(saved.current.options)) {
    quiz.current = { card, dir: saved.current.dir, options: saved.current.options.map((o) => byId.get(Number(o.id)) || o) };
  } else makeQuestion();
  renderQuizStats(); renderQuiz();
}
function offerResume(saved) {
  renderQuizStats();
  $("quizStage").innerHTML = `<div class="card panel quiz-empty">
    <p><strong>上次測驗還沒做完</strong></p>
    <p>測到第 ${Number(saved.index || 0) + 1} / ${(saved.orderIds || []).length} 題，目前得分 ${Number(saved.score || 0)}。</p>
    <div class="quiz-result-actions">
      <button type="button" class="btn btn-primary" id="quizResumeBtn">繼續上次</button>
      <button type="button" class="btn btn-outline" id="quizRestartBtn">重新開始</button>
    </div></div>`;
  $("quizResumeBtn").addEventListener("click", () => resumeQuiz(saved));
  $("quizRestartBtn").addEventListener("click", () => { localStorage.removeItem(QUIZ_PROGRESS_KEY); startQuiz(); });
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
  const sameKind = others.filter((c) => VocabStore.isPhraseCard(c) === VocabStore.isPhraseCard(card));
  const sameLevel = shuffle(
    sameKind.filter((c) => c.ceec_level && c.ceec_level === card.ceec_level)
  );
  const rest = shuffle([...sameKind.filter((c) => !sameLevel.includes(c)), ...others.filter((c) => !sameKind.includes(c))]);
  const distractors = [...sameLevel, ...rest].slice(0, 3);
  quiz.current = { card, dir, options: shuffle([card, ...distractors]) };
}

function startQuiz(cards, options = {}) {
  quiz.pool = usableCards();
  const scoped = sourceCards(quiz.pool);
  if (quiz.mode === "confusable") {
    const confPool = scoped.filter((c) => VocabStore.confusableOthers(c).length);
    const requestedConf = cards && cards.length ? cards.filter((c) => VocabStore.confusableOthers(c).length) : [];
    if (!confPool.length && !requestedConf.length) {
      $("quizStage").innerHTML = `
      <div class="card panel quiz-empty">
        <p>這個範圍目前沒有有易混淆字的卡片，先拍照加字或換其他模式／範圍。</p>
        <a class="btn btn-primary" href="./index.html">去拍照加字</a>
      </div>`;
      return;
    }
    if (requestedConf.length) {
      quiz.roundKey = null;
      const shuffled = shuffle(requestedConf);
      quiz.order =
        !options.allCards && quiz.count > 0 ? shuffled.slice(0, Math.min(quiz.count, shuffled.length)) : shuffled;
    } else {
      quiz.order = drawRoundCards(confPool);
    }
    quiz.index = 0;
    quiz.score = 0;
    quiz.picked = null;
    quiz.wrong = [];
    quiz.autoPlayedIndex = -1;
    makeQuestion();
    saveQuizProgress(); renderQuizStats();
    renderQuiz();
    return;
  }
  if (quiz.pool.length < 4 || (!scoped.length && !(cards && cards.length))) {
    $("quizStage").innerHTML = `
      <div class="card panel quiz-empty">
        <p>${!scoped.length ? "這個範圍目前沒有卡片，換「全部」或先加字。" : `字庫至少要有 4 個字才能出題，目前只有 ${quiz.pool.length} 個。`}</p>
        <a class="btn btn-primary" href="./index.html">去拍照加字</a>
      </div>`;
    return;
  }
  if (cards && cards.length) {
    quiz.roundKey = null;
    const shuffled = shuffle(cards);
    quiz.order =
      !options.allCards && quiz.count > 0 ? shuffled.slice(0, Math.min(quiz.count, shuffled.length)) : shuffled;
  } else {
    quiz.order = drawRoundCards(scoped);
  }
  quiz.index = 0;
  quiz.score = 0;
  quiz.picked = null;
  quiz.wrong = [];
  quiz.autoPlayedIndex = -1;
  makeQuestion();
  saveQuizProgress(); renderQuizStats();
  renderQuiz();
}

function posHtml(card) {
  return card.pos ? `<span class="quiz-pos">${escapeHtml(card.pos)}</span>` : "";
}

function renderQuiz() {
  const stage = $("quizStage");
  if (quiz.index >= quiz.order.length) {
    localStorage.removeItem(QUIZ_PROGRESS_KEY); renderQuizStats();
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

  if (dir === "en2zh" && quiz.picked === null && quiz.autoPlayedIndex !== quiz.index && localStorage.getItem("gsat_auto_read_aloud") !== "0") {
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
      saveQuizProgress();
      renderQuiz();
    });
  }
}

function pickOption(k) {
  if (quiz.picked !== null) return;
  quiz.picked = k;
  const correct = quiz.current.options[k].id === quiz.current.card.id;
  VocabStore.recordQuiz(quiz.current.card.id, correct);
  markRoundTested(quiz.current.card.id);
  if (correct) {
    quiz.score += 1;
  } else {
    quiz.wrong.push(quiz.current.card);
  }
  saveQuizProgress(); renderQuizStats();
  renderQuiz();
  /* 下一題固定在底部時，若蓋住最後一個選項，自動往上捲一點讓開（不用手滑） */
  requestAnimationFrame(() => {
    const next = $("quizNextBtn");
    const opts = document.querySelectorAll(".quiz-option");
    if (!next || !opts.length) return;
    const overlap = opts[opts.length - 1].getBoundingClientRect().bottom - next.getBoundingClientRect().top;
    if (overlap > 0) window.scrollBy({ top: overlap + 8, behavior: "smooth" });
  });
}

function bindSeg(id, key, parse) {
  $(id).querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      $(id).querySelectorAll("button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      quiz[key] = parse(btn.dataset[key]);
      localStorage.removeItem(QUIZ_PROGRESS_KEY);
      startQuiz();
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  VocabStore.init("guest");
  const autoReadToggle = $("autoReadToggle");
  if (autoReadToggle) {
    autoReadToggle.checked = localStorage.getItem("gsat_auto_read_aloud") !== "0";
    autoReadToggle.addEventListener("change", () => {
      localStorage.setItem("gsat_auto_read_aloud", autoReadToggle.checked ? "1" : "0");
    });
  }

  $("quizTabSeg")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => setQuizTab(btn.dataset.tab));
  });
  setQuizTab("quiz");
  bindSeg("quizModeSeg", "mode", (v) => v);
  bindSeg("quizSourceSeg", "source", (v) => v);
  bindSeg("quizCountSeg", "count", (v) => Number(v));
  const saved = loadQuizProgress();
  if (saved && Array.isArray(saved.orderIds) && saved.orderIds.length && Number(saved.index || 0) < saved.orderIds.length) offerResume(saved);
  else startQuiz();
});
