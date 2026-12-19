const state = {
  selectedBlob: null,
  selectedBlobs: [],
  currentImageDataUrls: [],
  selectedFileName: "",
  currentSourceTag: "歷屆學測",
  extractedItems: [],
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

/* Estimated AI progress: Gemini gives no real progress, so advance by
   elapsed time toward 90%, hold there, jump to 100% on success. */
function startAiProgress(id, estSec, stages) {
  const el = $(id);
  if (!el) return { done() {}, fail() {} };
  const fill = el.querySelector(".ai-progress-bar i");
  const label = el.querySelector(".ai-progress-label");
  clearInterval(el._aiTimer);
  const t0 = Date.now();
  el.classList.remove("hidden");
  const tick = () => {
    const elapsed = (Date.now() - t0) / 1000;
    const pct = Math.min(90, Math.floor((elapsed / estSec) * 90));
    if (fill) fill.style.width = pct + "%";
    let stage = stages[0][1];
    for (const [at, text] of stages) if (elapsed / estSec >= at) stage = text;
    if (label) label.textContent = `${stage}… 已等 ${Math.floor(elapsed)} 秒（約 ${pct}%）`;
  };
  tick();
  el._aiTimer = setInterval(tick, 200);
  return {
    done() {
      clearInterval(el._aiTimer);
      if (fill) fill.style.width = "100%";
      if (label) label.textContent = "完成（100%）";
      setTimeout(() => el.classList.add("hidden"), 600);
    },
    fail() {
      clearInterval(el._aiTimer);
      el.classList.add("hidden");
    },
  };
}

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function strategyStampHtml(level, strategy, source) {
  if (!level && !strategy) return "";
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
      utter.onstart = () => { if (window.SpotifyResume) SpotifyResume.resumeEarly(); };
      utter.onend = restore;
      utter.onerror = restore;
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
  const clean = text.replace(/\.\.\./g, " ").replace(/_____/g, "blank").trim();
  if (!clean) return;
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = "en-US";
  utter.rate = 0.92;
  speakUtterances([utter]);
}


const CEEC_MAP = (() => {
  const m = new Map();
  const src = window.CEEC_LEVEL_WORDS || {};
  for (const [level, words] of Object.entries(src)) {
    for (const w of words.split(" ")) if (!m.has(w)) m.set(w, Number(level));
  }
  return m;
})();
const IRREGULAR = {children:"child",men:"man",women:"woman",teeth:"tooth",feet:"foot",mice:"mouse",geese:"goose",people:"person",took:"take",went:"go",gone:"go",saw:"see",seen:"see",gave:"give",given:"give",wrote:"write",written:"write",spoke:"speak",spoken:"speak",broke:"break",broken:"break",chose:"choose",chosen:"choose",drove:"drive",driven:"drive",ate:"eat",eaten:"eat",fell:"fall",felt:"feel",found:"find",got:"get",gotten:"get",held:"hold",kept:"keep",knew:"know",known:"know",left:"leave",lost:"lose",made:"make",met:"meet",paid:"pay",ran:"run",said:"say",sold:"sell",sent:"send",spent:"spend",stood:"stand",taught:"teach",thought:"think",told:"tell",understood:"understand",wore:"wear",won:"win",brought:"bring",bought:"buy",caught:"catch",became:"become",began:"begin",begun:"begin",drank:"drink",forgot:"forget",grew:"grow",heard:"hear",led:"lead",lent:"lend",meant:"mean",rode:"ride",rose:"rise",sat:"sit",slept:"sleep",swam:"swim",threw:"throw",woke:"wake",better:"good",best:"good",worse:"bad",worst:"bad"};
function lookupCeecLevel(term) {
  const t = String(term || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return null;
  if (CEEC_MAP.has(t)) return CEEC_MAP.get(t);
  const first = t.split(" ")[0];
  const cands = [first, IRREGULAR[first]];
  if (first.endsWith("ies")) cands.push(first.slice(0,-3)+"y");
  if (first.endsWith("ied")) cands.push(first.slice(0,-3)+"y");
  if (first.endsWith("ing")) cands.push(first.slice(0,-3), first.slice(0,-3)+"e", first.slice(0,-4));
  if (first.endsWith("ed")) cands.push(first.slice(0,-2), first.slice(0,-1), first.slice(0,-3));
  if (first.endsWith("es")) cands.push(first.slice(0,-2), first.slice(0,-1));
  if (first.endsWith("s")) cands.push(first.slice(0,-1));
  if (first.endsWith("er")) cands.push(first.slice(0,-2), first.slice(0,-1));
  if (first.endsWith("est")) cands.push(first.slice(0,-3), first.slice(0,-2));
  if (first.endsWith("ly")) cands.push(first.slice(0,-2));
  for (const c of cands) if (c && CEEC_MAP.has(c)) return CEEC_MAP.get(c);
  return null;
}
function applyCeecLevel(item) {
  if (item.ceec_level_source === "manual") return item;
  const termText = String(item.term || "").trim();
  if (item.ceec_level === "常用片語" || /\s/.test(termText)) {
    item.ceec_level = "常用片語";
    item.ceec_level_source = "phrase";
    item.study_strategy = "必須會拼寫與介系詞搭配";
    return item;
  }
  const level = lookupCeecLevel(item.term);
  if (level) {
    item.ceec_level = `Level ${level}`;
    item.ceec_level_source = "official";
    if (level <= 2) item.study_strategy = "基礎必熟";
    else if (level <= 4) item.study_strategy = "必須會拼寫（應付中譯英與作文）";
    else item.study_strategy = "閱讀看懂即可";
  } else if (item.ceec_level) {
    item.ceec_level_source = "inferred";
  }
  return item;
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  if (tabName === "library") loadLibrary();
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
  if ($("libraryTagFilter")) {
    const prevLibTag = $("libraryTagFilter").value;
    $("libraryTagFilter").innerHTML = tagOptions.join("");
    $("libraryTagFilter").value = prevLibTag;
  }
}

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
  await handleImagesSelected([file]);
}

async function handleImagesSelected(files) {
  const list = Array.from(files || []).slice(0, 2);
  if (!list.length) return;
  try {
    const compressedList = [];
    for (const file of list) compressedList.push(await compressImage(file));
    state.selectedBlobs = compressedList.map((c) => c.blob);
    state.selectedBlob = state.selectedBlobs[0];
    state.selectedFileName = list.map((f) => f.name || "note.jpg").join("、");
    $("previewImg").src = compressedList[0].dataUrl;
    $("previewBox").classList.remove("hidden");
    $("imageMeta").textContent = list.length > 1
      ? `已選 2 張圖片（同一大題兩頁，合併辨識）：${state.selectedFileName}`
      : `${state.selectedFileName}（${compressedList[0].width}×${compressedList[0].height}，${Math.round(compressedList[0].blob.size / 1024)} KB）`;
    $("extractBtn").disabled = false;
  } catch (err) {
    showToast("讀取圖片失敗：" + err.message);
  }
}

function renderExtractedItems() {
  const list = $("extractedList");
  if (!state.extractedItems.length) {
    list.innerHTML = `<div class="empty-state"><p>沒有項目</p><span>在上方輸入英文單字生成單字卡，或上傳照片辨識</span></div>`;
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
            ${strategyStampHtml(item.ceec_level, item.study_strategy, item.ceec_level_source)}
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
            <span class="field-label">熟詞僻義（學測常考冷門意思）</span>
            <input type="text" value="${escapeHtml(item.secondary_meaning || '')}" oninput="updateExtractField(${idx}, 'secondary_meaning', this.value)" />
          </div>
          <div class="full">
            <span class="field-label">重要一字多義（學測可能會考）</span>
            <input type="text" value="${escapeHtml(item.polysemy || '')}" oninput="updateExtractField(${idx}, 'polysemy', this.value)" />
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
  state.extractedItems[idx].ceec_level_source = "manual";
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

window.updatePosPhonetic = (idx, val) => {
  const parts = val.trim().split(/\s+/);
  state.extractedItems[idx].pos = parts[0] || "";
  state.extractedItems[idx].phonetic = parts.slice(1).join(" ");
};

async function runExtraction() {
  if (!state.selectedBlob) return;
  const btn = $("extractBtn");
  btn.disabled = true;
  btn.textContent = "壓縮並辨識筆記中...";
  const imgCount = state.selectedBlobs && state.selectedBlobs.length ? state.selectedBlobs.length : 1;
  const progress = startAiProgress("extractProgress", imgCount > 1 ? 40 : 25, [
    [0, "上傳圖片中"], [0.15, "辨識標記中"], [0.6, "整理考點中"], [0.95, "快好了，整理最後結果中"],
  ]);

  try {
    const rawBlobs = state.selectedBlobs && state.selectedBlobs.length ? state.selectedBlobs : [state.selectedBlob];
    state.currentImageDataUrls = [];
    for (const rawBlob of rawBlobs) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result || "");
        reader.onerror = () => resolve("");
        reader.readAsDataURL(rawBlob);
      });
      state.currentImageDataUrls.push(dataUrl);
    }
    state.currentImageDataUrl = state.currentImageDataUrls[0] || "";
    const customHint = ($("customHintInput")?.value || "").trim();
    const promptText = `你是一位專精台灣高中「學測英文」的筆記整理與考點分析助教。
${rawBlobs.length > 1 ? "這次有兩張照片，是同一大題分成的兩頁，請把兩頁合併成一份內容一起看，跨頁的文章、題目與標記要連起來理解，結果合併成一份清單，同一個單字不要重複列。" : ""}請仔細觀察這張學測英文考卷、模考題本或筆記照片，並遵守以下規則：
1. **有紅筆標記或任何顏色螢光筆標注的單字或片語一定要全部抓出來（最高優先級，絕對不可遺漏任何一個）**：不論該單字或片語出現在印刷文章中，還是手寫在空白處、邊欄、題號旁、選項旁的補充單字，只要有任何紅筆痕跡（紅筆畫底線、紅筆圈起來、紅筆打勾／打星號、紅筆箭頭、紅筆重點符號、或紅筆手寫的英文／中文翻譯筆記），**務必逐一完整擷取，一個都不能漏**。**不管什麼顏色的螢光筆（黃、粉、綠、藍、橘等）標注也同樣全部抓**：螢光筆畫線、圈起來、塗亮／塗底色的單字或片語都要逐一擷取；**就算整張照片只有螢光筆標注、完全沒有紅筆，也要把螢光筆標注的全部抓出來，不可以因為沒有紅筆就少抓或回傳空清單**。藍筆明顯標記的單字也一併擷取；沒有任何標記的普通印刷單字則不要抓。**防漏抓掃描流程（務必照做）**：先把整張照片所有紅筆與任何顏色螢光筆標記逐一數出總數，再由上到下逐行掃描整張照片——包含文章內文、題目、**選項區（A/B/C/D 每個選項都要看）**、邊欄與空白處——把每個標記對應的單字/片語逐一列出；**最後核對：列出的項目數必須與先前數出的標記總數對上，對不上就重新掃描補齊，不可直接輸出**。螢光筆只塗到字的一半、顏色很淡、或標記被陰影/反光蓋住一部分的，也算有標記，要抓；不確定有沒有標記的，寧可多抓也不要漏抓。一頁標記可能多達二十個左右，不可因為數量多就只挑幾個列。
2. 若使用者在某字旁邊寫了紅字或手寫中文意思，請將該中文意思經過判斷與整理後，直接作為核心中文解釋放入 \`meaning_zh\`（例如 \`因…筋疲力盡\`）；\`handwritten_note\` 則專門用來補充「這個單字該注意的地方」（例如介系詞搭配、主動/被動用法、文法陷阱或大考常考提醒），不要只重複抄寫紅字中文。
3. **動詞一律輸出原形（base form）**：不論照片中是過去式、過去分詞、現在分詞或第三人稱單數，\`term\` 都要寫原形，例如 took／taking／taken／takes 一律寫 \`take\`，went／gone 寫 \`go\`；片語中的動詞也用原形，例如 took off 寫 \`take off\`、looked forward to 寫 \`look forward to\`（片語保留完整搭配結構，如 \`take ... into account\`、\`attribute A to B\`）。**例外：ed／ing 形容詞保留原樣，不要還原**，例如 interested、interesting、bored、boring、tired、excited 都是獨立單字，詞性標 adj. 時一律保留；只有詞性是動詞（v.）時才還原原形。複數名詞還原為單數原型。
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
   - \`polysemy\`：重要一字多義，單字和片語都要檢查。若此單字或片語在學測程度有多個重要、可能會考的意思，請列出最多 3 個，單字每個標詞性，格式如「n. 書本；v. 預訂」；片語直接列意思，如 call for 列「需要、要求；去接人、領取；號召、呼籲」，take off 列「起飛；脫下；突然走紅」。只有一個意思就留空，不要硬湊，也不要跟 meaning_zh 和 secondary_meaning 重複。
   - \`word_family\`：列出詞性家族，請務必依「英文 詞性 中文」順序（例如 \`vague (adj.) 模糊的 / vaguely (adv.) 模糊地\`）。
   - \`confusable_words\`：若有形近或易混淆字（如 adapt/adopt/adept），請務必依「英文 詞性 中文」順序列出對比與口訣（例如 \`adapt (v.) 適應 vs. adopt (v.) 領養、採用 vs. adept (adj.) 熟練的\`）。
   - \`collocations\`：列出該單字最常見的大考高頻搭配詞（1–3 組），依「英文搭配詞 中文」順序（例如 \`be exhausted by 因…筋疲力盡 / adapt to 適應\`）。
   - \`synonyms\`：列出同義字，請務必依「英文 詞性 中文」順序（例如 \`adjust (v.) 調整；accommodate (v.) 適應\`）。
   - \`is_essay_vocab\` 與 \`essay_template\`：若該字適合作文高級替換（如 deteriorate, substantially, attribute...to），設 \`is_essay_vocab=true\` 並提供一句可直接背誦的作文高分例句，**必須附上完整中文翻譯**（格式：\`英文作文例句（中文翻譯）\`）。
6. 若圖片中完全沒有紅筆、螢光筆或其他標記，或無法辨識出英語單字，回傳空陣列 \`items: []\` 並在 \`summary\` 說明原因。
${customHint ? `\n使用者額外補充提示：${customHint}\n` : ""}
請只回傳純 JSON 物件：{"summary":"...","items":[{"term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","context_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"必須會拼寫（應付中譯英與作文）","secondary_meaning":"","polysemy":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":""}]}`;
    const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
    if (!apiKey) {
      throw new Error("請先設定並儲存 Gemini API Key");
    }
    const candidateModels = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
    let gData = null;
    let lastErr = "Gemini API 呼叫失敗";
    for (const modelName of candidateModels) {
      const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }, ...state.currentImageDataUrls.map((u, i) => ({ inline_data: { mime_type: rawBlobs[i].type || "image/jpeg", data: String(u || "").split(",")[1] || "" } }))] }],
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

    state.currentSourceTag = data.source_tag;
    state.extractedItems = (data.items || []).map((item) =>
      applyCeecLevel({ ...item, _selected: true })
    );

    $("extractSummary").textContent = data.summary || "已完成辨識，請確認大考分級後存入單字庫：";
    renderExtractedItems();
    progress.done();
    showToast(`抓出 ${state.extractedItems.length} 個筆記單字`);
  } catch (err) {
    progress.fail();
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
    const savedNotes = [];
    for (const imageUrl of (state.currentImageDataUrls && state.currentImageDataUrls.length ? state.currentImageDataUrls : [state.currentImageDataUrl])) {
      if (!imageUrl) continue;
      savedNotes.push(await VocabStore.saveNote({
        image_url: imageUrl,
        source_tag: tag,
        card_count: selected.length,
      }));
    }
    const itemsWithNotes = selected.map((it) => applyCeecLevel(it)).map((it) => ({
      ...it,
      notes: savedNotes,
    }));
    const data = VocabStore.saveBatch(itemsWithNotes, tag);
    state.currentImageDataUrl = "";
    state.currentImageDataUrls = [];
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

async function generateCardFromWord(inputId = "manualWordInput", btnId = "manualWordAddBtn") {
  const input = $(inputId);
  const word = (input?.value || "").trim();
  if (!word) {
    showToast("請先輸入英文單字或片語");
    return;
  }
  const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
  if (!apiKey) {
    showToast("請先設定並儲存 Gemini API Key");
    return;
  }
  const btn = $(btnId);
  btn.disabled = true;
  btn.textContent = "生成中...";
  const progress = startAiProgress(btnId === "homeWordAddBtn" ? "homeGenProgress" : "libraryGenProgress", 12, [
    [0, "生成單字卡中"], [0.6, "整理考點中"], [0.95, "快好了，整理最後結果中"],
  ]);
  try {
    const promptText = `你是一位專精台灣高中「學測英文」的筆記整理與考點分析助教。使用者輸入了一個英文單字或片語：「${word}」，請為它生成一張跟拍照辨識完全一樣欄位的單字卡，並遵守以下規則：
1. **動詞一律輸出原形（base form）**：不論輸入是過去式、過去分詞、現在分詞或第三人稱單數，\`term\` 都要寫原形，例如 took／taking／taken／takes 一律寫 \`take\`，went／gone 寫 \`go\`；片語中的動詞也用原形，例如 took off 寫 \`take off\`、looked forward to 寫 \`look forward to\`（片語保留完整搭配結構，如 \`take ... into account\`、\`attribute A to B\`）。**例外：ed／ing 形容詞保留原樣，不要還原**，例如 interested、interesting、bored、boring、tired、excited 都是獨立單字，詞性標 adj. 時一律保留；只有詞性是動詞（v.）時才還原原形。複數名詞還原為單數原型。
2. \`meaning_zh\` 放核心中文解釋；\`handwritten_note\` 專門補充「這個單字該注意的地方」（例如介系詞搭配、主動/被動用法、文法陷阱或大考常考提醒），不要只重複中文意思。
3. **例句全部都要附上中文翻譯**：
   - \`context_sentence\`：補充一句該單字在學測程度最常考的道地英文例句，格式：\`補充例句：Regular exercise takes effect gradually.（規律運動會逐漸產生效果。）\`
   - \`cloze_sentence\`：將上述例句中對應的目標單字/片語替換成 \`_____\`，**同樣必須附上完整中文翻譯**（格式：\`英文挖空句（中文翻譯）\`）。
4. **自動補完學測考點網（極重要）**：
   - \`ceec_level\`：標出大考中心詞彙參考分級（請統一輸出 \`Level 1\`、\`Level 2\`、\`Level 3\`、\`Level 4\`、\`Level 5\`、\`Level 6\` 或 \`常用片語\`）。
   - \`study_strategy\`：
     - 若為 \`Level 3\` 或 \`Level 4\` 核心字，必須標記為「必須會拼寫（應付中譯英與作文）」。
     - 若為 \`Level 5\` 或 \`Level 6\` 進階字，必須標記為「閱讀看懂即可」。
     - 若為 \`Level 1\` 或 \`Level 2\`，標記為「基礎必熟」。
     - 若為 \`常用片語\`，標記為「必須會拼寫與介系詞搭配」。
   - \`secondary_meaning\`：若此字在學測常考「熟詞僻義」（如 address=處理/演講、harbor=心懷、coin=創造新詞），請務必寫出！
   - \`polysemy\`：重要一字多義，單字和片語都要檢查。若此單字或片語在學測程度有多個重要、可能會考的意思，請列出最多 3 個，單字每個標詞性，格式如「n. 書本；v. 預訂」；片語直接列意思，如 call for 列「需要、要求；去接人、領取；號召、呼籲」，take off 列「起飛；脫下；突然走紅」。只有一個意思就留空，不要硬湊，也不要跟 meaning_zh 和 secondary_meaning 重複。
   - \`word_family\`：列出詞性家族，請務必依「英文 詞性 中文」順序（例如 \`vague (adj.) 模糊的 / vaguely (adv.) 模糊地\`）。
   - \`confusable_words\`：若有形近或易混淆字（如 adapt/adopt/adept），請務必依「英文 詞性 中文」順序列出對比與口訣（例如 \`adapt (v.) 適應 vs. adopt (v.) 領養、採用 vs. adept (adj.) 熟練的\`）。
   - \`collocations\`：列出該單字最常見的大考高頻搭配詞（1–3 組），依「英文搭配詞 中文」順序（例如 \`be exhausted by 因…筋疲力盡 / adapt to 適應\`）。
   - \`synonyms\`：列出同義字，請務必依「英文 詞性 中文」順序（例如 \`adjust (v.) 調整；accommodate (v.) 適應\`）。
   - \`is_essay_vocab\` 與 \`essay_template\`：若該字適合作文高級替換（如 deteriorate, substantially, attribute...to），設 \`is_essay_vocab=true\` 並提供一句可直接背誦的作文高分例句，**必須附上完整中文翻譯**（格式：\`英文作文例句（中文翻譯）\`）。
請只回傳純 JSON 物件：{"summary":"...","items":[{"term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","context_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"必須會拼寫（應付中譯英與作文）","secondary_meaning":"","polysemy":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":""}]}`;
    const candidateModels = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
    let gData = null;
    let lastErr = "Gemini API 呼叫失敗";
    for (const modelName of candidateModels) {
      const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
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
    const items = (data.items || []).map((item) => applyCeecLevel({ ...item, _selected: true }));
    if (!items.length) throw new Error("生成不到這個單字，請檢查拼字");
    state.currentImageDataUrl = "";
    state.currentImageDataUrls = [];
    state.extractedItems = items;
    $("extractSummary").textContent = data.summary || "已生成，請確認大考分級後存入單字庫：";
    renderExtractedItems();
    switchTab("capture");
    input.value = "";
    progress.done();
    showToast(`已生成 ${items.length} 張單字卡，請核對後存入`);
  } catch (err) {
    progress.fail();
    showToast("生成錯誤：" + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "加入";
  }
}

/* ---------- LIBRARY TAB ---------- */
async function loadLibrary() {
  const q = $("searchInput").value.trim();
  const tag = $("libraryTagFilter").value;
  const famFilter = $("libraryFamiliarityFilter") ? $("libraryFamiliarityFilter").value : "all";
  const data = VocabStore.queryCards({
    q,
    source_tag: tag,
    filter_mode: state.libraryFilter,
    familiarity: famFilter,
  });
  updateStatsUI(data.stats);
  const cards = data.cards || [];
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
          ${strategyStampHtml(c.ceec_level, c.study_strategy, c.ceec_level_source)}
          ${c.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          <span class="stamp ${c.last_rating ? `rate-${c.last_rating}` : "stamp-neutral"}">${escapeHtml(
            { 1: "熟悉度：忘記", 2: "熟悉度：模糊", 3: "熟悉度：記得", 4: "熟悉度：超熟" }[c.last_rating] || "尚未標記"
          )}</span>
        </div>
        <div style="font-weight:700;color:var(--navy);">${escapeHtml(c.meaning_zh)}</div>
        ${c.secondary_meaning ? `<div style="font-size:0.84rem;color:var(--amber);">熟詞僻義：${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.polysemy ? `<div style="font-size:0.84rem;">一字多義：${escapeHtml(c.polysemy)}</div>` : ""}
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

  $("cameraInput").addEventListener("change", (e) => handleImageSelected(e.target.files[0]));
  $("fileInput").addEventListener("change", (e) => handleImagesSelected(e.target.files));

  document.querySelectorAll(".tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".tag-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      $("sourceTagInput").value = chip.dataset.tag;
    });
  });

  $("extractBtn").addEventListener("click", runExtraction);
  $("saveBatchBtn").addEventListener("click", saveBatchCards);

  $("manualWordAddBtn").addEventListener("click", () => generateCardFromWord());
  $("manualWordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") generateCardFromWord();
  });
  $("homeWordAddBtn").addEventListener("click", () => generateCardFromWord("homeWordInput", "homeWordAddBtn"));
  $("homeWordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") generateCardFromWord("homeWordInput", "homeWordAddBtn");
  });
  $("searchInput").addEventListener("input", loadLibrary);
  $("libraryTagFilter").addEventListener("change", loadLibrary);
  if ($("libraryFamiliarityFilter")) $("libraryFamiliarityFilter").addEventListener("change", loadLibrary);
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.libraryFilter = chip.dataset.filter;
      loadLibrary();
    });
  });

  $("closeModalBtn").addEventListener("click", closeModal);
  $("modalBackdrop").addEventListener("click", closeModal);

}

bindEvents();

document.addEventListener("DOMContentLoaded", () => {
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
});

// Spotify 自動續播 UI
(function initSpotifyUi() {
  const btn = document.getElementById("spotifyConnectBtn");
  const toggle = document.getElementById("spotifyResumeToggle");
  if (!btn || !toggle || !window.SpotifyResume) return;
  const refresh = () => {
    btn.textContent = SpotifyResume.connected() ? "Spotify 已連結" : "連結 Spotify";
    toggle.checked = SpotifyResume.enabled();
  };
  btn.addEventListener("click", () => {
    if (!SpotifyResume.connected()) SpotifyResume.connect();
  });
  toggle.addEventListener("change", () => SpotifyResume.setEnabled(toggle.checked));
  refresh();
})();
