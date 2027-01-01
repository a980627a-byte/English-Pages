const $ = (id) => document.getElementById(id);

const FAMILIARITY_LABELS = {
  1: "忘記",
  2: "模糊",
  3: "記得",
  4: "超熟",
};

const state = {
  mode: "swipe",
  cards: [],
  currentIndex: 0,
  isRevealed: false,
  markedRatings: {},
  confusableCards: [],
  confusableIndex: 0,
  decks: {
    swipe: { cards: [], index: 0 },
    familiarity: { cards: [], index: 0 },
  },
  roundKeys: {},
};

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add("hidden"), 2600);
}

function strategyStampHtml(level, strategy, source) {
  if (!level && !strategy) return `<span class="stamp stamp-neutral">未分級</span>`;
  const label = [level, source === "inferred" ? "推測" : "", strategy].filter(Boolean).join(" · ");
  const upper = (level || "").toUpperCase();
  let cls = "stamp-basic";
  if (upper.includes("5") || upper.includes("6")) {
    cls = "stamp-read";
  } else if (upper.includes("3") || upper.includes("4") || (strategy || "").includes("拼寫")) {
    cls = "stamp-spell";
  }
  return `<span class="stamp ${cls}">${escapeHtml(label)}</span>`;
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
async function speakUtterances(list) {
  const token = ++speakToken;
  await waitSpotifyCheck();
  if (token !== speakToken) return;
  duckMusic(true);
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) window.speechSynthesis.cancel();
  let restored = false;
  const restore = () => {
    if (restored || token !== speakToken) return;
    restored = true;
    duckMusic(false);
    if (window.SpotifyResume) SpotifyResume.afterSpeech();
  };
  list.forEach((utter, idx) => {
    if (idx === list.length - 1) {
      // 最後一小段一開始唸就送續播，音樂在朗讀快結束時就接回來
      utter.addEventListener("start", () => { if (window.SpotifyResume) SpotifyResume.resumeEarly(); });
      utter.addEventListener("end", restore);
      utter.addEventListener("error", restore);
    }
    window.speechSynthesis.speak(utter);
  });
  // 保險：iPhone 多段朗讀有時不觸發最後一段的結束事件，定時確認唸完就續播
  const startedAt = Date.now();
  const watchdog = setInterval(() => {
    if (token !== speakToken || restored) { clearInterval(watchdog); return; }
    const busy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (!busy && Date.now() - startedAt > 1000) { clearInterval(watchdog); restore(); }
    if (Date.now() - startedAt > 120000) clearInterval(watchdog);
  }, 300);
}

function speakEnglish(text) {
  if (!("speechSynthesis" in window)) {
    showToast("此瀏覽器不支援語音朗讀");
    return;
  }
  const utter = new SpeechSynthesisUtterance(text);
  try { utter.lang = "en-US"; } catch (_) {}
  try { utter.rate = 0.92; } catch (_) {}
  speakUtterances([utter]);
}

async function loadTags() {
  const stats = VocabStore.getStats();
  const select = $("reviewTagFilter");
  const current = select.value;
  const presetTags = ["歷屆學測", "北模/全模", "單字/雜誌", "段考錯題", "參考書"];
  const tags = Array.from(new Set([...presetTags, ...(stats.source_tags || [])]));
  select.innerHTML =
    `<option value="">全部來源</option>` +
    tags.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  select.value = current;
}

/* 一輪邏輯：每個模式（依篩選組合分開）存一輪隨機順序和刷到哪，
   出去再進來接著刷；新卡隨機插進還沒刷的部分，刪掉的卡自動移除；
   整輪刷完顯示完成，按「開始新一輪」才重新隨機排。 */
