const ERROR_REASONS = [
  "單字完全不認識",
  "背過但忘記意思",
  "介系詞片語背錯",
  "看錯詞性",
  "長難句結構看不懂",
];

const state = {
  selectedBlob: null,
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
  status: null,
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

function strategyStampHtml(level, strategy) {
  if (!level && !strategy) return "";
  const label = [level, strategy].filter(Boolean).join(" · ");
  const upper = (level || "").toUpperCase();
  let cls = "stamp-basic";
  if (upper.includes("5") || upper.includes("6")) {
    cls = "stamp-read";
  } else if (upper.includes("3") || upper.includes("4") || (strategy || "").includes("拼寫")) {
    cls = "stamp-spell";
  }
  return `<span class="stamp ${cls}">${escapeHtml(label)}</span>`;
}

function speakEnglish(text) {
  if (!("speechSynthesis" in window)) {
    showToast("此瀏覽器不支援語音朗讀");
    return;
  }
  const clean = text.replace(/\.\.\./g, " ").replace(/_____/g, "blank").trim();
  if (!clean) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = "en-US";
  utter.rate = 0.92;
  window.speechSynthesis.speak(utter);
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  if (tabName === "review") loadDueCards();
  if (tabName === "library") loadLibrary();
  if (tabName === "analytics") {
    loadWeaknessAnalytics();
    loadCheatSheet();
  }
  if (tabName === "notes") loadNotes();
}

function updateStatsUI(stats) {
  if (!stats) return;
  $("statDue").textContent = stats.due_count ?? 0;
  $("statTotal").textContent = stats.total_cards ?? 0;
  $("statHard").textContent = stats.hard_cards_count ?? 0;
  $("statToday").textContent = stats.reviewed_today ?? 0;
  $("reviewBadgeCount").textContent = stats.due_count ?? 0;

  const presetTags = ["歷屆學測", "北模/全模", "單字/雜誌", "段考錯題", "參考書"];
  const mergedTags = Array.from(new Set([...presetTags, ...(stats.source_tags || [])]));
  const tagOptions = ['<option value="">全部來源</option>'].concat(
    mergedTags.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
  );
  if ($("reviewTagFilter")) {
    const prevReviewTag = $("reviewTagFilter").value;
    $("reviewTagFilter").innerHTML = tagOptions.join("");
    $("reviewTagFilter").value = prevReviewTag;
  }
  if ($("libraryTagFilter")) {
    const prevLibTag = $("libraryTagFilter").value;
    $("libraryTagFilter").innerHTML = tagOptions.join("");
    $("libraryTagFilter").value = prevLibTag;
  }
}

async function fetchStatus() {
  const res = await fetch("/api/status");
  const data = await res.json();
  state.status = data;
  updateStatsUI(data.stats);
  renderSyncInfo(data);
}

function renderSyncInfo(data) {
  const lanBox = $("lanUrlsBox");
  const urls = data.lan_urls && data.lan_urls.length
    ? data.lan_urls
    : [window.location.origin];
  lanBox.innerHTML = urls
    .map(
      (u) => `
      <div class="lan-url-pill">
        <span>${escapeHtml(u)}</span>
        <button type="button" class="btn btn-sm btn-outline" onclick="copyText('${escapeHtml(u)}')">複製網址</button>
      </div>`
    )
    .join("");
}

window.copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    showToast("已複製網址");
  } catch {
    showToast("請手動選取網址複製");
  }
};

