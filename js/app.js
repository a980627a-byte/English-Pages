const ERROR_REASONS = [
  "單字完全不認識",
  "背過但忘記意思",
  "介系詞片語背錯",
  "看錯詞性",
  "長難句結構看不懂",
];

const LS_API_KEY = "gsat_gemini_api_key";
const DB_NAME = "gsat_vocab_static_v1";
const DB_VERSION = 1;

const EXTRACTION_PROMPT = `你是一位專精台灣高中「學測英文」的筆記整理與考點分析助教。
請仔細觀察這張學測英文考卷、模考題本或筆記照片，並嚴格遵守以下規則：
1. **有紅筆標註的單字或片語全部都要抓出來（絕對不可遺漏）**：凡是出現紅筆畫底線、紅筆圈起來、紅筆打勾/打星號、紅筆箭頭、或旁邊有紅筆寫中文翻譯/筆記的英文單字與片語，請務必逐一完整擷取。其他螢光筆或藍筆明顯標記的單字也一併擷取；沒有任何標記的普通印刷單字則不要抓。
2. 若旁邊有手寫中文意思，請優先保留在 meaning_zh，再用括號補充學測常考義項。
3. 盡量把變形動詞/複數名詞還原為原型，片語保留完整搭配結構。
4. ceec_level 統一輸出 Level 1 ~ Level 6 或 常用片語；Level 3-4 核心字 study_strategy 填「必須會拼寫（應付中譯英與作文）」，Level 5-6 進階字填「閱讀看懂即可」。
5. 同時補齊 secondary_meaning（熟詞僻義）、word_family（詞性家族）、confusable_words（易混淆字對比口訣）、is_essay_vocab 與 essay_template（作文萬用句型）。`;

const EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          term: { type: "string" },
          pos: { type: "string" },
          phonetic: { type: "string" },
          meaning_zh: { type: "string" },
          handwritten_note: { type: "string" },
          context_sentence: { type: "string" },
          synonyms: { type: "string" },
          ceec_level: { type: "string" },
          study_strategy: { type: "string" },
          secondary_meaning: { type: "string" },
          word_family: { type: "string" },
          confusable_words: { type: "string" },
          is_essay_vocab: { type: "boolean" },
          essay_template: { type: "string" },
          error_reason: { type: "string" },
        },
        required: ["term", "meaning_zh"],
      },
    },
  },
  required: ["items"],
};

const DEMO_ITEMS = [
  {
    term: "attribute ... to",
    pos: "phr.",
    phonetic: "/əˈtrɪbjut ... tu/",
    meaning_zh: "把……歸因於……",
    handwritten_note: "紅筆圈起；注意被動 be attributed to",
    context_sentence: "Researchers attribute the decline in bee populations to pesticide use.",
    synonyms: "ascribe ... to, owe ... to",
    ceec_level: "Level 4",
    study_strategy: "必須會拼寫（應付中譯英與作文）",
    secondary_meaning: "n. 特質、屬性",
    word_family: "v. attribute / n. attribution",
    confusable_words: "attribute A to B（歸因於）vs. contribute to（促成）",
    is_essay_vocab: true,
    essay_template: "This phenomenon can largely be attributed to modern lifestyle.（這現象很大程度可歸因於現代生活方式。）",
    error_reason: "介系詞片語背錯",
  },
  {
    term: "deteriorate",
    pos: "v.",
    phonetic: "/dɪˈtɪriəˌret/",
    meaning_zh: "惡化；變壞",
    handwritten_note: "作文替換 get worse",
    context_sentence: "If left untreated, air quality will continue to deteriorate.",
    synonyms: "worsen, decline",
    ceec_level: "Level 5",
    study_strategy: "閱讀看懂即可",
    secondary_meaning: "（關係或局勢）逐漸衰退",
    word_family: "v. deteriorate / n. deterioration",
    confusable_words: "deteriorate（惡化）vs. determine（決定）",
    is_essay_vocab: true,
    essay_template: "Without proper sleep, students' health tends to deteriorate rapidly.（若缺乏適當睡眠，學生健康往往會迅速惡化。）",
    error_reason: "單字完全不認識",
  },
];