const ROUND_STORAGE_KEY = "gsat_review_rounds_v1";
function loadStoredRounds() {
  try { return JSON.parse(localStorage.getItem(ROUND_STORAGE_KEY) || "{}") || {}; } catch { return {}; }
}
function saveStoredRounds(rounds) {
  try { localStorage.setItem(ROUND_STORAGE_KEY, JSON.stringify(rounds)); } catch {}
}
function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function currentFilterKey() {
  return [$("reviewSourceFilter").value, $("reviewTagFilter").value, $("reviewFamiliarityFilter").value].join("|");
}
function reconcileRound(mode, eligibleCards) {
  const key = `${mode}|${currentFilterKey()}`;
  state.roundKeys[mode] = key;
  const byId = new Map(eligibleCards.map((c) => [String(c.id), c]));
  const rounds = loadStoredRounds();
  const stored = rounds[key];
  let order;
  let index;
  if (!stored || !Array.isArray(stored.order)) {
    order = shuffleArray(eligibleCards.map((c) => String(c.id)));
    index = 0;
  } else {
    index = Math.max(0, Number(stored.index) || 0);
    const removedBefore = stored.order.slice(0, index).filter((id) => !byId.has(String(id))).length;
    order = stored.order.map(String).filter((id) => byId.has(id));
    index = Math.min(Math.max(0, index - removedBefore), order.length);
    const known = new Set(order);
    const newIds = shuffleArray(eligibleCards.map((c) => String(c.id)).filter((id) => !known.has(id)));
    for (const id of newIds) {
      const start = Math.min(index + 1, order.length);
      const pos = start + Math.floor(Math.random() * (order.length - start + 1));
      order.splice(pos, 0, id);
    }
    if (stored.currentId != null && index < order.length) {
      const pos = order.indexOf(String(stored.currentId));
      if (pos >= 0) index = pos;
    }
  }
  rounds[key] = { order, index, currentId: order[index] ?? null };
  saveStoredRounds(rounds);
  return { cards: order.map((id) => byId.get(id)), index };
}
function persistRound(mode, cards, index) {
  const key = state.roundKeys[mode];
  if (!key) return;
  const rounds = loadStoredRounds();
  const order = cards.map((c) => String(c.id));
  rounds[key] = { order, index, currentId: order[index] ?? null };
  saveStoredRounds(rounds);
}
function syncActiveDeck() {
  if (state.mode === "swipe" || state.mode === "familiarity") {
    state.decks[state.mode].index = state.currentIndex;
    persistRound(state.mode, state.decks[state.mode].cards, state.currentIndex);
  } else if (state.mode === "confusable") {
    persistRound("confusable", state.confusableCards, state.confusableIndex);
  }
}
function applyActiveDeck() {
  if (state.mode === "swipe" || state.mode === "familiarity") {
    state.cards = state.decks[state.mode].cards;
    state.currentIndex = state.decks[state.mode].index;
  }
}
function roundProgressText(index, total) {
  return `這一輪 ${Math.min(index + 1, total)}／${total}`;
}
function roundCompleteHtml(total, mode) {
  return `
      <div class="card review-card empty-state">
        <p>這一輪刷完了（${total}／${total}）</p>
        <span>這一輪每張都刷到了。按下面開始新一輪，會重新隨機排順序。</span>
        <div style="margin-top:14px;">
          <button class="btn btn-primary btn-sm" type="button" onclick="startNewRound('${mode}')">開始新一輪</button>
        </div>
      </div>`;
}
window.startNewRound = async (mode) => {
  const source = $("reviewSourceFilter").value;
  const tag = $("reviewTagFilter").value;
  const famFilter = $("reviewFamiliarityFilter").value;
  const data = VocabStore.queryCards({ source_tag: tag, familiarity: famFilter, filter_mode: source });
  let eligible = [...(data.cards || [])];
  if (mode === "confusable") eligible = eligible.filter((c) => VocabStore.confusableOthers(c).length > 0);
  const cards = shuffleArray(eligible);
  if (mode === "confusable") {
    state.confusableCards = cards;
    state.confusableIndex = 0;
  } else {
    state.decks[mode] = { cards, index: 0 };
    if (state.mode === mode) applyActiveDeck();
  }
  persistRound(mode, cards, 0);
  lastAutoSpokenSwipeKey = "";
  lastCountedSwipeKey = "";
  state.isRevealed = false;
  renderReviewStage();
};

function syncStarredEntry() {
  const btn = $("starredEntryBtn");
  if (!btn) return;
  const active = $("reviewSourceFilter").value === "starred";
  btn.style.background = active ? "#fff3d6" : "";
  btn.style.borderColor = active ? "#e8a100" : "";
  btn.setAttribute("aria-pressed", active ? "true" : "false");
}