async function compressImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1600;
        let { width, height } = img;
        if (Math.max(width, height) > maxSide) {
          const ratio = maxSide / Math.max(width, height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (!blob) return reject(new Error("圖片壓縮失敗"));
            resolve({ blob, dataUrl: canvas.toDataURL("image/jpeg", 0.85), width, height });
          },
          "image/jpeg",
          0.85
        );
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
    state.selectedBlob = compressed.blob;
    state.selectedFileName = file.name || "note.jpg";
    $("previewImg").src = compressed.dataUrl;
    $("previewBox").classList.remove("hidden");
    $("imageMeta").textContent = `${state.selectedFileName}（${compressed.width}×${compressed.height}，${Math.round(compressed.blob.size / 1024)} KB）`;
    $("extractBtn").disabled = false;
  } catch (err) {
    showToast("讀取圖片失敗：" + err.message);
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
      <div class="extract-item" data-index="${idx}">
        <div class="extract-item-head">
          <label class="check-wrap">
            <input type="checkbox" class="item-check" ${item._selected !== false ? "checked" : ""} onchange="toggleExtractItem(${idx}, this.checked)" />
            <span>#${idx + 1} ${escapeHtml(item.term || "新單字")}</span>
            ${strategyStampHtml(item.ceec_level, item.study_strategy)}
            ${item.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          </label>
          <button type="button" class="btn btn-sm btn-danger" onclick="removeExtractItem(${idx})">移除</button>
        </div>

        <div class="extract-fields">
          <div>
            <span class="field-label">英文單字 / 片語 *</span>
            <input type="text" value="${escapeHtml(item.term)}" oninput="updateExtractField(${idx}, 'term', this.value)" />
          </div>
          <div>
            <span class="field-label">詞性 & 音標</span>
            <input type="text" value="${escapeHtml([item.pos, item.phonetic].filter(Boolean).join(' '))}" placeholder="adj. /..." oninput="updatePosPhonetic(${idx}, this.value)" />
          </div>
          <div class="full">
            <span class="field-label">中文釋義 *</span>
            <input type="text" value="${escapeHtml(item.meaning_zh)}" oninput="updateExtractField(${idx}, 'meaning_zh', this.value)" />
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
            <input type="text" value="${escapeHtml(item.study_strategy || '')}" oninput="updateExtractField(${idx}, 'study_strategy', this.value)" />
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
            <span class="field-label">熟詞僻義（學測常考冷門意思）</span>
            <input type="text" value="${escapeHtml(item.secondary_meaning || '')}" oninput="updateExtractField(${idx}, 'secondary_meaning', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">詞性家族（文意選填／混合題）</span>
            <input type="text" value="${escapeHtml(item.word_family || '')}" oninput="updateExtractField(${idx}, 'word_family', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">形近／易混淆字對比與口訣</span>
            <input type="text" value="${escapeHtml(item.confusable_words || '')}" oninput="updateExtractField(${idx}, 'confusable_words', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">常用搭配詞（英文搭配詞 中文）</span>
            <input type="text" value="${escapeHtml(item.collocations || '')}" oninput="updateExtractField(${idx}, 'collocations', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">手寫筆記 / 錯題補充</span>
            <input type="text" value="${escapeHtml(item.handwritten_note || '')}" oninput="updateExtractField(${idx}, 'handwritten_note', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">原題例句</span>
            <input type="text" value="${escapeHtml(item.context_sentence || '')}" oninput="updateExtractField(${idx}, 'context_sentence', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">同義字</span>
            <input type="text" value="${escapeHtml(item.synonyms || '')}" oninput="updateExtractField(${idx}, 'synonyms', this.value)" />
          </div>
          <div class="full">
            <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;margin-bottom:4px;cursor:pointer;">
              <input type="checkbox" ${item.is_essay_vocab ? "checked" : ""} onchange="updateExtractField(${idx}, 'is_essay_vocab', this.checked)" />
              標記為作文可用高級替換字，萬用句型：
            </label>
            <input type="text" value="${escapeHtml(item.essay_template || '')}" placeholder="中譯英／作文可直接背誦的高分句型" oninput="updateExtractField(${idx}, 'essay_template', this.value)" />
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
  state.extractedItems[idx].ceec_level = level;
  if (level === "Level 3" || level === "Level 4") {
    state.extractedItems[idx].study_strategy = "必須會拼寫（應付中譯英與作文）";
  } else if (level === "Level 5" || level === "Level 6") {
    state.extractedItems[idx].study_strategy = "閱讀看懂即可";
  } else if (level === "Level 1" || level === "Level 2") {
    state.extractedItems[idx].study_strategy = "基礎必熟";
  } else if (level === "常用片語") {
    state.extractedItems[idx].study_strategy = "必須會拼寫與介系詞搭配";
  }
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

async function compressImageForUpload(blob, maxSide = 960, quality = 0.75) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (Math.max(width, height) > maxSide) {
        const scale = maxSide / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (out) => resolve(out || blob),
        "image/jpeg",
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(blob);
    };
    img.src = url;
  });
}

