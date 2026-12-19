window.VocabStore = (() => {
  let currentKey = "gsat_vocab_cards_guest";
  let notesKey = "gsat_vocab_notes_guest";
  let todayKey = "gsat_vocab_today_guest";

  function init(email) {
    const safe = (email || "guest").trim().toLowerCase() || "guest";
    currentKey = `gsat_vocab_cards_${safe}`;
    notesKey = `gsat_vocab_notes_${safe}`;
    todayKey = `gsat_vocab_today_${safe}`;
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

  function getStats() {
    const cards = getCards();
    const tagsSet = new Set();
    let hardCount = 0;
    let masteredCount = 0;
    for (const c of cards) {
      if ((c.encounter_count || 1) >= 2 || c.last_rating === 1) hardCount += 1;
      if (c.last_rating === 3 || c.last_rating === 4) masteredCount += 1;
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
      mastered_count: masteredCount,
      hard_cards_count: hardCount,
      reviewed_today: getReviewedToday(),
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
      if (!term || !meaningZh) continue;
      const norm = term.toLowerCase().replace(/\s+/g, " ");
      const existing = cards.find((c) => (c.normalized_term || "") === norm);

      if (existing) {
        existing.encounter_count = (existing.encounter_count || 1) + 1;
        const tags = (existing.source_tags || "").split(",").map((t) => t.trim()).filter(Boolean);
        if (!tags.includes(cleanTag)) tags.push(cleanTag);
        existing.source_tags = tags.join(", ");
        if (item.handwritten_note && !existing.handwritten_note.includes(item.handwritten_note)) {
          existing.handwritten_note = [existing.handwritten_note, item.handwritten_note].filter(Boolean).join("；");
        }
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
          created_at: now,
          updated_at: now,
          notes: Array.isArray(item.notes) ? item.notes : [],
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
      cards = cards.filter((c) =>
        [c.term, c.meaning_zh, c.handwritten_note, c.original_sentence, c.example_sentence, c.context_sentence, c.secondary_meaning, c.confusable_words, c.collocations]
          .some((v) => String(v || "").toLowerCase().includes(query))
      );
    }
    if (source_tag.trim()) {
      const tag = source_tag.trim();
      cards = cards.filter((c) => String(c.source_tags || "").includes(tag));
    }
    if (filter_mode === "hard") {
      cards = cards.filter((c) => (c.encounter_count || 1) >= 2 || c.last_rating === 1);
    } else if (filter_mode === "essay") {
      cards = cards.filter((c) => Boolean(c.is_essay_vocab));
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
      card.updated_at = card.last_reviewed_at;
      setCards(cards);
      incReviewedToday();
    }
    return { card, stats: getStats() };
  }

  function openImgDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("gsat_vocab_img_db", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("notes")) {
          req.result.createObjectStore("notes", { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getNotes() {
    try {
      const db = await openImgDb();
      return await new Promise((resolve) => {
        const tx = db.transaction("notes", "readonly");
        const req = tx.objectStore("notes").getAll();
        req.onsuccess = () => {
          const rows = (req.result || []).filter((n) => n.owner === notesKey);
          rows.sort((a, b) => (b.id || 0) - (a.id || 0));
          resolve(rows);
        };
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  }

  async function saveNote({ image_url, source_tag, card_count }) {
    if (!image_url) return null;
    const note = {
      id: Date.now(),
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
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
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
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // ignore
    }
    return { deleted: true, stats: getStats() };
  }

  return { init, getCards, getNotes, saveNote, deleteNote, getStats, saveBatch, queryCards, deleteCard, rateCard };
})();