async function loadReviewCards() {
  syncStarredEntry();
  const source = $("reviewSourceFilter").value;
  const tag = $("reviewTagFilter").value;
  const famFilter = $("reviewFamiliarityFilter").value;
  const data = VocabStore.queryCards({ source_tag: tag, familiarity: famFilter, filter_mode: source });
  const cards = [...(data.cards || [])];

  state.decks.swipe = reconcileRound("swipe", cards);
  state.decks.familiarity = reconcileRound("familiarity", cards);
  const confusable = reconcileRound("confusable", cards.filter((c) => VocabStore.confusableOthers(c).length > 0));
  state.confusableCards = confusable.cards;
  state.confusableIndex = confusable.index;
  lastAutoSpokenSwipeKey = "";
  lastCountedSwipeKey = "";
  applyActiveDeck();
  state.isRevealed = false;
  renderReviewStage();
}

function starButtonHtml(card) {
  return `<button class="btn btn-sm btn-outline" type="button" aria-label="${card.starred ? "取消標記" : "標記重點"}" title="${card.starred ? "取消標記" : "標記重點"}" style="font-size:1.15rem;line-height:1;color:${card.starred ? "#e8a100" : "var(--ink-muted)"};" onclick="toggleStarCurrent(event)">${card.starred ? "★" : "☆"}</button>`;
}
window.toggleStarCurrent = (event) => {
  if (event) event.stopPropagation();
  const card = state.cards[state.currentIndex];
  if (!card) return;
  const r = VocabStore.toggleStar(card.id);
  card.starred = r.starred;
  renderReviewStage();
};