async function runExtraction() {
  if (!state.selectedBlob) return;
  const btn = $("extractBtn");
  btn.disabled = true;
  btn.textContent = "壓縮並辨識筆記中...";

  try {
    const rawBlob = state.selectedBlob;
    state.currentImageDataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result || "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(rawBlob);
    });
    const base64Img = String(state.currentImageDataUrl || "").split(",")[1] || "";
    const imgMime = rawBlob.type || "image/jpeg";
    const customHint = ($("customHintInput")?.value || "").trim();
    const promptText = `你是一位專精台灣高中「學測英文」的筆記整理與考點分析助教。
請仔細觀察這張學測英文考卷、模考題本或筆記照片，並遵守以下規則：
1. **有紅筆標記的單字或片語一定要全部抓出來（最高優先級，絕對不可遺漏任何一個）**：不論該單字或片語出現在印刷文章中，還是手寫在空白處、邊欄、題號旁、選項旁的補充單字，只要有任何紅筆痕跡（紅筆畫底線、紅筆圈起來、紅筆打勾／打星號、紅筆箭頭、紅筆重點符號、或紅筆手寫的英文／中文翻譯筆記），**務必逐一完整擷取，一個都不能漏**。其他螢光筆或藍筆明顯標記的單字也一併擷取；沒有任何標記的普通印刷單字則不要抓。
2. 若使用者在某字旁邊寫了紅字或手寫中文意思，請將該中文意思經過判斷與整理後，直接作為核心中文解釋放入 \`meaning_zh\`（例如 \`因…筋疲力盡\`）；\`handwritten_note\` 則專門用來補充「這個單字該注意的地方」（例如介系詞搭配、主動/被動用法、文法陷阱或大考常考提醒），不要只重複抄寫紅字中文。
3. 盡量把變形動詞/複數名詞還原為原型（片語保留完整搭配結構，如 \`take ... into account\`、\`attribute A to B\`）。
4. **例句與原文擷取（不管什麼例句全部都要附上中文翻譯）**：
   - \`context_sentence\`：**必須同時包含兩部分**（中間用 \` / \` 分隔，且每句都必須附上中文翻譯）：
     1. **圖片原文例句**：從圖片該題目或文章中擷取包含該字的原句（若圖片中該字為手寫補充、無印刷原文，則省略此項）。
     2. **額外造句例句**：再額外補充一句該單字在學測程度最常考的道地英文例句。
     - 格式範例：\`原文：The policy will take effect next month.（這項政策將於下個月生效。） / 補充例句：Regular exercise takes effect gradually.（規律運動會逐漸產生效果。）\`
   - \`cloze_sentence\`：將上述其中一句例句中對應的目標單字/片語替換成 \`_____\`，**同樣必須附上完整中文翻譯**（格式：\`英文挖空句（中文翻譯）\`）。
5. **自動補完學測考點網（極重要）**：
   - \`ceec_level\`：標出大考中心詞彙參考分級（請統一輸出 \`Level 1\`、\`Level 2\`、\`Level 3\`、\`Level 4\`、\`Level 5\`、\`Level 6\` 或 \`常用片語\`）。
   - \`study_strategy\`：
     - 若為 \`Level 3\` 或 \`Level 4\` 核心字，必須標記為「必須會拼寫（應付中譯英與作文）」。
     - 若為 \`Level 5\` 或 \`Level 6\` 進階字，必須標記為「閱讀看懂即可」。
     - 若為 \`Level 1\` 或 \`Level 2\`，標記為「基礎必熟」。
     - 若為 \`常用片語\`，標記為「必須會拼寫與介系詞搭配」。
   - \`secondary_meaning\`：若此字在學測常考「熟詞僻義」（如 address=處理/演講、harbor=心懷、coin=創造新詞），請務必寫出！
   - \`word_family\`：列出詞性家族，請務必依「英文 詞性 中文」順序（例如 \`vague (adj.) 模糊的 / vaguely (adv.) 模糊地\`）。
   - \`confusable_words\`：若有形近或易混淆字（如 adapt/adopt/adept），請務必依「英文 詞性 中文」順序列出對比與口訣（例如 \`adapt (v.) 適應 vs. adopt (v.) 領養、採用 vs. adept (adj.) 熟練的\`）。
   - \`collocations\`：列出該單字最常見的大考高頻搭配詞（1–3 組），依「英文搭配詞 中文」順序（例如 \`be exhausted by 因…筋疲力盡 / adapt to 適應\`）。
   - \`synonyms\`：列出同義字，請務必依「英文 詞性 中文」順序（例如 \`adjust (v.) 調整；accommodate (v.) 適應\`）。
   - \`is_essay_vocab\` 與 \`essay_template\`：若該字適合作文高級替換（如 deteriorate, substantially, attribute...to），設 \`is_essay_vocab=true\` 並提供一句可直接背誦的作文高分例句，**必須附上完整中文翻譯**（格式：\`英文作文例句（中文翻譯）\`）。
   - \`error_reason\`：推測或標註最可能的錯因（五選一：\`單字完全不認識\`、\`背過但忘記意思\`、\`介系詞片語背錯\`、\`看錯詞性\`、\`長難句結構看不懂\`）。
6. 若圖片中完全沒有手寫標記或無法辨識出英語單字，回傳空陣列 \`items: []\` 並在 \`summary\` 說明原因。
${customHint ? `\n使用者額外補充提示：${customHint}\n` : ""}
請只回傳純 JSON 物件：{"summary":"...","items":[{"term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","context_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"必須會拼寫（應付中譯英與作文）","secondary_meaning":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":"","error_reason":""}]}`;
    const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
    if (!apiKey) {
      throw new Error("請先設定並儲存 Gemini API Key");
    }
    const candidateModels = ["gemini-3.5-flash-lite"];
    let gData = null;
    let lastErr = "Gemini API 呼叫失敗";
    for (const modelName of candidateModels) {
      const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }, { inline_data: { mime_type: imgMime, data: base64Img } }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      });
      const body = await gRes.json();
      if (gRes.ok) {
        gData = body;
        break;
      }
      lastErr = body.error?.message || `HTTP ${gRes.status}`;
    }
    if (!gData) throw new Error(lastErr);
    const rawText = gData.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const data = JSON.parse(rawText);
    data.extractor_mode = "gemini";

    state.currentNoteId = data.note_id;
    state.currentSourceTag = data.source_tag;
    state.extractedItems = (data.items || []).map((item) => ({
      error_reason: "單字完全不認識",
      ...item,
      _selected: true,
    }));

    $("extractSummary").textContent = data.summary || "已完成辨識，請確認大考分級與錯因後存入單字庫：";
    renderExtractedItems();
    showToast(`抓出 ${state.extractedItems.length} 個筆記單字`);
  } catch (err) {
    showToast("辨識錯誤：" + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "開始辨識單字與考點";
  }
}