const state = {
  db: null,
  selectedDataUrl: null,
  selectedFileName: "",
  currentNoteId: null,
  currentSourceTag: "歷屆學測",
  extractedItems: [],
  dueCards: [],
  currentDueIndex: 0,
  isRevealed: false,
  libraryFilter: "all",
  libraryCardsMap: new Map(),
  notesMap: new Map(),
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add("hidden"), 2800);
}

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeTerm(term = "") {
  return term.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeCeecStrategy(ceecLevel = "", studyStrategy = "") {
  const raw = ceecLevel.trim();
  const upper = raw.toUpperCase();
  if (upper.includes("6")) return ["Level 6", "閱讀看懂即可"];
  if (upper.includes("5")) return ["Level 5", "閱讀看懂即可"];
  if (upper.includes("4")) return ["Level 4", "必須會拼寫（應付中譯英與作文）"];
  if (upper.includes("3")) return ["Level 3", "必須會拼寫（應付中譯英與作文）"];
  if (upper.includes("2")) return ["Level 2", "基礎必熟"];
  if (upper.includes("1")) return ["Level 1", "基礎必熟"];
  if (raw.includes("片語") || upper.includes("PHR")) return ["常用片語", "必須會拼寫與介系詞搭配"];
  return [raw, studyStrategy.trim()];
}

function strategyStampHtml(level, strategy) {
  if (!level && !strategy) return "";
  const label = [level, strategy].filter(Boolean).join(" · ");
  const upper = (level || "").toUpperCase();
  let cls = "stamp-basic";
  if (upper.includes("5") || upper.includes("6")) cls = "stamp-read";
  else if (upper.includes("3") || upper.includes("4") || (strategy || "").includes("拼寫")) cls = "stamp-spell";
  return `<span class="stamp ${cls}">${escapeHtml(label)}</span>`;
}

function speakEnglish(text) {
  if (!("speechSynthesis" in window)) {
    showToast("此瀏覽器不支援語音朗讀");
    return;
  }
  const clean = text.replace(/\.\.\./g, " ").trim();
  if (!clean) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = "en-US";
  utter.rate = 0.92;
  window.speechSynthesis.speak(utter);
}

/* ---------- IndexedDB Layer ---------- */
function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("cards")) {
        const cards = db.createObjectStore("cards", { keyPath: "id", autoIncrement: true });
        cards.createIndex("normalized_term", "normalized_term", { unique: true });
      }
      if (!db.objectStoreNames.contains("notes")) {
        db.createObjectStore("notes", { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(storeName, value) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readwrite");
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = state.db.transaction(storeName, "readwrite");
    const req = tx.objectStore(storeName).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/* ---------- SM-2 Scheduler ---------- */
function computeSm2Update(card, rating) {
  const now = new Date();
  let reps = card.repetitions || 0;
  let interval = card.interval_days || 0;
  let ease = card.ease_factor || 2.5;
  let lapses = card.lapses || 0;
  let dueMs = now.getTime();

  if (rating === 1) {
    reps = 0;
    lapses += 1;
    interval = 10 / (24 * 60);
    ease = Math.max(1.3, ease - 0.2);
    dueMs += 10 * 60 * 1000;
  } else if (rating === 2) {
    interval = reps === 0 ? 0.5 : Math.max(1, Number((interval * 1.2).toFixed(2)));
    reps = Math.max(1, reps);
    ease = Math.max(1.3, ease - 0.15);
    dueMs += interval * 86400 * 1000;
  } else if (rating === 3) {
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = 6;
    else interval = Number((interval * ease).toFixed(2));
    reps += 1;
    dueMs += interval * 86400 * 1000;
  } else if (rating === 4) {
    if (reps === 0) interval = 3;
    else if (reps === 1) interval = 10;
    else interval = Number((interval * ease * 1.3).toFixed(2));
    reps += 1;
    ease = Math.min(3.2, ease + 0.15);
    dueMs += interval * 86400 * 1000;
  }

  return {
    repetitions: reps,
    interval_days: interval,
    ease_factor: Number(ease.toFixed(3)),
    lapses,
    due_at: new Date(dueMs).toISOString(),
    last_reviewed_at: now.toISOString(),
  };
}

function formatIntervalLabel(days) {
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 24 * 60))} 分鐘`;
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} 小時`;
  return `${Math.round(days)} 天`;
}

function previewIntervals(card) {
  return {
    1: formatIntervalLabel(computeSm2Update(card, 1).interval_days),
    2: formatIntervalLabel(computeSm2Update(card, 2).interval_days),
    3: formatIntervalLabel(computeSm2Update(card, 3).interval_days),
    4: formatIntervalLabel(computeSm2Update(card, 4).interval_days),
  };
}

/* ---------- Stats & Navigation ---------- */
async function refreshStats() {
  const cards = await dbGetAll("cards");
  const nowIso = new Date().toISOString();
  const todayPrefix = nowIso.slice(0, 10);

  const dueCount = cards.filter((c) => (c.due_at || "") <= nowIso).length;
  const hardCount = cards.filter((c) => (c.encounter_count || 1) >= 2 || (c.lapses || 0) >= 2).length;
  const todayCount = cards.filter((c) => (c.last_reviewed_at || "").startsWith(todayPrefix)).length;

  const tagsSet = new Set();
  cards.forEach((c) => {
    (c.source_tags || "").split(",").forEach((t) => {
      const clean = t.trim();
      if (clean) tagsSet.add(clean);
    });
  });

  $("statDue").textContent = dueCount;
  $("statTotal").textContent = cards.length;
  $("statHard").textContent = hardCount;
  $("statToday").textContent = todayCount;
  $("reviewBadgeCount").textContent = dueCount;

  const tagOptions = ['<option value="">全部來源</option>'].concat(
    Array.from(tagsSet).sort().map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
  );
  const prevR = $("reviewTagFilter").value;
  const prevL = $("libraryTagFilter").value;
  $("reviewTagFilter").innerHTML = tagOptions.join("");
  $("libraryTagFilter").innerHTML = tagOptions.join("");
  $("reviewTagFilter").value = prevR;
  $("libraryTagFilter").value = prevL;
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));

  if (tabName === "review") loadDueCards();
  if (tabName === "library") loadLibrary();
  if (tabName === "analytics") {
    loadWeaknessAnalytics();
    loadCheatSheet();
  }
  if (tabName === "notes") loadNotes();
}