function renderReviewStage() {
  syncActiveDeck();
  if (state.mode === "swipe") { renderSwipeStage(); return; }
  if (state.mode === "confusable") { renderConfusableStage(); return; }
  const stage = $("reviewStage");
  if (!state.cards.length) {
    stage.innerHTML = `
      <div class="card review-card empty-state">
        <p>目前沒有符合條件的單字</p>
        <span>可調整上方篩選條件，或點擊「重新一輪」重新隨機排順序。</span>
      </div>`;
    return;
  }
  if (state.currentIndex >= state.cards.length) {
    stage.innerHTML = roundCompleteHtml(state.cards.length, "familiarity");
    return;
  }

  const card = state.cards[state.currentIndex];
  const hasNotes = card.notes && card.notes.length > 0;
  const sessionRating = state.markedRatings[card.id] || card.last_rating;
  const familiarityBadge = sessionRating
    ? `<span class="stamp rate-${sessionRating}">熟悉度：${escapeHtml(FAMILIARITY_LABELS[sessionRating])}</span>`
    : `<span class="stamp stamp-neutral">尚未標記</span>`;

  stage.innerHTML = `
    <div class="card review-card" style="cursor:pointer;" onclick="handleCardClick(event)">
      <div class="review-meta-row">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="stamp stamp-basic">${roundProgressText(state.currentIndex, state.cards.length)}</span>
          ${familiarityBadge}
          ${strategyStampHtml(card.ceec_level, card.study_strategy, card.ceec_level_source)}
          ${card.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          ${card.encounter_count >= 2 ? `<span class="stamp stamp-spell">錯 ${card.encounter_count} 次</span>` : ""}
        </div>
        <div style="display:flex;gap:6px;">
          ${starButtonHtml(card)}
          <button class="btn btn-sm btn-outline" type="button" onclick="speakCardTerm()">發音</button>
          ${hasNotes ? `<button class="btn btn-sm btn-outline" type="button" onclick="openCurrentNoteModal()">看訂正原圖</button>` : ""}
        </div>
      </div>

      ${
        !state.isRevealed
          ? `
      <div class="flashcard-front">
        <h2 class="term-title">${escapeHtml(card.term)}${card.pos ? ` <span class="fam-pos">${escapeHtml(card.pos)}</span>` : ""}</h2>
        <div class="term-sub">${escapeHtml(card.phonetic || "")}</div>
      </div>
      <div class="hint" style="text-align:center;margin-top:16px;">點擊字卡任意處或按空白鍵翻面看答案</div>`
          : `
        <div class="answer-box answer-page">
          <div class="answer-page-head">
            <button class="btn btn-sm btn-outline" type="button" onclick="flipFamiliarityCard(); this.blur();">← 回單字</button>
            <span class="hint">點卡片任意處也可翻回去</span>
          </div>
          <p class="meaning-zh">${escapeHtml(card.term)}${card.pos ? ` (<span class="fam-pos">${escapeHtml(card.pos)}</span>)` : ""} — ${escapeHtml(card.meaning_zh)}</p>
          ${card.secondary_meaning ? `<div class="detail-block mark-yellow"><strong>熟詞僻義：</strong>${escapeHtml(card.secondary_meaning)}</div>` : ""}
          ${card.polysemy ? `<div class="detail-block"><strong>一字多義：</strong>${escapeHtml(card.polysemy)}</div>` : ""}
          ${
            card.word_family
              ? `<div class="detail-block">
                   <strong>詞性家族：</strong>${escapeHtml(card.word_family)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardField('word_family')">朗讀</button>
                 </div>`
              : ""
          }
          ${
            card.confusable_words
              ? `<div class="detail-block mark-red">
                   <strong>易混淆字對比：</strong>${escapeHtml(card.confusable_words)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardField('confusable_words')">朗讀</button>
                 </div>`
              : ""
          }
          ${
            card.collocations
              ? `<div class="detail-block">
                   <strong>常用搭配詞：</strong>${escapeHtml(card.collocations)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardField('collocations')">朗讀</button>
                 </div>`
              : ""
          }
          ${card.handwritten_note ? `<div class="detail-block"><strong>筆記補充：</strong>${escapeHtml(card.handwritten_note)}</div>` : ""}
          ${
            card.original_sentence
              ? `<div class="detail-block">
                   <strong>原文：</strong>${escapeHtml(card.original_sentence)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardSentence('original_sentence')">朗讀</button>
                 </div>`
              : ""
          }
          ${
            (card.example_sentence || card.context_sentence)
              ? `<div class="detail-block">
                   <strong>例句：</strong>${escapeHtml(card.example_sentence || card.context_sentence)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardSentence('example_sentence')">朗讀</button>
                 </div>`
              : ""
          }
          ${
            card.essay_template
              ? `<div class="detail-block mark-green">
                   <strong>作文萬用句型：</strong>${escapeHtml(card.essay_template)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardEssay()">朗讀</button>
                 </div>`
              : ""
          }
          ${
            card.synonyms
              ? `<div class="detail-block">
                   <strong>同義字：</strong>${escapeHtml(card.synonyms)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardField('synonyms')">朗讀</button>
                 </div>`
              : ""
          }

          <div class="rating-grid">
            <button class="rate-btn rate-1" type="button" onclick="submitCardRating(1)">1. 忘記</button>
            <button class="rate-btn rate-2" type="button" onclick="submitCardRating(2)">2. 模糊</button>
            <button class="rate-btn rate-3" type="button" onclick="submitCardRating(3)">3. 記得</button>
            <button class="rate-btn rate-4" type="button" onclick="submitCardRating(4)">4. 超熟</button>
          </div>
        </div>
      `
      }
    </div>
  `;
}