async function saveBatchCards() {
  const selected = state.extractedItems
    .filter((x) => x._selected !== false && x.term.trim() && x.meaning_zh.trim())
    .map(({ _selected, ...rest }) => rest);

  if (!selected.length) {
    showToast("請至少勾選一個含中英文的單字");
    return;
  }

  const btn = $("saveBatchBtn");
  btn.disabled = true;
  try {
    const tag = $("sourceTagInput").value.trim() || state.currentSourceTag;
    const savedNote = state.currentImageDataUrl
      ? await VocabStore.saveNote({
          image_url: state.currentImageDataUrl,
          source_tag: tag,
          card_count: selected.length,
        })
      : null;
    const itemsWithNotes = selected.map((it) => ({
      ...it,
      notes: savedNote ? [savedNote] : [],
    }));
    const data = VocabStore.saveBatch(itemsWithNotes, tag);
    state.currentImageDataUrl = "";
    updateStatsUI(data.stats);
    showToast(`已新增 ${data.created_count} 筆、合併重複 ${data.merged_count} 筆`);
    state.extractedItems = [];
    renderExtractedItems();
    $("extractSummary").textContent = "已存入單字庫。可切換到「複習字卡」開始練習，或繼續拍下一張。";
  } catch (err) {
    showToast("儲存失敗：" + err.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- REVIEW TAB ---------- */
async function loadDueCards() {
  const tag = $("reviewTagFilter") ? $("reviewTagFilter").value : "";
  const params = new URLSearchParams();
  if (tag) params.set("source_tag", tag);
  const res = await fetch(`/api/cards/due?${params.toString()}`);
  const data = await res.json();
  state.dueCards = data.cards || [];
  state.currentDueIndex = 0;
  state.isRevealed = false;
  updateStatsUI(data.stats);
  renderReviewStage();
}

function renderReviewStage() {
  const stage = $("reviewStage");
  if (!state.dueCards.length || state.currentDueIndex >= state.dueCards.length) {
    stage.innerHTML = `
      <div class="card review-card empty-state">
        <p>今日待複習已全部完成</p>
        <span>可回「拍照訂正」新增筆記，或到「弱點與急救單」檢視重點。</span>
      </div>`;
    return;
  }

  const card = state.dueCards[state.currentDueIndex];
  const previews = card.interval_previews || { 1: "10 分鐘", 2: "12 小時", 3: "1 天", 4: "3 天" };
  const hasNotes = card.notes && card.notes.length > 0;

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
          ${
            card.context_sentence
              ? `<div class="detail-block">
                   <strong>原題例句：</strong>${escapeHtml(card.context_sentence)}
                   <button class="btn btn-sm btn-outline" style="margin-left:6px;" type="button" onclick="speakCardSentence()">朗讀</button>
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
          ${card.synonyms ? `<div class="detail-block"><strong>同義字：</strong>${escapeHtml(card.synonyms)}</div>` : ""}

          <div class="rating-grid">
            <button class="rate-btn rate-1" type="button" onclick="submitCardRating(1)">1. 忘記<small>${escapeHtml(previews[1])}</small></button>
            <button class="rate-btn rate-2" type="button" onclick="submitCardRating(2)">2. 模糊<small>${escapeHtml(previews[2])}</small></button>
            <button class="rate-btn rate-3" type="button" onclick="submitCardRating(3)">3. 記得<small>${escapeHtml(previews[3])}</small></button>
            <button class="rate-btn rate-4" type="button" onclick="submitCardRating(4)">4. 超熟<small>${escapeHtml(previews[4])}</small></button>
          </div>
        </div>
      `
      }
    </div>
  `;
}

window.speakCardTerm = () => {
  const card = state.dueCards[state.currentDueIndex];
  if (card) speakEnglish(card.term);
};

window.speakCardSentence = () => {
  const card = state.dueCards[state.currentDueIndex];
  if (card && card.context_sentence) speakEnglish(card.context_sentence);
};

window.speakCardEssay = () => {
  const card = state.dueCards[state.currentDueIndex];
  if (card && card.essay_template) {
    const englishPart = card.essay_template.split("（")[0];
    speakEnglish(englishPart);
  }
};

window.revealAnswer = () => {
  state.isRevealed = true;
  renderReviewStage();
};

window.submitCardRating = async (rating) => {
  const card = state.dueCards[state.currentDueIndex];
  if (!card) return;
  const res = await fetch(`/api/cards/${card.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rating }),
  });
  const data = await res.json();
  updateStatsUI(data.stats);

  if (rating === 1) {
    state.dueCards.push(data.card);
  }
  state.currentDueIndex += 1;
  state.isRevealed = false;
  renderReviewStage();
};