/* ---------- Capture & Gemini Browser Call ---------- */
async function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1400;
        let { width, height } = img;
        if (Math.max(width, height) > maxSide) {
          const ratio = maxSide / Math.max(width, height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve({ dataUrl: canvas.toDataURL("image/jpeg", 0.82), width, height });
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function handleImageSelected(file) {
  if (!file) return;
  try {
    const compressed = await compressImage(file);
    state.selectedDataUrl = compressed.dataUrl;
    state.selectedFileName = file.name || "note.jpg";
    $("previewImg").src = compressed.dataUrl;
    $("previewBox").classList.remove("hidden");
    $("imageMeta").textContent = `${state.selectedFileName}（${compressed.width}×${compressed.height}）`;
    $("extractBtn").disabled = false;
  } catch (err) {
    showToast("讀取圖片失敗：" + err.message);
  }
}

async function callGeminiFromBrowser(dataUrl, sourceTag, customHint, apiKey) {
  const base64Data = dataUrl.split(",")[1];
  const prompt = `${EXTRACTION_PROMPT}\n來源標籤：${sourceTag}\n${customHint ? "額外條件：" + customHint : ""}`;
  const models = ["gemini-3.5-flash-lite", "gemini-4-hydrogen"];

  let lastErr = null;
  for (const model of models) {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        model,
        input: [
          { type: "text", text: prompt },
          { type: "image", data: base64Data, mime_type: "image/jpeg" },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: EXTRACTION_SCHEMA,
        },
        store: false,
      }),
    });

    if (res.status === 503 || res.status === 429) {
      lastErr = new Error(`模型 ${model} 暫時忙碌 (${res.status})`);
      continue;
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`API 錯誤 (${res.status})：${errText}`);
    }
    const data = await res.json();
    let outText = data.output_text || "";
    if (!outText && Array.isArray(data.steps)) {
      for (let i = data.steps.length - 1; i >= 0; i--) {
        const step = data.steps[i];
        if (step.type === "model_output" && Array.isArray(step.content)) {
          const texts = step.content.filter((c) => c.type === "text" && c.text).map((c) => c.text);
          if (texts.length) {
            outText = texts.join("");
            break;
          }
        }
      }
    }
    if (!outText && Array.isArray(data.outputs)) {
      outText = data.outputs[data.outputs.length - 1]?.text || "";
    }
    return JSON.parse(outText || "{}");
  }
  throw lastErr || new Error("AI 暫時無法回應");
}