/* 易混淆模式：一組一組翻卡對照，例句只顯示補充例句，不計次數 */
function renderConfusableStage() {
  const stage = $("reviewStage");
  const deck = state.confusableCards;
  if (!deck.length) {
    stage.innerHTML = `
      <div class="card review-card empty-state">
        <p>目前沒有易混淆單字</p>
        <span>有易混淆字的卡片會出現在這裡，可調整上方篩選條件。</span>
      </div>`;
    return;
  }
  if (state.confusableIndex >= deck.length) {
    stage.innerHTML = roundCompleteHtml(deck.length, "confusable");
    return;
  }
  const card = deck[state.confusableIndex];
  const others = VocabStore.confusableOthers(card);
  const all = VocabStore.getCards();
  const cleanExample = (text) => {
    const s = String(text || "");
    const m = s.match(/(?:補充例句|例句)：/g);
    if (m) { const last = m[m.length - 1]; return s.slice(s.lastIndexOf(last) + last.length).trim(); }
    return s.trim();
  };
  const exampleHtml = (example, term) => {
    const s = String(example || "").replace(/_{2,}/g, term || "____").trim();
    let en = s;
    let zh = "";
    const paren = s.match(/^(.*?)[（(]([^（()）]*[\u4e00-\u9fff][^（()）]*)[）)]\s*[。.]?\s*$/s);
    if (paren) {
      en = paren[1].trim();
      zh = paren[2].trim();
    } else {
      const split = s.match(/^(.*?[.!?])\s*([\u4e00-\u9fff].*)$/s);
      if (split) {
        en = split[1].trim();
        zh = split[2].trim();
      }
    }
    return `<p class="confusable-example-en"><strong>例句：</strong>${escapeHtml(en)}</p>${zh ? `<p class="confusable-example-zh">${escapeHtml(zh)}</p>` : ""}`;
  };
  const flipHtml = (term, pos, meaning, rawExample) => {
    const example = cleanExample(rawExample);
    const termLen = String(term || "").replace(/\s+/g, "").length;
    const termSize = termLen <= 6 ? "1.45rem" : termLen <= 8 ? "1.1rem" : termLen <= 11 ? "1rem" : termLen <= 14 ? "0.88rem" : "0.78rem";
    return `
    <div class="confusable-flip" onclick="if(Date.now()>=confusableSuppressClickUntil)this.classList.toggle('flipped')" role="button" aria-label="${escapeHtml(term)} 點一下翻面">
      <div class="confusable-flip-inner">
        <div class="confusable-face confusable-front">
          <div class="confusable-term" style="font-size:${termSize}">${escapeHtml(term)}</div>
          ${meaning ? `<div class="confusable-meaning">${escapeHtml(meaning)}${pos ? ` <span class="confusable-pos">${escapeHtml(pos)}</span>` : ""}</div>` : (pos ? `<div class="confusable-pos">${escapeHtml(pos)}</div>` : "")}
          <div class="confusable-hint">點一下翻面看例句</div>
        </div>
        <div class="confusable-face confusable-back">
          ${example ? `<div class="confusable-example">${exampleHtml(example, term)}</div>` : `<div class="confusable-example">沒有例句</div>`}
        </div>
      </div>
    </div>`;
  };
  const rightCols = others.length
    ? others.map((e) => {
        const found = all.find((c) => String(c.term || "").trim().toLowerCase() === e.term.toLowerCase());
        return flipHtml(
          e.term,
          e.pos || (found ? found.pos : ""),
          (found && found.meaning_zh) || e.meaning,
          e.example || (found ? found.example_sentence || found.context_sentence || "" : "")
        );
      }).join("")
    : flipHtml("—", "", "", "");
  stage.innerHTML = `
    <div class="card review-card" id="confusableCard">
      <div class="review-meta-row">
        <span class="stamp stamp-basic">${roundProgressText(state.confusableIndex, deck.length)}</span>
        <span class="hint">點卡片翻面，左右滑換組</span>
      </div>
      <div class="confusable-grid">
        ${flipHtml(card.term, card.pos, card.meaning_zh, card.example_sentence || card.context_sentence || "")}
        ${rightCols}
      </div>
    </div>
    <div class="swipe-nav">
      <button class="btn btn-outline" type="button" onclick="confusableMove(-1)">← 上一組</button>
      <span class="hint">${roundProgressText(state.confusableIndex, deck.length)}</span>
      <button class="btn btn-primary" type="button" onclick="confusableMove(1)">下一組 →</button>
    </div>`;
  const el = $("confusableCard");
  let startX = null;
  el.addEventListener("touchstart", (e) => { startX = e.touches[0].clientX; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (startX === null) return;
    const dx = e.changedTouches[0].clientX - startX;
    startX = null;
    if (Math.abs(dx) > 50) {
      confusableSuppressClickUntil = Date.now() + 400;
      window.confusableMove(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
}

let confusableSuppressClickUntil = 0;
window.confusableMove = (dir) => {
  const deck = state.confusableCards;
  if (!deck.length) return;
  if (dir > 0) {
    state.confusableIndex = Math.min(state.confusableIndex + 1, deck.length);
  } else {
    state.confusableIndex = state.confusableIndex >= deck.length ? deck.length - 1 : (state.confusableIndex - 1 + deck.length) % deck.length;
  }
  persistRound("confusable", deck, state.confusableIndex);
  renderReviewStage();
};

let swipeSuppressClickUntil = 0;
let lastAutoSpokenSwipeKey = "";
let lastCountedSwipeKey = "";
function maybeAutoSpeakSwipeCard(card) {
  if (localStorage.getItem("gsat_auto_read_aloud") === "0") return;
  if (!card || !card.term) return;
  const key = `${state.currentIndex}:${card.id ?? ""}:${card.term}`;
  if (key === lastAutoSpokenSwipeKey) return;
  lastAutoSpokenSwipeKey = key;
  if (!("speechSynthesis" in window)) return;
  speakEnglish(card.term);
}
function renderSwipeStage() {
  const stage = $("reviewStage");
  if (!state.cards.length) {
    stage.innerHTML = `
      <div class="card review-card empty-state">
        <p>目前沒有符合條件的單字</p>
        <span>可調整上方篩選條件，或點擊「重新一輪」重新隨機排順序。</span>
      </div>`;
    return;
  }
  if (state.currentIndex >= state.cards.length) {
    stage.innerHTML = roundCompleteHtml(state.cards.length, "swipe");
    return;
  }
  const card = state.cards[state.currentIndex];
  const swipeTermLen = String(card.term || "").length;
  const swipeTermSize = swipeTermLen <= 8 ? "2.6rem" : swipeTermLen <= 10 ? "2.2rem" : swipeTermLen <= 12 ? "1.9rem" : swipeTermLen <= 14 ? "1.65rem" : swipeTermLen <= 17 ? "1.4rem" : swipeTermLen <= 21 ? "1.2rem" : "1rem";
  stage.innerHTML = `
    <div class="card review-card swipe-card" id="swipeCard">
      <div class="review-meta-row">
        <span class="stamp stamp-basic">${roundProgressText(state.currentIndex, state.cards.length)}</span>
        <div style="display:flex;gap:6px;">${starButtonHtml(card)}<button class="btn btn-sm btn-outline" type="button" onclick="speakCardTerm()">發音</button></div>
      </div>
      ${!state.isRevealed ? `
        <div class="swipe-face">
          <h2 class="term-title swipe-term" style="font-size:${swipeTermSize}">${escapeHtml(card.term)}</h2>
          <div class="term-sub">${escapeHtml([card.pos, card.phonetic].filter(Boolean).join(" "))}</div>
          <div class="hint">點卡片翻面，左右滑換張</div>
        </div>` : `
        <div class="swipe-face swipe-back">
          <p class="meaning-zh swipe-meaning">${escapeHtml(card.meaning_zh)}${card.pos ? ` <span class="swipe-pos">${escapeHtml(card.pos)}</span>` : ""}</p>
          ${card.polysemy ? `<div class="detail-block"><strong>一字多義：</strong>${escapeHtml(card.polysemy)}</div>` : ""}
          ${card.secondary_meaning ? `<div class="detail-block mark-yellow"><strong>熟詞僻義：</strong>${escapeHtml(card.secondary_meaning)}</div>` : ""}
          ${card.collocations ? `<div class="detail-block"><strong>常用搭配詞：</strong>${escapeHtml(card.collocations)}
            <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardField('collocations')">朗讀</button></div>` : ""}
          <div class="hint">點卡片翻回正面，左右滑換張</div>
        </div>`}
    </div>
    <div class="swipe-nav">
      <button class="btn btn-outline" type="button" onclick="swipeMove(-1)">← 上一張</button>
      <span class="hint">${roundProgressText(state.currentIndex, state.cards.length)}</span>
      <button class="btn btn-primary" type="button" onclick="swipeMove(1)">下一張 →</button>
    </div>`;
  const el = $("swipeCard");
  let startX = null;
  el.addEventListener("touchstart", (e) => { startX = e.touches[0].clientX; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (startX === null) return;
    const dx = e.changedTouches[0].clientX - startX;
    startX = null;
    if (Math.abs(dx) > 50) {
      swipeSuppressClickUntil = Date.now() + 400;
      window.swipeMove(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
  el.addEventListener("click", (e) => {
    if (Date.now() < swipeSuppressClickUntil) return;
    if (e.target.closest("button, a, input, select, textarea")) return;
    state.isRevealed = !state.isRevealed;
    renderReviewStage();
  });
  maybeAutoSpeakSwipeCard(card);
  countSwipeAppearance(card);
}

/* 刷單字出現一次算一次：換張/重開/切回模式都算，翻面不算 */
function countSwipeAppearance(card) {
  if (!card) return;
  const key = `${state.currentIndex}:${card.id ?? ""}`;
  if (key === lastCountedSwipeKey) return;
  lastCountedSwipeKey = key;
  card.swipe_count = Number(card.swipe_count || 0) + 1;
  card.last_swipe_at = new Date().toISOString();
  VocabStore.recordSwipe(card.id);
}

window.swipeMove = (dir) => {
  if (!state.cards.length) return;
  lastCountedSwipeKey = "";
  if (dir > 0) {
    state.currentIndex = Math.min(state.currentIndex + 1, state.cards.length);
  } else {
    state.currentIndex = state.currentIndex >= state.cards.length ? state.cards.length - 1 : (state.currentIndex - 1 + state.cards.length) % state.cards.length;
  }
  state.decks.swipe.index = state.currentIndex;
  persistRound("swipe", state.cards, state.currentIndex);
  state.isRevealed = false;
  renderReviewStage();
};

window.setReviewMode = (mode) => {
  syncActiveDeck();
  state.mode = mode;
  if (mode === "swipe") { lastAutoSpokenSwipeKey = ""; lastCountedSwipeKey = ""; }
  state.isRevealed = false;
  applyActiveDeck();
  $("modeSwipeBtn").classList.toggle("active", mode === "swipe");
  $("modeFamiliarityBtn").classList.toggle("active", mode === "familiarity");
  $("modeConfusableBtn").classList.toggle("active", mode === "confusable");
  renderReviewStage();
};

window.restartReview = () => window.startNewRound(state.mode);

window.speakCardTerm = () => {
  const card = state.cards[state.currentIndex];
  if (card) speakEnglish(card.term);
};

window.speakCardField = (field) => {
  const card = state.cards[state.currentIndex];
  if (!card || !card[field]) return;
  if (!("speechSynthesis" in window)) {
    showToast("此瀏覽器不支援語音朗讀");
    return;
  }
  // 朗讀不唸詞性：拿掉所有詞性標記（縮寫與中文），顯示文字不變
  const cleaned = String(card[field])
    .replace(/[（(]\s*(?:adj|adv|n|v|vt|vi|prep|conj|pron|interj|art|aux|num|pl|abbr|phr|idm)\.?\s*[）)]/gi, " ")
    .replace(/\b(?:vs|adj|adv|vt|vi|prep|conj|pron|interj|art|aux|num|pl|abbr|phr|idm|n|v)\./gi, " ")
    .replace(/[（(]\s*(?:名詞|動詞|形容詞|副詞|介系詞|連接詞|代名詞|感嘆詞|冠詞|助動詞|片語)\s*[）)]/g, " ")
    .replace(/(?:^|[；;、，,／/\s])(?:名詞|動詞|形容詞|副詞|介系詞|連接詞|代名詞|感嘆詞|冠詞|助動詞)(?=[：:、，,\s]|$)/g, " ");
  const parts = cleaned.match(/[A-Za-z][A-Za-z\s'-]*|[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g);
  if (!parts || !parts.length) return;

  const utterances = [];
  for (const raw of parts) {
    const text = raw.trim();
    if (!text) continue;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = /^[A-Za-z]/.test(text) ? "en-US" : "zh-TW";
    utter.rate = 0.95;
    utterances.push(utter);
  }
  if (utterances.length) speakUtterances(utterances);
};

window.speakCardSentence = (field) => {
  const card = state.cards[state.currentIndex];
  if (!card) return;
  const text = field === "original_sentence" ? card.original_sentence : (card.example_sentence || card.context_sentence);
  if (text) speakEnglish(text);
};

window.speakCardEssay = () => {
  const card = state.cards[state.currentIndex];
  if (card && card.essay_template) {
    const englishPart = card.essay_template.split("（")[0];
    speakEnglish(englishPart);
  }
};

/* 熟悉度翻面像換一頁：答案頁和單字頁分開顯示，翻面後回到卡片最上面，不用自己滑 */
function scrollReviewCardTop() {
  requestAnimationFrame(() => {
    const el = document.querySelector("#reviewStage .review-card");
    if (el) el.scrollIntoView({ block: "start" });
  });
}

window.flipFamiliarityCard = () => {
  state.isRevealed = !state.isRevealed;
  renderReviewStage();
  scrollReviewCardTop();
};

window.revealAnswer = () => {
  if (state.isRevealed) return;
  state.isRevealed = true;
  renderReviewStage();
  scrollReviewCardTop();
};

window.handleCardClick = (e) => {
  if (e.target.closest("button, a, input, select, textarea")) return;
  window.flipFamiliarityCard();
};

window.submitCardRating = async (rating) => {
  const card = state.cards[state.currentIndex];
  if (!card) return;
  VocabStore.rateCard(card.id, rating);
  state.markedRatings[card.id] = rating;
  card.last_rating = rating;
  card.last_reviewed_at = new Date().toISOString();
  showToast(`已標記「${FAMILIARITY_LABELS[rating]}」`);
  state.currentIndex += 1;
  state.decks.familiarity.index = state.currentIndex;
  persistRound("familiarity", state.cards, state.currentIndex);
  state.isRevealed = false;
  renderReviewStage();
  scrollReviewCardTop();
};

window.openCurrentNoteModal = async () => {
  const card = state.cards[state.currentIndex];
  if (!card || !card.notes || !card.notes.length) return;
  const ref = card.notes[0];
  let note = ref;
  if (!note.image_url) {
    const allNotes = await VocabStore.getNotes();
    note = allNotes.find((x) => Number(x.id) === Number(ref.id)) || ref;
  }
  if (!note.image_url) {
    showToast("找不到對應的訂正原圖");
    return;
  }
  $("noteModalTitle").textContent = `${card.term} — 訂正原圖`;
  $("noteModalImg").src = note.image_url;
  $("noteModalMeta").textContent = `來源：${note.source_tag || "未分類"}`;
  $("noteModal").classList.remove("hidden");
};

function closeNoteModal() {
  $("noteModal").classList.add("hidden");
}

function setupKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (state.mode === "confusable" && state.confusableCards.length) {
      if (e.key === "ArrowRight") { e.preventDefault(); window.confusableMove(1); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); window.confusableMove(-1); return; }
      return;
    }
    if (state.mode === "swipe" && state.cards.length) {
      if (e.key === "ArrowRight") { e.preventDefault(); window.swipeMove(1); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); window.swipeMove(-1); return; }
      if (e.code === "Space") {
        e.preventDefault();
        state.isRevealed = !state.isRevealed;
        renderReviewStage();
        return;
      }
      return;
    }
    if (e.code === "Space" && state.cards[state.currentIndex]) {
      if (e.target.closest && e.target.closest("button, a")) return;
      e.preventDefault();
      window.flipFamiliarityCard();
      return;
    }
    if (state.isRevealed && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      window.submitCardRating(Number(e.key));
    }
  });
}

window.addEventListener("pagehide", syncActiveDeck);
document.addEventListener("visibilitychange", () => { if (document.hidden) syncActiveDeck(); });
document.addEventListener("DOMContentLoaded", async () => {
  VocabStore.init("guest");
  const autoReadToggle = $("autoReadToggle");
  if (autoReadToggle) {
    autoReadToggle.checked = localStorage.getItem("gsat_auto_read_aloud") !== "0";
    autoReadToggle.addEventListener("change", () => {
      localStorage.setItem("gsat_auto_read_aloud", autoReadToggle.checked ? "1" : "0");
    });
  }

  $("reviewSourceFilter").addEventListener("change", loadReviewCards);
  $("starredEntryBtn").addEventListener("click", () => {
    const sel = $("reviewSourceFilter");
    sel.value = sel.value === "starred" ? "all" : "starred";
    loadReviewCards();
  });
  $("reviewTagFilter").addEventListener("change", loadReviewCards);
  $("reviewFamiliarityFilter").addEventListener("change", loadReviewCards);
  $("reloadReviewBtn").addEventListener("click", () => window.startNewRound(state.mode));
  $("modeSwipeBtn").addEventListener("click", () => window.setReviewMode("swipe"));
  $("modeFamiliarityBtn").addEventListener("click", () => window.setReviewMode("familiarity"));
  $("modeConfusableBtn").addEventListener("click", () => window.setReviewMode("confusable"));
  $("closeNoteModalBtn").addEventListener("click", closeNoteModal);
  $("closeNoteModalBackdrop").addEventListener("click", closeNoteModal);
  setupKeyboardShortcuts();
  await loadTags();
  await loadReviewCards();
});