window.openCurrentNoteModal = () => {
  const card = state.dueCards[state.currentDueIndex];
  if (card && card.notes) showNotesModal(card.term, card.notes);
};

/* ---------- LIBRARY TAB ---------- */
async function loadLibrary() {
  const q = $("searchInput").value.trim();
  const tag = $("libraryTagFilter").value;
  const errReason = $("libraryErrorFilter") ? $("libraryErrorFilter").value : "";
  const famFilter = $("libraryFamiliarityFilter") ? $("libraryFamiliarityFilter").value : "all";
  const data = VocabStore.queryCards({
    q,
    source_tag: tag,
    filter_mode: state.libraryFilter,
    familiarity: famFilter,
  });
  updateStatsUI(data.stats);
  const cards = data.cards || [];
  $("ungradedCount").textContent = 0;
  $("enrichBanner").classList.add("hidden");
  renderLibrary(cards);
}

function renderLibrary(cards) {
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
          <span class="stamp ${c.last_rating ? `rate-${c.last_rating}` : "stamp-neutral"}">${escapeHtml(
            { 1: "熟悉度：忘記", 2: "熟悉度：模糊", 3: "熟悉度：記得", 4: "熟悉度：超熟" }[c.last_rating] || "尚未標記"
          )}</span>
        </div>
        <div style="font-weight:700;color:var(--navy);">${escapeHtml(c.meaning_zh)}</div>
        ${c.secondary_meaning ? `<div style="font-size:0.84rem;color:var(--amber);">熟詞僻義：${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.word_family ? `<div style="font-size:0.84rem;">詞性家族：${escapeHtml(c.word_family)}</div>` : ""}
        ${c.confusable_words ? `<div style="font-size:0.84rem;color:var(--red);">易混淆：${escapeHtml(c.confusable_words)}</div>` : ""}
        ${c.collocations ? `<div style="font-size:0.84rem;">搭配詞：${escapeHtml(c.collocations)}</div>` : ""}
        ${c.handwritten_note ? `<div style="font-size:0.84rem;color:var(--ink-muted);">筆記：${escapeHtml(c.handwritten_note)}</div>` : ""}
        ${c.context_sentence ? `<div style="font-size:0.84rem;">例句：${escapeHtml(c.context_sentence)}</div>` : ""}
        <div class="vocab-card-actions">
          <button class="btn btn-sm btn-outline" type="button" onclick="speakCardFromLibrary(${c.id})">發音</button>
          ${c.notes && c.notes.length ? `<button class="btn btn-sm btn-outline" type="button" onclick="openLibraryNoteModal(${c.id})">原圖</button>` : ""}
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

window.openLibraryNoteModal = async (id) => {
  const c = state.libraryCardsMap.get(id);
  if (!c || !c.notes || !c.notes.length) return;
  const allNotes = await VocabStore.getNotes();
  const resolved = c.notes.map((n) => allNotes.find((x) => Number(x.id) === Number(n.id)) || n).filter((n) => n.image_url);
  if (resolved.length) showNotesModal(c.term, resolved);
  else showToast("找不到對應的訂正原圖");
};

window.deleteLibraryCard = async (id) => {
  if (!confirm("確定要刪除這張單字卡嗎？")) return;
  const data = VocabStore.deleteCard(id);
  updateStatsUI(data.stats);
  showToast("已刪除單字卡");
  loadLibrary();
};

/* ---------- ANALYTICS & CHEAT SHEET TAB ---------- */
async function loadWeaknessAnalytics() {
  const res = await fetch("/api/analytics/weakness");
  const data = await res.json();

  $("weaknessInsight").textContent = data.insight || "尚未累積錯題統計";

  $("errorBreakdownBars").innerHTML = (data.error_breakdown || [])
    .map(
      (b) => `
      <div class="breakdown-row" onclick="jumpToLibraryError('${escapeHtml(b.reason)}')">
        <div class="breakdown-label-row">
          <span>${escapeHtml(b.reason)}</span>
          <span>${b.count} 筆 (${b.percentage}%)</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill" style="width:${b.percentage}%"></div>
        </div>
      </div>`
    )
    .join("");

  $("levelPills").innerHTML = (data.level_breakdown || []).length
    ? data.level_breakdown
        .map((l) => `<span class="stamp stamp-basic">${escapeHtml(l.level)}：${l.count} 個</span>`)
        .join("")
    : `<span class="hint">尚無分級統計</span>`;

  const stubbornEl = $("stubbornList");
  if (!data.stubborn_cards || !data.stubborn_cards.length) {
    stubbornEl.innerHTML = `<div class="empty-state" style="padding:20px;"><p>目前沒有高頻錯題</p><span>複習按「忘記」或重複出現的單字會顯示在這裡</span></div>`;
  } else {
    stubbornEl.innerHTML = data.stubborn_cards
      .map(
        (c) => `
        <div class="stubborn-item">
          <div>
            <strong>${escapeHtml(c.term)}</strong>
            <div style="font-size:0.82rem;color:var(--ink-muted);">${escapeHtml(c.meaning_zh)}</div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">
            <span class="stamp stamp-spell">標記 ${c.encounter_count} 次</span>
            <span class="stamp stamp-essay">忘記 ${c.lapses} 次</span>
          </div>
        </div>`
      )
      .join("");
  }
}

window.jumpToLibraryError = (reason) => {
  $("libraryErrorFilter").value = reason;
  switchTab("library");
};

async function loadCheatSheet() {
  const res = await fetch("/api/cheat-sheet?limit=30");
  const data = await res.json();
  const grid = $("cheatSheetGrid");
  let cards = data.cards || [];
  const famFilter = $("libraryFamiliarityFilter") ? $("libraryFamiliarityFilter").value : "all";
  if (famFilter === "unmarked") {
    cards = cards.filter((c) => !c.last_rating);
  } else if (["1", "2", "3", "4"].includes(famFilter)) {
    const target = Number(famFilter);
    cards = cards.filter((c) => c.last_rating === target);
  }
  $("cheatSheetMeta").textContent = `收錄 ${cards.length} 個優先考點｜產出時間：${new Date().toLocaleString("zh-TW")}`;

  if (!cards.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>單字庫目前是空的</p><span>存入單字後就會自動生成考前 30 分鐘急救精華單</span></div>`;
    return;
  }

  grid.innerHTML = cards
    .map(
      (c, i) => `
      <div class="cheat-item">
        <div class="cheat-item-head">
          <span class="cheat-term">${i + 1}. ${escapeHtml(c.term)} <small style="font-weight:500;color:var(--ink-muted);">${escapeHtml(c.pos)}</small></span>
          <span style="font-size:0.75rem;color:var(--red);font-weight:700;">${escapeHtml(c.ceec_level || '')} 錯${c.encounter_count}/忘${c.lapses}</span>
        </div>
        <div style="color:var(--navy);font-weight:700;">${escapeHtml(c.meaning_zh)}</div>
        ${c.study_strategy ? `<div style="font-size:0.78rem;color:var(--ink-muted);">策略：${escapeHtml(c.study_strategy)}</div>` : ""}
        ${c.secondary_meaning ? `<div><strong>僻義：</strong>${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.confusable_words ? `<div><strong>對比：</strong>${escapeHtml(c.confusable_words)}</div>` : ""}
        ${c.word_family ? `<div><strong>家族：</strong>${escapeHtml(c.word_family)}</div>` : ""}
        ${c.handwritten_note ? `<div style="color:var(--ink-muted);">筆記：${escapeHtml(c.handwritten_note)}</div>` : ""}
      </div>`
    )
    .join("");
}

/* ---------- NOTES TAB ---------- */
async function loadNotes() {
  const grid = $("notesGrid");
  const notes = await VocabStore.getNotes();
  state.notesMap.clear();
  notes.forEach((n) => state.notesMap.set(n.id, n));
  if (!notes.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>尚未上傳任何訂正照片</p></div>`;
    return;
  }
  grid.innerHTML = notes
    .map(
      (n) => `
      <div class="note-tile">
        <img src="${escapeHtml(n.image_url)}" alt="訂正原圖" onclick="openSingleNoteModal(${n.id})" />
        <div class="note-tile-info" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <strong>${escapeHtml(n.source_tag)}</strong>
            <div style="color:var(--ink-muted);">擷取 ${n.card_count} 個單字</div>
          </div>
          <button class="btn btn-sm btn-danger" type="button" onclick="deleteNoteTile(${n.id})">刪除</button>
        </div>
      </div>`
    )
    .join("");
}