async function runExtraction() {
  if (!state.selectedDataUrl) return;
  const btn = $("extractBtn");
  btn.disabled = true;
  btn.textContent = "正在辨識筆記與大考分級...";

  try {
    const sourceTag = $("sourceTagInput").value.trim() || "未分類";
    const customHint = $("customHintInput").value.trim();
    const apiKey = (localStorage.getItem(LS_API_KEY) || "").trim();

    const noteId = await dbPut("notes", {
      image_url: state.selectedDataUrl,
      source_tag: sourceTag,
      created_at: new Date().toISOString(),
    });
    state.currentNoteId = noteId;
    state.currentSourceTag = sourceTag;

    let result;
    if (!apiKey) {
      result = {
        summary: "Demo 模擬辨識（未填入 Gemini API Key，可至「原圖與設定」填入以啟用真實拍照辨識）",
        items: DEMO_ITEMS.map((x) => ({ ...x })),
      };
    } else {
      result = await callGeminiFromBrowser(state.selectedDataUrl, sourceTag, customHint, apiKey);
    }

    state.extractedItems = (result.items || []).map((item) => {
      const [lvl, strat] = normalizeCeecStrategy(item.ceec_level, item.study_strategy);
      return {
        error_reason: "單字完全不認識",
        ...item,
        ceec_level: lvl,
        study_strategy: strat,
        _selected: true,
      };
    });

    $("extractSummary").textContent = result.summary || "已完成辨識，請確認大考分級與錯因後存入單字庫：";
    renderExtractedItems();
    showToast(`抓出 ${state.extractedItems.length} 個筆記單字`);
  } catch (err) {
    showToast("辨識失敗：" + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "開始辨識單字與考點";
  }
}

function renderExtractedItems() {
  const list = $("extractedList");
  if (!state.extractedItems.length) {
    list.innerHTML = `<div class="empty-state"><p>沒有項目</p><span>你可以點右上角「+ 手動新增」建立單字卡</span></div>`;
    $("saveBar").classList.add("hidden");
    return;
  }

  list.innerHTML = state.extractedItems
    .map(
      (item, idx) => `
      <div class="extract-item">
        <div class="extract-item-head">
          <label class="check-wrap">
            <input type="checkbox" ${item._selected !== false ? "checked" : ""} onchange="toggleExtractItem(${idx}, this.checked)" />
            <span>#${idx + 1} ${escapeHtml(item.term || "新單字")}</span>
            ${strategyStampHtml(item.ceec_level, item.study_strategy)}
            ${item.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          </label>
          <button type="button" class="btn btn-sm btn-danger" onclick="removeExtractItem(${idx})">移除</button>
        </div>

        <div class="extract-fields">
          <div>
            <span class="field-label">英文單字 / 片語 *</span>
            <input type="text" value="${escapeHtml(item.term || "")}" oninput="updateExtractField(${idx}, 'term', this.value)" />
          </div>
          <div>
            <span class="field-label">詞性 & 音標</span>
            <input type="text" value="${escapeHtml([item.pos, item.phonetic].filter(Boolean).join(" "))}" oninput="updatePosPhonetic(${idx}, this.value)" />
          </div>
          <div class="full">
            <span class="field-label">中文釋義 *</span>
            <input type="text" value="${escapeHtml(item.meaning_zh || "")}" oninput="updateExtractField(${idx}, 'meaning_zh', this.value)" />
          </div>
          <div>
            <span class="field-label">大考分級（Level 1–6）</span>
            <select onchange="onExtractLevelChange(${idx}, this.value)">
              <option value="" ${!item.ceec_level ? "selected" : ""}>未指定</option>
              <option value="Level 1" ${item.ceec_level === "Level 1" ? "selected" : ""}>Level 1（基礎）</option>
              <option value="Level 2" ${item.ceec_level === "Level 2" ? "selected" : ""}>Level 2（基礎）</option>
              <option value="Level 3" ${item.ceec_level === "Level 3" ? "selected" : ""}>Level 3（核心）</option>
              <option value="Level 4" ${item.ceec_level === "Level 4" ? "selected" : ""}>Level 4（核心）</option>
              <option value="Level 5" ${item.ceec_level === "Level 5" ? "selected" : ""}>Level 5（進階）</option>
              <option value="Level 6" ${item.ceec_level === "Level 6" ? "selected" : ""}>Level 6（進階）</option>
              <option value="常用片語" ${item.ceec_level === "常用片語" ? "selected" : ""}>常用片語</option>
            </select>
          </div>
          <div>
            <span class="field-label">背誦策略</span>
            <input type="text" value="${escapeHtml(item.study_strategy || "")}" oninput="updateExtractField(${idx}, 'study_strategy', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">標記錯因</span>
            <div class="reason-row">
              ${ERROR_REASONS.map(
                (r) => `<button type="button" class="reason-chip ${item.error_reason === r ? "active" : ""}" onclick="setExtractErrorReason(${idx}, '${r}')">${r}</button>`
              ).join("")}
            </div>
          </div>
          <div class="full">
            <span class="field-label">熟詞僻義</span>
            <input type="text" value="${escapeHtml(item.secondary_meaning || "")}" oninput="updateExtractField(${idx}, 'secondary_meaning', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">詞性家族</span>
            <input type="text" value="${escapeHtml(item.word_family || "")}" oninput="updateExtractField(${idx}, 'word_family', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">易混淆字對比</span>
            <input type="text" value="${escapeHtml(item.confusable_words || "")}" oninput="updateExtractField(${idx}, 'confusable_words', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">手寫筆記 / 補充</span>
            <input type="text" value="${escapeHtml(item.handwritten_note || "")}" oninput="updateExtractField(${idx}, 'handwritten_note', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">原題例句</span>
            <input type="text" value="${escapeHtml(item.context_sentence || "")}" oninput="updateExtractField(${idx}, 'context_sentence', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">同義字</span>
            <input type="text" value="${escapeHtml(item.synonyms || "")}" oninput="updateExtractField(${idx}, 'synonyms', this.value)" />
          </div>
          <div class="full">
            <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;margin-bottom:4px;cursor:pointer;">
              <input type="checkbox" ${item.is_essay_vocab ? "checked" : ""} onchange="updateExtractField(${idx}, 'is_essay_vocab', this.checked)" />
              標記為作文可用高級替換字，萬用句型：
            </label>
            <input type="text" value="${escapeHtml(item.essay_template || "")}" oninput="updateExtractField(${idx}, 'essay_template', this.value)" />
          </div>
        </div>
      </div>`
    )
    .join("");

  const selectedCount = state.extractedItems.filter((x) => x._selected !== false).length;
  $("selectedCountText").textContent = `已勾選 ${selectedCount} 個單字／片語`;
  $("saveBar").classList.toggle("hidden", selectedCount === 0);
}

window.onExtractLevelChange = (idx, level) => {
  const [lvl, strat] = normalizeCeecStrategy(level, "");
  state.extractedItems[idx].ceec_level = lvl;
  state.extractedItems[idx].study_strategy = strat;
  renderExtractedItems();
};

window.toggleExtractItem = (idx, checked) => {
  state.extractedItems[idx]._selected = checked;
  const selectedCount = state.extractedItems.filter((x) => x._selected !== false).length;
  $("selectedCountText").textContent = `已勾選 ${selectedCount} 個單字／片語`;
  $("saveBar").classList.toggle("hidden", selectedCount === 0);
};

window.removeExtractItem = (idx) => {
  state.extractedItems.splice(idx, 1);
  renderExtractedItems();
};

window.updateExtractField = (idx, key, val) => {
  state.extractedItems[idx][key] = val;
};

window.setExtractErrorReason = (idx, reason) => {
  state.extractedItems[idx].error_reason = reason;
  renderExtractedItems();
};

window.updatePosPhonetic = (idx, val) => {
  const parts = val.trim().split(/\s+/);
  state.extractedItems[idx].pos = parts[0] || "";
  state.extractedItems[idx].phonetic = parts.slice(1).join(" ");
};

async function saveBatchCards() {
  const selected = state.extractedItems.filter(
    (x) => x._selected !== false && (x.term || "").trim() && (x.meaning_zh || "").trim()
  );
  if (!selected.length) {
    showToast("請至少勾選一個含中英文的單字");
    return;
  }

  const allCards = await dbGetAll("cards");
  const byNorm = new Map(allCards.map((c) => [c.normalized_term, c]));
  const tag = $("sourceTagInput").value.trim() || state.currentSourceTag || "未分類";
  const nowIso = new Date().toISOString();
  let created = 0;
  let merged = 0;

  for (const item of selected) {
    const norm = normalizeTerm(item.term);
    const [lvl, strat] = normalizeCeecStrategy(item.ceec_level, item.study_strategy);
    const existing = byNorm.get(norm);

    if (existing) {
      const tags = (existing.source_tags || "").split(",").map((t) => t.trim()).filter(Boolean);
      if (!tags.includes(tag)) tags.push(tag);
      const noteIds = new Set(existing.note_ids || []);
      if (state.currentNoteId) noteIds.add(state.currentNoteId);

      existing.encounter_count = (existing.encounter_count || 1) + 1;
      existing.source_tags = tags.join(", ");
      existing.note_ids = Array.from(noteIds);
      existing.ceec_level = existing.ceec_level || lvl;
      existing.study_strategy = existing.study_strategy || strat;
      existing.secondary_meaning = existing.secondary_meaning || (item.secondary_meaning || "").trim();
      existing.word_family = existing.word_family || (item.word_family || "").trim();
      existing.confusable_words = existing.confusable_words || (item.confusable_words || "").trim();
      existing.is_essay_vocab = Boolean(existing.is_essay_vocab || item.is_essay_vocab);
      existing.essay_template = existing.essay_template || (item.essay_template || "").trim();
      existing.error_reason = item.error_reason || existing.error_reason;
      existing.due_at = existing.due_at > nowIso ? nowIso : existing.due_at;
      existing.updated_at = nowIso;
      await dbPut("cards", existing);
      merged += 1;
    } else {
      await dbPut("cards", {
        term: item.term.trim(),
        normalized_term: norm,
        pos: (item.pos || "").trim(),
        phonetic: (item.phonetic || "").trim(),
        meaning_zh: item.meaning_zh.trim(),
        handwritten_note: (item.handwritten_note || "").trim(),
        context_sentence: (item.context_sentence || "").trim(),
        synonyms: (item.synonyms || "").trim(),
        ceec_level: lvl,
        study_strategy: strat,
        secondary_meaning: (item.secondary_meaning || "").trim(),
        word_family: (item.word_family || "").trim(),
        confusable_words: (item.confusable_words || "").trim(),
        is_essay_vocab: Boolean(item.is_essay_vocab),
        essay_template: (item.essay_template || "").trim(),
        error_reason: item.error_reason || "單字完全不認識",
        source_tags: tag,
        note_ids: state.currentNoteId ? [state.currentNoteId] : [],
        encounter_count: 1,
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: nowIso,
        last_reviewed_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
      created += 1;
    }
  }

  await refreshStats();
  showToast(`已新增 ${created} 筆、合併重複 ${merged} 筆`);
  state.extractedItems = [];
  renderExtractedItems();
  $("extractSummary").textContent = "已存入單字庫。可切換到「複習字卡」開始練習。";
}

/* ---------- Review Tab ---------- */
async function loadDueCards() {
  const tag = $("reviewTagFilter").value;
  const nowIso = new Date().toISOString();
  const cards = (await dbGetAll("cards"))
    .filter((c) => (c.due_at || "") <= nowIso && (!tag || (c.source_tags || "").includes(tag)))
    .sort((a, b) => (b.encounter_count || 1) - (a.encounter_count || 1) || (a.due_at || "").localeCompare(b.due_at || ""));

  state.dueCards = cards;
  state.currentDueIndex = 0;
  state.isRevealed = false;
  await refreshStats();
  renderReviewStage();
}

function renderReviewStage() {
  const stage = $("reviewStage");
  if (!state.dueCards.length || state.currentDueIndex >= state.dueCards.length) {
    stage.innerHTML = `<div class="card review-card empty-state"><p>今日待複習已全部完成</p><span>可回「拍照訂正」新增筆記，或到「弱點與急救單」檢視重點。</span></div>`;
    return;
  }

  const card = state.dueCards[state.currentDueIndex];
  const previews = previewIntervals(card);
  const hasNotes = card.note_ids && card.note_ids.length > 0;

  stage.innerHTML = `
    <div class="card review-card">
      <div class="review-meta-row">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="stamp stamp-basic">${state.currentDueIndex + 1} / ${state.dueCards.length}</span>
          ${strategyStampHtml(card.ceec_level, card.study_strategy)}
          ${card.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          ${card.error_reason ? `<span class="stamp stamp-neutral">${escapeHtml(card.error_reason)}</span>` : ""}
          ${card.encounter_count >= 2 ? `<span class="stamp stamp-spell">錯 ${card.encounter_count} 次</span>` : ""}
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-sm btn-outline" type="button" onclick="speakCardTerm()">發音</button>
          ${hasNotes ? `<button class="btn btn-sm btn-outline" type="button" onclick="openCurrentNoteModal()">看訂正原圖</button>` : ""}
        </div>
      </div>

      <div class="flashcard-front">
        <h2 class="term-title">${escapeHtml(card.term)}</h2>
        <div class="term-sub">${escapeHtml([card.pos, card.phonetic].filter(Boolean).join(" "))}</div>
      </div>

      ${
        !state.isRevealed
          ? `<button id="revealAnswerBtn" class="btn btn-primary btn-block btn-lg" type="button" onclick="revealAnswer()">顯示解答與筆記（空白鍵）</button>`
          : `
        <div class="answer-box">
          <p class="meaning-zh">${escapeHtml(card.term)} — ${escapeHtml(card.meaning_zh)}</p>
          ${card.secondary_meaning ? `<div class="detail-block mark-yellow"><strong>熟詞僻義：</strong>${escapeHtml(card.secondary_meaning)}</div>` : ""}
          ${card.word_family ? `<div class="detail-block"><strong>詞性家族：</strong>${escapeHtml(card.word_family)}</div>` : ""}
          ${card.confusable_words ? `<div class="detail-block mark-red"><strong>易混淆字對比：</strong>${escapeHtml(card.confusable_words)}</div>` : ""}
          ${card.handwritten_note ? `<div class="detail-block"><strong>筆記補充：</strong>${escapeHtml(card.handwritten_note)}</div>` : ""}
          ${card.context_sentence ? `<div class="detail-block"><strong>原題例句：</strong>${escapeHtml(card.context_sentence)} <button class="btn btn-sm btn-outline" type="button" onclick="speakCardSentence()">朗讀</button></div>` : ""}
          ${card.essay_template ? `<div class="detail-block mark-green"><strong>作文萬用句型：</strong>${escapeHtml(card.essay_template)}</div>` : ""}
          ${card.synonyms ? `<div class="detail-block"><strong>同義字：</strong>${escapeHtml(card.synonyms)}</div>` : ""}

          <div class="rating-grid">
            <button class="rate-btn rate-1" type="button" onclick="submitCardRating(1)">1. 忘記<small>${escapeHtml(previews[1])}</small></button>
            <button class="rate-btn rate-2" type="button" onclick="submitCardRating(2)">2. 模糊<small>${escapeHtml(previews[2])}</small></button>
            <button class="rate-btn rate-3" type="button" onclick="submitCardRating(3)">3. 記得<small>${escapeHtml(previews[3])}</small></button>
            <button class="rate-btn rate-4" type="button" onclick="submitCardRating(4)">4. 超熟<small>${escapeHtml(previews[4])}</small></button>
          </div>
        </div>`
      }
    </div>
  `;
}

window.speakCardTerm = () => {
  const c = state.dueCards[state.currentDueIndex];
  if (c) speakEnglish(c.term);
};
window.speakCardSentence = () => {
  const c = state.dueCards[state.currentDueIndex];
  if (c && c.context_sentence) speakEnglish(c.context_sentence);
};
window.revealAnswer = () => {
  state.isRevealed = true;
  renderReviewStage();
};

window.submitCardRating = async (rating) => {
  const card = state.dueCards[state.currentDueIndex];
  if (!card) return;
  const updated = { ...card, ...computeSm2Update(card, rating), updated_at: new Date().toISOString() };
  await dbPut("cards", updated);
  await refreshStats();

  if (rating === 1) state.dueCards.push(updated);
  state.currentDueIndex += 1;
  state.isRevealed = false;
  renderReviewStage();
};

window.openCurrentNoteModal = async () => {
  const card = state.dueCards[state.currentDueIndex];
  if (!card || !card.note_ids?.length) return;
  const allNotes = await dbGetAll("notes");
  const matched = allNotes.filter((n) => card.note_ids.includes(n.id));
  showNotesModal(card.term, matched);
};

/* ---------- Library Tab ---------- */
async function loadLibrary() {
  const q = $("searchInput").value.trim().toLowerCase();
  const tag = $("libraryTagFilter").value;
  const errReason = $("libraryErrorFilter").value;
  const nowIso = new Date().toISOString();

  const cards = (await dbGetAll("cards"))
    .filter((c) => {
      if (q && ![c.term, c.meaning_zh, c.handwritten_note, c.context_sentence, c.secondary_meaning, c.confusable_words].some((f) => (f || "").toLowerCase().includes(q))) return false;
      if (tag && !(c.source_tags || "").includes(tag)) return false;
      if (errReason && c.error_reason !== errReason) return false;
      if (state.libraryFilter === "due" && (c.due_at || "") > nowIso) return false;
      if (state.libraryFilter === "hard" && (c.encounter_count || 1) < 2 && (c.lapses || 0) < 2) return false;
      if (state.libraryFilter === "essay" && !c.is_essay_vocab) return false;
      return true;
    })
    .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));

  await refreshStats();
  state.libraryCardsMap.clear();
  cards.forEach((c) => state.libraryCardsMap.set(c.id, c));

  const list = $("libraryList");
  if (!cards.length) {
    list.innerHTML = `<div class="card empty-state" style="grid-column:1/-1;"><p>找不到符合的單字</p><span>請切換篩選條件，或先拍照上傳筆記</span></div>`;
    return;
  }

  list.innerHTML = cards
    .map(
      (c) => `
      <article class="card vocab-card">
        <div class="vocab-card-head">
          <div>
            <h3 class="vocab-card-term">${escapeHtml(c.term)}</h3>
            <small style="color:var(--ink-muted);">${escapeHtml([c.pos, c.phonetic].filter(Boolean).join(" "))}</small>
          </div>
          ${c.encounter_count >= 2 ? `<span class="stamp stamp-spell">錯 ${c.encounter_count} 次</span>` : `<span class="stamp stamp-neutral">${escapeHtml(c.source_tags || "未分類")}</span>`}
        </div>
        <div class="vocab-card-badges">
          ${strategyStampHtml(c.ceec_level, c.study_strategy)}
          ${c.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          ${c.error_reason ? `<span class="stamp stamp-neutral">${escapeHtml(c.error_reason)}</span>` : ""}
        </div>
        <div style="font-weight:700;color:var(--navy);">${escapeHtml(c.meaning_zh)}</div>
        ${c.secondary_meaning ? `<div style="font-size:0.84rem;color:var(--amber);">熟詞僻義：${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.word_family ? `<div style="font-size:0.84rem;">詞性家族：${escapeHtml(c.word_family)}</div>` : ""}
        ${c.confusable_words ? `<div style="font-size:0.84rem;color:var(--red);">易混淆：${escapeHtml(c.confusable_words)}</div>` : ""}
        ${c.handwritten_note ? `<div style="font-size:0.84rem;color:var(--ink-muted);">筆記：${escapeHtml(c.handwritten_note)}</div>` : ""}
        <div class="vocab-card-actions">
          <button class="btn btn-sm btn-outline" type="button" onclick="speakCardFromLibrary(${c.id})">發音</button>
          <button class="btn btn-sm btn-danger" type="button" onclick="deleteLibraryCard(${c.id})">刪除</button>
        </div>
      </article>`
    )
    .join("");
}

window.speakCardFromLibrary = (id) => {
  const c = state.libraryCardsMap.get(id);
  if (c) speakEnglish(c.term);
};
window.deleteLibraryCard = async (id) => {
  if (!confirm("確定要刪除這張單字卡嗎？")) return;
  await dbDelete("cards", id);
  showToast("已刪除單字卡");
  loadLibrary();
};

/* ---------- Analytics & Cheat Sheet ---------- */
async function loadWeaknessAnalytics() {
  const cards = await dbGetAll("cards");
  const total = cards.length;
  const counts = {};
  ERROR_REASONS.forEach((r) => (counts[r] = 0));
  const levelCounts = {};

  cards.forEach((c) => {
    const r = c.error_reason || "單字完全不認識";
    counts[r] = (counts[r] || 0) + 1;
    const lvl = c.ceec_level || "未分級";
    levelCounts[lvl] = (levelCounts[lvl] || 0) + 1;
  });

  const breakdown = ERROR_REASONS.map((r) => ({
    reason: r,
    count: counts[r] || 0,
    pct: total ? Math.round(((counts[r] || 0) / total) * 100) : 0,
  }));

  const stubborn = cards
    .filter((c) => (c.lapses || 0) >= 1 || (c.encounter_count || 1) >= 2)
    .sort((a, b) => (b.lapses * 3 + b.encounter_count * 2) - (a.lapses * 3 + a.encounter_count * 2))
    .slice(0, 10);

  let insight = "上傳並標記錯因後，系統會自動診斷你最常卡關的學測題型與盲點。";
  if (total > 0) {
    const top = [...breakdown].sort((a, b) => b.count - a.count)[0];
    insight = `你的單字庫中，有 ${top.pct}%（${top.count} 筆）屬於「${top.reason}」。`;
    if (stubborn.length) insight += ` 最頑固錯題是「${stubborn[0].term}」。`;
  }
  $("weaknessInsight").textContent = insight;

  $("errorBreakdownBars").innerHTML = breakdown
    .map(
      (b) => `
      <div class="breakdown-row" onclick="jumpToLibraryError('${escapeHtml(b.reason)}')">
        <div class="breakdown-label-row"><span>${escapeHtml(b.reason)}</span><span>${b.count} 筆 (${b.pct}%)</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${b.pct}%"></div></div>
      </div>`
    )
    .join("");

  $("levelPills").innerHTML = Object.entries(levelCounts)
    .map(([lvl, cnt]) => `<span class="stamp stamp-basic">${escapeHtml(lvl)}：${cnt} 個</span>`)
    .join("") || `<span class="hint">尚無分級統計</span>`;

  $("stubbornList").innerHTML = stubborn.length
    ? stubborn.map((c) => `
        <div class="stubborn-item">
          <div><strong>${escapeHtml(c.term)}</strong><div style="font-size:0.82rem;color:var(--ink-muted);">${escapeHtml(c.meaning_zh)}</div></div>
          <div style="display:flex;gap:5px;"><span class="stamp stamp-spell">標記 ${c.encounter_count} 次</span><span class="stamp stamp-essay">忘記 ${c.lapses} 次</span></div>
        </div>`).join("")
    : `<div class="empty-state" style="padding:20px;"><p>目前沒有高頻錯題</p></div>`;
}

window.jumpToLibraryError = (reason) => {
  $("libraryErrorFilter").value = reason;
  switchTab("library");
};

async function loadCheatSheet() {
  const cards = (await dbGetAll("cards"))
    .sort((a, b) => ((b.lapses || 0) * 3 + (b.encounter_count || 1) * 2) - ((a.lapses || 0) * 3 + (a.encounter_count || 1) * 2))
    .slice(0, 30);

  $("cheatSheetMeta").textContent = `收錄 ${cards.length} 個優先考點｜產出時間：${new Date().toLocaleString("zh-TW")}`;
  const grid = $("cheatSheetGrid");
  if (!cards.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>單字庫目前是空的</p></div>`;
    return;
  }

  grid.innerHTML = cards
    .map(
      (c, i) => `
      <div class="cheat-item">
        <div class="cheat-item-head">
          <span class="cheat-term">${i + 1}. ${escapeHtml(c.term)} <small style="font-weight:500;color:var(--ink-muted);">${escapeHtml(c.pos)}</small></span>
          <span style="font-size:0.75rem;color:var(--red);font-weight:700;">${escapeHtml(c.ceec_level || "")} 錯${c.encounter_count}/忘${c.lapses}</span>
        </div>
        <div style="color:var(--navy);font-weight:700;">${escapeHtml(c.meaning_zh)}</div>
        ${c.study_strategy ? `<div style="font-size:0.78rem;color:var(--ink-muted);">策略：${escapeHtml(c.study_strategy)}</div>` : ""}
        ${c.secondary_meaning ? `<div><strong>僻義：</strong>${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.confusable_words ? `<div><strong>對比：</strong>${escapeHtml(c.confusable_words)}</div>` : ""}
      </div>`
    )
    .join("");
}

/* ---------- Notes & Settings ---------- */
async function loadNotes() {
  const key = localStorage.getItem(LS_API_KEY) || "";
  $("apiKeyStatusText").textContent = key ? `已設定金鑰（${key.slice(0, 4)}...${key.slice(-4)}），目前啟用真實 AI 拍照辨識。` : "目前未設定金鑰，將使用 Demo 模擬辨識。";

  const notes = (await dbGetAll("notes")).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  state.notesMap.clear();
  notes.forEach((n) => state.notesMap.set(n.id, n));

  const grid = $("notesGrid");
  if (!notes.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>尚未上傳任何訂正照片</p></div>`;
    return;
  }
  grid.innerHTML = notes
    .map(
      (n) => `
      <div class="note-tile">
        <img src="${n.image_url}" alt="訂正原圖" onclick="openSingleNoteModal(${n.id})" />
        <div class="note-tile-info"><strong>${escapeHtml(n.source_tag)}</strong></div>
      </div>`
    )
    .join("");
}

window.openSingleNoteModal = (id) => {
  const n = state.notesMap.get(id);
  if (n) showNotesModal(n.source_tag, [n]);
};

window.showNotesModal = (title, notes) => {
  $("modalTitle").textContent = `訂正原圖：${title}`;
  $("modalBody").innerHTML = (notes || [])
    .map((n) => `<div><div style="margin-bottom:6px;font-size:0.86rem;color:var(--ink-muted);">來源：${escapeHtml(n.source_tag)}</div><img src="${n.image_url}" alt="訂正原圖" /></div>`)
    .join("");
  $("imageModal").classList.remove("hidden");
};

function bindEvents() {
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  $("openSettingsBtn").addEventListener("click", () => switchTab("notes"));
  $("cameraInput").addEventListener("change", (e) => handleImageSelected(e.target.files[0]));
  $("fileInput").addEventListener("change", (e) => handleImageSelected(e.target.files[0]));

  document.querySelectorAll(".tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".tag-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      $("sourceTagInput").value = chip.dataset.tag;
    });
  });

  $("extractBtn").addEventListener("click", runExtraction);
  $("saveBatchBtn").addEventListener("click", saveBatchCards);
  $("addManualItemBtn").addEventListener("click", () => {
    state.extractedItems.push({
      term: "", pos: "", phonetic: "", meaning_zh: "", handwritten_note: "", context_sentence: "", synonyms: "",
      ceec_level: "Level 3", study_strategy: "必須會拼寫（應付中譯英與作文）",
      secondary_meaning: "", word_family: "", confusable_words: "", is_essay_vocab: false, essay_template: "",
      error_reason: "單字完全不認識", _selected: true,
    });
    renderExtractedItems();
  });

  $("reviewTagFilter").addEventListener("change", loadDueCards);
  $("reloadDueBtn").addEventListener("click", loadDueCards);
  $("searchInput").addEventListener("input", loadLibrary);
  $("libraryTagFilter").addEventListener("change", loadLibrary);
  $("libraryErrorFilter").addEventListener("change", loadLibrary);
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.libraryFilter = chip.dataset.filter;
      loadLibrary();
    });
  });

  $("refreshAnalyticsBtn").addEventListener("click", loadWeaknessAnalytics);
  $("generateCheatSheetBtn").addEventListener("click", loadCheatSheet);
  $("printCheatSheetBtn").addEventListener("click", () => window.print());

  $("saveApiKeyBtn").addEventListener("click", () => {
    const val = $("staticApiKeyInput").value.trim();
    if (!val) return showToast("請先輸入 Gemini API Key");
    localStorage.setItem(LS_API_KEY, val);
    $("staticApiKeyInput").value = "";
    loadNotes();
    showToast("已儲存 Gemini API Key");
  });
  $("clearApiKeyBtn").addEventListener("click", () => {
    localStorage.removeItem(LS_API_KEY);
    loadNotes();
    showToast("已切回 Demo 模擬模式");
  });

  $("exportJsonBtn").addEventListener("click", async () => {
    const data = { cards: await dbGetAll("cards"), notes: await dbGetAll("notes"), exported_at: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gsat_vocab_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  });

  $("importJsonInput").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const data = JSON.parse(text);
    for (const n of data.notes || []) await dbPut("notes", n);
    for (const c of data.cards || []) await dbPut("cards", c);
    await refreshStats();
    loadNotes();
    showToast(`已匯入 ${(data.cards || []).length} 筆單字`);
  });

  $("closeModalBtn").addEventListener("click", () => $("imageModal").classList.add("hidden"));
  $("modalBackdrop").addEventListener("click", () => $("imageModal").classList.add("hidden"));
}

(async function init() {
  state.db = await openDatabase();
  bindEvents();
  await refreshStats();
})();
