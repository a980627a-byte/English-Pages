window.VocabStore = (() => {
  let currentKey = "gsat_vocab_cards_guest";
  let notesKey = "gsat_vocab_notes_guest";
  let todayKey = "gsat_vocab_today_guest";
  let activityKey = "gsat_vocab_activity_guest";

  function init(email) {
    const safe = (email || "guest").trim().toLowerCase() || "guest";
    currentKey = `gsat_vocab_cards_${safe}`;
    notesKey = `gsat_vocab_notes_${safe}`;
    todayKey = `gsat_vocab_today_${safe}`;
    activityKey = `gsat_vocab_activity_${safe}`;
    try {
      localStorage.removeItem(notesKey);
    } catch {
      // ignore
    }
  }

  function getCards() {
    try {
      const raw = localStorage.getItem(currentKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function setCards(cards) {
    localStorage.setItem(currentKey, JSON.stringify(cards));
  }

  function getReviewedToday() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const raw = localStorage.getItem(todayKey);
      const data = raw ? JSON.parse(raw) : {};
      return data.date === today ? Number(data.count || 0) : 0;
    } catch {
      return 0;
    }
  }

  function incReviewedToday() {
    const today = new Date().toISOString().slice(0, 10);
    const count = getReviewedToday() + 1;
    localStorage.setItem(todayKey, JSON.stringify({ date: today, count }));
  }

  /* 每日活動計數（刷單字/熟悉度/測驗），用本地日期；舊 today 計數保留不動 */
  function localDateKey(d = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function cleanWrongCards(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [id, count] of Object.entries(raw)) {
      const n = Number(count || 0);
      if (Number(id) && n > 0) out[String(Number(id))] = n;
    }
    return out;
  }

  function getActivityToday() {
    try {
      const raw = localStorage.getItem(activityKey);
      const data = raw ? JSON.parse(raw) : {};
      if (data.date !== localDateKey()) return { swipe: 0, familiarity: 0, quiz: 0, quiz_correct: 0, quiz_wrong: 0, quiz_wrong_cards: {}, total: 0 };
      const swipe = Number(data.swipe || 0);
      const familiarity = Number(data.familiarity || 0);
      const quiz = Number(data.quiz || 0);
      return { swipe, familiarity, quiz, quiz_correct: Number(data.quiz_correct || 0), quiz_wrong: Number(data.quiz_wrong || 0), quiz_wrong_cards: cleanWrongCards(data.quiz_wrong_cards), total: swipe + familiarity + quiz };
    } catch {
      return { swipe: 0, familiarity: 0, quiz: 0, quiz_correct: 0, quiz_wrong: 0, quiz_wrong_cards: {}, total: 0 };
    }
  }

  function incActivityToday(type, correct, cardId) {
    const today = getActivityToday();
    today[type] = Number(today[type] || 0) + 1;
    if (type === "quiz") {
      today[correct ? "quiz_correct" : "quiz_wrong"] = Number(today[correct ? "quiz_correct" : "quiz_wrong"] || 0) + 1;
      if (!correct && Number(cardId)) {
        const key = String(Number(cardId));
        today.quiz_wrong_cards[key] = Number(today.quiz_wrong_cards[key] || 0) + 1;
      }
    }
    localStorage.setItem(activityKey, JSON.stringify({
      date: localDateKey(), swipe: today.swipe, familiarity: today.familiarity, quiz: today.quiz,
      quiz_correct: today.quiz_correct || 0, quiz_wrong: today.quiz_wrong || 0,
      quiz_wrong_cards: today.quiz_wrong_cards || {},
    }));
  }

  function getQuizStats() {
    const cards = getCards();
    const correct = cards.reduce((n, c) => n + Number(c.quiz_correct || 0), 0);
    const wrong = cards.reduce((n, c) => n + Number(c.quiz_wrong || 0), 0);
    const today = getActivityToday();
    return {
      today_total: today.quiz, today_correct: today.quiz_correct || 0, today_wrong: today.quiz_wrong || 0,
      total: correct + wrong, correct, wrong,
    };
  }

  /* 錯題清單：today 只列今天答錯過的卡，all 列累積答錯過的卡 */
  function getQuizWrongCards(scope = "today") {
    const cards = getCards().filter((c) => String(c.term || "").trim() && String(c.meaning_zh || "").trim());
    const byId = new Map(cards.map((c) => [Number(c.id), c]));
    let rows;
    if (scope === "all") {
      rows = cards.filter((c) => Number(c.quiz_wrong || 0) > 0)
        .map((card) => ({ card, wrong_count: Number(card.quiz_wrong || 0) }));
    } else {
      rows = Object.entries(getActivityToday().quiz_wrong_cards || {})
        .map(([id, count]) => ({ card: byId.get(Number(id)), wrong_count: Number(count || 0) }))
        .filter((r) => r.card && r.wrong_count > 0);
    }
    return rows.sort((a, b) => b.wrong_count - a.wrong_count || String(a.card.term).localeCompare(String(b.card.term)));
  }

  function isPhraseCard(card) {
    return String(card?.ceec_level || "").includes("片語") || /\s/.test(String(card?.term || "").trim());
  }

  const IRREGULAR_BASE = { went:"go", gone:"go", took:"take", taken:"take", saw:"see", seen:"see", wrote:"write", written:"write", bought:"buy", brought:"bring", thought:"think", taught:"teach", caught:"catch", children:"child", men:"man", women:"woman", feet:"foot", teeth:"tooth", mice:"mouse", people:"person" };
  const ADJ_KEEP = new Set(["interested","interesting","bored","boring","tired","tiring","excited","exciting","surprised","surprising","amazed","amazing","annoyed","annoying","disappointed","disappointing","satisfied","satisfying","confused","confusing","embarrassed","embarrassing","frightened","frightening","worried","worrying","relaxed","relaxing","pleased","pleasing","shocked","shocking","depressed","depressing","exhausted","exhausting","fascinated","fascinating","terrified","terrifying","thrilled","thrilling","delighted","convincing","charming","demanding","promising","rewarding","striking","outstanding","overwhelmed","overwhelming","frustrated","frustrating"]);
  function stemToken(w) {
    if (ADJ_KEEP.has(w)) return w;
    if (IRREGULAR_BASE[w]) return IRREGULAR_BASE[w];
    if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + "y";
    if (/ied$/.test(w) && w.length > 4) return w.slice(0, -3) + "y";
    if (/ing$/.test(w) && w.length > 5) { let b = w.slice(0, -3); if (/(.)\1$/.test(b)) b = b.slice(0, -1); return b; }
    if (/ed$/.test(w) && w.length > 4) { let b = w.slice(0, -2); if (/(.)\1$/.test(b)) b = b.slice(0, -1); if (/(ens|us|iz|at)$/.test(b)) b += "e"; return b; }
    if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
    if (/s$/.test(w) && !/(ss|us|is)$/.test(w) && w.length > 3) return w.slice(0, -1);
    return w;
  }
  function duplicateKey(card) {
    const isAdj = /adj\./i.test(String(card?.pos || ""));
    return String(card?.term || "").toLowerCase().replace(/\.\.\.|…/g, " ").replace(/[^a-z0-9'\- ]/g, " ")
      .split(/\s+/).filter(Boolean).map((w) => (isAdj && /(ed|ing)$/.test(w)) ? w : stemToken(w)).join(" ");
  }
  function duplicateGroups(cards = getCards()) {
    const map = new Map();
    cards.forEach((c) => { const k = duplicateKey(c); if (!k) return; if (!map.has(k)) map.set(k, []); map.get(k).push(c); });
    return Array.from(map.entries()).filter(([, g]) => g.length > 1).map(([key, group]) => ({ key, cards: group }));
  }

  /* 合併重複組：保留內容最完整的一張，補齊空欄位，紀錄加總，原圖與標籤聯集。
     補齊舊卡還原動詞原形時可指定保留原形卡（keepId／baseTerm），
     變化形卡的紀錄、星星、原圖與內容併入原形卡後移除。 */
  function mergeDuplicateCards(ids, options = {}) {
    const wanted = new Set((ids || []).map(Number));
    const cards = getCards();
    const group = cards.filter((c) => wanted.has(Number(c.id)));
    if (group.length < 2) return { merged: 0, stats: getStats() };
    const richness = (c) => ["pos","phonetic","meaning_zh","original_sentence","example_sentence","context_sentence","collocations","confusable_words","secondary_meaning","word_family"].filter((k) => String(c[k] || "").trim()).length;
    const keep = group.find((c) => Number(c.id) === Number(options.keepId))
      || group.slice().sort((a, b) => richness(b) - richness(a) || Number(a.id) - Number(b.id))[0];
    const sum = (k) => group.reduce((n, c) => n + Number(c[k] || 0), 0);
    /* 兩張都有、內容不同的原文／例句／筆記保留下來接在後面，不直接丟掉 */
    const appendFields = new Set(["original_sentence", "example_sentence", "context_sentence", "handwritten_note"]);
    for (const c of group) {
      if (c === keep) continue;
      for (const [k, v] of Object.entries(c)) {
        if (["id","notes","source_tags","term","normalized_term","backfill_term_base_checked"].includes(k)) continue;
        if ((keep[k] === "" || keep[k] == null) && v !== "" && v != null) keep[k] = v;
        else if (options.keepId && appendFields.has(k)
          && String(keep[k] || "").trim() && String(v || "").trim()
          && !String(keep[k]).includes(String(v).trim())) {
          keep[k] = `${String(keep[k]).trim()}；${String(v).trim()}`;
        }
      }
    }
    if (options.baseTerm) keep.term = String(options.baseTerm).trim();
    delete keep.backfill_term_base_checked;
    keep.swipe_count = sum("swipe_count"); keep.familiarity_count = sum("familiarity_count");
    keep.quiz_correct = sum("quiz_correct"); keep.quiz_wrong = sum("quiz_wrong");
    keep.starred = group.some((c) => c.starred);
    keep.encounter_count = group.reduce((n, c) => n + Math.max(1, Number(c.encounter_count || 0)), 0);
    keep.source_tags = Array.from(new Set(group.flatMap((c) => String(c.source_tags || "").split(",").map((t) => t.trim()).filter(Boolean)))).join(", ");
    const noteMap = new Map();
    group.forEach((c) => (Array.isArray(c.notes) ? c.notes : []).forEach((n) => noteMap.set(String(n.id), n)));
    keep.notes = Array.from(noteMap.values());
    for (const k of ["last_swipe_at","last_familiarity_at","last_quiz_at","last_reviewed_at"]) {
      keep[k] = group.map((c) => c[k]).filter(Boolean).sort().pop() || null;
    }
    const rated = group.filter((c) => c.last_rating).sort((a, b) => String(a.last_reviewed_at || "").localeCompare(String(b.last_reviewed_at || "")));
    if (rated.length) keep.last_rating = rated[rated.length - 1].last_rating;
    keep.normalized_term = String(keep.term || "").trim().toLowerCase().replace(/\s+/g, " ");
    keep.updated_at = new Date().toISOString();
    try {
      const activity = getActivityToday();
      const wrongCards = { ...(activity.quiz_wrong_cards || {}) };
      let moved = 0;
      for (const c of group) {
        if (c === keep) continue;
        moved += Number(wrongCards[String(Number(c.id))] || 0);
        delete wrongCards[String(Number(c.id))];
      }
      if (moved) wrongCards[String(Number(keep.id))] = Number(wrongCards[String(Number(keep.id))] || 0) + moved;
      localStorage.setItem(activityKey, JSON.stringify({
        date: localDateKey(), swipe: activity.swipe, familiarity: activity.familiarity, quiz: activity.quiz,
        quiz_correct: activity.quiz_correct || 0, quiz_wrong: activity.quiz_wrong || 0, quiz_wrong_cards: wrongCards,
      }));
    } catch { /* 今日錯題對照失敗不影響合併本身 */ }
    setCards(cards.filter((c) => c === keep || !wanted.has(Number(c.id))));
    return { merged: group.length, kept_id: keep.id, stats: getStats() };
  }

  function recordSwipe(id) {
    const cards = getCards();
    const card = cards.find((c) => Number(c.id) === Number(id));
    if (!card) return;
    card.swipe_count = Number(card.swipe_count || 0) + 1;
    card.last_swipe_at = new Date().toISOString();
    setCards(cards);
    incActivityToday("swipe");
  }

  function recordQuiz(id, correct) {
    const cards = getCards();
    const card = cards.find((c) => Number(c.id) === Number(id));
    if (!card) return;
    if (correct) card.quiz_correct = Number(card.quiz_correct || 0) + 1;
    else card.quiz_wrong = Number(card.quiz_wrong || 0) + 1;
    card.last_quiz_at = new Date().toISOString();
    setCards(cards);
    incActivityToday("quiz", correct, id);
  }

  function getStats() {
    const cards = getCards();
    const tagsSet = new Set();
    let hardCount = 0;
    let studiedCount = 0;
    let masteredCount = 0;
    let unmarkedFamiliarityCount = 0;
    const activityTotals = { swipe: 0, familiarity: 0, quiz: 0 };
    for (const c of cards) {
      if ((c.encounter_count || 1) >= 2 || c.last_rating === 1) hardCount += 1;
      if (c.last_rating === 3 || c.last_rating === 4) masteredCount += 1;
      if (!c.last_rating && !Number(c.familiarity_count || 0)) unmarkedFamiliarityCount += 1;
      activityTotals.swipe += Number(c.swipe_count || 0);
      activityTotals.familiarity += Number(c.familiarity_count || 0);
      activityTotals.quiz += Number(c.quiz_correct || 0) + Number(c.quiz_wrong || 0);
      studiedCount += Number(c.swipe_count || 0) + Number(c.familiarity_count || 0) + Number(c.quiz_correct || 0) + Number(c.quiz_wrong || 0);
      if (c.source_tags) {
        c.source_tags.split(",").forEach((t) => {
          const clean = t.trim();
          if (clean) tagsSet.add(clean);
        });
      }
    }
    return {
      total_cards: cards.length,
      due_count: cards.length,
      unmarked_familiarity_count: unmarkedFamiliarityCount,
      mastered_count: masteredCount,
      hard_cards_count: hardCount,
      studied_total_count: studiedCount,
      reviewed_today: getActivityToday().total,
      activity_today: getActivityToday(),
      activity_totals: activityTotals,
      source_tags: Array.from(tagsSet),
    };
  }

  function saveBatch(items, sourceTag) {
    const cards = getCards();
    const now = new Date().toISOString();
    const cleanTag = (sourceTag || "").trim() || "未分類";
    let createdCount = 0;
    let mergedCount = 0;
    let maxId = cards.reduce((m, c) => Math.max(m, Number(c.id || 0)), 0);

    for (const item of items) {
      const term = (item.term || "").trim();
      const meaningZh = (item.meaning_zh || "").trim();
      if (!term) continue; /* 待補卡可先存：中文釋義還沒生成也要放進字庫，之後補齊舊卡補 */
      const norm = term.toLowerCase().replace(/\s+/g, " ");
      const existing = cards.find((c) => (c.normalized_term || "") === norm);

      if (existing) {
        existing.encounter_count = (existing.encounter_count || 1) + 1;
        const tags = (existing.source_tags || "").split(",").map((t) => t.trim()).filter(Boolean);
        if (!tags.includes(cleanTag)) tags.push(cleanTag);
        existing.source_tags = tags.join(", ");
        const noteMap = new Map((Array.isArray(existing.notes) ? existing.notes : []).map((n) => [String(n.id), n]));
        (Array.isArray(item.notes) ? item.notes : []).forEach((n) => { if (n && n.id != null) noteMap.set(String(n.id), n); });
        existing.notes = Array.from(noteMap.values());
        if (item.handwritten_note && !String(existing.handwritten_note || "").includes(item.handwritten_note)) {
          existing.handwritten_note = [existing.handwritten_note, item.handwritten_note].filter(Boolean).join("；");
        }
        existing.pos = existing.pos || (item.pos || "").trim();
        existing.phonetic = existing.phonetic || (item.phonetic || "").trim();
        existing.meaning_zh = existing.meaning_zh || meaningZh;
        existing.cloze_sentence = existing.cloze_sentence || (item.cloze_sentence || "").trim();
        if (item.pending_backfill) existing.pending_backfill = true;
        existing.original_sentence = existing.original_sentence || (item.original_sentence || "").trim();
        existing.example_sentence = existing.example_sentence || (item.example_sentence || "").trim();
        existing.context_sentence = existing.context_sentence || (item.context_sentence || "").trim();
        existing.synonyms = existing.synonyms || (item.synonyms || "").trim();
        if (existing.ceec_level_source !== "manual" && item.ceec_level) {
          existing.ceec_level = item.ceec_level.trim();
          existing.ceec_level_source = (item.ceec_level_source || "").trim();
        }
        existing.study_strategy = existing.study_strategy || (item.study_strategy || "").trim();
        existing.secondary_meaning = existing.secondary_meaning || (item.secondary_meaning || "").trim();
        existing.polysemy = existing.polysemy || (item.polysemy || "").trim();
        existing.word_family = existing.word_family || (item.word_family || "").trim();
        existing.confusable_words = existing.confusable_words || (item.confusable_words || "").trim();
        existing.collocations = existing.collocations || (item.collocations || "").trim();
        existing.is_essay_vocab = Boolean(existing.is_essay_vocab || item.is_essay_vocab);
        existing.essay_template = existing.essay_template || (item.essay_template || "").trim();
        existing.updated_at = now;
        mergedCount += 1;
      } else {
        maxId += 1;
        cards.unshift({
          id: maxId,
          term,
          normalized_term: norm,
          pos: (item.pos || "").trim(),
          phonetic: (item.phonetic || "").trim(),
          meaning_zh: meaningZh,
          handwritten_note: (item.handwritten_note || "").trim(),
          original_sentence: (item.original_sentence || "").trim(),
          example_sentence: (item.example_sentence || "").trim(),
          context_sentence: (item.context_sentence || "").trim(),
          cloze_sentence: (item.cloze_sentence || "").trim(),
          synonyms: (item.synonyms || "").trim(),
          ceec_level: (item.ceec_level || "").trim(),
          ceec_level_source: (item.ceec_level_source || "").trim(),
          study_strategy: (item.study_strategy || "").trim(),
          secondary_meaning: (item.secondary_meaning || "").trim(),
          polysemy: (item.polysemy || "").trim(),
          word_family: (item.word_family || "").trim(),
          confusable_words: (item.confusable_words || "").trim(),
          collocations: (item.collocations || "").trim(),
          is_essay_vocab: Boolean(item.is_essay_vocab),
          essay_template: (item.essay_template || "").trim(),
          source_tags: cleanTag,
          encounter_count: 1,
          last_rating: null,
          last_reviewed_at: null,
          swipe_count: 0,
          familiarity_count: 0,
          quiz_correct: 0,
          quiz_wrong: 0,
          last_swipe_at: null,
          last_familiarity_at: null,
          last_quiz_at: null,
          created_at: now,
          updated_at: now,
          notes: Array.isArray(item.notes) ? item.notes : [],
          pending_backfill: Boolean(item.pending_backfill) || undefined,
        });
        createdCount += 1;
      }
    }

    setCards(cards);
    return { created_count: createdCount, merged_count: mergedCount, stats: getStats() };
  }

  function queryCards({ q = "", source_tag = "", filter_mode = "all", familiarity = "all" } = {}) {
    let cards = getCards();
    const query = q.trim().toLowerCase();
    if (query) {
      /* 字庫搜尋只搜單字和中文意思：例句／原文／搭配詞／筆記裡有這個字的其他卡不出現。
         排序：完全相同單字第一，再單字開頭、單字包含，最後中文意思包含；同級維持原順序。 */
      const rank = (c) => {
        const term = String(c.term || "").trim().toLowerCase();
        if (term === query) return 0;
        if (term.startsWith(query)) return 1;
        if (term.includes(query)) return 2;
        return 3;
      };
      cards = cards
        .filter((c) => String(c.term || "").toLowerCase().includes(query)
          || String(c.meaning_zh || "").toLowerCase().includes(query))
        .map((c, i) => [rank(c), i, c])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
        .map((x) => x[2]);
    }
    if (source_tag.trim()) {
      const tag = source_tag.trim();
      cards = cards.filter((c) => String(c.source_tags || "").includes(tag));
    }
    if (filter_mode === "hard") {
      cards = cards.filter((c) => (c.encounter_count || 1) >= 2 || c.last_rating === 1);
    } else if (filter_mode === "essay") {
      cards = cards.filter((c) => Boolean(c.is_essay_vocab));
    } else if (filter_mode === "no-swipe") {
      cards = cards.filter((c) => !Number(c.swipe_count || 0));
    } else if (filter_mode === "no-quiz") {
      cards = cards.filter((c) => !Number(c.quiz_correct || 0) && !Number(c.quiz_wrong || 0));
    } else if (filter_mode === "quiz-wrong") {
      cards = cards.filter((c) => Number(c.quiz_wrong || 0) > 0);
    } else if (filter_mode === "starred") {
      cards = cards.filter((c) => Boolean(c.starred));
    } else if (filter_mode === "confusable") {
      cards = cards.filter((c) => String(c.confusable_words || "").trim());
    } else if (filter_mode === "merged") {
      cards = cards.filter((c) => Number(c.encounter_count || 0) >= 2);
    }
    if (familiarity === "unmarked") {
      cards = cards.filter((c) => !c.last_rating);
    } else if (familiarity === "marked") {
      cards = cards.filter((c) => Boolean(c.last_rating));
    } else if (["1", "2", "3", "4"].includes(String(familiarity))) {
      const target = Number(familiarity);
      cards = cards.filter((c) => c.last_rating === target);
    }
    return { cards, stats: getStats() };
  }

  function toggleStar(id) {
    const cards = getCards();
    const card = cards.find((c) => Number(c.id) === Number(id));
    if (card) { card.starred = !card.starred; card.updated_at = new Date().toISOString(); setCards(cards); }
    return { card, starred: Boolean(card && card.starred) };
  }

  function deleteCard(id) {
    const cards = getCards().filter((c) => Number(c.id) !== Number(id));
    setCards(cards);
    return { deleted: true, stats: getStats() };
  }

  function rateCard(id, rating) {
    const cards = getCards();
    const card = cards.find((c) => Number(c.id) === Number(id));
    if (card) {
      card.last_rating = Number(rating);
      card.last_reviewed_at = new Date().toISOString();
      card.familiarity_count = Number(card.familiarity_count || 0) + 1;
      card.last_familiarity_at = card.last_reviewed_at;
      card.updated_at = card.last_reviewed_at;
      setCards(cards);
      incReviewedToday();
      incActivityToday("familiarity");
    }
    return { card, stats: getStats() };
  }

  function openImgDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("gsat_vocab_img_db", 1);
      req.addEventListener("upgradeneeded", () => {
        if (!req.result.objectStoreNames.contains("notes")) {
          req.result.createObjectStore("notes", { keyPath: "id" });
        }
      });
      req.addEventListener("success", () => resolve(req.result));
      req.addEventListener("error", () => reject(req.error));
    });
  }

  async function getNotes() {
    try {
      const db = await openImgDb();
      return await new Promise((resolve) => {
        const tx = db.transaction("notes", "readonly");
        const req = tx.objectStore("notes").getAll();
        req.addEventListener("success", () => {
          const rows = (req.result || []).filter((n) => n.owner === notesKey);
          rows.sort((a, b) => (b.id || 0) - (a.id || 0));
          resolve(rows);
        });
        req.addEventListener("error", () => resolve([]));
      });
    } catch {
      return [];
    }
  }

  let lastNoteId = 0;
  async function saveNote({ image_url, source_tag, card_count }) {
    if (!image_url) return null;
    lastNoteId = Math.max(Date.now(), lastNoteId + 1);
    const note = {
      id: lastNoteId,
      owner: notesKey,
      image_url,
      source_tag: (source_tag || "").trim() || "未分類",
      card_count: Number(card_count || 0),
      created_at: new Date().toISOString(),
    };
    try {
      const db = await openImgDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("notes", "readwrite");
        tx.objectStore("notes").put(note);
        tx.addEventListener("complete", () => resolve());
        tx.addEventListener("error", () => reject(tx.error));
      });
    } catch {
      // ignore
    }
    return { id: note.id, source_tag: note.source_tag };
  }

  async function deleteNote(id) {
    try {
      const db = await openImgDb();
      await new Promise((resolve) => {
        const tx = db.transaction("notes", "readwrite");
        tx.objectStore("notes").delete(Number(id));
        tx.addEventListener("complete", () => resolve());
        tx.addEventListener("error", () => resolve());
      });
    } catch {
      // ignore
    }
    return { deleted: true, stats: getStats() };
  }

  /* 匯出備份：全部卡片（含紀錄/熟悉度）、今日活動計數、原圖（base64）、API Key。 */
  async function exportBackup() {
    const notes = await getNotes();
    let activity = null;
    let today = null;
    try { activity = JSON.parse(localStorage.getItem(activityKey) || "null"); } catch { activity = null; }
    try { today = JSON.parse(localStorage.getItem(todayKey) || "null"); } catch { today = null; }
    return {
      app: "english-pages-backup",
      version: 1,
      exported_at: new Date().toISOString(),
      cards: getCards(),
      api_key: (localStorage.getItem("gsat_gemini_api_key") || "").trim(),
      spotify_client_id: (localStorage.getItem("spotify_client_id") || "").trim(),
      seen_update_version: Number(localStorage.getItem("gsat_seen_update_version")) || null,
      activity,
      today,
      notes: notes.map((n) => ({
        id: n.id, image_url: n.image_url, source_tag: n.source_tag,
        card_count: n.card_count, created_at: n.created_at,
      })),
    };
  }

  /* 匯入備份（合併）：同單字以備份為準更新，現有沒重複的卡保留，
     原圖還原到 IndexedDB。格式不對直接丟錯、什麼都不改。 */
  async function importBackup(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.cards)) {
      throw new Error("這不是有效的備份檔");
    }
    const backupCards = data.cards.filter((c) => c && typeof c === "object" && String(c.term || "").trim());
    if (!backupCards.length && data.cards.length) throw new Error("備份檔裡沒有有效單字卡");
    const backupNotes = Array.isArray(data.notes)
      ? data.notes.filter((n) => n && typeof n === "object" && n.image_url)
      : [];

    /* 原圖：id 沒撞或同圖就沿用，撞到不同圖就換新 id 並記對照 */
    const existingNotes = await getNotes();
    const noteById = new Map(existingNotes.map((n) => [Number(n.id), n]));
    let maxNoteId = existingNotes.reduce((m, n) => Math.max(m, Number(n.id || 0)), 0);
    const noteIdRemap = new Map();
    const notesToPut = [];
    for (const n of backupNotes) {
      const oldId = Number(n.id || 0);
      const clash = oldId ? noteById.get(oldId) : null;
      let newId = oldId;
      if (!oldId || (clash && clash.image_url !== n.image_url)) {
        maxNoteId = Math.max(maxNoteId + 1, Date.now());
        newId = maxNoteId;
      }
      if (oldId && newId !== oldId) noteIdRemap.set(oldId, newId);
      notesToPut.push({
        id: newId, owner: notesKey, image_url: n.image_url,
        source_tag: n.source_tag || "未分類",
        card_count: Number(n.card_count || 0),
        created_at: n.created_at || new Date().toISOString(),
      });
      noteById.set(newId, notesToPut[notesToPut.length - 1]);
    }

    /* 卡片合併 */
    const cards = getCards();
    const normOf = (c) => (c.normalized_term || String(c.term || "").trim().toLowerCase().replace(/\s+/g, " "));
    let maxId = cards.reduce((m, c) => Math.max(m, Number(c.id || 0)), 0);
    const usedIds = new Set(cards.map((c) => Number(c.id)));
    let added = 0;
    let updated = 0;
    for (const raw of backupCards) {
      const card = JSON.parse(JSON.stringify(raw));
      card.normalized_term = normOf(card);
      if (Array.isArray(card.notes)) {
        card.notes = card.notes.map((n) => (
          n && noteIdRemap.has(Number(n.id)) ? { ...n, id: noteIdRemap.get(Number(n.id)) } : n
        ));
      }
      const existing = cards.find((c) => normOf(c) === card.normalized_term);
      if (existing) {
        const keepId = existing.id;
        cards[cards.indexOf(existing)] = { ...existing, ...card, id: keepId };
        updated += 1;
      } else {
        if (!Number(card.id) || usedIds.has(Number(card.id))) {
          maxId += 1;
          card.id = maxId;
        }
        usedIds.add(Number(card.id));
        maxId = Math.max(maxId, Number(card.id));
        cards.unshift(card);
        added += 1;
      }
    }

    /* 先寫原圖，再寫卡片與今日計數 */
    if (notesToPut.length) {
      const db = await openImgDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction("notes", "readwrite");
        const store = tx.objectStore("notes");
        notesToPut.forEach((n) => store.put(n));
        tx.addEventListener("complete", () => resolve());
        tx.addEventListener("error", () => reject(tx.error));
      });
    }
    setCards(cards);

    /* 今日計數：同一天才合併，取較大值避免倒退或重複加 */
    if (data.activity && data.activity.date === localDateKey()) {
      const cur = getActivityToday();
      localStorage.setItem(activityKey, JSON.stringify({
        date: localDateKey(),
        swipe: Math.max(cur.swipe, Number(data.activity.swipe || 0)),
        familiarity: Math.max(cur.familiarity, Number(data.activity.familiarity || 0)),
        quiz: Math.max(cur.quiz, Number(data.activity.quiz || 0)),
        quiz_correct: Math.max(cur.quiz_correct || 0, Number(data.activity.quiz_correct || 0)),
        quiz_wrong: Math.max(cur.quiz_wrong || 0, Number(data.activity.quiz_wrong || 0)),
        quiz_wrong_cards: Object.fromEntries(
          Array.from(new Set([...Object.keys(cur.quiz_wrong_cards || {}), ...Object.keys(cleanWrongCards(data.activity.quiz_wrong_cards))]))
            .map((id) => [id, Math.max(Number((cur.quiz_wrong_cards || {})[id] || 0), Number(cleanWrongCards(data.activity.quiz_wrong_cards)[id] || 0))])
        ),
      }));
    }
    if (data.today && data.today.date === new Date().toISOString().slice(0, 10)) {
      const count = Math.max(getReviewedToday(), Number(data.today.count || 0));
      localStorage.setItem(todayKey, JSON.stringify({ date: data.today.date, count }));
    }

    const backupApiKey = typeof data.api_key === "string" ? data.api_key.trim() : "";
    if (backupApiKey) localStorage.setItem("gsat_gemini_api_key", backupApiKey);
    const backupSpotifyId = typeof data.spotify_client_id === "string" ? data.spotify_client_id.trim() : "";
    if (backupSpotifyId) localStorage.setItem("spotify_client_id", backupSpotifyId);
    /* 看過的更新版本一併帶入，只進不退，避免匯入舊備份又跳舊提醒 */
    const backupSeenVersion = Number(data.seen_update_version) || 0;
    if (backupSeenVersion > (Number(localStorage.getItem("gsat_seen_update_version")) || 0)) {
      localStorage.setItem("gsat_seen_update_version", String(backupSeenVersion));
    }

    return { added, updated, notes: notesToPut.length, api_key_restored: Boolean(backupApiKey), spotify_id_restored: Boolean(backupSpotifyId), stats: getStats() };
  }


  /* 易混淆欄位格式：「adapt (v.) 適應：例句（翻譯） vs. adopt (v.) 領養、採用：例句（翻譯）」，
     舊格式沒有例句、或用；分隔也能解析。解析失敗回傳空陣列，畫面照舊顯示原文。 */
  function parseConfusable(text) {
    const raw = String(text || "").trim();
    if (!raw) return [];
    return raw
      .split(/\s*vs\.?\s*/i)
      .flatMap((seg) => seg.split(/[；;]/))
      .map((seg) => seg.trim())
      .filter(Boolean)
      .map((seg) => {
        let m = seg.match(/^([A-Za-z][A-Za-z'’\-\. ]*?)(?:\s*\(([^)]*)\))?(?:\s+([\u4e00-\u9fff][^：:]*))?(?:[：:]\s*(.+))?$/);
        if (!m) {
          /* 段落不是英文開頭（如中文說明在前）：抓段中第一個英文詞組 */
          const f = seg.match(/([A-Za-z][A-Za-z'’\-]*(?:\s+[A-Za-z][A-Za-z'’\-]*)*)\s*(?:\(([^)]*)\))?\s*([\u4e00-\u9fff][^：:]*)?(?:[：:]\s*(.+))?$/);
          if (!f) return null;
          m = f;
        }
        const term = m[1].trim().replace(/\s+/g, " ");
        if (!term) return null;
        return { term, pos: (m[2] || "").trim(), meaning: (m[3] || "").trim(), example: (m[4] || "").trim() };
      })
      .filter(Boolean);
  }

  /* 卡片的易混淆對象（排除自己那一項） */
  function confusableOthers(card) {
    const self = String(card?.term || "").trim().toLowerCase();
    return parseConfusable(card?.confusable_words).filter(
      (e) => e.term.toLowerCase() !== self
    );
  }


  /* 補齊舊卡：只寫入原本是空的欄位，絕不覆蓋已有內容。
     例外：example_sentence 可在原句後接翻譯（patch 必須以原句開頭）；
     confusable_words 可補例句（patch 必須包含原本每個易混淆字）。 */
  function applyBackfill(id, patch) {
    const cards = getCards();
    const card = cards.find((c) => Number(c.id) === Number(id));
    if (!card || !patch) return { updated: false, fields: [] };
    const fields = [];
    for (const [key, value] of Object.entries(patch)) {
      const v = typeof value === "string" ? value.trim() : value;
      if ((v === "" || v == null) && !(patch._split_sentence && ["context_sentence", "example_sentence"].includes(key))) continue;
      if (key === "_split_sentence" || key === "_term_base" || key === "_replace_meaning_zh" || key === "_replace_pos") continue;
      if (key === "backfill_term_base_checked") {
        if (card[key] !== v) { card[key] = v; fields.push(key); }
        continue;
      }
      if (key === "term" && patch._term_base) {
        if (card.term !== v) { card.term = v; fields.push(key); }
        continue;
      }
      const cur = String(card[key] || "").trim();
      if (patch._split_sentence && ["original_sentence", "example_sentence", "context_sentence"].includes(key)) {
        if (card[key] !== v) { card[key] = v; fields.push(key); }
        continue;
      }
      /* 壞掉的中文意思（app.js 判定並加旗標）允許覆蓋；好的意思無旗標不覆蓋 */
      if (key === "meaning_zh" && patch._replace_meaning_zh) {
        if (card[key] !== v) { card[key] = v; fields.push(key); }
        continue;
      }
      /* 壞掉的詞性（app.js 判定並加旗標）允許覆蓋；好詞性無旗標不覆蓋 */
      if (key === "pos" && patch._replace_pos) {
        if (card[key] !== v) { card[key] = v; fields.push(key); }
        continue;
      }
      if (!cur) { card[key] = v; fields.push(key); continue; }
      if (key === "example_sentence" && v.startsWith(cur) && v.length > cur.length) {
        card[key] = v; fields.push(key); continue;
      }
      if (key === "confusable_words") {
        const oldTerms = parseConfusable(cur).map((e) => e.term.toLowerCase());
        const newTerms = parseConfusable(v).map((e) => e.term.toLowerCase());
        if (oldTerms.length && oldTerms.every((t) => newTerms.includes(t)) && v !== cur) {
          card[key] = v; fields.push(key);
        }
      }
    }
    if (fields.length) {
      card.updated_at = new Date().toISOString();
      setCards(cards);
    }
    return { updated: fields.length > 0, fields };
  }

  return { init, getCards, applyBackfill, parseConfusable, confusableOthers, getNotes, saveNote, deleteNote, getStats, saveBatch, queryCards, deleteCard, toggleStar, rateCard, recordSwipe, recordQuiz, getActivityToday, getQuizStats, getQuizWrongCards, isPhraseCard, duplicateKey, duplicateGroups, mergeDuplicateCards, exportBackup, importBackup };
})();