window.openSingleNoteModal = (id) => {
  const n = state.notesMap.get(id);
  if (n) showNotesModal(n.source_tag, [n]);
};

window.deleteNoteTile = async (id) => {
  if (!confirm("確定要刪除這張訂正原圖嗎？")) return;
  const data = await VocabStore.deleteNote(id);
  updateStatsUI(data.stats);
  showToast("已刪除訂正原圖");
  loadNotes();
};

window.showNotesModal = (title, notes) => {
  $("modalTitle").textContent = `訂正原圖：${title}`;
  $("modalBody").innerHTML = (notes || [])
    .map(
      (n) => `
      <div>
        <div style="margin-bottom:6px;font-size:0.86rem;color:var(--ink-muted);">來源：${escapeHtml(n.source_tag)}</div>
        <img src="${escapeHtml(n.image_url)}" alt="訂正原圖" />
      </div>`
    )
    .join("");
  $("imageModal").classList.remove("hidden");
};

function closeModal() {
  $("imageModal").classList.add("hidden");
}

function bindEvents() {
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  if ($("syncInfoBtn")) $("syncInfoBtn").addEventListener("click", () => switchTab("notes"));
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
      term: "",
      pos: "",
      phonetic: "",
      meaning_zh: "",
      handwritten_note: "",
      context_sentence: "",
      cloze_sentence: "",
      synonyms: "",
      ceec_level: "Level 3",
      study_strategy: "必須會拼寫（應付中譯英與作文）",
      secondary_meaning: "",
      word_family: "",
      confusable_words: "",
      is_essay_vocab: false,
      essay_template: "",
      error_reason: "單字完全不認識",
      _selected: true,
    });
    renderExtractedItems();
  });

  if ($("reviewTagFilter")) $("reviewTagFilter").addEventListener("change", loadDueCards);
  if ($("reloadDueBtn")) $("reloadDueBtn").addEventListener("click", loadDueCards);

  $("searchInput").addEventListener("input", loadLibrary);
  $("libraryTagFilter").addEventListener("change", loadLibrary);
  if ($("libraryErrorFilter")) $("libraryErrorFilter").addEventListener("change", loadLibrary);
  if ($("libraryFamiliarityFilter")) $("libraryFamiliarityFilter").addEventListener("change", loadLibrary);
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.libraryFilter = chip.dataset.filter;
      loadLibrary();
    });
  });

  $("enrichMissingBtn").addEventListener("click", async () => {
    const btn = $("enrichMissingBtn");
    btn.disabled = true;
    btn.textContent = "補齊分級中...";
    try {
      const res = await fetch("/api/cards/enrich-missing", { method: "POST" });
      const data = await res.json();
      showToast(`已補齊 ${data.updated_count} 筆單字的大考分級與策略`);
      loadLibrary();
    } catch {
      showToast("補齊失敗，請稍後再試");
    } finally {
      btn.disabled = false;
      btn.textContent = "自動補齊分級與考點";
    }
  });

  if ($("refreshAnalyticsBtn")) $("refreshAnalyticsBtn").addEventListener("click", loadWeaknessAnalytics);
  if ($("generateCheatSheetBtn")) $("generateCheatSheetBtn").addEventListener("click", loadCheatSheet);
  if ($("printCheatSheetBtn")) $("printCheatSheetBtn").addEventListener("click", () => window.print());

  $("closeModalBtn").addEventListener("click", closeModal);
  $("modalBackdrop").addEventListener("click", closeModal);

  document.addEventListener("keydown", (e) => {
    const reviewEl = $("tab-review");
    const reviewVisible = reviewEl && reviewEl.classList.contains("active");
    if (!reviewVisible || e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.code === "Space" && !state.isRevealed && state.dueCards[state.currentDueIndex]) {
      e.preventDefault();
      revealAnswer();
    } else if (state.isRevealed && ["1", "2", "3", "4"].includes(e.key)) {
      submitCardRating(Number(e.key));
    }
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

bindEvents();
fetchStatus();

async function loadHomeGoogleAuth() {
  try {
    if (false) { const res = await fetch("/api/me");
    if (!res.ok) return;
    const data = await res.json();
    const statusEl = $("homeGoogleStatus");
    const loginBtn = $("homeGoogleLoginBtn");
    const logoutBtn = $("homeGoogleLogoutBtn");
    const authGate = $("homeAuthGate");
    const workspaceEls = document.querySelectorAll(".stats-strip, .nav-tabs, .main-content, .bottom-nav");
    if (!statusEl || !loginBtn || !logoutBtn) return;

    if (data.google_oauth_enabled && !data.logged_in) {
      if (authGate) authGate.classList.remove("hidden");
      workspaceEls.forEach((el) => el.classList.add("hidden"));
      statusEl.textContent = "";
      loginBtn.classList.remove("hidden");
      logoutBtn.classList.add("hidden");
      return;
    }

    if (authGate) authGate.classList.add("hidden");
    workspaceEls.forEach((el) => el.classList.remove("hidden"));

    if (data.logged_in && data.user) {
      VocabStore.init(data.user.email);
      updateStatsUI(VocabStore.getStats());
      statusEl.textContent = data.user.email;
      loginBtn.classList.add("hidden");
      logoutBtn.classList.remove("hidden");
    } else {
      VocabStore.init("guest");
      updateStatsUI(VocabStore.getStats());
      statusEl.textContent = "";
      loginBtn.classList.add("hidden");
      logoutBtn.classList.add("hidden");
    }
  }
  } catch {
    // ignore
  }
  VocabStore.init("guest");
  updateStatsUI(VocabStore.getStats());
  const keyInput = $("staticApiKeyInput");
  if (keyInput) keyInput.value = localStorage.getItem("gsat_gemini_api_key") || "";
  if ($("saveStaticApiKeyBtn")) {
    $("saveStaticApiKeyBtn").addEventListener("click", () => {
      localStorage.setItem("gsat_gemini_api_key", (keyInput?.value || "").trim());
      showToast("Gemini API Key 已儲存於此瀏覽器");
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  loadHomeGoogleAuth();
  if ($("homeGoogleLogoutBtn")) {
    $("homeGoogleLogoutBtn").addEventListener("click", async () => {
      await fetch("/auth/google/logout", { method: "POST" });
      window.location.reload();
    });
  }
});
