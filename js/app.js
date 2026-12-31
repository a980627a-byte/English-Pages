const state = {
  selectedBlob: null,
  selectedBlobs: [],
  originalBlobs: [], // 未壓縮原圖，只給 Lite 切圖用
  currentImageDataUrls: [],
  selectedFileName: "",
  currentSourceTag: "歷屆學測",
  extractedItems: [],
  suspiciousUids: [], // 核對後可能沒標記的卡片 _uid（只提醒，不自動刪）
  verifyDone: false, // 核對請求是否已成功完成（失敗/跳過不顯示核對結論）
  extractSummaryBase: "",
  supplementCtx: null, // 辨識後補生成用（terms/規則/填卡函式），按「補生成」才跑
  captureMode: "correction", // correction=訂正辨識, wordlist=單字清單辨識
  extractModel: "gemini-3.5-flash-lite", // 手動選擇的抓字模型 id
  libraryFilter: "all",
  libraryCardsMap: new Map(),
  notesMap: new Map(),
};

const $ = (id) => document.getElementById(id);
const boundEls = new WeakSet();
/* 動詞原形程式檢查：prompt 之外的最後防線。
   詞性是動詞（v.）卻回傳變化形時，優先用 variants 裡的原形候選，
   沒有才用規則還原；adj. 的 ed/ing 形容詞一律保留。 */
const IRREGULAR_VERB_BASE = { went:"go",gone:"go",took:"take",taken:"take",brought:"bring",thought:"think",bought:"buy",caught:"catch",taught:"teach",found:"find",left:"leave",felt:"feel",kept:"keep",slept:"sleep",met:"meet",paid:"pay",said:"say",sold:"sell",told:"tell",stood:"stand",understood:"understand",won:"win",lost:"lose",made:"make",came:"come",became:"become",gave:"give",given:"give",saw:"see",seen:"see",did:"do",done:"do",had:"have",was:"be",were:"be",been:"be",got:"get",gotten:"get",ran:"run",sat:"sit",spoke:"speak",spoken:"speak",wrote:"write",written:"write",drove:"drive",driven:"drive",chose:"choose",chosen:"choose",broke:"break",broken:"break",forgot:"forget",forgotten:"forget",grew:"grow",grown:"grow",knew:"know",known:"know",threw:"throw",thrown:"throw",wore:"wear",worn:"wear",began:"begin",begun:"begin",drank:"drink",drunk:"drink",sang:"sing",sung:"sing",swam:"swim",swum:"swim",held:"hold",heard:"hear",sent:"send",built:"build",spent:"spend",meant:"mean",dealt:"deal" };
function verbWordBase(w) {
  const x = String(w || "").toLowerCase();
  if (IRREGULAR_VERB_BASE[x]) return IRREGULAR_VERB_BASE[x];
  if (/ied$/.test(x) && x.length > 4) return x.slice(0, -3) + "y";
  if (/ying$/.test(x) && x.length > 5) return x.slice(0, -4) + "ie";
  if (/ing$/.test(x) && x.length > 5) {
    let stem = x.slice(0, -3);
    if (/([^aeiou])\1$/.test(stem)) stem = stem.slice(0, -1);
    else if (/[^aeiou][aeiou][^aeiouwxy]$/.test(stem) && stem.length <= 5) stem += "e";
    return stem;
  }
  if (/ed$/.test(x) && x.length > 4) {
    let stem = x.slice(0, -2);
    if (/([^aeiou])\1$/.test(stem)) return stem.slice(0, -1);
    if (/(s|z|x|ch|sh|c|g|v)$/.test(stem)) return stem + "e";
    return stem;
  }
  if (/ies$/.test(x) && x.length > 4) return x.slice(0, -3) + "y";
  if (/(ses|xes|zes|ches|shes)$/.test(x)) return x.slice(0, -2);
  if (/s$/.test(x) && !/(ss|us|is)$/.test(x) && x.length > 3) return x.slice(0, -1);
  return x;
}
function looksInflectedVerb(term) {
  const first = String(term || "").trim().toLowerCase().split(/[\s.]+/)[0] || "";
  return Boolean(first) && verbWordBase(first) !== first;
}
function fixVerbBaseTerm(term, pos, variants) {
  const t = String(term || "").trim();
  const p = String(pos || "").toLowerCase();
  if (!t || !/(^|[^a-z])v\./.test(p)) return t; /* adj./adv. 不改原形，只有 v. 才改 */
  if (!looksInflectedVerb(t)) return t;
  const cands = (variants || []).map((v) => String(v || "").trim())
    .filter((v) => v && !looksInflectedVerb(v));
  if (cands.length) return cands.sort((a, b) => a.length - b.length)[0];
  const parts = t.split(/(\s+)/);
  parts[0] = verbWordBase(parts[0]);
  return parts.join("");
}


let toastTimer = null;
function showToast(msg) {
  try {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { try { el.classList.add("hidden"); } catch (_) {} }, 2800);
  } catch (_) {}
}

/* Estimated AI progress: Gemini gives no real progress, so advance by
   elapsed time toward 90%, hold there, jump to 100% on success. */
let activeAiController = null;
let aiBusy = false;
const AI_LOCK_BTN_IDS = ["extractBtn", "manualWordAddBtn", "homeWordAddBtn", "backfillBtn", "supplementBtn", "clearAllBtn"];
function setAiBusy(busy) {
  aiBusy = busy;
  for (const id of AI_LOCK_BTN_IDS) {
    const b = $(id);
    if (!b) continue;
    try {
      if (busy) b.disabled = true;
      else if (id === "extractBtn") b.disabled = !state.selectedBlob;
      else if (id === "supplementBtn") b.disabled = !!$("supplementBar")?.classList.contains("hidden");
      else if (id === "clearAllBtn") b.disabled = !state.extractedItems.length;
      else b.disabled = false;
    } catch (_) { /* 鎖按鈕失敗不能擋辨識 */ }
  }
}
function beginAiOperation() {
  activeAiController = new AbortController();
  setAiBusy(true);
  return activeAiController.signal;
}
function endAiOperation() { setAiBusy(false); }
/* 等待可被取消打斷：按取消立刻停，不乾等 */
function sleepWithAbort(ms, modelName) {
  return new Promise((resolve, reject) => {
    const signal = activeAiController?.signal;
    if (signal?.aborted) { reject(aiCancelError(modelName)); return; }
    let timer = null;
    const onAbort = () => { clearTimeout(timer); reject(aiCancelError(modelName)); };
    timer = setTimeout(() => {
      try { signal?.removeEventListener("abort", onAbort); } catch (_) {}
      resolve();
    }, ms);
    try { signal?.addEventListener("abort", onAbort, { once: true }); } catch (_) {}
  });
}
/* 伺服器繁忙判斷：500/503 或訊息寫明 overloaded 等；額度/Key/權限錯誤不算 */
function isBusyHttp(status, body) {
  if ([400, 401, 403, 404, 429].includes(status)) return false;
  const text = String(body?.error?.message || "") + " " + String(body?.error?.status || "");
  if (/API key not valid|API_KEY_INVALID|invalid api key/i.test(text)) return false;
  return status === 500 || status === 503 || /503|overloaded|UNAVAILABLE|high demand|INTERNAL/i.test(text);
}
function isStopAllErr(e) {
  return !!(e?.isCancelled || isFatalKeyErr(e) || isDailyQuotaErr(e) || e?.status === 403 || e?.status === 404);
}
/* 請求排隊：逐批送出、拉開間隔，不自己擠撞每分鐘上限。
   每分鐘限流等 15 秒重試該批 1 次（opts.retryPerMinuteOnce）；
   Lite 區塊另可指定 retryOnceIf；Key 錯誤、每日額度用完、403/404、取消就不再送後面的。 */
async function runBatchesLimited(batches, worker, opts = {}) {
  const concurrency = Math.max(1, opts.concurrency || 1);
  const intervalMs = opts.intervalMs ?? opts.minIntervalMs ?? 1500;
  const results = new Array(batches.length);
  let next = 0, lastStart = 0, lastEnd = 0, stopErr = null;
  let startGate = Promise.resolve();
  const acquireStart = () => {
    let release;
    const prev = startGate;
    startGate = new Promise((r) => { release = r; });
    return prev.then(async () => {
      const earliest = concurrency === 1 && lastEnd
        ? lastEnd + intervalMs
        : lastStart + intervalMs;
      const wait = Math.max(0, earliest - Date.now());
      if (wait) await sleepWithAbort(wait, opts.modelName);
      lastStart = Date.now();
      release();
    });
  };
  const runner = async () => {
    while (next < batches.length) {
      const i = next++;
      if (stopErr) { results[i] = { status: "rejected", reason: stopErr }; continue; }
      try { await acquireStart(); }
      catch (e) { results[i] = { status: "rejected", reason: e }; stopErr = e; continue; }
      if (stopErr) { results[i] = { status: "rejected", reason: stopErr }; continue; }
      let retried = false;
      for (;;) {
        try { results[i] = { status: "fulfilled", value: await worker(batches[i], i) }; break; }
        catch (e) {
          const perMinute = opts.retryPerMinuteOnce && isPerMinuteQuotaErr(e);
          const retryable = !retried && !isStopAllErr(e) && (perMinute || (opts.retryOnceIf && opts.retryOnceIf(e)));
          if (retryable) {
            retried = true;
            try {
              opts.onStatus?.(perMinute ? "每分鐘請求太頻繁，等 15 秒後重試…" : "這一塊失敗，等一下重試 1 次…");
              await sleepWithAbort(perMinute ? 15000 : 1500, opts.modelName);
              opts.onStatus?.("");
              continue;
            } catch (abortErr) {
              results[i] = { status: "rejected", reason: abortErr };
              stopErr = abortErr;
              break;
            }
          }
          results[i] = { status: "rejected", reason: e };
          if (isStopAllErr(e)) stopErr = e;
          break;
        }
      }
      lastEnd = Date.now();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, runner));
  return results;
}
const aiProgressState = new WeakMap();
function startAiProgress(id, estSec, stages) {
  const el = $(id);
  if (!el) return { done() {}, fail() {}, phase() {}, note() {} };
  let cancelBtn = el.querySelector(".ai-cancel-btn");
  if (!cancelBtn) {
    cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-outline btn-sm ai-cancel-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.style.marginTop = "8px";
    el.appendChild(cancelBtn);
  }
  cancelBtn.classList.remove("hidden");
  cancelBtn.disabled = false;
  cancelBtn.addEventListener("click", () => {
    cancelBtn.disabled = true;
    try { if (activeAiController) activeAiController.abort(); } catch (_) {}
  });
  const fill = el.querySelector(".ai-progress-bar i");
  const label = el.querySelector(".ai-progress-label");
  clearInterval(aiProgressState.get(el)?.timer);
  let noteText = "";
  const t0 = Date.now();
  el.classList.remove("hidden");
  const tick = () => {
    const elapsed = (Date.now() - t0) / 1000;
    const pct = Math.min(90, Math.floor((elapsed / estSec) * 90));
    if (fill) fill.style.width = pct + "%";
    let stage = stages[0][1];
    for (const [at, text] of stages) if (elapsed / estSec >= at) stage = text;
    if (label) label.textContent = `${noteText || stage + "…"} 已等 ${Math.floor(elapsed)} 秒（約 ${pct}%）${elapsed>=20?"，等比較久了，可能是 Google 塞車，可按取消改換模型":""}`;
  };
  aiProgressState.set(el, { tick, timer: null });
  tick();
  aiProgressState.set(el, { tick, timer: setInterval(tick, 200) });
  return {
    note(text) { noteText = text || ""; try { aiProgressState.get(el)?.tick?.(); } catch (_) {} },
    phase(text, est2) {
      noteText = "";
      const t1 = Date.now();
      clearInterval(aiProgressState.get(el)?.timer);
      const tick2 = () => {
        const e1 = (t1 - t0) / 1000, e2 = (Date.now() - t1) / 1000;
        const pct = Math.min(90, 45 + Math.floor((e2 / (est2 || 15)) * 45));
        if (fill) fill.style.width = pct + "%";
        if (label) label.textContent = `${noteText || text + "…"} 已等 ${Math.floor(e1 + e2)} 秒（約 ${pct}%）${e1+e2>=20?"，等比較久了，可能是 Google 塞車，可按取消改換模型":""}`;
      };
      aiProgressState.set(el, { tick: tick2, timer: null });
      tick2();
      aiProgressState.set(el, { tick: tick2, timer: setInterval(tick2, 200) });
    },
    done() {
      cancelBtn.classList.add("hidden");
      clearInterval(aiProgressState.get(el)?.timer);
      if (fill) fill.style.width = "100%";
      if (label) label.textContent = "完成（100%）";
      setTimeout(() => el.classList.add("hidden"), 600);
    },
    fail() {
      cancelBtn.classList.add("hidden");
      clearInterval(aiProgressState.get(el)?.timer);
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
  const clean = text.replace(/\.\.\./g, " ").replace(/_____/g, "blank").trim();
  if (!clean) return;
  const utter = new SpeechSynthesisUtterance(clean);
  try { utter.lang = "en-US"; } catch (_) {}
  try { utter.rate = 0.92; } catch (_) {}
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
function applyCeecLevel(inputItem) {
  const item = { ...(inputItem || {}) };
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

/* 句首大寫正規化：普通單字存小寫，專有名詞保留。
   判斷證據：CEEC 詞表有此字=普通字；原句中非句首仍大寫=專有名詞；
   星期/月份/語言/國籍等固定專有名詞保留；縮寫與字中大寫保留；
   中文意思寫明人名/地名等也保留。無證據的句首大寫視為普通字小寫。 */
const PROPER_WORDS = new Set(("monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december english chinese japanese korean french german spanish italian russian arabic hindi taiwanese american british canadian australian european asian african taiwan china japan korea america britain france germany italy spain russia india thailand vietnam philippines indonesia malaysia singapore hongkong christmas halloween thanksgiving easter").split(" "));
function normalizeTermCase(term, context, meaning) {
  const t = String(term || "").trim();
  if (!t) return t;
  const ctx = String(context || "");
  const mean = String(meaning || "");
  const properMeaning = /(人名|地名|國名|國家|城市|語言|民族|節日|品牌|公司|學校|河流|山名|海洋|台灣|中國|日本|韓國|美國|英國|法國|德國)/.test(mean);
  return t.split(/(\s+|\.\.\.)/).map((part) => {
    if (!part || /^\s+$/.test(part) || part === "...") return part;
    return part.split("-").map((w) => {
      if (!/^[A-Z][a-z']+$/.test(w)) return w; /* 小寫/縮寫/字中大寫不動 */
      const lower = w.toLowerCase();
      if (PROPER_WORDS.has(lower) || properMeaning) return w;
      if (lookupCeecLevel(lower)) return lower;
      /* 原句非句首位置仍大寫，視為專有名詞 */
      const re = new RegExp("(^|[.!?\"'“”‘’]\\s+)" + w + "\\b");
      const midRe = new RegExp("[a-z,;:)]\\s+" + w + "\\b");
      if (midRe.test(ctx)) return w;
      if (new RegExp("\\b" + lower + "\\b").test(ctx)) return lower;
      return lower;
    }).join("-");
  }).join("");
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
  $("statDue").textContent = stats.unmarked_familiarity_count ?? 0;
  $("statTotal").textContent = stats.total_cards ?? 0;
  $("statHard").textContent = stats.studied_total_count ?? 0;
  $("statToday").textContent = stats.activity_today?.total ?? stats.reviewed_today ?? 0;
  const at = stats.activity_today || { swipe: 0, familiarity: 0, quiz: 0 };
  if ($("statTodayDetail")) $("statTodayDetail").textContent = `刷 ${at.swipe}・熟悉 ${at.familiarity}・測驗 ${at.quiz}`;
  const tot = stats.activity_totals || { swipe: 0, familiarity: 0, quiz: 0 };
  if ($("activityTotals")) $("activityTotals").textContent = `累計：刷 ${tot.swipe}・熟悉 ${tot.familiarity}・測驗 ${tot.quiz}`;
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
    reader.addEventListener("load", () => {
      const img = new Image();
      img.addEventListener("load", () => {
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
      });
      img.addEventListener("error", reject);
      img.src = reader.result;
    });
    reader.addEventListener("error", reject);
    reader.readAsDataURL(file);
  });
}

async function handleImageSelected(file) {
  if (!file) return;
  await handleImagesSelected([file]);
}

async function handleImagesSelected(files) {
  const allFiles = Array.from(files || []);
  if (allFiles.length > 2) showToast("一次最多 2 張，已取前 2 張");
  const list = allFiles.slice(0, 2);
  if (!list.length) return;
  try {
    const compressedList = [];
    for (const file of list) compressedList.push(await compressImage(file));
    state.selectedBlobs = compressedList.map((c) => c.blob);
    state.originalBlobs = list;
    state.selectedBlob = state.selectedBlobs[0];
    state.selectedFileName = list.map((f) => f.name || "note.jpg").join("、");
    $("previewImg").src = compressedList[0].dataUrl;
    $("previewBox").classList.remove("hidden");
    $("imageMeta").textContent = list.length > 1
      ? `已選 2 張圖片（同一大題兩頁，合併辨識）：${state.selectedFileName}`
      : `${state.selectedFileName}（${compressedList[0].width}×${compressedList[0].height}，${Math.round(compressedList[0].blob.size / 1024)} KB）`;
    $("extractBtn").disabled = aiBusy;
  } catch (err) {
    showToast("讀取圖片失敗：" + err.message);
  }
}

/* 摘要列：總數 + 可能多抓提醒（位置依目前卡片順序即時重算）+ 多抓漏抓提醒 */
function refreshExtractSummary() {
  const el = $("extractSummary");
  if (!el || !state.extractSummaryBase) return;
  const flagged = [];
  state.extractedItems.forEach((item, idx) => {
    if (state.suspiciousUids.includes(item._uid)) flagged.push(`第${idx + 1}個 ${item.term}`);
  });
  el.textContent = state.extractSummaryBase
    + (flagged.length
      ? ` ${flagged.join("、")} 應該沒被標記，確認一下要不要留。`
      : (state.verifyDone ? " 應該都抓對了，不過還是自己檢查一次比較保險。" : ""))
    + " 辨識可能多抓或漏抓，存入前請自己檢查，多抓的請手動移除。";
}

const DRAFT_KEY = "gsat_extract_draft_v1";
let restoringDraft = false;
function saveExtractDraft() {
  if (restoringDraft) return;
  try {
    if (!state.extractedItems.length) return;
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      items: state.extractedItems, summaryBase: state.extractSummaryBase || "",
      suspiciousUids: state.suspiciousUids || [], verifyDone: !!state.verifyDone,
      savedAt: new Date().toISOString(),
    }));
  } catch (_) { /* 草稿存不了不擋使用 */ }
}
function clearExtractDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (_) {} }
function restoreExtractDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    if (!d || !Array.isArray(d.items) || !d.items.length) return;
    restoringDraft = true;
    state.extractedItems = d.items;
    /* 補生成靠 _uid 對卡；舊草稿若缺 _uid 或重複，補齊唯一值再顯示按鈕 */
    const seenUids = new Set();
    let nextUid = state.extractedItems.reduce((m, x) => Math.max(m, Number(x?._uid ?? -1)), -1) + 1;
    state.extractedItems.forEach((x) => {
      if (x._uid == null || seenUids.has(x._uid)) x._uid = nextUid++;
      seenUids.add(x._uid);
    });
    state.extractSummaryBase = d.summaryBase || "已恢復上次未存的辨識結果，請檢查後存入單字庫：";
    state.suspiciousUids = Array.isArray(d.suspiciousUids) ? d.suspiciousUids : [];
    state.verifyDone = !!d.verifyDone;
    renderExtractedItems();
    refreshExtractSummary();
    if (!$("extractSummary").textContent) $("extractSummary").textContent = state.extractSummaryBase;
    /* 草稿恢復也要補生成按鈕：有缺欄位的卡就重建 context 並顯示補生成列，
       不能只剩「請按補生成」文字卻沒按鈕（supplementCtx 不存在草稿裡）。 */
    ensureSupplementCtx();
    showToast("已恢復上次未存的辨識結果");
  } catch (_) {} finally { restoringDraft = false; }
}
function renderExtractedItems() {
  const list = $("extractedList");
  const clearBar = $("clearAllBar");
  if (clearBar) {
    clearBar.classList.toggle("hidden", !state.extractedItems.length);
    clearBar.style.display = state.extractedItems.length ? "block" : "none";
    const clearBtn = $("clearAllBtn");
    if (clearBtn) clearBtn.disabled = aiBusy || !state.extractedItems.length;
  }
  if (!state.extractedItems.length) {
    list.innerHTML = `<div class="empty-state"><p>沒有項目</p><span>在上方輸入英文單字生成單字卡，或上傳照片辨識</span></div>`;
    $("saveBar").classList.add("hidden");
    return;
  }

  list.innerHTML = state.extractedItems.map((item, idx) => extractItemHtml(item, idx)).join("");
  const selectedCount2 = state.extractedItems.filter((x) => x._selected !== false).length;
  $("selectedCountText").textContent = `已勾選 ${selectedCount2} 個單字／片語`;
  $("saveBar").classList.toggle("hidden", selectedCount2 === 0);
  saveExtractDraft();
}

function extractItemHtml(item, idx) {
  return `
      <div class="extract-item" data-index="${idx}">
        <div class="extract-item-head">
          <label class="check-wrap">
            <input type="checkbox" class="item-check" ${item._selected !== false ? "checked" : ""} onchange="toggleExtractItem(${idx}, this.checked)" />
            <span>#${idx + 1} ${escapeHtml(item.term || "新單字")}</span>
            ${strategyStampHtml(item.ceec_level, item.study_strategy, item.ceec_level_source)}
            ${item.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
            ${item._localOnly ? `<span class="stamp">局部出現，請確認</span>` : ""}
            ${item._pending ? `<span class="stamp">生成中…</span>` : ""}
            ${item._genError ? `<span class="stamp">待補：${escapeHtml(String(item._genError).split("：")[0].replace(/^還缺/,"缺"))}</span>` : ""}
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
            <span class="field-label">原文</span>
            <textarea rows="3" style="width:100%;box-sizing:border-box;resize:vertical;" oninput="updateExtractField(${idx}, 'original_sentence', this.value)">${escapeHtml(item.original_sentence || '')}</textarea>
          </div>
          <div class="full">
            <span class="field-label">例句</span>
            <input type="text" value="${escapeHtml(item.example_sentence || item.context_sentence || '')}" oninput="updateExtractField(${idx}, 'example_sentence', this.value)" />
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
      </div>`;
}

/* 只更新單一張卡的畫面，不重繪整份清單，避免蓋掉使用者正在看/編輯的其他卡 */
function updateExtractCardDom(idx) {
  const list = $("extractedList");
  const node = list?.querySelector(`.extract-item[data-index="${idx}"]`);
  if (!node || !state.extractedItems[idx]) return;
  if (node.contains(document.activeElement)) return; /* 正在編輯這張，先不換畫面，資料已存在 state */
  const tmp = document.createElement("div");
  tmp.innerHTML = extractItemHtml(state.extractedItems[idx], idx);
  node.replaceWith(tmp.firstElementChild);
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
  if (!state.extractedItems.length) clearExtractDraft();
  renderExtractedItems();
  refreshExtractSummary(); /* 位置重算，被移除的可疑字自動從提醒消失 */
};

/* 清除全部：只清還沒存入字庫的這批卡（含手動加入的）與草稿；
   字庫、照片、來源、Key 都不動。AI 進行中不能按。 */
function clearAllExtractedItems() {
  if (aiBusy) { showToast("AI 進行中，請等它跑完或按取消"); return; }
  const count = state.extractedItems.length;
  if (!count) return;
  if (!confirm(`確定清除這 ${count} 張還沒存入字庫的卡嗎？\n字庫裡已存的不會被刪，清除後不能復原。`)) return;
  state.extractedItems = [];
  state.suspiciousUids = [];
  state.verifyDone = false;
  state.extractSummaryBase = "";
  state.supplementCtx = null;
  clearExtractDraft();
  showSupplementBar(false);
  renderExtractedItems();
  $("extractSummary").textContent = "辨識完成後，請檢查單字再存進單字庫。";
  showToast("已清除全部辨識結果");
}

window.updateExtractField = (idx, key, val) => {
  state.extractedItems[idx][key] = val;
  saveExtractDraft();
  (state.extractedItems[idx]._edited ||= {})[key] = true;
};

window.updatePosPhonetic = (idx, val) => {
  (state.extractedItems[idx]._edited ||= {}).pos = true;
  state.extractedItems[idx]._edited.phonetic = true;
  const parts = val.trim().split(/\s+/);
  state.extractedItems[idx].pos = parts[0] || "";
  state.extractedItems[idx].phonetic = parts.slice(1).join(" ");
};

/* Lite 切圖：直接從未壓縮原圖裁上半/下半大重疊，原色不加重濾鏡 */
const CROP_USE_FILTER = false;
async function cropImageSections(source) {
  const objectUrl = source instanceof Blob ? URL.createObjectURL(source) : "";
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.addEventListener("load", () => resolve(im));
      im.addEventListener("error", reject);
      im.src = objectUrl || source;
    });
    const W = img.naturalWidth || img.width;
    const H = img.naturalHeight || img.height;
    if (!W || !H) return [];
    const ranges = [[0, 0.6], [0.4, 1]];
    const sections = [];
    for (const [from, to] of ranges) {
      const sy = Math.floor(H * from);
      const sh = Math.max(1, Math.ceil(H * to) - sy);
      const scale = W > 1800 ? 1800 / W : Math.min(1.5, 1200 / W);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(W * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext("2d");
      if (CROP_USE_FILTER) {
        try { ctx.filter = "contrast(1.1) saturate(1.2)"; } catch (_) {}
      }
      ctx.drawImage(img, 0, sy, W, sh, 0, 0, canvas.width, canvas.height);
      sections.push(canvas.toDataURL("image/jpeg", 0.92).split(",")[1] || "");
    }
    return sections;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const isRateLimitErr = (err) => err?.status === 429 || /429|quota|RESOURCE_EXHAUSTED|too many requests/i.test(err?.message || "");


/* ---------- Gemini JSON 共用處理：強制格式、壞掉修復、錯誤改白話 ---------- */
const geminiStringSchema = { type: "STRING" };
const geminiObjectSchema = (props, required) => ({ type: "OBJECT", properties: props, ...(required ? { required } : {}) });
const GEMINI_SCHEMAS = {
  extract: geminiObjectSchema({
    summary: geminiStringSchema,
    items: { type: "ARRAY", items: geminiObjectSchema({
      term: geminiStringSchema, meaning_hint: geminiStringSchema, context_original: geminiStringSchema,
    }, ["term", "context_original"]) },
  }, ["items"]),
  verify: geminiObjectSchema({
    suspicious: { type: "ARRAY", items: geminiStringSchema },
  }, ["suspicious"]),
  card: geminiObjectSchema({
    summary: geminiStringSchema,
    items: { type: "ARRAY", items: geminiObjectSchema({
      term: geminiStringSchema, base_term: geminiStringSchema, pos: geminiStringSchema,
      phonetic: geminiStringSchema, meaning_zh: geminiStringSchema, handwritten_note: geminiStringSchema,
      original_sentence: geminiStringSchema, example_sentence: geminiStringSchema,
      cloze_sentence: geminiStringSchema, synonyms: geminiStringSchema, ceec_level: geminiStringSchema,
      study_strategy: geminiStringSchema, secondary_meaning: geminiStringSchema, polysemy: geminiStringSchema,
      word_family: geminiStringSchema, confusable_words: geminiStringSchema, collocations: geminiStringSchema,
      is_essay_vocab: { type: "BOOLEAN" }, essay_template: geminiStringSchema,
    }, ["term", "pos", "meaning_zh", "example_sentence", "cloze_sentence", "collocations"]) },
  }, ["items"]),
  backfill: geminiObjectSchema({
    items: { type: "ARRAY", items: geminiObjectSchema({
      term: geminiStringSchema, base_term: geminiStringSchema, pos: geminiStringSchema,
      phonetic: geminiStringSchema, meaning_zh: geminiStringSchema, original_sentence: geminiStringSchema,
      example_sentence: geminiStringSchema, example_translation: geminiStringSchema,
      collocations: geminiStringSchema, cloze_sentence: geminiStringSchema,
      confusable_examples: { type: "ARRAY", items: geminiObjectSchema({
        term: geminiStringSchema, example: geminiStringSchema,
      }, ["term"]) },
    }, ["term"]) },
  }, ["items"]),
};

/* ---------- 模型資訊、今日請求計數（本機估算）、失敗原因 ---------- */
const MODEL_INFO = {
  "gemini-4-hydrogen": { label: "Gemini 4 Hydrogen", short: "Hydrogen", strength: "最準", dailyLimit: 20 },
  "gemini-3.8-flash": { label: "Gemini 3.8 Flash", short: "3.8 Flash", strength: "次準", dailyLimit: 20 },
  "gemini-3.5-flash-lite": { label: "Gemini 3.5 Flash Lite", short: "Lite", strength: "最穩定、最快、額度最多（生成也用它）", dailyLimit: 500 },
};
const modelLabel = (id) => MODEL_INFO[id]?.label || id || "AI";
/* Safari 的原生錯誤（DOMException 等）不能加自訂欄位，直接賦值會丟
   「Attempted to assign to readonly property」蓋掉真正原因。
   標記失敗就包一層普通 Error，保留原訊息與欄位。 */
function tagAiError(err, props) {
  /* 永遠不寫原錯誤物件：Safari 原生錯誤（DOMException、AbortError 等）
     寫自訂欄位會丟 readonly 蓋掉真正原因。一律包一層普通 Error，
     複製原訊息與已知欄位，再套 props。 */
  const e = new Error(err?.message || String(err || "AI 處理失敗"));
  try { if (err?.stack) Object.defineProperty(e, "stack", { value: String(err.stack), writable: true, configurable: true }); } catch (_) {}
  const copy = (k, v) => {
    if (v === undefined || k === "message" || k === "name" || k === "stack") return;
    try { Object.defineProperty(e, k, { value: v, writable: true, configurable: true, enumerable: true }); }
    catch (_) { try { e[k] = v; } catch (_) {} }
  };
  for (const k of ["status", "code", "details", "finishReason", "blockReason", "isCancelled", "isTimeout", "isBadJson", "isEmptyResponse", "isDetailedList", "model", "cause"]) {
    try { copy(k, err?.[k]); } catch (_) {}
  }
  for (const [k, v] of Object.entries(props || {})) copy(k, v);
  if (e.cause === undefined && err && err !== e) copy("cause", err);
  return e;
}
/* Google 免費額度以太平洋時間午夜重置，計數日期跟著太平洋走 */
function pacificDateKey() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch (e) { return new Date().toISOString().slice(0, 10); }
}
function keyFingerprint(apiKey) {
  const k = String(apiKey || "");
  let h = 0;
  for (let i = 0; i < k.length; i++) h = ((h << 5) - h + k.charCodeAt(i)) | 0;
  return k ? String(h) : "";
}
function loadModelUsage(apiKey) {
  let data = null;
  try { data = JSON.parse(localStorage.getItem("gsat_model_usage") || "null"); } catch (e) { data = null; }
  const today = pacificDateKey();
  const fp = apiKey ? keyFingerprint(apiKey) : (data?.keyFp || "");
  if (!data || typeof data !== "object" || Array.isArray(data) || data.date !== today || (apiKey && data.keyFp && data.keyFp !== fp)) {
    data = { date: today, keyFp: fp, counts: {} };
  } else data = { ...data };
  if (apiKey && !data.keyFp) data.keyFp = fp;
  const plain = (v) => (v && typeof v === "object" && !Array.isArray(v)) ? v : {};
  data.counts = { ...plain(data.counts) };
  data.sentCounts = { ...plain(data.sentCounts) };
  data.exhausted = { ...plain(data.exhausted) };
  return data;
}
function saveModelUsage(data) {
  try { localStorage.setItem("gsat_model_usage", JSON.stringify(data)); } catch (e) { /* 存不了就只顯示 */ }
  try { renderModelUsage(); } catch (e) { /* 顯示失敗不能擋辨識 */ }
}
function countSentRequest(modelId, apiKey) {
  try {
    if (!MODEL_INFO[modelId]) return;
    const data = loadModelUsage(apiKey);
    data.sentCounts[modelId] = (data.sentCounts[modelId] || 0) + 1;
    saveModelUsage(data);
  } catch (e) { /* 計數失敗不能擋辨識 */ }
}
function countModelRequest(modelId, apiKey) {
  try {
    if (!MODEL_INFO[modelId]) return;
    const data = loadModelUsage(apiKey);
    data.counts[modelId] = Math.min(MODEL_INFO[modelId].dailyLimit, (data.counts[modelId] || 0) + 1);
    saveModelUsage(data);
  } catch (e) { /* 計數失敗不能擋辨識 */ }
}
function markModelExhausted(modelId, apiKey) {
  try {
    if (!MODEL_INFO[modelId]) return;
    const data = loadModelUsage(apiKey);
    data.exhausted[modelId] = true;
    saveModelUsage(data);
  } catch (e) { /* 計數失敗不能擋辨識 */ }
}
const quotaErrText = (err) => String(err?.message || "") + " " + String(err?.details || "") + " " + String(err?.code || "");
const isDailyQuotaErr = (err) => err?.status === 429 && /PerDay|per day|daily/i.test(quotaErrText(err));
const isPerMinuteQuotaErr = (err) => err?.status === 429 && /PerMinute|per minute/i.test(quotaErrText(err)) && !isDailyQuotaErr(err);
function renderModelUsage() {
  const el = $("modelUsage");
  if (!el) return;
  const data = loadModelUsage((localStorage.getItem("gsat_gemini_api_key") || "").trim());
  const lines = Object.entries(MODEL_INFO).map(([id, info]) => {
    const used = data.counts[id] || 0;
    const sent = data.sentCounts?.[id] || 0;
    const left = data.exhausted?.[id] ? 0 : Math.max(0, info.dailyLimit - used);
    const warn = data.exhausted?.[id] ? "（今天額度已用完）" : "";
    return `${info.label}（${info.strength}）：今天已送出 ${sent} 次（成功 ${used} 次）／上限 ${info.dailyLimit} 次，剩約 ${left} 次${warn}`;
  });
  el.innerHTML = lines.join("<br>")
    + "<br>次數是這支手機自己算的估算：已送出包含失敗的請求，成功是 Google 有回結果的次數；抓字、生成、核對、補齊都算。換 Key 或在別的地方用過同一把 Key，實際額度可能不同。額度每天太平洋時間午夜重置（台灣下午 3–4 點）。";
}
const isFatalKeyErr = (err) => /API key not valid|API_KEY_INVALID|invalid api key|API key expired/i.test(String(err?.message || "") + " " + String(err?.code || ""));
function friendlyGeminiError(err) {
  const msg = String(err?.message || err || "");
  const detail = msg + " " + String(err?.code || "") + " " + String(err?.details || "");
  const who = err?.model ? `${modelLabel(err.model)}：` : "";
  const errDetail = ` [HTTP ${err?.status || "無"} / ${err?.code || "無"}] ${msg.slice(0, 120)}`;
  if (err?.isDetailedList) return msg;
  if (err?.isCancelled) return `${who}已取消這次辨識／生成，沒有繼續等待。下一步：需要時再按一次開始。`;
  if (err?.isTimeout) return `${who}等太久沒有回應，已自動停止，不會一直卡住（這次不扣次數）。下一步：檢查網路後再試，或改選其他模型。`;
  if (err?.isBadJson || /JSON|double-quoted|Unexpected token|Unexpected end/i.test(msg)) {
    return `${who}AI 回傳格式壞掉，自動重試後還是失敗。下一步：再按一次辨識；一直失敗就換一個抓字模型或換一張照片。`;
  }
  if (isFatalKeyErr(err)) {
    return `${who}API Key 不正確或已失效，換模型也沒用，所以沒有繼續浪費額度。下一步：檢查上方 Key 有沒有多空格、少字，或按「換成我自己的 Key」重新領一把貼上。`;
  }
  if (err?.status === 429 || /429|quota|RESOURCE_EXHAUSTED|too many requests/i.test(detail)) {
    if (isPerMinuteQuotaErr(err)) {
      return `${who}請求太頻繁（每分鐘上限），不是今天額度用完。下一步：等 1 分鐘再試，或改選其他模型。${errDetail}`;
    }
    if (isDailyQuotaErr(err)) {
      return `${who}今天的免費額度用完了。下一步：改選其他模型繼續，或等額度重置（太平洋午夜，台灣下午 3–4 點）。${errDetail}`;
    }
    return `${who}請求被 Google 擋下（額度或太頻繁，Google 沒寫明是哪一種：${msg.slice(0, 120)}）。下一步：等 1 分鐘再試，或改選其他模型。`;
  }
  if (err?.status === 404 || /not found|NOT_FOUND|not supported|is not available/i.test(detail)) {
    return `${who}這個模型對你的 API Key／專案沒有開通或已下架。下一步：改選其他模型；想用這個模型，要到 Google AI Studio 確認專案有開通。${errDetail}`;
  }
  if (err?.status === 403 || /PERMISSION_DENIED|permission|API has not been used|disabled|restricted/i.test(detail)) {
    return `${who}API Key 權限不足（專案沒啟用 Gemini API，或 Key 被限制用途）。下一步：到 Google AI Studio 重新領一把 Key 貼上，或檢查專案設定。${errDetail}`;
  }
  if (err?.status === 400 || /INVALID_ARGUMENT/i.test(detail)) {
    return `${who}Google 拒絕了這次請求（照片太大、格式不支援，或請求內容有問題）。下一步：換一張較清楚、較小的照片再試；一直失敗請把這句話截圖回報。${errDetail}`;
  }
  if (err?.status === 500 || err?.status === 503 || /503|overloaded|UNAVAILABLE|high demand|INTERNAL/i.test(detail)) {
    return `${who}Google 伺服器目前太忙或暫時故障，不是你的問題。下一步：等一下再試，或改選其他模型。${errDetail}`;
  }
  if (/Failed to fetch|NetworkError|network|Load failed/i.test(msg)) {
    return `${who}網路連線失敗，請求沒有送到 Google（這次不算額度）。下一步：檢查網路後再試。`;
  }
  if (err?.finishReason === "MAX_TOKENS") return `${who}AI 回傳太長被截斷。下一步：照片分開一張一張辨識，或再試一次。`;
  if (err?.finishReason === "SAFETY" || err?.finishReason === "RECITATION" || err?.finishReason === "BLOCKLIST" || err?.finishReason === "PROHIBITED_CONTENT") return `${who}AI 沒有回傳內容（被安全機制擋下，原因代碼 ${err.finishReason}）。下一步：換一張照片再試。`;
  if (err?.isEmptyResponse) return `${who}AI 回傳是空的（${err.finishReason ? `結束原因 ${err.finishReason}` : "沒有內容"}${err.blockReason ? `，擋下原因 ${err.blockReason}` : ""}）。下一步：再試一次，或改選其他模型。`;
  if (/Attempted to assign to readonly property/i.test(msg)) return `${who}程式在 Safari 遇到唯讀欄位錯誤，已攔下。下一步：下拉更新到最新版再試一次；一直失敗請截圖回報。`;
  if (/[\u4e00-\u9fff]/.test(msg)) return who && !msg.startsWith(who) ? who + msg : msg;
  return `${who}AI 處理失敗${err?.status ? `（錯誤碼 ${err.status}）` : ""}：${msg.slice(0, 160) || "Google 沒有回傳內容"}。下一步：再試一次，或改選其他模型。`;
}

/* 從可能壞掉的文字裡救回完整的 item 物件，救到幾張算幾張 */
function salvageJsonItems(text) {
  const items = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "{") { i++; continue; }
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end < 0) break;
    try {
      const obj = parseGeminiJsonText(text.slice(i, end + 1), true);
      if (obj && typeof obj === "object" && obj.term) { items.push(obj); i = end + 1; continue; }
    } catch (e) { /* 外層或這張壞了，往裡面找下一張 */ }
    i++;
  }
  return items;
}

function parseGeminiJsonText(rawText, noSalvage = false) {
  let text = String(rawText || "").trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const firstObj = text.indexOf("{"), firstArr = text.indexOf("[");
  const starts = [firstObj, firstArr].filter((x) => x >= 0);
  if (starts.length) {
    const start = Math.min(...starts);
    const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    if (end > start) text = text.slice(start, end + 1);
  }
  const attempts = [
    text,
    text.replace(/,\s*([}\]])/g, "$1"), /* 尾逗號 */
    text.replace(/,\s*([}\]])/g, "$1")
      .replace(/([{,]\s*)'([A-Za-z_][\w]*)'\s*:/g, '$1"$2":') /* 單引號欄位名 */
      .replace(/([{,]\s*)([A-Za-z_][\w]*)\s*:/g, '$1"$2":') /* 沒加引號的欄位名 */
      .replace(/:\s*'([^']*)'/g, (m, v) => ': "' + v.replace(/"/g, '\\"') + '"'), /* 單引號值 */
  ];
  let lastErr = null;
  for (const candidate of attempts) {
    try { return JSON.parse(candidate); } catch (e) { lastErr = e; }
  }
  if (!noSalvage) {
    const items = salvageJsonItems(text);
    if (items.length) return { items };
  }
  throw tagAiError(new Error("AI 回傳格式壞掉"), { isBadJson: true, cause: lastErr });
}

function geminiCandidateText(body) {
  return body?.candidates?.[0]?.content?.parts?.map((x) => x.text || "").join("") || "";
}


function aiTimeoutError(modelName) {
  return tagAiError(new Error("等太久沒有回應"), { isTimeout: true, model: modelName });
}
function aiCancelError(modelName) {
  return tagAiError(new Error("已取消"), { isCancelled: true, model: modelName });
}
async function fetchGemini(url, options, timeoutMs, modelName) {
  const ctrl = new AbortController();
  const external = activeAiController?.signal;
  let timedOut = false;
  const onAbort = () => { try { ctrl.abort(); } catch (_) {} };
  if (external) {
    if (external.aborted) throw aiCancelError(modelName);
    try { external.addEventListener("abort", onAbort, { once: true }); } catch (_) {}
  }
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (_) {} }, timeoutMs) : null;
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (external?.aborted) throw aiCancelError(modelName);
    if (timedOut) throw aiTimeoutError(modelName);
    throw tagAiError(e, { model: modelName });
  } finally {
    clearTimeout(timer);
    try { if (external) external.removeEventListener("abort", onAbort); } catch (_) {}
  }
}
function noteGeminiResponse(modelName, apiKey, res, body) {
  if (res.ok) { countModelRequest(modelName, apiKey); return; }
  if (res.status === 429) {
    const err = { status: 429, message: body?.error?.message || "", details: JSON.stringify(body?.error?.details || "") };
    if (isDailyQuotaErr(err)) markModelExhausted(modelName, apiKey);
  }
  /* 500/503、Key 錯誤、權限、模型沒開通、格式設定被拒：不扣次數 */
}

const isConfig400 = (body) => /thinking|schema|responseMimeType|responseSchema|generationConfig/i.test(String(body?.error?.message || "") + " " + JSON.stringify(body?.error?.details || ""));
/* 先讀純文字再 parse：502/504 等非 JSON 錯誤頁也保留真正原因，不被吞掉 */
async function parseGeminiBody(res) {
  const rawText = await res.text().catch(() => "");
  if (!rawText) return {};
  try { return JSON.parse(rawText); }
  catch (_) { return { error: { message: rawText.slice(0, 150) } }; }
}
/* 記住模型不支援的設定（thinking/schema），下次直接用相容設定，不再先白撞一次 400 */
const MODEL_COMPAT_KEY = "gsat_model_compat_v1";
function getModelCompat(modelName) {
  try {
    const all = JSON.parse(localStorage.getItem(MODEL_COMPAT_KEY) || "{}");
    return (all && typeof all[modelName] === "object") ? all[modelName] : {};
  } catch (_) { return {}; }
}
function saveModelCompat(modelName, patch) {
  try {
    const all = JSON.parse(localStorage.getItem(MODEL_COMPAT_KEY) || "{}");
    all[modelName] = { ...(all[modelName] || {}), ...patch };
    localStorage.setItem(MODEL_COMPAT_KEY, JSON.stringify(all));
  } catch (_) {}
}
/* 400 明確是設定問題時，判斷要拿掉哪個設定並記住；回傳有沒有降級 */
function downgradeConfig400(body, modelName, cur) {
  if (!isConfig400(body)) return false;
  const errText = String(body?.error?.message || "") + " " + JSON.stringify(body?.error?.details || "");
  const patch = {};
  if (cur.useThinking && /thinking/i.test(errText)) { cur.useThinking = false; patch.noThinking = true; }
  if (cur.useSchema && /schema|responseMimeType|responseSchema/i.test(errText)) { cur.useSchema = false; patch.noSchema = true; }
  if (!Object.keys(patch).length) {
    if (cur.useThinking) { cur.useThinking = false; patch.noThinking = true; }
    if (cur.useSchema) { cur.useSchema = false; patch.noSchema = true; }
  }
  if (!Object.keys(patch).length) return false;
  saveModelCompat(modelName, patch);
  return true;
}
function emptyResponseError(body, modelName) {
  return tagAiError(new Error("AI 回傳是空的"), {
    isEmptyResponse: true,
    finishReason: body?.candidates?.[0]?.finishReason || "",
    blockReason: body?.promptFeedback?.blockReason || "",
    model: modelName,
  });
}
const DEBUG_LOG_KEY = "gsat_debug_log_v1";
function loadDebugLog() { try { const a = JSON.parse(localStorage.getItem(DEBUG_LOG_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; } }
function stackLines(err) {
  try { return String(err?.stack || "").split("\n").slice(0, 6).join(" | ").slice(0, 600); } catch (_) { return ""; }
}
function addDebugLog(entry) {
  try {
    const a = loadDebugLog();
    const clean = { ...(entry || {}) };
    if (clean.stack) clean.stack = String(clean.stack).slice(0, 600);
    a.unshift({ time: new Date().toLocaleString("zh-TW", { hour12: false }), ...clean });
    localStorage.setItem(DEBUG_LOG_KEY, JSON.stringify(a.slice(0, 10)));
  } catch (_) {}
  try { renderDebugLog(); } catch (_) {}
}
function debugLogText() {
  const a = loadDebugLog();
  return a.length ? a.map((e) => `${e.time}｜${modelLabel(e.model)}｜狀態 ${e.status ?? "-"}｜${e.ms ?? "-"}ms${e.error ? "｜" + String(e.error).slice(0, 150) : ""}${e.stack ? "\n  stack: " + String(e.stack).slice(0, 600) : ""}`).join("\n") : "還沒有請求紀錄";
}
function renderDebugLog() { try { const el = $("debugLog"); if (el) el.textContent = debugLogText(); } catch (_) {} }
async function checkKeyAndModels() {
  const out = $("keyCheckResult");
  const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
  if (!apiKey) { if (out) out.textContent = "請先設定並儲存 Gemini API Key"; return; }
  if (out) out.textContent = "檢查中…";
  const t0 = Date.now();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${encodeURIComponent(apiKey)}`);
    const body = await parseGeminiBody(res);
    if (!res.ok) throw tagAiError(new Error(body.error?.message || `HTTP ${res.status}`), { status: res.status, code: body.error?.status || "" });
    const names = new Set((body.models || []).map((m) => String(m.name || "").replace(/^models\//, "")));
    const lines = Object.keys(MODEL_INFO).map((id) => `${MODEL_INFO[id].label}：${names.has(id) ? "可用" : "清單裡沒有（可能沒開通）"}`);
    if (out) out.textContent = "Key 可用。" + lines.join("；");
    addDebugLog({ model: "gemini-3.5-flash-lite", status: res.status, ms: Date.now() - t0, error: "檢查 Key 與模型清單" });
  } catch (e) {
    const err = tagAiError(e, {});
    if (out) out.textContent = "檢查失敗：" + friendlyGeminiError(err);
    addDebugLog({ model: "gemini-3.5-flash-lite", status: err.status || "-", ms: Date.now() - t0, error: err.message, stack: stackLines(err) });
  }
}
async function callGeminiJson(apiKey, parts, modelName = "gemini-3.5-flash-lite", opts = {}) {
  const schema = opts.schemaObject || GEMINI_SCHEMAS[opts.schema || "extract"];
  const compat = getModelCompat(modelName);
  const cfg = { useSchema: !!schema && !compat.noSchema, useThinking: !!opts.thinkingLevel && !compat.noThinking };
  let lastErr = null;
  /* 原則不設總時間上限；只有核對傳入 20 秒獨立上限 */
  const timeoutMs = opts.timeoutMs || 0;
  let configRetried = false;
  let busyRetries = 0;
  for (let attempt = 0; attempt < 6; attempt++) {
    let gRes, body;
    const reqT0 = Date.now();
    try {
      countSentRequest(modelName, apiKey);
      gRes = await fetchGemini(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            responseMimeType: "application/json",
            ...(cfg.useThinking ? { thinkingConfig: { thinkingLevel: String(opts.thinkingLevel).toUpperCase() } } : {}),
            ...(cfg.useSchema ? { responseSchema: schema } : {}),
          },
        }),
      }, timeoutMs, modelName);
      body = await parseGeminiBody(gRes);
      noteGeminiResponse(modelName, apiKey, gRes, body);
      addDebugLog({ model: modelName, status: gRes.status, ms: Date.now() - reqT0, error: gRes.ok ? "" : (body.error?.message || "") });
    } catch (e) {
      e = tagAiError(e, { model: modelName });
      addDebugLog({ model: modelName, status: e.status || "-", ms: Date.now() - reqT0, error: e.message, stack: stackLines(e) });
      lastErr = e;
      break;
    }
    if (!gRes.ok) {
      /* 400 只在明確是思考/格式設定問題時，拿掉設定重送一次；其他 400 直接停，不白耗請求 */
      if (gRes.status === 400 && !configRetried && downgradeConfig400(body, modelName, cfg)) {
        configRetried = true;
        continue;
      }
      /* 伺服器繁忙但很快回來（<15 秒）才等 3 秒重試 1 次；等太久就直接失敗，不讓人乾等。
         429 每日額度、Key 錯誤、403、404 不重試（isBusyHttp 已排除）。核對傳 maxBusyRetries: 0。 */
      if (isBusyHttp(gRes.status, body) && (opts.busyRetryAnyDuration || Date.now() - reqT0 < 15000)
        && busyRetries < (opts.maxBusyRetries ?? 1)) {
        busyRetries++;
        const busyWaitMs = opts.busyRetryWaitMs ?? 3000;
        opts.onStatus?.(`伺服器繁忙，${busyWaitMs / 1000} 秒後重試 1 次…`);
        await sleepWithAbort(busyWaitMs, modelName);
        opts.onStatus?.("");
        continue;
      }
      throw tagAiError(new Error(body.error?.message || `HTTP ${gRes.status}`), {
        status: gRes.status,
        code: body.error?.status || "",
        details: JSON.stringify(body.error?.details || ""),
        model: modelName,
      });
    }
    const finishReason = body.candidates?.[0]?.finishReason || "";
    const rawText = geminiCandidateText(body);
    if (!rawText.trim()) throw emptyResponseError(body, modelName);
    try {
      return parseGeminiJsonText(rawText);
    } catch (e) {
      e = tagAiError(e, { finishReason, model: modelName });
      lastErr = e;
      /* 格式壞掉：允許重試的路徑（生成/手動/補齊）自動再請求一次 */
      if (opts.retryOnBadJson && attempt < 1) continue;
      throw e;
    }
  }
  throw lastErr || new Error("Gemini API 呼叫失敗");
}

/* 串流生成：邊收邊把完整的 item 物件解析出來，逐張回呼顯示。
   開始前伺服器繁忙且很快回來才等 3 秒重試 1 次（400 設定降級一次除外）；
   串流中途的 error 要顯示真正原因。 */
async function callGeminiJsonStream(apiKey, parts, onItem, opts = {}) {
  const modelName = "gemini-3.5-flash-lite";
  const cfg = { useSchema: !getModelCompat(modelName).noSchema, useThinking: false };
  let streamT0 = Date.now();
  const doFetch = () => { streamT0 = Date.now(); countSentRequest(modelName, apiKey); return fetchGemini(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: "application/json",
        ...(cfg.useSchema ? { responseSchema: GEMINI_SCHEMAS.card } : {}),
      },
    }),
  }, 0, modelName); };
  let res = null, errBody = null, configRetried = false, busyRetries = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await doFetch();
    if (res.ok) break;
    errBody = await parseGeminiBody(res.clone()).catch(() => ({}));
    if (res.status === 400 && cfg.useSchema && !configRetried && downgradeConfig400(errBody, modelName, cfg)) {
      configRetried = true;
      continue;
    }
    if (isBusyHttp(res.status, errBody) && Date.now() - streamT0 < 15000
      && busyRetries < (opts.maxBusyRetries ?? 1)) {
      busyRetries++;
      addDebugLog({ model: modelName, status: res.status, ms: Date.now() - streamT0, error: errBody.error?.message || "" });
      opts.onStatus?.("伺服器繁忙，3 秒後重試 1 次…");
      await sleepWithAbort(3000, modelName);
      opts.onStatus?.("");
      continue;
    }
    break;
  }
  if (!res.ok) {
    const body = errBody || await parseGeminiBody(res);
    noteGeminiResponse(modelName, apiKey, res, body);
    throw tagAiError(new Error(body.error?.message || `HTTP ${res.status}`), {
      status: res.status,
      code: body.error?.status || "",
      details: JSON.stringify(body.error?.details || ""),
      model: modelName,
    });
  }
  let finishReason = "";
  let skipped = 0;
  let buf = "";
  let scanPos = 0;
  let emitted = 0;
  const scanItems = () => {
    const itemsAt = buf.indexOf('"items"');
    if (itemsAt < 0) return;
    let i = Math.max(scanPos, itemsAt);
    while (i < buf.length) {
      if (buf[i] !== "{") { i++; continue; }
      let depth = 0, inStr = false, esc = false, end = -1;
      for (let j = i; j < buf.length; j++) {
        const c = buf[j];
        if (inStr) {
          if (esc) esc = false;
          else if (c === "\\") esc = true;
          else if (c === '"') inStr = false;
        } else if (c === '"') inStr = true;
        else if (c === "{") depth++;
        else if (c === "}") { depth--; if (depth === 0) { end = j; break; } }
      }
      if (end < 0) break; /* 物件還沒收完，等下一段 */
      try {
        const obj = parseGeminiJsonText(buf.slice(i, end + 1), true);
        if (obj && obj.term) { if (onItem(obj) !== false) emitted++; }
        else skipped++;
      } catch (e) { skipped++; /* 這張格式壞了，記錄後逐張補生成 */ }
      i = end + 1;
      scanPos = i;
    }
  };
  const processLine = (line) => {
    const t = line.trim();
    if (!t.startsWith("data:")) return;
    const payload = t.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let chunk;
    try { chunk = JSON.parse(payload); } catch (e) { return; /* 忽略壞掉的 chunk */ }
    if (chunk.error) {
      throw tagAiError(new Error(chunk.error.message || "Google 串流中途回傳錯誤"), {
        status: chunk.error.code || 500,
        code: chunk.error.status || "",
        details: JSON.stringify(chunk.error.details || ""),
        model: modelName,
      });
    }
    if (chunk.candidates?.[0]?.finishReason) finishReason = chunk.candidates[0].finishReason;
    buf += geminiCandidateText(chunk);
  };
  /* 串流讀完且有產出（或正常結束）才算成功 1 次 */
  const finish = () => {
    addDebugLog({ model: modelName, status: res.status, ms: Date.now() - streamT0, error: "" });
    if (emitted > 0 || finishReason === "STOP") countModelRequest(modelName, apiKey);
    return { emitted, finishReason, skipped };
  };
  if (!res.body?.getReader) {
    const body = await parseGeminiBody(res);
    if (body.error) {
      throw tagAiError(new Error(body.error.message || "Google 回傳錯誤"), {
        status: body.error.code || 500,
        code: body.error.status || "",
        details: JSON.stringify(body.error.details || ""),
        model: modelName,
      });
    }
    finishReason = body.candidates?.[0]?.finishReason || "";
    buf = geminiCandidateText(body);
    scanItems();
    return finish();
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let sseBuf = "";
  const external = activeAiController?.signal;
  let onAbort = null;
  let abortPromise = null;
  try {
    if (external?.aborted) throw aiCancelError(modelName);
    if (external) {
      abortPromise = new Promise((_, reject) => {
        onAbort = () => reject(aiCancelError(modelName));
        external.addEventListener("abort", onAbort, { once: true });
      });
    }
    for (;;) {
      const chunkResult = abortPromise
        ? await Promise.race([reader.read(), abortPromise])
        : await reader.read();
      const { done, value } = chunkResult;
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split("\n");
      sseBuf = lines.pop() || "";
      for (const line of lines) processLine(line);
      scanItems();
    }
    if (sseBuf.trim()) processLine(sseBuf);
    scanItems();
    return finish();
  } catch (e) {
    try { await reader.cancel(); } catch (_) {}
    const err = tagAiError(e, { model: e?.model || modelName });
    addDebugLog({ model: modelName, status: err.status || res.status, ms: Date.now() - streamT0, error: err.message });
    throw err;
  } finally {
    if (external && onAbort) external.removeEventListener("abort", onAbort);
  }
}


/* 補生成列：生成完有缺漏才顯示，紅字提醒使用者按，不自動一直等 */
function showSupplementBar(show) {
  const bar = $("supplementBar");
  if (!bar) return;
  bar.classList.toggle("hidden", !show);
  bar.style.display = show ? "flex" : "none";
  const btn = $("supplementBtn");
  if (btn && show) { btn.disabled = aiBusy; btn.textContent = "補生成"; }
}


/* 補生成按鈕保險：手動加入或存檔擋住未完成卡後，只要畫面還有缺欄位的卡，
   就重建/保留補生成 context 並顯示按鈕，不能只剩提示文字沒按鈕可按。 */
/* 補生成用全域正規化（辨識流程內的 normTermKey 是區域變數，這裡不能共用） */
function normTermKey(t) {
  return String(t || "").trim().toLowerCase()
    .replace(/[.\u2026]+/g, " ")
    .replace(/[^a-z0-9'\- ]+/g, " ")
    .replace(/\s+/g, " ").trim();
}
/* 中文意思合理性檢查：AI 偶爾把整張卡塞進 meaning_zh（音標／例句／搭配詞全擠一欄）
   或回傳 aux._prep_ 這種怪格式，存進字庫後測驗選項會變一整坨。
   壞意思不存、當缺中文釋義；使用者手改過的豁免，不判定也不覆蓋。 */
function isBadMeaningZh(value, card) {
  if (card?._edited?.meaning_zh) return false;
  const s = String(value || "").trim();
  if (!s) return false; /* 空白是缺失，不是壞掉 */
  return s.length > 80
    || /aux\._prep_/i.test(s)
    || /[A-Za-z]{2,}\._[A-Za-z]+_/.test(s)
    || /(?:^|[\s/；;])(?:音標|例句|搭配詞|克漏字|原文)\s*[:：]/.test(s)
    || !/[一-鿿]/.test(s);
}
/* 中文意思開頭重複詞性標籤（v. 培養）本機拿掉；多詞性寫法
   （n. 書本；v. 預訂）後面還有詞性標籤的整串不動，避免刪掉意思。 */
const POS_LABEL = "(?:vt|vi|adj|adv|prep|conj|pron|phr|art|num|int|aux|v|n)\\.";
function stripMeaningPosLabel(value) {
  const s = String(value || "").trim();
  if (!s) return s;
  const m = s.match(new RegExp(`^${POS_LABEL}(?:\\s*[/／、]\\s*${POS_LABEL}|\\s+${POS_LABEL})*\\s*`, "i"));
  if (!m) return s;
  const rest = s.slice(m[0].length).trim();
  if (!rest || !/[一-鿿]/.test(rest)) return s;
  if (new RegExp(`[；;，,]\\s*${POS_LABEL}`, "i").test(rest)) return s;
  return rest;
}
const goodMeaningZh = (value, card) => {
  const s = String(value || "").trim();
  return s && !isBadMeaningZh(s, card) ? stripMeaningPosLabel(s) : "";
};
const meaningMissing = (card) => !card?._edited?.meaning_zh
  && (!String(card?.meaning_zh || "").trim() || isBadMeaningZh(card?.meaning_zh, card));
/* 詞性合理性檢查：AI 偶爾把整張卡塞進 pos（v./n. 統治 / 音標：... / 例句：...），
   字庫小字與測驗選項（中文意思＋詞性）會變一整坨。壞詞性不存、當缺詞性；
   使用者手改過的豁免。正常詞性 v.／n.／adj.／v./n.／phr. v. 都很短，不會誤殺。 */
function isBadPos(value, card) {
  if (card?._edited?.pos) return false;
  const s = String(value || "").trim();
  if (!s) return false; /* 空白是缺失，不是壞掉 */
  return s.length > 30
    || /aux\._prep_/i.test(s)
    || /[A-Za-z]{2,}\._[A-Za-z]+_/.test(s)
    || /(?:^|[\s/；;])(?:音標|例句|搭配詞|克漏字|原文)\s*[:：]/.test(s);
}
const goodPos = (value, card) => {
  const s = String(value || "").trim();
  return s && !isBadPos(s, card) ? s : "";
};
const posMissing = (card) => !card?._edited?.pos
  && (!String(card?.pos || "").trim() || isBadPos(card?.pos, card));
const SUPPLEMENT_REQUIRED = ["pos", "meaning_zh", "example_sentence", "cloze_sentence", "collocations"];
const supplementMissingFields = (card) => !card ? [...SUPPLEMENT_REQUIRED]
  : SUPPLEMENT_REQUIRED.filter((k) => k === "meaning_zh" ? meaningMissing(card)
    : k === "pos" ? posMissing(card)
    : !card._edited?.[k] && !String(card[k] || "").trim());
/* 補生成最小輸入：只送單字、原句錨點、已有詞性/中文與缺欄位，不送整張卡 */
function supplementMinimalInput(t, card, missing) {
  const input = { term: t.term, missing_fields: missing };
  const original = card?.original_sentence || t.context_original || "";
  if (original) input.context_original = original;
  const hint = goodMeaningZh(t.meaning_hint || "");
  if (hint && hint !== card?.meaning_zh) input.meaning_hint = hint;
  const keptPos = goodPos(card?.pos || "", card);
  if (keptPos && !missing.includes("pos")) input.pos = keptPos;
  const goodMeaning = goodMeaningZh(card?.meaning_zh || "", card);
  if (goodMeaning && !missing.includes("meaning_zh")) input.meaning_zh = goodMeaning;
  return input;
}
/* 補生成最小 schema：只宣告這批真的缺的欄位（+term 對卡），不綁整套字卡 */
function supplementMinimalSchema(inputs) {
  const fields = [...new Set(inputs.flatMap((x) => x.missing_fields || []))]
    .filter((k) => SUPPLEMENT_REQUIRED.includes(k));
  const props = { term: geminiStringSchema };
  for (const k of fields) props[k] = geminiStringSchema;
  return geminiObjectSchema({
    items: { type: "ARRAY", items: geminiObjectSchema(props, ["term", ...fields]) },
  }, ["items"]);
}
function ensureSupplementCtx() {
  const incomplete = state.extractedItems.filter((x) => String(x.term || "").trim()
    && (x._pending || supplementMissingFields(x).length));
  if (!incomplete.length) { showSupplementBar(false); return false; }
  const prev = state.supplementCtx;
  const prevCovers = prev && Array.isArray(prev.terms) && incomplete.every((x) =>
    prev.terms.some((t) => t._uid === x._uid && normTermKey(t.term) === normTermKey(x.term)));
  if (!prevCovers) {
    const terms = incomplete.map((x) => ({
      term: x.term, variants: [x.term],
      context_original: x.original_sentence || "",
      meaning_hint: goodMeaningZh(x.meaning_zh || "", x), _uid: x._uid,
    }));
    const cardRules = prev?.cardRules || state.lastCardRules || `你是一位專精台灣高中「學測英文」的考點分析助教。為下面每個單字/片語補齊完整單字卡，順序與輸入相同，不可漏、不可加。動詞一律原形，adj. 的 ed/ing 形容詞保留。${PLURAL_TERM_RULE}original_sentence 一律回空字串（原句由程式保留）。pos、meaning_zh、example_sentence、cloze_sentence、collocations 不可留空，例句與克漏字附中文翻譯。輸入若有 missing_fields，必須把那些欄位填好。ceec_level 輸出 Level 1~6 或常用片語，study_strategy 依分級填寫。請只回傳純 JSON：{"items":[{"term":"","base_term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","original_sentence":"","example_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"","secondary_meaning":"","polysemy":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":""}]}`;
    const fillOne = (gen) => {
      const genKey = normTermKey(gen.term);
      const idx = state.extractedItems.findIndex((x) => (x._pending || supplementMissingFields(x).length)
        && normTermKey(x.term) === genKey);
      if (idx < 0) return false;
      const cur = state.extractedItems[idx];
      const genMeaning = goodMeaningZh(gen.meaning_zh, cur);
      const keptMeaning = cur._edited?.meaning_zh ? cur.meaning_zh
        : (genMeaning || goodMeaningZh(cur.meaning_zh, cur));
      const keptPos = cur._edited?.pos ? cur.pos
        : (goodPos(gen.pos, cur) || goodPos(cur.pos, cur));
      const merged = { ...cur, ...gen, pos: keptPos, meaning_zh: keptMeaning, term: cur._edited?.term ? cur.term
        : normalizeTermCase(displayTerm(fixVerbBaseTerm(gen.term || cur.term, keptPos)), cur.original_sentence, keptMeaning),
        _selected: cur._selected, _uid: cur._uid, _edited: cur._edited, _pending: false };
      for (const key of Object.keys(cur)) {
        if (key.startsWith("_") || key === "term" || key === "meaning_zh" || key === "pos") continue;
        if (String(cur[key] ?? "").trim()) merged[key] = cur[key];
      }
      for (const key of Object.keys(cur._edited || {})) merged[key] = cur[key];
      applyCeecLevel(merged);
      if (!supplementMissingFields(merged).length) delete merged._genError;
      state.extractedItems[idx] = merged;
      updateExtractCardDom(idx);
      return true;
    };
    const missingTerms = () => terms.filter((t) => {
      const card = state.extractedItems.find((x) => x._uid === t._uid);
      return !!card && (card._pending || supplementMissingFields(card).length > 0);
    });
    const FIELD_LABELS = { pos: "詞性", meaning_zh: "中文釋義", example_sentence: "例句", cloze_sentence: "克漏字", collocations: "搭配詞" };
    const markMissing = (reason) => {
      state.extractedItems.forEach((cur, idx) => {
        const mf = supplementMissingFields(cur);
        if (cur._pending || mf.length) {
          cur._pending = false;
          cur._genError = `還缺${mf.map((k) => FIELD_LABELS[k] || k).join("、") || "內容"}：${reason}。單字與原句已保留，請按補生成。`;
          updateExtractCardDom(idx);
        }
      });
    };
    const supplementInput = (list) => list.map((t) => {
      const card = state.extractedItems.find((x) => x._uid === t._uid);
      return supplementMinimalInput(t, card, supplementMissingFields(card));
    });
    state.supplementCtx = { terms, cardRules, fillOne, missingTerms, supplementInput, markMissing,
      summaryBaseClean: prev?.summaryBaseClean || state.extractSummaryBase || "請確認大考分級後存入單字庫：" };
  }
  showSupplementBar(true);
  return true;
}

/* 補生成直接用補齊舊卡那套（backfillInput/backfillPrompt/backfill schema/
   mergeBackfill，10 張一批），範圍只限還沒放進字庫的待補卡
   （state.extractedItems 裡缺欄位的），不碰字庫裡的卡。 */
async function runSupplementGeneration() {
  if (aiBusy) { showToast("AI 進行中，請等它跑完或按取消"); return; }
  /* 辨識流程建的 ctx terms 沒有 _uid（靠 index 對卡），直接拿來找卡會全找不到、
     一張都沒送就跳「還有 N 張沒生成到」。按補生成前先確保 ctx 有 _uid 對應。 */
  ensureSupplementCtx();
  const ctx = state.supplementCtx;
  const btn = $("supplementBtn");
  if (!ctx || btn?.disabled) return;
  const missing = ctx.missingTerms();
  if (!missing.length) { showSupplementBar(false); return; }
  const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
  if (!apiKey) { showToast("請先設定並儲存 Gemini API Key"); return; }
  if (btn) { btn.disabled = true; btn.textContent = "補生成中…"; }
  beginAiOperation();
  const progress = startAiProgress("extractProgress", 15, [[0, "補生成中"]]);
  progress.phase(`補生成 ${missing.length} 張卡片中`, 15);
  let reason = "";
  const badMeaningTerms = [];
  const badPosTerms = [];
  /* 待補卡（還沒進字庫）就是這次範圍；先本機拆原文／例句，不送 AI */
  const cards = missing.map((t) => state.extractedItems.find((x) => x._uid === t._uid)
    || state.extractedItems.find((x) => normTermKey(x.term) === normTermKey(t.term)
      && (x._pending || supplementMissingFields(x).length))).filter(Boolean);
  for (const card of cards) {
    if (backfillNeeds(card).includes("split_sentence")) {
      const patch = localSplitPatch(card);
      if (patch) Object.assign(card, patch);
    }
  }
  const aiCards = cards.filter((c) => backfillNeeds(c).some((f) => f !== "split_sentence"));
  const batches = [];
  for (let i = 0; i < aiCards.length; i += 10) batches.push(aiCards.slice(i, i + 10));
  try {
    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const input = batch.map((c) => backfillInput(c, backfillNeeds(c)));
      let items = null;
      try {
        const data = await callGeminiJson(apiKey, [{ text: backfillPrompt(input, true) }],
          "gemini-3.5-flash-lite", { schema: "backfill", retryOnBadJson: false,
            onStatus: (t) => progress.note(t) });
        items = Array.isArray(data) ? data : (data.items || data.cards || data.results || []);
        if (!Array.isArray(items) || !items.length) items = null;
      } catch (e) { reason = friendlyGeminiError(e); }
      if (items) {
        const matched = matchBackfillItems(batch, items);
        batch.forEach((card, idx) => {
          const gen = matched[idx];
          if (!gen) return;
          if (backfillNeeds(card).includes("meaning_zh")
            && String(gen.meaning_zh || "").trim() && isBadMeaningZh(gen.meaning_zh, card)) {
            badMeaningTerms.push(card.term);
          }
          if (backfillNeeds(card).includes("pos")
            && String(gen.pos || "").trim() && isBadPos(gen.pos, card)) {
            badPosTerms.push(card.term);
          }
          const merged = mergeBackfill(card, gen);
          for (const [k, v] of Object.entries(merged.patch)) {
            if (k.startsWith("_")) continue;
            if (card._edited?.[k]) continue;
            if (k === "original_sentence" && String(card.original_sentence || "").trim()) continue;
            card[k] = v;
          }
          card._pending = false;
          applyCeecLevel(card);
          if (!supplementMissingFields(card).length) delete card._genError;
          const ci = state.extractedItems.findIndex((x) => x._uid === card._uid);
          if (ci >= 0) updateExtractCardDom(ci);
        });
      }
      if (b < batches.length - 1) await sleepMs(1000);
    }
  } catch (e) {
    reason = friendlyGeminiError(e);
  }
  const still = ctx.missingTerms();
  if (still.length) {
    const badParts = [];
    if (badMeaningTerms.length) badParts.push(`AI 回傳的中文意思異常，已擋下（${[...new Set(badMeaningTerms)].join("、")}）`);
    if (badPosTerms.length) badParts.push(`AI 回傳的詞性異常，已擋下（${[...new Set(badPosTerms)].join("、")}）`);
    if (badParts.length) {
      reason = badParts.join("；");
    } else if (!reason) reason = "AI 漏回這幾張";
    ctx.markMissing(reason);
    state.extractSummaryBase = ctx.summaryBaseClean
      + `（${still.map((t) => t.term).join("、")} 沒生成出來：${reason}）`;
    refreshExtractSummary();
    showSupplementBar(true);
    progress.fail();
    showToast(`還有 ${still.length} 張沒生成到，請按補生成，不要重按開始辨識`);
  } else {
    state.extractSummaryBase = ctx.summaryBaseClean;
    refreshExtractSummary();
    showSupplementBar(false);
    progress.done();
    showToast("補生成完成，卡片都完整了");
  }
  if (btn) { btn.textContent = "補生成"; }
  endAiOperation();
}

/* 辨識失敗一鍵換模型：只顯示按鈕，使用者按了才換模型重跑，不自動換 */
function showQuickSwitchBar(err, failedModelId) {
  const anchor = $("extractSummary");
  if (!anchor) return;
  let bar = $("quickSwitchModelBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "quickSwitchModelBar";
    bar.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;";
    anchor.insertAdjacentElement("afterend", bar);
  }
  const canSwitch = err && state.selectedBlob && !err.isCancelled && !isFatalKeyErr(err)
    && !/請先設定/.test(String(err.message || ""));
  if (!canSwitch) { bar.innerHTML = ""; bar.classList.add("hidden"); bar.style.display = "none"; return; }
  bar.innerHTML = "";
  Object.keys(MODEL_INFO).filter((id) => id !== failedModelId).forEach((id) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-outline btn-sm";
    b.textContent = `改用 ${MODEL_INFO[id].label} 再試`;
    b.addEventListener("click", () => {
      document.querySelector(`.model-choice[data-model="${id}"]`)?.click();
      bar.classList.add("hidden"); bar.style.display = "none";
      runExtraction();
    });
    bar.appendChild(b);
  });
  bar.classList.remove("hidden");
  bar.style.display = "flex";
}

async function runExtraction() {
  if (aiBusy) { showToast("AI 進行中，請等它跑完或按取消"); return; }
  if (!state.selectedBlob) return;
  const btn = $("extractBtn");
  btn.disabled = true;
  btn.textContent = "壓縮並辨識筆記中...";
  const imgCount = state.selectedBlobs && state.selectedBlobs.length ? state.selectedBlobs.length : 1;
  const wordListMode = state.captureMode === "wordlist";
  state.suspiciousUids = [];
  state.verifyDone = false;
  state.extractSummaryBase = "";
  state.supplementCtx = null;
  showSupplementBar(false);
  showQuickSwitchBar(null, state.extractModel);
  beginAiOperation();
  const progress = startAiProgress("extractProgress", imgCount > 1 ? 20 : 12, [
    [0, "上傳圖片中"], [0.15, wordListMode ? "第一段：抓全部單字中" : "第一段：抓標記單字中"], [0.95, "快好了"],
  ]);

  try {
    const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
    if (!apiKey) throw new Error("請先設定並儲存 Gemini API Key");
    const rawBlobs = state.selectedBlobs && state.selectedBlobs.length ? state.selectedBlobs : [state.selectedBlob];
    state.currentImageDataUrls = [];
    for (const rawBlob of rawBlobs) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(reader.result || ""));
        reader.addEventListener("error", () => resolve(""));
        reader.readAsDataURL(rawBlob);
      });
      state.currentImageDataUrls.push(dataUrl);
    }
    state.currentImageDataUrl = state.currentImageDataUrls[0] || "";
    const customHint = ($("customHintInput")?.value || "").trim();

    /* 第一段：只抓單字清單（快）。訂正辨識只抓紅筆/螢光筆標記；單字清單辨識抓全部英文單字 */
    const twoPages = rawBlobs.length > 1 ? "這次有兩張照片，請合併看，同一個單字不要重複列。" : "";
    const jsonTail = `${customHint ? `\n使用者額外補充提示：${customHint}\n` : ""}\n請只回傳純 JSON（每個項目的 context_original 都必填照片原句，真的沒有句子才准空字串）：{"summary":"...","items":[{"term":"","meaning_hint":"","context_original":""}]}`;
    const stage1Prompt = wordListMode
      ? `你是一位專精台灣高中「學測英文」的筆記整理助教。這一段只做一件事：把照片中所有的英文單字/片語全部列出來，不要生成卡片內容。這是單字清單照片（手寫或印刷的單字表），不管有沒有標記、什麼筆寫的，全部都要抓。
${twoPages}規則：
1. **圖中每一個英文單字/片語都要抓（最高優先級，絕對不可遺漏）**：逐行由上到下掃描整張，包含邊欄與空白處；先數總數，列出數量必須對上，對不上重新掃描補齊。旁邊的中文翻譯/筆記不要當成單字抓，但可放進 meaning_hint。編號、頁碼、標題裡的英文也抓；同一個字重複出現只列一次。
2. **動詞一律原形**：took/taking/taken/takes→take，went/gone→go；片語動詞也原形，took off→take off，保留搭配結構（如 take ... into account）。**ed/ing 形容詞保留**（interested、interesting、bored、tired），只有動詞才還原。${PLURAL_TERM_RULE}**片語裡的所有格 my/your/his/her/its/our/their 一律改成 one's**（do his best→do one's best）；但所有格是固定用法、改成 one's 會不通的，保留原樣。
3. 每個項目附：meaning_hint（字旁中文意思，沒有就空字串）、**context_original（必填）**：清單旁邊若有包含該字/片語的例句句，必須把那一整句照抄進來，不要改寫、不要只抄半句；**只有照片真的沒有任何句子（純單字表）才准空字串**。禁止偷懶全部給空字串，禁止自己編例句冒充原文。
4. 完全沒有英文單字時回傳空陣列並在 summary 說明。
${jsonTail}`
      : `你是一位專精台灣高中「學測英文」的筆記整理助教。這一段只做一件事：把照片中被標記的單字/片語全部列出來，不要生成卡片內容。
${rawBlobs.length > 1 ? "這次有兩張照片，是同一大題分成的兩頁，請合併看，跨頁文章與標記連起來理解，同一個單字不要重複列。" : ""}規則：
1. **只有紅筆標記或任何顏色螢光筆標注的單字或片語才抓，而且一定要全部抓出來（最高優先級，絕對不可遺漏）**：紅筆直接畫在字上的底線、圈字、星號、紅筆手寫英文／中文筆記都要抓；**不管什麼顏色的螢光筆（黃、粉、綠、藍、橘等）畫線、圈起來、塗亮／塗底色也全部抓**；**就算整張只有螢光筆、完全沒有紅筆，也要全抓，不可回傳空清單**。**鉛筆是灰色細線、黑筆是黑色、藍筆是深藍色，這些畫的底線、圈字、手寫都不算標記，不要抓；抓之前先確認顏色：只有鮮紅色的紅筆或半透明亮色的螢光筆才抓。字同時有鉛筆和螢光筆的要抓，只有鉛筆/黑筆的不抓**（例如只有鉛筆底線的 rankings 不要抓）；沒有紅筆/螢光筆標記的普通印刷單字不要抓。**防漏抓掃描流程**：先數出所有紅筆與螢光筆標記總數，再由上到下逐行掃描整張——包含文章、題目、**選項區（A/B/C/D 每個選項）**、邊欄與空白處——逐一列出；**列出數量必須與標記總數對上，對不上重新掃描補齊**。塗一半、顏色淡、被陰影蓋住也算；不確定時，紅筆/螢光筆的寧可多抓不要漏，鉛筆/黑筆的不要抓。一頁可能近二十個標記，不可只挑幾個。
1b. **只抓被標記的部分，不可擴大**：term 只能是被紅筆/螢光筆直接標到的字或片語本身，不要把前後沒被標到的字一起抓進來（例如只有 deal 被塗亮，term 就是 deal，不可寫成 a great deal of effort）。**箭頭、打勾、圈選項字母（A/B/C/D）、刪除線或任何只是穿過/碰到某個字的線條，都不算標記那個字**——只有底線、圈字、塗亮直接作用在字上才算；被箭頭或打勾碰到但本身沒有底線/圈/塗亮的字不要抓。
2. **動詞一律原形**：took/taking/taken/takes→take，went/gone→go；片語動詞也原形，took off→take off，保留搭配結構（如 take ... into account）。**ed/ing 形容詞保留**（interested、interesting、bored、tired），只有動詞才還原。${PLURAL_TERM_RULE}**片語裡的所有格 my/your/his/her/its/our/their 一律改成 one's**（do his best→do one's best）；但所有格是固定用法、改成 one's 會不通的，保留原樣。
3. 每個項目附：meaning_hint（字旁手寫中文意思，沒有就空字串）、**context_original（必填）**：原文只抓文章/題幹裡的完整句子照抄，不要改寫、不要只抄半句；同一句有好幾個標記字時，每個字都附同一句。**正確答案選項是單字/片語時，要填回文章/題幹的空格句，那句才是原文；找不到題幹句才用選項本身。克漏字、文意選填都把正確答案填回文章句。篇章結構選項是完整句子、單字在句中，可以用那句當原文。閱讀題目句可當原文；表格/對話抓包含單字的完整行句；跨頁只抓看得到的部分，不編造。錯誤選項、單字清單/詞彙表不能當原文；純單字表沒有原文就空字串。**禁止偷懶全部給空字串，禁止自己編例句冒充原文。
4. 完全沒有紅筆或螢光筆標記時回傳空陣列並在 summary 說明。
${jsonTail}`;
    /* 第一段抓字：只用使用者手選的模型，失敗就停，不自動換。
       選 Gemini 3.5 Flash Lite 時用原圖上半/下半切圖＋整張管線。 */
    const chosenModel = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"].includes(state.extractModel) ? state.extractModel : "gemini-3.5-flash-lite";
    const wantLite = chosenModel === "gemini-3.5-flash-lite";
    const verifyCrops = []; /* 原色切圖留給核對用（只有 Lite 才切圖） */
    const photoGroups = [];
    for (let i = 0; i < state.currentImageDataUrls.length; i++) {
      const wholeData = String(state.currentImageDataUrls[i] || "").split(",")[1] || "";
      const whereWhole = rawBlobs.length > 1 ? `第 ${i + 1} 張照片的` : "";
      const liteJobs = [];
      let sections = [];
      if (wantLite) {
        try {
          sections = await cropImageSections(state.originalBlobs?.[i] || rawBlobs[i]);
        } catch (e) {
          sections = [wholeData];
        }
        sections.forEach((data) => { if (data) verifyCrops.push(data); });
      }
      if (wantLite && wholeData) {
        liteJobs.push(async () => ({ ...(await callGeminiJson(apiKey, [
          { text: `這是${whereWhole}整張照片，抓整張所有${wordListMode ? "英文單字" : "標記"}。\n` + stage1Prompt },
          { inline_data: { mime_type: rawBlobs[i].type || "image/jpeg", data: wholeData } },
        ], "gemini-3.5-flash-lite", { onStatus: (t) => progress.note(t) })), _fromWhole: true, _photoIndex: i }));
      }
      sections.forEach((data, si) => {
        if (!data) return;
        const where = rawBlobs.length > 1 ? `第 ${i + 1} 張照片的` : "";
        const part = sections.length > 1 ? `這是${where}${["上半", "下半"][si] || ""}區塊（與另一區塊有重疊），只抓這個區塊裡看得到的${wordListMode ? "英文單字" : "標記"}。\n` : "";
        liteJobs.push(async () => ({ ...(await callGeminiJson(apiKey, [
          { text: part + stage1Prompt },
          { inline_data: { mime_type: "image/jpeg", data } },
        ], "gemini-3.5-flash-lite", { onStatus: (t) => progress.note(t) })), _fromWhole: false, _photoIndex: i }));
      });
      photoGroups.push({
        wholeData,
        mime: rawBlobs[i].type || "image/jpeg",
        whereWhole,
        liteJobs,
      });
    }
    const extractModels = [];
    const extractFailures = []; /* {label, reason, err} 逐一記錄，畫面要講清楚為什麼失敗 */
    let sectionResults = [];
    if (!wantLite) {
      /* Hydrogen / 3.8：不管 1 張或 2 張照片，合併成同一次請求，省一次額度 */
      const groups = photoGroups.filter((g) => g.wholeData);
      if (groups.length) {
        const label = modelLabel(chosenModel);
        try {
          progress.note(`用 ${label} 抓字中…`);
          const prefix = groups.length > 1
            ? `這次有兩張照片（依序為第 1 張、第 2 張），請合併抓整張所有${wordListMode ? "英文單字" : "標記"}。\n`
            : `這是整張照片，抓整張所有${wordListMode ? "英文單字" : "標記"}。\n`;
          const dataStrong = await callGeminiJson(apiKey, [
            { text: prefix + stage1Prompt },
            ...groups.map((g) => ({ inline_data: { mime_type: g.mime, data: g.wholeData } })),
          ], chosenModel, { thinkingLevel: "medium", onStatus: (t) => progress.note(t) });
          if (!dataStrong || !Array.isArray(dataStrong.items)) throw new Error(`${label} 回傳格式不正確`);
          sectionResults.push({ status: "fulfilled", value: dataStrong });
          extractModels.push(label);
        } catch (e) {
          e = tagAiError(e, { model: e.model || chosenModel });
          extractFailures.push({ label, reason: friendlyGeminiError(e), err: e });
          if (isFatalKeyErr(e)) throw e; /* Key 壞了換模型也沒用，立刻停，不浪費額度 */
          /* 手選模型只用那個，失敗就停，不自動換 */
        }
      }
      progress.note("");
    } else {
      for (const group of photoGroups) {
        extractModels.push("Gemini 3.5 Flash Lite");
        /* Lite 抓字逐塊送出、間隔 1.5 秒；失敗重試只限每分鐘限流／壞 JSON／空回應，
           Key 錯誤／每日額度用完／403/404 立刻停，不再送後面的區塊 */
        const liteResults = await runBatchesLimited(group.liteJobs, (job) => job(),
          { concurrency: 1, intervalMs: 1500, modelName: "gemini-3.5-flash-lite",
            onStatus: (t) => progress.note(t),
            retryOnceIf: (e) => isPerMinuteQuotaErr(e) || e?.isBadJson || e?.isEmptyResponse });
        sectionResults.push(...liteResults);
        progress.note("");
        if (liteResults.some((r) => r.status === "rejected" && isStopAllErr(r.reason))) break;
      }
    }
    const allStrong = extractModels.length > 0 && extractModels.every((m) => m !== "Gemini 3.5 Flash Lite");
    const extractModelLabel = [...new Set(extractModels)].join("＋");
    const okSections = sectionResults.filter((r) => r.status === "fulfilled");
    if (!okSections.length) {
      let liteErr = sectionResults.find((r) => r.status === "rejected")?.reason;
      if (liteErr && !extractFailures.some((f) => f.label.includes("Lite"))) {
        liteErr = tagAiError(liteErr, { model: liteErr.model || "gemini-3.5-flash-lite" });
        extractFailures.push({ label: "Gemini 3.5 Flash Lite", reason: friendlyGeminiError(liteErr), err: liteErr });
      }
      const lines = extractFailures.length
        ? extractFailures.map((f) => `・${f.reason}`).join("\n")
        : "・沒有抓到結果，請換一張照片再試。";
      const firstErr = extractFailures.find((f) => f.err)?.err;
      throw tagAiError(new Error(`辨識失敗，原因如下：\n${lines}`), {
        isDetailedList: true,
        status: firstErr?.status, code: firstErr?.code, model: firstErr?.model || chosenModel,
      });
    }
    const failureNote = extractFailures.length
      ? `（部分照片抓字失敗：${extractFailures.map((f) => f.reason).join("；")}）`
      : "";
    const failedSections = sectionResults.length - okSections.length;
    /* 去重只認拼字完全相同（大小寫、空格、片語省略號不算差別）；
       beside/besides、concern/concerning 是不同字，不合併。 */
    const normTermKey = (t) => String(t || "").trim().toLowerCase()
      .replace(/[.\u2026]+/g, " ")
      .replace(/[^a-z0-9'\- ]+/g, " ")
      .replace(/\s+/g, " ").trim();
    /* 顯示寫法統一：片語型態一律用 ... 連接（如 put...away） */
    const displayTerm = (t) => String(t || "").trim()
      .replace(/\s*[.\u2026]{2,}\s*/g, "...")
      .replace(/\s+/g, " ");
    /* 原文程式檢查（訂正辨識）：只是選項標籤行或清單一行就清掉，完整句子不誤刪 */
    const cleanContextOriginal = (raw, term) => {
      let t = String(raw || "").trim();
      if (!t || wordListMode) return t;
      const label = t.match(/^(?:\([A-Da-d]\)|[A-Da-d][.)、:：])\s+(.+)$/);
      if (label) t = label[1].trim();
      const enWords = (t.match(/[A-Za-z][A-Za-z'\-]*/g) || []).length;
      const hasChinese = /[\u4e00-\u9fff]/.test(t);
      if (t.toLowerCase() === String(term || "").trim().toLowerCase()) return "";
      if (hasChinese && enWords <= 4) return ""; /* 清單一行：單字＋中文 */
      if (enWords <= 3 && !/[.!?]$/.test(t)) return ""; /* 選項單字/片語本身 */
      return t;
    };
    const stage1 = { summary: "", items: [] };
    const seenTerms = new Map(); /* key -> item；切圖新字插入會移動位置，不能存 index */
    const anchorPhotoByKey = new Map(); /* key -> 首次出現／插入的照片；上一張的同名重複字不當這一張的錨點 */
    for (const r of okSections) {
      const fromWhole = !!r.value._fromWhole;
      const photoIndex = Number.isInteger(r.value._photoIndex) ? r.value._photoIndex : -1;
      const isLiteCrop = wantLite && !fromWhole;
      const countedInSection = new Set();
      const entries = [];
      for (let x of (r.value.items || [])) {
        if (!x || !String(x.term || "").trim()) continue;
        x = { ...x, context_original: cleanContextOriginal(x.context_original, x.term) };
        const key = normTermKey(x.term);
        if (!key) continue;
        const form = normalizeTermCase(displayTerm(x.term), x.context_original, x.meaning_hint);
        entries.push({ x, key, form });
      }
      let lastAnchorKey = "";
      entries.forEach(({ x, key, form }, entryIndex) => {
        if (!seenTerms.has(key)) {
          const item = { ...x, term: form, variants: [form], hitCount: 1, fromWhole,
            _wholeContext: fromWhole ? x.context_original || "" : "",
            _wholeMeaning: fromWhole ? x.meaning_hint || "" : "" };
          /* 整張／強模型維持 append 當順序骨架；Lite 切圖新字依同照片前後錨點插入，
             讓「局部出現，請確認」的字照照片順序穿插，不全擠在最後。 */
          let insertAt = stage1.items.length;
          if (isLiteCrop && lastAnchorKey && seenTerms.has(lastAnchorKey)) {
            const anchorIdx = stage1.items.indexOf(seenTerms.get(lastAnchorKey));
            if (anchorIdx >= 0) insertAt = anchorIdx + 1;
          } else if (isLiteCrop) {
            const nextAnchor = entries.slice(entryIndex + 1)
              .find((e) => seenTerms.has(e.key) && anchorPhotoByKey.get(e.key) === photoIndex);
            if (nextAnchor) {
              const anchorIdx = stage1.items.indexOf(seenTerms.get(nextAnchor.key));
              if (anchorIdx >= 0) insertAt = anchorIdx;
            }
          }
          stage1.items.splice(insertAt, 0, item);
          seenTerms.set(key, item);
          anchorPhotoByKey.set(key, photoIndex);
          countedInSection.add(key);
          lastAnchorKey = key;
        } else {
          const prev = seenTerms.get(key);
          const idx = stage1.items.indexOf(prev);
          const variants = prev.variants || [prev.term];
          if (!variants.some((v) => v.toLowerCase() === form.toLowerCase())) variants.push(form);
          const dotted = variants.find((v) => v.includes("..."));
          const keepTerm = dotted || [...variants].sort((a, b) => a.length - b.length)[0];
          const wholeContext = prev._wholeContext || (fromWhole ? x.context_original || "" : "");
          const wholeMeaning = prev._wholeMeaning || (fromWhole ? x.meaning_hint || "" : "");
          const merged = {
            ...prev,
            term: keepTerm,
            variants,
            hitCount: (prev.hitCount || 1) + (countedInSection.has(key) ? 0 : 1),
            fromWhole: !!prev.fromWhole || fromWhole,
            _wholeContext: wholeContext,
            _wholeMeaning: wholeMeaning,
            meaning_hint: wholeMeaning || prev.meaning_hint || x.meaning_hint || "",
            context_original: wholeContext || prev.context_original || x.context_original || "",
          };
          stage1.items[idx] = merged;
          seenTerms.set(key, merged);
          countedInSection.add(key);
          if (anchorPhotoByKey.get(key) === photoIndex) lastAnchorKey = key;
        }
      });
    }
    stage1.summary = stage1.items.length
      ? `共辨識出 ${stage1.items.length} 個單字（${extractModelLabel} 抓字），請確認大考分級後存入單字庫：` + failureNote + (failedSections ? `（${failedSections} 個區塊辨識失敗，結果可能不完整）` : "")
      : "";
    const terms = stage1.items;
    if (!terms.length) {
      state.extractedItems = [];
      $("extractSummary").textContent = (wordListMode ? "沒有抓到英文單字，請確認照片中有單字清單。" : "沒有抓到標記單字，請確認照片中有紅筆或螢光筆標注。") + (failedSections ? `（${failedSections} 個區塊辨識失敗，結果可能不完整）` : "");
      renderExtractedItems();
      progress.done();
      showToast(wordListMode ? "沒有抓到英文單字" : "沒有抓到標記單字");
      return;
    }

    /* 第一段完成：先把全部單字列出來，第二段逐批把內容填進去 */
    terms.forEach((t) => { if (isBadMeaningZh(t.meaning_hint || "")) t.meaning_hint = ""; });
    state.extractedItems = terms.map((t, ti) => applyCeecLevel({ term: t.term, meaning_zh: goodMeaningZh(t.meaning_hint || ""), original_sentence: t.context_original || "", _selected: true, _pending: true, _uid: ti, _localOnly: wantLite && okSections.some((r) => r.value._fromWhole) && !t.fromWhole && t.hitCount === 1 }));
    terms.forEach((t) => { delete t.hitCount; delete t.fromWhole; delete t._wholeContext; delete t._wholeMeaning; });
    $("extractSummary").textContent = `已抓到 ${terms.length} 個單字（${extractModelLabel} 抓字），卡片內容生成中…`;
    renderExtractedItems();

    /* 第二段：分批逐批生成完整卡片，完成一批就填一批 */
    progress.phase(`第二段：生成 0/${terms.length} 張卡片中`, 15);
    const cardRules = `你是一位專精台灣高中「學測英文」的考點分析助教。為下面每個單字/片語生成完整單字卡，順序與輸入相同，不可漏、不可加。
規則：
1. **動詞一律輸出原形（base form），不可保留原句或 variants 的變化形**：不論原句或 variants 是過去式、過去分詞、現在分詞或第三人稱單數，term 都要寫原形，例如 assigned→assign、took/taking/taken/takes→take、went/gone→go；片語中的動詞也用原形，例如 took off→take off、looked forward to→look forward to（保留完整搭配結構，如 take ... into account）。variants 只是同一個字在不同區塊抓到的寫法變形，用來判斷是哪個字，不是 term 的候選寫法。**例外：詞性判定為 adj. 的 ed/ing 形容詞保留原樣**（interested、interesting、bored、tired），只有詞性是動詞（v.）時才還原；被動用法裡的過去分詞仍是動詞，要還原原形。${PLURAL_TERM_RULE}meaning_hint 是使用者手寫中文，有的話整理後作為 meaning_zh 核心解釋；handwritten_note 補充注意點（搭配、用法、陷阱、常考提醒），不要重複中文意思。
2. original_sentence 一律回空字串：照片原句由程式直接保留，不用你填，也不可改寫。example_sentence 放一句學測常考例句並附中文翻譯（格式「例句（翻譯）」），不可留空。不要加「原文：」「例句：」前綴。cloze_sentence 把補充例句目標字換成 _____ 並附完整中文翻譯。pos、meaning_zh、example_sentence、cloze_sentence、collocations 不可留空。輸入若有 missing_fields，代表補生成，必須把那些欄位填好。
3. ceec_level 輸出 Level 1~6 或常用片語；study_strategy：Level 1/2「基礎必熟」、Level 3/4「必須會拼寫（應付中譯英與作文）」、Level 5/6「閱讀看懂即可」、常用片語「必須會拼寫與介系詞搭配」。
4. secondary_meaning 熟詞僻義有就寫；polysemy 單字片語都檢查一字多義最多3個（單字標詞性如「n. 書本；v. 預訂」，片語直接列意思），只有一義留空，不與 meaning_zh/secondary_meaning 重複。
5. word_family、synonyms 依「英文 詞性 中文」；confusable_words 若有形近或易混淆字，依「英文 (詞性) 中文：補充例句（中文翻譯）」列出對比，用 vs. 分隔，每個易混淆字都要附一句補充例句（例如 adapt (v.) 適應：We must adapt to change.（我們必須適應改變。） vs. adopt (v.) 領養、採用：They decided to adopt a dog.（他們決定領養一隻狗。））；沒有易混淆字留空。collocations 1-3組依「英文搭配詞 中文」；適合作文替換設 is_essay_vocab=true 並給 essay_template 附中文翻譯，否則 false 且空字串。
請只回傳純 JSON：{"items":[{"term":"","base_term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","original_sentence":"","example_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"","secondary_meaning":"","polysemy":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":""}]}`;
    let doneCount = 0;
    let failedBatches = 0;
    let lastGenErr = "";
    /* 必要欄位：缺了就不算完成，會補生成。熟詞僻義、易混淆等可 legitimately 空，不列入。 */
    const REQUIRED_CARD_FIELDS = ["pos", "meaning_zh", "example_sentence", "cloze_sentence", "collocations"];
    const cardMissingFields = (card) => !card ? [...REQUIRED_CARD_FIELDS]
      : REQUIRED_CARD_FIELDS.filter((k) => k === "meaning_zh" ? meaningMissing(card)
        : k === "pos" ? posMissing(card)
        : !card._edited?.[k] && !String(card[k] || "").trim());
    const badMeaningTerms = [];
    const badPosTerms = [];
    const fillOne = (gen) => {
      const genKey = normTermKey(gen.term);
      const idx = state.extractedItems.findIndex((x) => (x._pending || cardMissingFields(x).length)
        && (normTermKey(x.term) === genKey
        || (terms[x._uid]?.variants || []).some((v) => normTermKey(v) === genKey)));
      if (idx < 0) return false; /* 對不上就當缺卡，不亂塞到別張 */
      const cur = state.extractedItems[idx];
      const wasPending = !!cur._pending;
      if (String(gen.meaning_zh || "").trim() && isBadMeaningZh(gen.meaning_zh, cur)) {
        badMeaningTerms.push(cur.term);
      }
      if (String(gen.pos || "").trim() && isBadPos(gen.pos, cur)) {
        badPosTerms.push(cur.term);
      }
      const genMeaning = goodMeaningZh(gen.meaning_zh, cur);
      const keptMeaning = cur._edited?.meaning_zh ? cur.meaning_zh
        : (genMeaning || goodMeaningZh(cur.meaning_zh, cur)
          || goodMeaningZh(terms[cur._uid]?.meaning_hint || ""));
      /* 採用第二段依原句判斷的寫法；使用者已手改過 term 就保留手改的 */
      const keptPos = cur._edited?.pos ? cur.pos
        : (goodPos(gen.pos, cur) || goodPos(cur.pos, cur));
      const chosenTerm = (!cur._edited?.term && genKey && genKey === normTermKey(cur.term))
        ? normalizeTermCase(displayTerm(fixVerbBaseTerm(gen.term, keptPos, terms[cur._uid]?.variants)), cur.original_sentence || terms[cur._uid]?.context_original, keptMeaning) : cur.term;
      const merged = { ...cur, ...gen, pos: keptPos, meaning_zh: keptMeaning, term: chosenTerm, _selected: cur._selected };
      /* 已有內容不被空白或新生成覆蓋；原句由程式保留，生成只能補空白 */
      for (const key of Object.keys(cur)) {
        if (key.startsWith("_") || key === "term" || key === "meaning_zh" || key === "pos") continue;
        /* 只補空白：已有內容（含原句）不被生成／補生成覆蓋 */
        if (String(cur[key] ?? "").trim()) merged[key] = cur[key];
      }
      if (!String(merged.original_sentence || "").trim()) {
        merged.original_sentence = terms[cur._uid]?.context_original || gen.original_sentence || "";
      }
      applyCeecLevel(merged);
      for (const key of Object.keys(cur._edited || {})) merged[key] = cur[key];
      merged._edited = cur._edited;
      merged._pending = false;
      if (!cardMissingFields(merged).length) delete merged._genError;
      merged._uid = cur._uid;
      state.extractedItems[idx] = merged;
      updateExtractCardDom(idx);
      if (wasPending) {
        doneCount++;
        progress.phase(`第二段：生成 ${doneCount}/${terms.length} 張卡片中`, 15);
      }
      return true;
    };
    /* 一次生成全部單字，串流逐張填入；缺卡或缺必要欄位都算未完成 */
    const missingTerms = () => terms.filter((t, ti) => {
      const card = state.extractedItems.find((x) => x._uid === ti);
      return !!card && (card._pending || cardMissingFields(card).length > 0);
    });
    const FIELD_LABELS = { pos: "詞性", meaning_zh: "中文釋義", example_sentence: "例句", cloze_sentence: "克漏字", collocations: "搭配詞" };
    /* 缺漏標記：通知哪幾張、缺什麼，顯示紅字＋「補生成」按鈕，不自動補 */
    const markMissing = (reason) => {
      state.extractedItems.forEach((cur, idx) => {
        const missingFields = cardMissingFields(cur);
        if (cur._pending || missingFields.length) {
          cur._pending = false;
          cur._genError = `還缺${missingFields.map((k) => FIELD_LABELS[k] || k).join("、") || "內容"}：${reason}。單字與原句已保留，請按補生成。`;
          updateExtractCardDom(idx);
        }
      });
    };
    const supplementInput = (list) => list.map((t) => {
      const ti = terms.indexOf(t);
      const card = state.extractedItems.find((x) => x._uid === ti);
      return supplementMinimalInput(t, card, cardMissingFields(card));
    });
    /* 每批 5 張、逐批生成，串流逐張填入畫面；缺卡或缺必要欄位算未完成 */
    let streamErr = null;
    let streamReason = "";
    const genBatches = [];
    for (let i = 0; i < terms.length; i += 5) genBatches.push(terms.slice(i, i + 5));
    const genResults = await runBatchesLimited(genBatches, (batch) =>
      callGeminiJsonStream(apiKey, [{ text: cardRules + "\n輸入清單：" + JSON.stringify(batch) }], fillOne,
        { onStatus: (t) => progress.note(t) }),
      { concurrency: 1, intervalMs: 1500, retryPerMinuteOnce: true, modelName: "gemini-3.5-flash-lite",
        onStatus: (t) => progress.note(t) });
    for (const r of genResults) {
      if (r.status === "rejected") {
        if (!streamErr || r.reason?.isCancelled) streamErr = r.reason;
        streamReason = friendlyGeminiError(streamErr);
      } else if (r.value.finishReason === "MAX_TOKENS") streamReason = streamReason || "AI 回傳太長被截斷";
      else if (r.value.finishReason === "SAFETY" || r.value.finishReason === "RECITATION") streamReason = streamReason || "AI 沒有回傳完整內容（被安全機制擋下）";
      else if (r.value.skipped) streamReason = streamReason || `有 ${r.value.skipped} 張回傳格式壞掉或對不上單字`;
    }
    const badParts = [];
    if (badMeaningTerms.length) badParts.push(`AI 回傳的中文意思異常，已擋下（${[...new Set(badMeaningTerms)].join("、")}）`);
    if (badPosTerms.length) badParts.push(`AI 回傳的詞性異常，已擋下（${[...new Set(badPosTerms)].join("、")}）`);
    if (badParts.length && missingTerms().length) {
      streamReason = badParts.join("；");
    } else if (!streamReason && missingTerms().length) streamReason = "AI 漏回了這幾張";
    /* 生成完檢查缺漏：通知哪幾張、缺什麼，顯示「補生成」按鈕，
       不自動一直補、不讓使用者乾等；使用者按了才補。 */
    state.lastCardRules = cardRules;
    state.supplementCtx = {
      terms, cardRules, fillOne, missingTerms, supplementInput, markMissing,
      summaryBaseClean: stage1.summary || "已完成辨識，請確認大考分級後存入單字庫：",
    };
    if (missingTerms().length) {
      failedBatches = 1;
      lastGenErr = streamReason || friendlyGeminiError(streamErr);
      markMissing(lastGenErr);
      stage1.summary = (stage1.summary || "")
        + `（${missingTerms().map((t) => t.term).join("、")} 沒生成出來：${lastGenErr}）`;
      showSupplementBar(true);
    } else {
      showSupplementBar(false);
    }
    /* 核對（只限訂正辨識）：生成完成後才跑，不搶生成額度，逐個檢查是否真的有紅筆/螢光筆標記。
       只提醒、不刪除、不取消勾選；失敗就默默跳過，不擋生成。 */
    if (!wordListMode && !allStrong && !streamErr?.isCancelled) {
      const verifyPrompt = `你是核對員。附圖是同一張照片切成的上/中/下放大區塊（有重疊）。下面清單是辨識出的單字，請逐個在圖裡找到每個字，檢查它有沒有被紅筆或螢光筆標記。只要清單裡有字沒被標記，就列出來。
標記算：螢光筆塗在字上、紅筆底線、紅筆圈字。
不算：只有鉛筆/黑筆/藍筆、紅筆箭頭穿過、字底下的紅筆手寫字（那可能是下方單字的註解）、旁邊的字被塗但這個字沒塗。
清單：${JSON.stringify(terms.map((t) => ({ term: t.term, variants: t.variants || [t.term] })))}
請只回傳純 JSON：{"suspicious":["沒被標記的字"]}，全部有標記就回傳 {"suspicious":[]}。`;
      progress.phase("核對標記中", 15);
      try {
        const data = await callGeminiJson(apiKey, [
        { text: verifyPrompt },
        ...(verifyCrops.length
          ? verifyCrops.map((data) => ({ inline_data: { mime_type: "image/jpeg", data } }))
          : state.currentImageDataUrls.map((u, i) => ({ inline_data: { mime_type: rawBlobs[i].type || "image/jpeg", data: String(u || "").split(",")[1] || "" } }))),
        ], "gemini-3.5-flash-lite", { schema: "verify", timeoutMs: 20000, maxBusyRetries: 0 });
        const bad = Array.isArray(data?.suspicious) ? data.suspicious : [];
        const uids = [];
        for (const name of bad) {
          const key = normTermKey(name);
          const ti = terms.findIndex((t) => normTermKey(t.term) === key
            || (t.variants || []).some((v) => normTermKey(v) === key));
          if (ti >= 0 && !uids.includes(ti)) uids.push(ti);
        }
        state.suspiciousUids = uids;
        state.verifyDone = true;
        refreshExtractSummary();
      } catch (e) { if (e?.isCancelled) throw e; /* 核對失敗默默跳過，保留原提醒 */ }
    }
    state.extractSummaryBase = stage1.summary || "已完成辨識，請確認大考分級後存入單字庫：";
    refreshExtractSummary();
    progress.done();
    showToast(failedBatches ? `抓出 ${state.extractedItems.length} 個單字，抓字已完成，請按補生成，不要重按開始辨識` : `抓出 ${state.extractedItems.length} 個筆記單字`);
  } catch (err) {
    try { progress.fail(); } catch (_) {}
    err = tagAiError(err, { model: err?.model || state.extractModel });
    addDebugLog({ model: err.model || state.extractModel, status: err.status || "-", ms: "-", error: err.message, stack: stackLines(err) });
    const reason = friendlyGeminiError(err);
    try { const summaryEl = $("extractSummary"); if (summaryEl) summaryEl.textContent = reason; } catch (_) {}
    try { showQuickSwitchBar(err, err?.model || state.extractModel); } catch (_) {}
    showToast("辨識失敗，原因寫在右邊「確認單字」區");
  } finally {
    try { btn.textContent = "開始辨識單字與考點"; } catch (_) {}
    try { endAiOperation(); } catch (_) {}
  }
}

async function saveBatchCards() {
  const SAVE_REQUIRED = [["pos","詞性"],["meaning_zh","中文釋義"],["example_sentence","例句"],["cloze_sentence","克漏字"],["collocations","搭配詞"]];
  const missingOf = (x) => SAVE_REQUIRED.filter(([k]) => k === "meaning_zh" ? meaningMissing(x)
    : k === "pos" ? posMissing(x)
    : !x._edited?.[k] && !String(x[k] || "").trim()).map(([,label]) => label);
  const chosen = state.extractedItems.filter((x) => x._selected !== false && String(x.term || "").trim());
  const incomplete = chosen.filter((x) => x._pending || missingOf(x).length);
  const complete = chosen.filter((x) => !incomplete.includes(x));
  const selected = chosen
    .map((x) => { const { _selected, _pending, _genError, _edited, _uid, ...rest } = x;
      if (!_edited?.meaning_zh && isBadMeaningZh(rest.meaning_zh)) rest.meaning_zh = "";
      rest.meaning_zh = stripMeaningPosLabel(rest.meaning_zh);
      if (!_edited?.pos && isBadPos(rest.pos)) rest.pos = "";
      return { ...rest, pending_backfill: incomplete.includes(x) || undefined }; });
  const pendingMsg = incomplete.length
    ? `以下先存入字庫標待補，之後按補齊舊卡補：${incomplete.map((x) => `${x.term}（缺${missingOf(x).join("、") || "內容"}）`).join("；")}` : "";
  if (!selected.length) { showToast("請至少勾選一個含中英文的單字"); return; }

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
    const itemsWithNotes = selected.map((it) => applyCeecLevel(it._edited?.term ? it : { ...it, term: normalizeTermCase(it.term, it.original_sentence, it.meaning_zh) })).map((it) => {
      const clean = { ...it, notes: savedNotes };
      for (const key of Object.keys(clean)) if (key.startsWith("_")) delete clean[key];
      return clean;
    });
    const data = VocabStore.saveBatch(itemsWithNotes, tag);
    if ((data.created_count + data.merged_count) < selected.length) {
      showToast(`有 ${selected.length - data.created_count - data.merged_count} 張沒存進去，卡片還留在畫面，請再按一次存入`);
      renderExtractedItems();
      return;
    }
    state.currentImageDataUrl = ""; state.currentImageDataUrls = [];
    updateStatsUI(data.stats);
    showToast(`已新增 ${data.created_count} 筆、合併重複 ${data.merged_count} 筆`);
    state.extractedItems = state.extractedItems.filter((x) => !chosen.includes(x));
    if (!state.extractedItems.length) clearExtractDraft();
    renderExtractedItems();
    state.suspiciousUids = [];
    state.verifyDone = false;
    state.extractSummaryBase = "";
    state.supplementCtx = null; showSupplementBar(false);
    $("extractSummary").textContent = incomplete.length ? `已存入字庫。${pendingMsg}` : "已存入單字庫。可切換到「複習字卡」開始練習，或繼續拍下一張。";
    if (incomplete.length) showToast(pendingMsg);
  } catch (err) {
    showToast("儲存失敗：" + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function generateCardFromWord(inputId = "manualWordInput", btnId = "manualWordAddBtn") {
  if (aiBusy) { showToast("AI 進行中，請等它跑完或按取消"); return; }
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
  beginAiOperation();
  const progress = startAiProgress(btnId === "homeWordAddBtn" ? "homeGenProgress" : "libraryGenProgress", 12, [
    [0, "生成單字卡中"], [0.6, "整理考點中"], [0.95, "快好了，整理最後結果中"],
  ]);
  try {
    const promptText = `你是一位專精台灣高中「學測英文」的筆記整理與考點分析助教。使用者輸入了一個英文單字或片語：「${word}」，請為它生成一張跟拍照辨識完全一樣欄位的單字卡，並遵守以下規則：
1. **動詞一律輸出原形（base form）**：不論輸入是過去式、過去分詞、現在分詞或第三人稱單數，\`term\` 都要寫原形，例如 took／taking／taken／takes 一律寫 \`take\`，went／gone 寫 \`go\`；片語中的動詞也用原形，例如 took off 寫 \`take off\`、looked forward to 寫 \`look forward to\`（片語保留完整搭配結構，如 \`take ... into account\`、\`attribute A to B\`）。**例外：ed／ing 形容詞保留原樣，不要還原**，例如 interested、interesting、bored、boring、tired、excited 都是獨立單字，詞性標 adj. 時一律保留；只有詞性是動詞（v.）時才還原原形。${PLURAL_TERM_RULE}
2. \`meaning_zh\` 放核心中文解釋；\`handwritten_note\` 專門補充「這個單字該注意的地方」（例如介系詞搭配、主動/被動用法、文法陷阱或大考常考提醒），不要只重複中文意思。
3. **例句全部都要附上中文翻譯**：
   - \`original_sentence\`：輸入生成沒有原文，一律空字串。
   - \`example_sentence\`：補充一句該單字在學測程度最常考的道地英文例句，格式：\`Regular exercise takes effect gradually.（規律運動會逐漸產生效果。）\`，不要加前綴。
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
   - \`confusable_words\`：若有形近或易混淆字（如 adapt/adopt/adept），請務必依「英文 (詞性) 中文：補充例句（中文翻譯）」格式列出對比與口訣，用 vs. 分隔，每個易混淆字都要附一句補充例句（例如 \`adapt (v.) 適應：We must adapt to change.（我們必須適應改變。） vs. adopt (v.) 領養、採用：They decided to adopt a dog.（他們決定領養一隻狗。） vs. adept (adj.) 熟練的：She is adept at solving problems.（她很擅長解決問題。）\`）。
   - \`collocations\`：列出該單字最常見的大考高頻搭配詞（1–3 組），依「英文搭配詞 中文」順序（例如 \`be exhausted by 因…筋疲力盡 / adapt to 適應\`）。
   - \`synonyms\`：列出同義字，請務必依「英文 詞性 中文」順序（例如 \`adjust (v.) 調整；accommodate (v.) 適應\`）。
   - \`is_essay_vocab\` 與 \`essay_template\`：若該字適合作文高級替換（如 deteriorate, substantially, attribute...to），設 \`is_essay_vocab=true\` 並提供一句可直接背誦的作文高分例句，**必須附上完整中文翻譯**（格式：\`英文作文例句（中文翻譯）\`）。
請只回傳純 JSON 物件：{"summary":"...","items":[{"term":"","pos":"","phonetic":"","meaning_zh":"","handwritten_note":"","original_sentence":"","example_sentence":"","cloze_sentence":"","synonyms":"","ceec_level":"Level 4","study_strategy":"必須會拼寫（應付中譯英與作文）","secondary_meaning":"","polysemy":"","word_family":"","confusable_words":"","collocations":"","is_essay_vocab":false,"essay_template":""}]}`;
    const data = await callGeminiJson(apiKey, [{ text: promptText }],
      "gemini-3.5-flash-lite", { schema: "card", retryOnBadJson: true });
    const items = (data.items || []).map((item) => {
      const badMeaning = isBadMeaningZh(item.meaning_zh);
      const badPos = isBadPos(item.pos);
      const badLabels = [badPos ? "詞性" : "", badMeaning ? "中文釋義" : ""].filter(Boolean);
      return applyCeecLevel({ ...item,
        pos: badPos ? "" : item.pos,
        meaning_zh: badMeaning ? "" : stripMeaningPosLabel(item.meaning_zh),
        term: normalizeTermCase(fixVerbBaseTerm(item.term, badPos ? "" : item.pos), "", badMeaning ? "" : stripMeaningPosLabel(item.meaning_zh)),
        _selected: true, _pending: badLabels.length ? true : undefined,
        _genError: badLabels.length ? `還缺${badLabels.join("、")}：AI 回傳異常，已擋下。請按補生成。` : undefined });
    });
    if (!items.length) throw new Error("生成不到這個單字，請檢查拼字");
    const hadPhotoItems = state.extractedItems.length > 0;
    if (!hadPhotoItems) { state.currentImageDataUrl = ""; state.currentImageDataUrls = []; }
    const maxUid = state.extractedItems.reduce((m, x) => Math.max(m, Number(x._uid ?? -1)), -1);
    items.forEach((it, i) => { it._uid = maxUid + 1 + i; });
    state.extractedItems = [...state.extractedItems, ...items]; /* 不洗掉未存的拍照結果 */
    /* 手動加入不能清掉補生成：原本未完成的卡還在，按鈕要留著可按 */
    if (!hadPhotoItems) { state.suspiciousUids = []; state.verifyDone = false; state.extractSummaryBase = ""; }
    $("extractSummary").textContent = hadPhotoItems
      ? `已加入 ${items.length} 張手動生成卡片，原本 ${state.extractedItems.length - items.length} 張拍照結果保留，請檢查後存入單字庫：`
      : (data.summary || "已生成，請確認大考分級後存入單字庫：");
    state.extractSummaryBase = $("extractSummary").textContent;
    renderExtractedItems();
    ensureSupplementCtx();
    switchTab("capture");
    input.value = "";
    progress.done();
    showToast(`已生成 ${items.length} 張單字卡，請核對後存入`);
  } catch (err) {
    progress.fail();
    showToast("生成錯誤：" + friendlyGeminiError(tagAiError(err, { model: err?.model || "gemini-3.5-flash-lite" })));
  } finally {
    btn.textContent = "加入";
    endAiOperation();
  }
}

/* ---------- 補齊舊卡：缺什麼補什麼，已有內容不覆蓋 ---------- */
const hasCjk = (t) => /[一-鿿]/.test(String(t || ""));
const exampleOf = (c) => String(c.example_sentence || c.context_sentence || "").trim();

/* 原文／例句拆分由程式本機解析固定標籤，不送 AI：
   「原文：…（翻譯）補充例句：…（翻譯）」「原文：…\n例句：…」
   「例句：…；原文：…」等寫法都能拆；只有原文、沒有例句標籤時，
   原文拆出、例句留空（之後直接生成例句，不再要求拆分）。 */
function splitCombinedSentence(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  const origRe = /(?:考卷原文|原文例句|原文句|原文)\s*[:：]/;
  const exRe = /(?:補充例句|補充例|例句)\s*[:：]/;
  const clean = (t) => String(t || "").trim().replace(/^[；;\s]+|[；;\s]+$/g, "").trim();
  const om = origRe.exec(s);
  if (!om) return null;
  const afterOrig = s.slice(om.index + om[0].length);
  const emAfter = exRe.exec(afterOrig);
  if (emAfter) {
    const original = clean(afterOrig.slice(0, emAfter.index));
    const example = clean(afterOrig.slice(emAfter.index + emAfter[0].length));
    return original ? { original, example } : null;
  }
  const beforeOrig = s.slice(0, om.index);
  const emBefore = exRe.exec(beforeOrig);
  const original = clean(afterOrig);
  if (!original) return null;
  const example = emBefore ? clean(beforeOrig.slice(emBefore.index + emBefore[0].length)) : "";
  return { original, example };
}

/* 本機拆分 patch：已有原文不動；已分開的例句不覆蓋；
   例句欄位本身混著原文時才換成拆出的例句（沒拆出例句就清空，之後生成）。 */
function localSplitPatch(card) {
  if (String(card.original_sentence || "").trim()) return null;
  const combined = String(card.context_sentence || "").trim() || exampleOf(card);
  const split = splitCombinedSentence(combined);
  if (!split) return null;
  const patch = { _split_sentence: true, original_sentence: split.original, context_sentence: "" };
  const existingExample = String(card.example_sentence || "").trim();
  if (!existingExample || /原文\s*[:：]/.test(existingExample)) {
    patch.example_sentence = split.example;
  }
  return patch;
}

/* 片語所有格：my/your/his/her/its/our/their 改 one's，固定用法由 AI 判斷保留 */
/* 複數名詞還原單數（降低風險版）：只改明顯複數，意思會變的保留，拿不準不改。
   辨識／生成／手動新增／補齊舊卡共用同一段規則文字。 */
const PLURAL_TERM_RULE = "複數名詞還原單數：students→student、boxes→box、cities→city、children→child、feet→foot，片語裡的名詞也一樣。但以下保留原樣不要改：news、mathematics、scissors、pants、clothes、species、series、means、glasses（眼鏡）、arms（武器）、customs（海關）、savings（存款）、contents（目錄）、surroundings、belongings、congratulations，以及固定片語 make friends、take turns、in terms of、thanks to；專有名詞不動。拿不準是不是複數、或改了意思會變的，一律保留原樣。";
/* 程式守衛：這些字 AI 就算回單數也不准改名（意思會變／本來就長這樣） */
const KEEP_PLURAL_TERMS = new Set(["news","mathematics","scissors","pants","clothes","species","series","means","glasses","arms","customs","savings","contents","surroundings","belongings","congratulations","bus","class","analysis","basis","crisis","status","campus","make friends","take turns","in terms of","thanks to","the wheels come off","rub shoulders","rub shoulders with","make a name for oneself","shake hands","join hands"]);
/* 改名守衛：新名字必須是正常英文單字／片語（字母、空格、連字號、撇號、片語省略號），
   「-」這種壞名字擋掉、原卡不動。 */
function validRenameTerm(t) {
  const v = String(t || "").trim();
  /* 片語省略號可黏著（put...away、put one's...out）也可獨立（take ... into account） */
  return /^[A-Za-z][A-Za-z'\u2019-]*(\.\.\.[A-Za-z][A-Za-z'\u2019-]*)*([ ]+([A-Za-z][A-Za-z'\u2019-]*(\.\.\.[A-Za-z][A-Za-z'\u2019-]*)*|\.\.\.|\u2026))*$/.test(v);
}
/* 改名方向守衛（v40）：AI 提的新名字逐 token 檢查，只准三種改法——
   複數名詞→單數、動詞變化形→原形、所有格→one's（可同時發生）。
   反方向加 s（captive→captives）、換詞性（possess→possession、
   eagerly→eager）、改固定片語其他部分，一律擋下算已檢查不用改。 */
const IRREGULAR_PLURAL_SINGULAR = { children:"child", feet:"foot", men:"man", women:"woman", teeth:"tooth", geese:"goose", mice:"mouse", criteria:"criterion", phenomena:"phenomenon" };
const IRREGULAR_PAST_BASE_EXTRA = { underwent:"undergo", undergone:"undergo", overcame:"overcome", arose:"arise", arisen:"arise", bore:"bear", borne:"bear", tore:"tear", torn:"tear", swore:"swear", sworn:"swear", froze:"freeze", frozen:"freeze", stole:"steal", stolen:"steal", woke:"wake", woken:"wake", hid:"hide", hidden:"hide", bit:"bite", bitten:"bite", blew:"blow", blown:"blow", drew:"draw", drawn:"draw", flew:"fly", flown:"fly", shook:"shake", shaken:"shake", sank:"sink", sunk:"sink", struck:"strike", led:"lead", fed:"feed", bred:"breed", fled:"flee", shot:"shoot", sought:"seek", fought:"fight", taught:"teach" };
function renameTokens(t) {
  return String(t || "").trim().toLowerCase().replace(/\u2019/g, "'")
    .replace(/\.\.\.|\u2026/g, " ").split(/\s+/).filter(Boolean);
}
function singularCandidates(w) {
  const out = new Set();
  if (IRREGULAR_PLURAL_SINGULAR[w]) out.add(IRREGULAR_PLURAL_SINGULAR[w]);
  if (/ies$/.test(w) && w.length > 4) out.add(w.slice(0, -3) + "y");
  if (/ves$/.test(w)) { out.add(w.slice(0, -3) + "f"); out.add(w.slice(0, -3) + "fe"); }
  if (/(ses|xes|zes|ches|shes)$/.test(w)) out.add(w.slice(0, -2));
  if (/oes$/.test(w)) out.add(w.slice(0, -2));
  if (/s$/.test(w) && !/(ss|us|is)$/.test(w) && w.length > 3) out.add(w.slice(0, -1));
  return out;
}
function renameTokenOk(oldW, newW) {
  if (oldW === newW) return true;
  if (/^(my|your|his|her|its|our|their)$/.test(oldW) && newW === "one's") return true;
  if (singularCandidates(oldW).has(newW)) return true;
  /* 動詞變化形→原形：不規則表，或 -ed/-ing/-ies/-es/-s 規則還原結果 */
  if ((IRREGULAR_VERB_BASE[oldW] || IRREGULAR_PAST_BASE_EXTRA[oldW]) === newW) return true;
  if (/(ed|ing|ies|ses|xes|zes|ches|shes)$/.test(oldW) && verbWordBase(oldW) === newW) return true;
  return false;
}
function renameDirectionOk(oldTerm, newTerm) {
  const a = renameTokens(oldTerm), b = renameTokens(newTerm);
  if (!a.length || !b.length) return false;
  /* 省略號片語補 one's：put...out → put one's...out，只准插入 one's */
  if (b.length === a.length + 1 && /\.\.\.|\u2026/.test(String(oldTerm))) {
    const at = b.indexOf("one's");
    if (at >= 0 && b.filter((_, i) => i !== at).every((w, i) => renameTokenOk(a[i], w))) return true;
  }
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!renameTokenOk(a[i], b[i])) return false;
  }
  /* token 全同但省略號寫法不同（put away → put...away）也算合法正規化 */
  return true;
}

const possessivePhraseTerm = (term) => {
  const t = String(term || "").trim();
  return /\s/.test(t) && /\b(my|your|his|her|its|our|their)\b/i.test(t) ? t : "";
};
const onesTerm = (term) => String(term || "").trim()
  .replace(/\b(my|your|his|her|its|our|their)\b/gi, "one's");

function backfillNeeds(card) {
  const needs = [];
  if (posMissing(card)) needs.push("pos");
  if (!String(card.phonetic || "").trim()) needs.push("phonetic");
  if (meaningMissing(card)) needs.push("meaning_zh");
  const ex = exampleOf(card);
  const combined = String(card.context_sentence || "").trim() || ex;
  /* 只有舊欄位明寫「原文：」才需要拆分；沒有原文時不拆，
     已有例句就保留，完全沒有例句才直接生成例句。 */
  if (!String(card.original_sentence || "").trim() && /原文\s*[:：]/.test(combined)) needs.push("split_sentence");
  else if (!ex) needs.push("example_sentence");
  else if (!hasCjk(ex)) needs.push("example_translation");
  if (!String(card.collocations || "").trim()) needs.push("collocations");
  if (!String(card.cloze_sentence || "").trim()) needs.push("cloze_sentence");
  const confMissing = VocabStore.parseConfusable(card.confusable_words).filter((e) => !e.example);
  if (confMissing.length) needs.push("confusable_examples");
  /* 動詞原形全部給 AI 判斷，不先用本機規則／不規則表篩：
     rose、fell 這種表裡沒有的變化形以前掃不到、根本送不到 AI。
     沒檢查過的動詞卡（詞性缺失的也算，AI 會一併判斷詞性）都加 term_base，
     AI 依原文判斷、還原後若已有原形卡就自動合併。
     v36 起同一檢查加片語所有格（my/your/his/her/its/our/their→one's，
     固定用法保留；非動詞片語也查），標記版號 v2→v3 讓舊卡重新檢查一次，
     檢查完記 v3，之後不再重送。
     v39 起同一檢查加名詞複數還原單數（只改明顯複數，意思會變的保留），
     名詞／片語卡也查，標記版號 v3→v4 讓舊卡再重新檢查一次。
     v40 起改名加方向守衛（反加 s／換詞性擋下），標記版號 v4→v5
     讓 v39 改錯方向的卡（captives 等）再檢查一次自動改回單數。 */
  /* 壞 pos 當缺詞性看，不拿塞欄位的內容判斷動詞 */
  const posText = goodPos(card.pos || "", card).toLowerCase();
  if ((!posText || /(^|[^a-z])(v|n|phr)\./.test(posText) || possessivePhraseTerm(card.term))
      && String(card.backfill_term_base_checked || "") !== `v5:${card.term || ""}`) needs.push("term_base");
  return needs;
}

/* 易混淆例句：AI 只負責給例句內容，格式一律由程式組裝，
   不依賴 AI 回傳的欄位格式（字串／物件／對照表／整段 vs. 都能收）。 */
function cleanConfusableExample(raw, knownTerms) {
  let ex = String(raw || "").trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  ex = ex.replace(/^(補充例句|例句|example)\s*[:：]\s*/i, "").trim();
  /* AI 若回了整段「attend to (phr. v.) 處理：例句（翻譯）」，只取例句部分 */
  const parsed = VocabStore.parseConfusable(ex)[0];
  if (parsed?.example && (knownTerms || []).some(
    (t) => t.toLowerCase() === parsed.term.toLowerCase())) {
    ex = parsed.example.trim();
  }
  /* 例句裡的 vs.／分號會被易混淆欄位的解析當成分隔，組裝前先換掉 */
  return ex.replace(/\s+vs\.?\s+/gi, " versus ").replace(/[；;]/g, "，").trim();
}

function normalizeConfusableExamples(raw, knownTerms) {
  const out = [];
  const push = (term, example) => {
    const ex = cleanConfusableExample(example, knownTerms);
    if (ex) out.push({ term: String(term || "").trim(), example: ex });
  };
  const fromString = (text) => {
    const s = String(text || "").trim();
    if (!s) return;
    if (/^[\[{]/.test(s)) { try { collect(JSON.parse(s), ""); return; } catch (_) {} }
    if (/\bvs\.?\b/i.test(s)) {
      for (const seg of s.split(/\s*vs\.?\s*/i)) {
        const p = VocabStore.parseConfusable(seg)[0];
        if (p?.example) push(p.term, p.example);
        else if (seg.trim()) push("", seg);
      }
    } else {
      const p = VocabStore.parseConfusable(s)[0];
      if (p?.example) push(p.term, p.example);
      else push("", s);
    }
  };
  const collect = (value, termHint) => {
    if (value == null) return;
    if (typeof value === "string") {
      const p = VocabStore.parseConfusable(value)[0];
      if (termHint && !(p?.example)) push(termHint, value);
      else fromString(value);
      return;
    }
    if (Array.isArray(value)) { value.forEach((v) => collect(v, termHint)); return; }
    if (typeof value === "object") {
      const term = value.term || value.word || value.name || value.confusable_word || termHint || "";
      const ex = value.example || value.example_sentence || value.exampleSentence
        || value.sentence || value.text || value.value || value.confusable_example || "";
      if (ex) { collect(ex, term); return; }
      for (const [k, v] of Object.entries(value)) {
        if (["term","word","name","pos","meaning","meaning_zh"].includes(k)) continue;
        collect(v, k);
      }
    }
  };
  collect(raw, "");
  return out;
}

function mergeBackfill(card, gen) {
  let patch = {};
  const needs = backfillNeeds(card);
  let checkedTermBase = false;
  let checkedReason = "";
  let mergeDuplicate = null;
  const posText = goodPos(card.pos || "", card).toLowerCase();
  const genPosText = goodPos(gen.pos || "", card).toLowerCase();
  const adjOnly = (/(^|[^a-z])adj\./.test(posText) && !/(^|[^a-z])v\./.test(posText))
    || (!posText && /(^|[^a-z])adj\./.test(genPosText) && !/(^|[^a-z])v\./.test(genPosText));
  const rawBaseTerm = String(gen.base_term || "").trim();
  /* 改名守衛：壞名字（「-」等）擋掉不寫、不記已檢查，下次補齊再試；
     保留清單的字 AI 回單數也不改，算已檢查不用改。 */
  let renameRejected = "";
  if (rawBaseTerm && rawBaseTerm.toLowerCase() !== String(card.term || "").trim().toLowerCase()) {
    if (!validRenameTerm(rawBaseTerm)) renameRejected = `AI 回傳的新名字「${rawBaseTerm}」不是正常英文，已擋下沒改`;
    else if (KEEP_PLURAL_TERMS.has(String(card.term || "").trim().toLowerCase())) renameRejected = "keep";
    /* 方向不對（反加 s／換詞性／改固定片語）：擋下不改，算已檢查不用改、不算失敗 */
    else if (!renameDirectionOk(card.term, rawBaseTerm)) renameRejected = "keep";
  }
  /* 形容詞卡不還原原形；但片語所有格改 one's 可以，
     只接受程式算出的 one's 版本，避免 AI 順手改掉形容詞形式 */
  const baseTerm = renameRejected ? "" : (adjOnly
    ? (possessivePhraseTerm(card.term)
        && rawBaseTerm.toLowerCase() === onesTerm(card.term).toLowerCase() ? rawBaseTerm : "")
    : rawBaseTerm);
  if ((needs.includes("term_base") || posMissing(card)) && (!adjOnly || baseTerm)) {
    if (!baseTerm || baseTerm.toLowerCase() === String(card.term || "").trim().toLowerCase()) {
      /* AI 判斷已是原形／形容詞／名詞：已檢查，不算失敗，之後不再重送 */
      if (needs.includes("term_base") && renameRejected !== "keep" && !renameRejected) {
        checkedTermBase = true;
        checkedReason = "AI 判斷不用改，已檢查";
        patch.backfill_term_base_checked = `v5:${card.term || ""}`;
      } else if (needs.includes("term_base") && renameRejected === "keep") {
        checkedTermBase = true;
        checkedReason = "保留原樣，已檢查";
        patch.backfill_term_base_checked = `v5:${card.term || ""}`;
      }
    } else {
      const dup = VocabStore.getCards().find((c) => Number(c.id) !== Number(card.id)
        && String(c.term || "").trim().toLowerCase() === baseTerm.toLowerCase());
      if (!dup) {
        patch.term = baseTerm; patch._term_base = true;
        /* 改名後直接記已檢查，免得下次補齊因 term 變了又重送一次 */
        patch.backfill_term_base_checked = `v5:${baseTerm}`;
      }
      else {
        /* 先還原原形；已有原形卡就自動合併，變化形卡移除 */
        mergeDuplicate = { keepId: Number(dup.id), baseTerm, fromTerm: String(card.term || "") };
      }
    }
  }
  if (adjOnly && !baseTerm && needs.includes("term_base") && !renameRejected) {
    /* 形容詞片語所有格是固定用法（或 AI 判斷不用改）：已檢查，不再重送 */
    checkedTermBase = true;
    checkedReason = "AI 判斷不用改，已檢查";
    patch.backfill_term_base_checked = `v5:${card.term || ""}`;
  }
  for (const f of ["phonetic", "collocations", "cloze_sentence"]) {
    if (needs.includes(f) && String(gen[f] || "").trim()) patch[f] = String(gen[f]).trim();
  }
  if (needs.includes("pos")) {
    const gp = goodPos(gen.pos, card);
    if (gp) {
      patch.pos = gp;
      /* 目前詞性壞掉（非空但塞欄位）時，允許 storage 覆蓋；好詞性不加旗標。 */
      if (isBadPos(card.pos, card)) patch._replace_pos = true;
    }
  }
  if (needs.includes("meaning_zh")) {
    const goodMeaning = goodMeaningZh(gen.meaning_zh, card);
    if (goodMeaning) {
      patch.meaning_zh = goodMeaning;
      /* 目前意思壞掉（非空但塞欄位／怪格式）時，允許 storage 覆蓋；
         好的意思不加旗標，永遠不被覆蓋。 */
      if (isBadMeaningZh(card.meaning_zh, card)) patch._replace_meaning_zh = true;
    }
  }
  if (needs.includes("example_sentence") && String(gen.example_sentence || "").trim()) {
    patch.example_sentence = String(gen.example_sentence).trim();
  }
  if (needs.includes("split_sentence")) {
    /* 拆分只用程式本機解析，不用 AI 回傳的原文／例句 */
    const local = localSplitPatch(card);
    if (local) patch = { ...patch, ...local };
  }
  if (needs.includes("example_translation") && String(gen.example_translation || "").trim()) {
    const tr = String(gen.example_translation).trim().replace(/^[（(]|[）)]$/g, "");
    patch.example_sentence = `${exampleOf(card)}（${tr}）`;
  }
  if (needs.includes("confusable_examples") && gen.confusable_examples) {
    const entries = VocabStore.parseConfusable(card.confusable_words);
    const missingTerms = entries.filter((e) => !e.example).map((e) => e.term);
    const list = normalizeConfusableExamples(gen.confusable_examples, entries.map((e) => e.term));
    const termKey = (t) => String(t || "").toLowerCase().replace(/\([^)]*\)/g, " ")
      .replace(/[^a-z\s'-]/g, " ").trim().split(/\s+/).slice(0, 3).join(" ");
    const byTerm = new Map(list.filter((e) => e.term)
      .map((e) => [termKey(e.term), e.example]));
    const usedExamples = new Set();
    let changed = false;
    /* 程式組裝標準格式「英文 (詞性) 中文：例句（翻譯）vs. …」，
       原有詞性／中文／例句保留，只把缺的例句填進去。 */
    const rebuilt = entries.map((entry) => {
      let example = entry.example
        ? cleanConfusableExample(entry.example, entries.map((e) => e.term)) : "";
      if (!example) {
        example = byTerm.get(termKey(entry.term)) || "";
        if (example) usedExamples.add(example);
        else {
          /* 名稱對不上時，依缺例句的順序對應 AI 回傳的例句順序 */
          const next = list.find((e) => !usedExamples.has(e.example));
          example = next?.example || "";
          if (example) usedExamples.add(example);
        }
        if (example) changed = true;
      }
      return `${entry.term}${entry.pos ? ` (${entry.pos})` : ""}${entry.meaning ? ` ${entry.meaning}` : ""}${example ? `：${example}` : ""}`;
    }).join(" vs. ");
    if (changed && rebuilt) patch.confusable_words = rebuilt;
  }
  return { patch, checkedTermBase, checkedReason, mergeDuplicate, renameRejected: renameRejected && renameRejected !== "keep" ? renameRejected : "" };
}

const BACKFILL_FIELD_LABELS = {
  pos: "詞性", phonetic: "音標", meaning_zh: "中文意思",
  split_sentence: "原文／例句拆分", example_sentence: "例句",
  example_translation: "例句翻譯", collocations: "常用搭配詞",
  cloze_sentence: "克漏字", confusable_examples: "易混淆例句", term_base: "原形／單數／所有格",
};
const backfillFieldLabel = (f) => BACKFILL_FIELD_LABELS[f] || f;

function backfillRemainingReason(needs, gen, err) {
  if (err) return friendlyGeminiError(err);
  if (!gen && !needs.includes("split_sentence")) return "AI 回傳對不上單字";
  const reasons = [];
  for (const f of needs) {
    if (f === "confusable_examples") {
      reasons.push(normalizeConfusableExamples(gen?.confusable_examples, []).length
        ? "易混淆例句格式無法寫入" : "AI 沒生成易混淆例句");
    } else if (f === "split_sentence") {
      reasons.push("程式無法拆分原文／例句格式");
    } else if (f === "term_base") {
      reasons.push("AI 沒回傳正確原形／單數／所有格");
    } else if (f === "meaning_zh" && isBadMeaningZh(gen?.meaning_zh)) {
      reasons.push("AI 回傳的中文意思異常，已擋下");
    } else if (f === "pos" && isBadPos(gen?.pos)) {
      reasons.push("AI 回傳的詞性異常，已擋下");
    } else if (!String(gen?.[f] || "").trim()) {
      reasons.push(`AI 回傳的${backfillFieldLabel(f)}是空白`);
    } else {
      reasons.push(`${backfillFieldLabel(f)}內容無法寫入（可能格式不符）`);
    }
  }
  return [...new Set(reasons)].join("；") || "AI 沒生成缺的欄位";
}

function backfillInput(card, needs) {
  return {
    term: card.term,
    pos: goodPos(card.pos || "", card),
    meaning_zh: goodMeaningZh(card.meaning_zh || "", card),
    /* split_sentence 由程式本機拆，不送 AI */
    needs: needs.filter((f) => f !== "split_sentence"),
    original_sentence: String(card.original_sentence || ""),
    context_sentence: String(card.context_sentence || ""),
    example_sentence: exampleOf(card),
    confusable_missing_example: VocabStore.parseConfusable(card.confusable_words).filter((e) => !e.example).map((e) => e.term),
  };
}

function backfillPrompt(input, mustFill) {
  return `你是學測英文單字卡補齊助手。輸入每張卡的 needs 是缺的欄位，只生成 needs 裡有的欄位，其他欄位回空字串。${mustFill ? "\nneeds 裡每個欄位都必須填內容，不可回空字串（term_base 若已是原形、單數、形容詞、保留清單的字、或所有格是固定用法，base_term 可空）。confusable_examples 必須依 confusable_missing_example 的順序，每個字都給一句例句。" : ""}
規則：pos 詞性如 v./n./adj.；phonetic 音標 /.../；meaning_zh 繁體中文意思；example_sentence 一句學測程度例句，格式「英文例句（中文翻譯）」，不要加「例句：」前綴；example_translation 只回輸入例句的中文翻譯（不加括號）；collocations 1-3 組「英文搭配詞 中文」；cloze_sentence 把補充例句（輸入的或你生成的）目標字換成 _____ 並附完整中文翻譯；confusable_examples 對 confusable_missing_example 每個字給一句補充例句，example 只放「英文例句（中文翻譯）」，不要自己組易混淆欄位格式，格式由程式組裝；term_base（或 pos 缺失）時先看 original_sentence（沒有原文才看 context_sentence／example_sentence）裡 term 的實際用法判斷詞性，不要只看 pos 欄位：-ed／-ing 在原文裡當形容詞用（修飾名詞、放在 be 動詞或連綴動詞後表狀態，如 interested、interesting、toning 用作修飾）就保留原樣，base_term 回空字串；只有當動詞或片語動詞的變化形用（過去式/過去分詞/現在分詞/第三人稱單數）才回正確原形（如 assigned→assign、eliminates→eliminate、took off→take off）；term 已是原形也回空字串。名詞是明顯複數時回單數寫進 base_term（students→student、boxes→box、cities→city、children→child、feet→foot，片語裡的名詞也一樣）；但 news、mathematics、scissors、pants、clothes、species、series、means、glasses（眼鏡）、arms（武器）、customs（海關）、savings（存款）、contents（目錄）、surroundings、belongings、congratulations 和固定片語 make friends、take turns、in terms of、thanks to 保留原樣回空字串，專有名詞不動，拿不準一律回空字串不要改。片語裡的所有格 my/your/his/her/its/our/their 一律改成 one's 寫進 base_term（do his best→do one's best；took his time→take one's time，動詞同時還原原形）；但所有格是固定用法、改成 one's 會不通的保留原所有格（只還原動詞原形時 base_term 保留原所有格，都不用改時回空字串）。term 已是原形或單數、但片語所有格要改 one's 時，base_term 回改好的 term，不要回空。base_term 只能往單數／原形／one's 方向改，不可反過來加 s、不可換詞性（possess 不可變 possession）、不可改固定片語的其他部分，拿不準回空字串。term 欄位一律原樣回輸入的 term，不要改。
請只回傳純 JSON：{"items":[{"term":"","base_term":"","pos":"","phonetic":"","meaning_zh":"","original_sentence":"","example_sentence":"","example_translation":"","collocations":"","cloze_sentence":"","confusable_examples":[{"term":"","example":""}]}]}
輸入：${JSON.stringify(input)}`;
}

/* 補齊回傳對應：先用 term 完全相同對應，剩下的依順序對應。
   AI 回傳 term 常被改成原形／單數而對不上輸入，順序對應避免整批失敗。 */
function matchBackfillItems(batch, items) {
  const used = new Set();
  const out = new Array(batch.length).fill(null);
  batch.forEach((card, idx) => {
    const key = String(card.term || "").trim().toLowerCase();
    const j = items.findIndex((it, k) => !used.has(k)
      && String(it?.term || "").trim().toLowerCase() === key);
    if (j >= 0) { used.add(j); out[idx] = items[j]; }
  });
  const rest = items.filter((_, k) => !used.has(k));
  let r = 0;
  batch.forEach((card, idx) => { if (!out[idx] && r < rest.length) out[idx] = rest[r++]; });
  return out;
}

let backfillRunning = false;
async function runBackfill() {
  if (backfillRunning || aiBusy) { if (aiBusy) showToast("AI 進行中，請等它跑完或按取消"); return; }
  const apiKey = ($("staticApiKeyInput")?.value || localStorage.getItem("gsat_gemini_api_key") || "").trim();
  const status = $("backfillStatus");
  /* 舊卡中文意思重複詞性（v. 培養）先本機清理：不送 AI、不花額度。
     卡片就算其他欄位都完整也要清，所以放在 targets 判斷之前。 */
  let meaningCleaned = 0;
  for (const c of VocabStore.getCards()) {
    const cleaned = stripMeaningPosLabel(c.meaning_zh);
    if (cleaned && cleaned !== String(c.meaning_zh || "").trim()
      && VocabStore.applyBackfill(c.id, { meaning_zh: cleaned, _replace_meaning_zh: true }).updated) {
      meaningCleaned++;
    }
  }
  if (meaningCleaned) loadLibrary();
  const targets = VocabStore.getCards().filter((c) => backfillNeeds(c).length);
  if (!targets.length) {
    const msg = meaningCleaned
      ? `已清理 ${meaningCleaned} 張中文意思重複的詞性，全部卡片都完整，不用補。`
      : "全部卡片都完整，不用補。";
    if (status) status.textContent = msg;
    showToast(msg);
    return;
  }
  const scan = { missing: 0, split: 0, verb: 0, confusable: 0 };
  for (const c of targets) {
    const n = backfillNeeds(c);
    if (n.includes("split_sentence")) scan.split++;
    if (n.includes("term_base")) scan.verb++;
    if (n.includes("confusable_examples")) scan.confusable++;
    if (n.some((f) => !["split_sentence", "term_base", "confusable_examples"].includes(f))) scan.missing++;
  }
  const scanText = `掃描結果：缺內容 ${scan.missing} 張、要拆原文／例句 ${scan.split} 張、原形／單數／所有格檢查 ${scan.verb} 張、缺易混淆例句 ${scan.confusable} 張`;
  /* 原文／例句先由程式本機拆（0 次請求）；模擬拆完後還剩幾張要送 AI，
     用來算請求數、判斷要不要 API Key。拆完沒例句的卡會改成直接生成例句。 */
  const afterLocalSplit = (c) => {
    const patch = backfillNeeds(c).includes("split_sentence") ? localSplitPatch(c) : null;
    return patch ? { ...c, ...patch } : c;
  };
  const aiTargets = targets.filter((c) => backfillNeeds(afterLocalSplit(c))
    .some((f) => f !== "split_sentence"));
  if (aiTargets.length && !apiKey) {
    if (meaningCleaned && status) status.textContent = `已清理 ${meaningCleaned} 張中文意思重複的詞性。`;
    showToast("請先在上方設定並儲存 Gemini API Key");
    return;
  }
  const batchCount = Math.ceil(aiTargets.length / 10);
  if (!confirm(`${scanText}。\n共 ${targets.length} 張，原文／例句由程式直接拆；其餘用你的 Gemini API Key 分 ${batchCount} 批補齊（約 ${batchCount} 次請求）。補不到的直接跳過並列出原因，不逐張重試。只補缺的，已有內容不覆蓋。開始嗎？`)) {
    if (meaningCleaned && status) status.textContent = `已清理 ${meaningCleaned} 張中文意思重複的詞性。`;
    return;
  }
  backfillRunning = true;
  const btn = $("backfillBtn");
  if (btn) btn.disabled = true;
  beginAiOperation();
  const progress = startAiProgress("backfillProgress", Math.max(15, batchCount * 12), [[0, "補齊舊卡中"]]);
  /* 每張卡的結果：filledFields 有補到的欄位、remaining 還缺的、reason 原因 */
  const results = new Map(targets.map((c) => [Number(c.id), {
    card: c, filledFields: [], remaining: backfillNeeds(c), reason: "", checkedReason: "", mergedNote: "", renamedNote: "", renameRejected: "",
  }]));
  /* 先本機拆原文／例句，不送 AI；拆完的卡不再進 AI 批次 */
  for (const c of targets) {
    if (!backfillNeeds(c).includes("split_sentence")) continue;
    const patch = localSplitPatch(c);
    const r = results.get(Number(c.id));
    if (!patch) { r.reason = backfillRemainingReason(["split_sentence"], null, null); continue; }
    const applied = VocabStore.applyBackfill(c.id, patch);
    if (applied.updated) r.filledFields.push("split_sentence");
    r.card = VocabStore.getCards().find((x) => Number(x.id) === Number(c.id)) || c;
    r.remaining = backfillNeeds(r.card);
  }
  const batches = [];
  const aiCards = targets
    .map((c) => VocabStore.getCards().find((x) => Number(x.id) === Number(c.id)) || c)
    .filter((c) => backfillNeeds(c).some((f) => f !== "split_sentence"));
  for (let i = 0; i < aiCards.length; i += 10) batches.push(aiCards.slice(i, i + 10));
  let doneCards = targets.length - aiCards.length;
  const setStatus = () => { if (status) status.textContent = `補齊中 ${doneCards}/${targets.length} 張…`; };
  setStatus();

  const currentCard = (id) => VocabStore.getCards().find((c) => Number(c.id) === Number(id));
  const applyGen = (card, gen, err, resultId = card.id) => {
    const r = results.get(Number(resultId));
    /* 卡已被合併移除（同批原形卡先處理等）：視為已完成，不再重送 */
    if (!currentCard(card.id) && r.mergedNote) {
      r.remaining = backfillNeeds(r.card);
      r.reason = r.remaining.length ? backfillRemainingReason(r.remaining, gen, err) : "";
      return r;
    }
    const fresh = currentCard(card.id) || card;
    if (gen) {
      const merged = mergeBackfill(fresh, gen);
      const applied = Object.keys(merged.patch).length
        ? VocabStore.applyBackfill(card.id, merged.patch) : { updated: false, fields: [] };
      const realFields = (applied.fields || []).filter((f) => f !== "backfill_term_base_checked");
      r.filledFields.push(...realFields);
      if (merged.checkedTermBase) r.checkedReason = merged.checkedReason;
      if (merged.renameRejected) r.renameRejected = merged.renameRejected;
      if (realFields.includes("term") && merged.patch.term) {
        r.renamedNote = `${fresh.term} → ${merged.patch.term}`;
        if (!r.filledFields.includes("term_base")) r.filledFields.push("term_base");
      }
      if (merged.mergeDuplicate) {
        const m = VocabStore.mergeDuplicateCards(
          [merged.mergeDuplicate.keepId, Number(card.id)],
          { keepId: merged.mergeDuplicate.keepId, baseTerm: merged.mergeDuplicate.baseTerm });
        if (m.merged) {
          /* 合併會清掉保留卡的檢查標記；保留卡 term 就是 AI 判斷好的形式，
             直接記 v5 已檢查，按一次補齊就處理完、不必再按一次 */
          VocabStore.applyBackfill(merged.mergeDuplicate.keepId,
            { backfill_term_base_checked: `v5:${merged.mergeDuplicate.baseTerm}` });
          r.mergedNote = `${merged.mergeDuplicate.fromTerm} 已改成 ${merged.mergeDuplicate.baseTerm}，並與原有卡合併`;
          r.filledFields.push("term_base");
          r.card = currentCard(merged.mergeDuplicate.keepId) || r.card;
        }
      }
    }
    const after = currentCard(card.id) || r.card || fresh;
    r.card = after;
    r.remaining = backfillNeeds(after);
    if (!r.remaining.length && after.pending_backfill) VocabStore.applyBackfill(after.id, { pending_backfill: false });
    r.reason = r.remaining.length ? backfillRemainingReason(r.remaining, gen, err) : "";
    return r;
  };
  const requestItems = async (input, mustFill) => {
    const data = await callGeminiJson(apiKey, [{ text: backfillPrompt(input, mustFill) }],
      "gemini-3.5-flash-lite", { schema: "backfill", retryOnBadJson: false });
    const items = Array.isArray(data) ? data : (data.items || data.cards || data.results || []);
    return Array.isArray(items) ? items : [];
  };
  try {
    if (status) { status.style.whiteSpace = "pre-line"; status.textContent = scanText + "\n補齊中…"; }
    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const input = batch.map((c) => backfillInput(c, backfillNeeds(c)));
      let items = null, lastErr = null;
      try { items = await requestItems(input, true); if (!items.length) items = null; }
      catch (err) { lastErr = err; }
      if (!items) {
        for (const card of batch) { applyGen(card, null, lastErr || new Error("AI 沒回傳內容")); doneCards++; }
      } else {
        const matched = matchBackfillItems(batch, items);
        batch.forEach((card, idx) => {
          const gen = matched[idx];
          applyGen(card, gen, gen ? null : new Error("AI 回傳對不上單字")); doneCards++;
        });
      }
      setStatus();
      if (b < batches.length - 1) await sleepMs(1000);
    }
    progress.done();
    const all = [...results.values()];
    const complete = all.filter((r) => !r.remaining.length);
    const partial = all.filter((r) => r.remaining.length && r.filledFields.length);
    const failed = all.filter((r) => r.remaining.length && !r.filledFields.length);
    const checked = all.filter((r) => r.checkedReason);
    const mergedCards = all.filter((r) => r.mergedNote);
    const lines = [`補齊完成：完全補完 ${complete.length} 張、部分補齊 ${partial.length} 張、失敗 ${failed.length} 張。`];
    if (meaningCleaned) lines.push(`已清理 ${meaningCleaned} 張中文意思重複的詞性（本機清理，沒送 AI）。`);
    const renamedCards = all.filter((r) => r.renamedNote);
    if (renamedCards.length) lines.push(`改掉 ${renamedCards.length} 張：${renamedCards.map((r) => r.renamedNote).join("、")}。`);
    for (const r of mergedCards) lines.push(`${r.mergedNote}（紀錄、星星、原圖保留）。`);
    for (const r of all.filter((x) => x.renameRejected)) lines.push(`• ${r.card.term}：${r.renameRejected}，再按一次補齊會重試。`);
    if (checked.length) lines.push(`已檢查不用改 ${checked.length} 張（${checked.map((r) => r.card.term).join("、")}），之後不會再重送。`);
    for (const r of [...partial, ...failed]) {
      lines.push(`• ${r.card.term}：還缺${r.remaining.map(backfillFieldLabel).join("、")}；原因：${r.reason || "AI 沒生成缺的欄位"}`);
    }
    if (status) {
      status.style.whiteSpace = "pre-line";
      status.textContent = lines.join("\n");
    }
    showToast(`補齊完成：完全補完 ${complete.length} 張、部分補齊 ${partial.length} 張、失敗 ${failed.length} 張`);
    loadLibrary();
  } catch (err) {
    progress.fail();
    err = tagAiError(err, { model: err?.model || "gemini-3.5-flash-lite" });
    if (status) status.textContent = "補齊失敗：" + friendlyGeminiError(err);
    showToast("補齊失敗：" + friendlyGeminiError(err));
  } finally {
    backfillRunning = false;
    endAiOperation();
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
  let cards = data.cards || [];
  const kind = $("libraryKindFilter") ? $("libraryKindFilter").value : "all";
  if (kind === "word") cards = cards.filter((c) => !VocabStore.isPhraseCard(c));
  if (kind === "phrase") cards = cards.filter((c) => VocabStore.isPhraseCard(c));
  const dupGroups = VocabStore.duplicateGroups();
  const dupById = new Map();
  dupGroups.forEach((g) => g.cards.forEach((c) => dupById.set(Number(c.id), g)));
  if (state.libraryFilter === "duplicate") cards = cards.filter((c) => dupById.has(Number(c.id)));
  const sort = $("librarySort") ? $("librarySort").value : "default";
  if (sort === "az" || sort === "za") {
    cards = cards.slice().sort((a, b) => String(a.term).localeCompare(String(b.term), "en", { sensitivity: "base" }) * (sort === "az" ? 1 : -1));
  } else if (state.libraryFilter === "duplicate") {
    cards = cards.slice().sort((a, b) => VocabStore.duplicateKey(a).localeCompare(VocabStore.duplicateKey(b)));
  } else if (state.libraryFilter === "merged") {
    cards = cards.slice().sort((a, b) => Number(b.encounter_count || 0) - Number(a.encounter_count || 0)
      || String(a.term).localeCompare(String(b.term), "en", { sensitivity: "base" }));
  }
  renderLibrary(cards, dupById);
}

function activityLineHtml(c) {
  const dates = [c.last_swipe_at, c.last_familiarity_at, c.last_quiz_at].filter(Boolean).sort();
  const last = dates.length ? dates[dates.length - 1].slice(0, 10) : "";
  return `<div style="font-size:0.84rem;color:var(--ink-muted);">刷 ${Number(c.swipe_count || 0)}・熟悉 ${Number(c.familiarity_count || 0)}・測驗 對${Number(c.quiz_correct || 0)}錯${Number(c.quiz_wrong || 0)}${last ? `・最後 ${escapeHtml(last)}` : ""}</div>`;
}

function renderLibrary(cards, dupById = new Map(), listId = "libraryList") {
  state.libraryCardsMap.clear();
  cards.forEach((c) => state.libraryCardsMap.set(c.id, c));
  const list = $(listId);
  if (!cards.length) {
    list.innerHTML = state.libraryFilter === "starred"
      ? `<div class="card empty-state" style="grid-column:1/-1;"><p>還沒有標記單字</p><span>在字庫或複習卡片右上角按星星，標記的卡會出現在這裡</span></div>`
      : state.libraryFilter === "merged"
        ? `<div class="card empty-state" style="grid-column:1/-1;"><p>還沒有合併過的單字</p><span>同一個單字出現 2 次以上、合成一張後，會出現在這裡</span></div>`
        : `<div class="card empty-state" style="grid-column:1/-1;"><p>找不到符合的單字</p><span>請切換篩選條件，或先拍照上傳筆記</span></div>`;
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
          <div style="display:flex;align-items:center;gap:6px;">
            ${c.encounter_count >= 2 ? `<span class="stamp stamp-spell">錯 ${c.encounter_count} 次</span>` : `<span class="stamp stamp-neutral">${escapeHtml(c.source_tags || "未分類")}</span>`}
            <button class="btn btn-sm btn-outline" type="button" aria-label="${c.starred ? "取消標記" : "標記重點"}" title="${c.starred ? "取消標記" : "標記重點"}" style="font-size:1.15rem;line-height:1;color:${c.starred ? "#e8a100" : "var(--ink-muted)"};" onclick="toggleStarCard(${c.id})">${c.starred ? "★" : "☆"}</button>
          </div>
        </div>
        <div class="vocab-card-badges">
          ${dupById.has(Number(c.id)) ? `<span class="stamp stamp-duplicate">重複 ×${dupById.get(Number(c.id)).cards.length}</span>` : ""}
          ${strategyStampHtml(c.ceec_level, c.study_strategy, c.ceec_level_source)}
          ${c.is_essay_vocab ? `<span class="stamp stamp-essay">作文可用</span>` : ""}
          ${(c.pending_backfill || backfillNeeds(c).some((f) => f !== "term_base")) ? `<span class="stamp">待補</span>` : ""}
          <span class="stamp ${c.last_rating ? `rate-${c.last_rating}` : "stamp-neutral"}">${escapeHtml(
            { 1: "熟悉度：忘記", 2: "熟悉度：模糊", 3: "熟悉度：記得", 4: "熟悉度：超熟" }[c.last_rating] || "尚未標記"
          )}</span>
        </div>
        <div style="font-weight:700;color:var(--navy);">${escapeHtml(c.meaning_zh)}</div>
        ${activityLineHtml(c)}
        ${c.secondary_meaning ? `<div style="font-size:0.84rem;color:var(--amber);">熟詞僻義：${escapeHtml(c.secondary_meaning)}</div>` : ""}
        ${c.polysemy ? `<div style="font-size:0.84rem;">一字多義：${escapeHtml(c.polysemy)}</div>` : ""}
        ${c.word_family ? `<div style="font-size:0.84rem;">詞性家族：${escapeHtml(c.word_family)}</div>` : ""}
        ${c.confusable_words ? `<div style="font-size:0.84rem;color:var(--red);">易混淆：${escapeHtml(c.confusable_words)}</div>` : ""}
        ${c.collocations ? `<div style="font-size:0.84rem;">搭配詞：${escapeHtml(c.collocations)}</div>` : ""}
        ${c.handwritten_note ? `<div style="font-size:0.84rem;color:var(--ink-muted);">筆記：${escapeHtml(c.handwritten_note)}</div>` : ""}
        ${c.original_sentence ? `<div style="font-size:0.84rem;">原文：${escapeHtml(c.original_sentence)}</div>` : ""}
        ${(c.example_sentence || c.context_sentence) ? `<div style="font-size:0.84rem;">例句：${escapeHtml(c.example_sentence || c.context_sentence)}</div>` : ""}
        <div class="vocab-card-actions">
          <button class="btn btn-sm btn-outline" type="button" onclick="speakCardFromLibrary(${c.id})">發音</button>
          ${c.notes && c.notes.length ? `<button class="btn btn-sm btn-outline" type="button" onclick="openLibraryNoteModal(${c.id})">原圖</button>` : ""}
          ${dupById.has(Number(c.id)) ? `<button class="btn btn-sm btn-outline" type="button" onclick="mergeDuplicateGroup(${c.id})">合併這組重複</button>` : ""}
          <button class="btn btn-sm btn-danger" type="button" onclick="deleteLibraryCard(${c.id})">刪除</button>
        </div>
      </article>`
    )
    .join("");
}

window.toggleStarCard = (id) => {
  const r = VocabStore.toggleStar(id);
  showToast(r.starred ? "已加入標記單字" : "已取消標記");
  loadLibrary();
};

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

window.mergeDuplicateGroup = (id) => {
  const group = VocabStore.duplicateGroups().find((g) => g.cards.some((c) => Number(c.id) === Number(id)));
  if (!group) { showToast("這組已經不是重複了"); loadLibrary(); return; }
  const names = group.cards.map((c) => c.term).join("、");
  if (!confirm(`把這 ${group.cards.length} 張重複卡合併成一張嗎？\n${names}\n\n刷單字、熟悉度、測驗紀錄會加總，原圖和標籤會保留。`)) return;
  const r = VocabStore.mergeDuplicateCards(group.cards.map((c) => c.id));
  updateStatsUI(r.stats);
  showToast(`已合併 ${r.merged} 張重複卡，紀錄保留`);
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

/* 匯出備份：下載 JSON（卡片、紀錄、今日計數、原圖、API Key） */
async function exportBackupFile() {
  try {
    const data = await VocabStore.exportBackup();
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    a.href = url;
    a.download = `english-pages-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`已匯出備份（${data.cards.length} 張卡、${data.notes.length} 張原圖）`);
  } catch (err) {
    showToast("匯出失敗：" + err.message);
  }
}

/* 匯入備份：先確認再合併，同單字以備份為準，現有其他卡保留 */
async function importBackupFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast("匯入失敗：這不是有效的備份檔");
    return;
  }
  if (!data || !Array.isArray(data.cards)) {
    showToast("匯入失敗：這不是有效的備份檔");
    return;
  }
  const noteCount = Array.isArray(data.notes) ? data.notes.length : 0;
  const keyNote = (typeof data.api_key === "string" && data.api_key.trim() ? "\n備份含 API Key，匯入後會一併還原。" : "") + (typeof data.spotify_client_id === "string" && data.spotify_client_id.trim() ? "\n備份含 Spotify Client ID，匯入後會一併還原。" : "");
  if (!window.confirm(`匯入備份？\n備份裡有 ${data.cards.length} 張卡、${noteCount} 張原圖。${keyNote}\n同一個單字會以備份為準更新，現有其他卡不會被刪。`)) return;
  try {
    const r = await VocabStore.importBackup(data);
    if (r.api_key_restored) {
      const keyInput = $("staticApiKeyInput");
      if (keyInput) keyInput.value = localStorage.getItem("gsat_gemini_api_key") || "";
      $("apiKeyGuide")?.classList.add("hidden");
    }
    updateStatsUI(r.stats);
    loadLibrary();
    showToast(`匯入完成：新增 ${r.added} 張、更新 ${r.updated} 張、原圖 ${r.notes} 張${r.api_key_restored ? "、API Key 已還原" : ""}`);
  } catch (err) {
    showToast("匯入失敗：" + err.message);
  }
}

function bindEvents() {
  document.querySelectorAll(".nav-btn, .bottom-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("cameraInput").addEventListener("change", (e) => handleImageSelected(e.target.files[0]));
  $("fileInput").addEventListener("change", (e) => handleImagesSelected(e.target.files));

  const applySourceTag = (value, save = true) => {
    const tag = String(value ?? "").trim();
    state.currentSourceTag = tag;
    $("sourceTagInput").value = tag;
    document.querySelectorAll(".tag-chip").forEach((c) => c.classList.toggle("active", c.dataset.tag === tag));
    if (save) { try { localStorage.setItem("gsat_source_tag", tag); } catch (e) { /* ignore */ } }
  };
  let savedSourceTag = null;
  try { savedSourceTag = localStorage.getItem("gsat_source_tag"); } catch (e) { /* ignore */ }
  applySourceTag(savedSourceTag === null ? $("sourceTagInput").value : savedSourceTag, false);
  document.querySelectorAll(".tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => applySourceTag(chip.dataset.tag));
  });
  $("sourceTagInput").addEventListener("input", (e) => {
    const tag = e.target.value.trim();
    state.currentSourceTag = tag;
    document.querySelectorAll(".tag-chip").forEach((c) => c.classList.toggle("active", c.dataset.tag === tag));
    try { localStorage.setItem("gsat_source_tag", tag); } catch (err) { /* ignore */ }
  });

  const setCaptureMode = (mode) => {
    state.captureMode = mode;
    $("modeCorrectionBtn")?.classList.toggle("active", mode === "correction");
    $("modeWordListBtn")?.classList.toggle("active", mode === "wordlist");
    const hint = $("captureModeHint");
    if (hint) hint.textContent = mode === "wordlist"
      ? "單字清單辨識：上傳寫滿單字的照片，圖中所有英文單字全部抓下來生成卡片。"
      : "訂正辨識：只抓紅筆與螢光筆標記的單字，鉛筆、黑筆不抓。";
  };
  $("modeCorrectionBtn")?.addEventListener("click", () => setCaptureMode("correction"));
  $("modeWordListBtn")?.addEventListener("click", () => setCaptureMode("wordlist"));
  const setExtractModel = (model) => {
    if (!["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"].includes(model)) model = "gemini-3.5-flash-lite"; /* 無效／舊的自動改預設 Lite */
    state.extractModel = model;
    try { localStorage.setItem("gsat_extract_model", model); } catch (e) { /* ignore */ }
    document.querySelectorAll(".model-choice").forEach((b) => b.classList.toggle("active", b.dataset.model === model));
    const hint = $("modelChoiceHint");
    if (hint) hint.textContent = `只用 ${modelLabel(model)} 抓字，失敗就停、不會自動換其他模型，畫面會寫明失敗原因。卡片內容生成固定用 Gemini 3.5 Flash Lite。`;
    renderModelUsage();
  };
  document.querySelectorAll(".model-choice").forEach((btn) => {
    btn.addEventListener("click", () => setExtractModel(btn.dataset.model));
  });
  /* 全部人一次性改預設 Lite：第一次載入新版先切 Lite，之後自己改選會記住 */
  let initialExtractModel = "gemini-3.5-flash-lite";
  try {
    if (localStorage.getItem("gsat_extract_model_default_lite_v1")) {
      initialExtractModel = localStorage.getItem("gsat_extract_model") || "gemini-3.5-flash-lite";
    } else {
      localStorage.setItem("gsat_extract_model_default_lite_v1", "1");
    }
  } catch (e) { /* localStorage 不可用就用預設 Lite */ }
  setExtractModel(initialExtractModel);
  $("extractBtn").addEventListener("click", runExtraction);
  $("supplementBtn")?.addEventListener("click", runSupplementGeneration);
  $("clearAllBtn")?.addEventListener("click", clearAllExtractedItems);
  $("saveBatchBtn").addEventListener("click", saveBatchCards);

  $("manualWordAddBtn").addEventListener("click", () => generateCardFromWord());
  if ($("backfillBtn")) $("backfillBtn").addEventListener("click", runBackfill);
  $("manualWordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") generateCardFromWord();
  });
  $("homeWordAddBtn").addEventListener("click", () => generateCardFromWord("homeWordInput", "homeWordAddBtn"));
  $("homeWordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") generateCardFromWord("homeWordInput", "homeWordAddBtn");
  });
  if ($("statTodayCard")) $("statTodayCard").addEventListener("click", () => $("statTodayDetail")?.classList.toggle("hidden"));
  if ($("exportBackupBtn")) $("exportBackupBtn").addEventListener("click", exportBackupFile);
  if ($("importBackupInput")) $("importBackupInput").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) importBackupFile(file);
  });
  $("searchInput").addEventListener("input", loadLibrary);
  $("libraryTagFilter").addEventListener("change", loadLibrary);
  if ($("libraryKindFilter")) $("libraryKindFilter").addEventListener("change", loadLibrary);
  if ($("librarySort")) $("librarySort").addEventListener("change", loadLibrary);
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
renderDebugLog();
$("copyDebugLogBtn")?.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(debugLogText()); showToast("除錯紀錄已複製"); }
  catch (_) { showToast("複製失敗，請長按紀錄文字複製"); }
});
$("checkKeyBtn")?.addEventListener("click", checkKeyAndModels);
restoreExtractDraft();

function maybeShowSilentReminder() {
  if (localStorage.getItem("gsat_silent_reminder_shown")) return;
  const modal = $("silentReminder");
  if (!modal) return;
  localStorage.setItem("gsat_silent_reminder_shown", "1");
  modal.classList.remove("hidden");
  const ok = $("silentReminderOk");
  if (ok && !boundEls.has(ok)) {
    boundEls.add(ok);
    ok.addEventListener("click", () => modal.classList.add("hidden"));
  }
}

function initApiKeyGuide() {
  const keyInput = $("staticApiKeyInput");
  const guide = $("apiKeyGuide");
  if (!guide || boundEls.has(guide)) return;
  boundEls.add(guide);
  // 已有 Key 的舊使用者不跳靜音提醒，只給第一次存 Key 的人
  if ((localStorage.getItem("gsat_gemini_api_key") || "").trim() && !localStorage.getItem("gsat_silent_reminder_shown")) {
    localStorage.setItem("gsat_silent_reminder_shown", "1");
  }
  $("apiKeyGuideClose")?.addEventListener("click", () => guide.classList.add("hidden"));
  const guideInput = $("apiKeyGuideInput");
  guideInput?.addEventListener("input", () => {
    const v = (guideInput.value || "").trim();
    if (v.length < 20) return;
    localStorage.setItem("gsat_gemini_api_key", v);
    if (keyInput) keyInput.value = v;
    renderModelUsage();
    guide.classList.add("hidden");
    showToast("API Key 已儲存，之後不會再跳這個頁面");
    maybeShowSilentReminder();
  });
  $("changeOwnKeyBtn")?.addEventListener("click", () => {
    if (guideInput) guideInput.value = "";
    guide.classList.remove("hidden");
  });
  if (!(localStorage.getItem("gsat_gemini_api_key") || "").trim() && localStorage.getItem("gsat_first_intro_seen")) {
    guide.classList.remove("hidden");
  }
}
initApiKeyGuide();

/* 第一次使用介紹：和更新提醒分開。
   全新使用者（沒卡片、沒 Key、沒看過介紹）先看介紹，關閉後才跳 API Key 教學；
   舊使用者（有卡片或 Key）不跳介紹，只記為已看過。新使用者自動跳一次；首頁「使用介紹」按鈕所有人都能隨時打開。 */
function initFirstIntro() {
  const modal = $("firstIntro");
  if (!modal || boundEls.has(modal)) return;
  boundEls.add(modal);
  const okBtn = $("firstIntroOk");
  let manualOpen = false;
  const openIntro = (manual = false) => {
    manualOpen = manual;
    if (okBtn) okBtn.textContent = manual ? "知道了" : "開始設定 API Key";
    modal.classList.remove("hidden");
    modal.querySelector(".first-intro-card")?.scrollTo(0, 0);
  };
  const closeIntro = () => {
    modal.classList.add("hidden");
    localStorage.setItem("gsat_first_intro_seen", "1");
    if (!manualOpen && !(localStorage.getItem("gsat_gemini_api_key") || "").trim()) {
      $("apiKeyGuide")?.classList.remove("hidden");
    }
  };
  $("introBtn")?.addEventListener("click", () => openIntro(true));
  okBtn?.addEventListener("click", closeIntro);
  $("firstIntroClose")?.addEventListener("click", closeIntro);

  if (localStorage.getItem("gsat_first_intro_seen")) return;
  let hasCards = false;
  try { hasCards = VocabStore.getCards().length > 0; } catch { hasCards = false; }
  const hasKey = Boolean((localStorage.getItem("gsat_gemini_api_key") || "").trim());
  if (hasCards || hasKey) {
    /* 舊使用者不跳第一次介紹；沒 Key 的照舊跳 API Key 教學 */
    localStorage.setItem("gsat_first_intro_seen", "1");
    if (!hasKey) $("apiKeyGuide")?.classList.remove("hidden");
    return;
  }
  $("apiKeyGuide")?.classList.add("hidden");
  openIntro();
}
initFirstIntro();

/* 更新提醒：每次網站更新在 CHANGELOG 尾端加一筆（version 遞增，date 加上推送的實際時間 time，如「03:33」），
   並同步換 index.html 裡 app.js 的版本參數破快取。
   手機只存看過的版本（gsat_seen_update_version），只跳沒看過的更新，
   跳過多次會合併成一次；一顯示就記為看過，不用等按「知道了」。
   新增功能在該筆加 feature: true，重點整理會用紅字標出；必做用 must，一樣紅字置頂。 */
const CHANGELOG = [
  {
    version: 2,
    date: "2026-12-20",
    time: "22:28",
    summary: "動詞存原形，舊卡按補齊會檢查。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "動詞一律存原形：辨識和輸入生成都會把過去式等變化形改回原形（assigned→assign），ed/ing 形容詞保留。",
      "補齊舊卡會順便檢查舊卡：存成變化形的動詞會改回原形。",
    ],
    note: "舊卡要改原形，請到首頁按一次「補齊舊卡」。",
  },
  {
    version: 3,
    feature: true,
    date: "2026-12-20",
    time: "22:45",
    summary: "測驗可續做、分單字／片語；字庫可排序、合併重複卡。",
    items: [
      "測驗做到一半跳出去或刷新，不會不見：回測驗頁可以按「繼續上次」接著做，也可以按「重新開始」。",
      "測驗頁上方會顯示今天測了幾題、對幾題錯幾題，累積總數也看得到。",
      "測驗可以分開測：上方選「全部」「只測單字」或「只測片語」。",
      "字庫可以選只看單字或只看片語，也可以照字母 A-Z 排列。",
      "字庫會標出重複抓的卡（紅色「重複」標籤）：按「重複」篩選只看重複的，按「合併這組重複」確認後合成一張，刷單字、熟悉度、測驗紀錄和原圖都會保留。",
    ],
    note: "注意：合併前會先跳確認，取消就不會動。更新後請滑掉重開一次。",
  },
  {
    version: 4,
    feature: true,
    date: "2026-12-20",
    time: "22:49",
    summary: "測驗新增今日／累積錯題清單，可重測。",
    items: [
      "測驗頁新增「錯題清單」：可以選「今日錯題」或「累積錯題」，會列出英文、詞性和中文，也會寫錯了幾次。",
      "看完錯題清單，可以按「重測今日錯題」或「重測累積錯題」，只測清單裡的字。",
    ],
    note: "注意：累積錯題馬上看得到以前錯過的字；今日錯題從這次更新後開始記是哪個字。更新後請滑掉重開一次。",
  },
  {
    version: 5,
    date: "2026-12-20",
    time: "22:54",
    summary: "測驗頁分「測驗／錯題」兩頁。",
    items: [
      "測驗頁分開了：上方可以選「測驗」或「錯題」，一進去先看到測驗，錯題清單不會擋在題目上面。",
      "要看錯題，按上方的「錯題」；裡面可以選「今日錯題」或「累積錯題」，也可以按重測，只測錯題裡的字。",
      "測驗做到一半切去看錯題，再切回「測驗」，題目會留在原來那一題，不會重新開始。",
    ],
    note: "注意：更新後請滑掉重開一次，才會看到新的分頁。",
  },
  {
    version: 6,
    date: "2026-12-20",
    time: "22:59",
    summary: "熟悉度翻卡直接換到答案頁。",
    items: [
      "複習的「熟悉度」翻卡改成像換一頁：點卡片翻面，直接看到答案那一頁，不用再往下滑過單字。",
      "答案頁上方有「← 回單字」按鈕，點卡片任意處或按空白鍵也可以翻回單字那一頁。",
      "標記熟悉度（忘記／模糊／記得／超熟）按鈕還在答案頁最下面；標記完下一張會自動回到單字頁最上面。",
    ],
    note: "注意：更新後請滑掉重開一次。刷單字和易混淆模式沒有變。",
  },
  {
    version: 11,
    feature: true,
    date: "2026-12-21",
    time: "00:43",
    summary: "複習一輪制，離開再進來接著刷。",
    items: [
      "複習改成一輪一輪刷：「刷單字」「熟悉度」「易混淆」會先把卡隨機排成一輪，畫面會顯示「這一輪幾／幾」。",
      "沒刷完就離開，下次進來會回到上次看到的那張接著刷，不會重新隨機，所以每張都會刷到。",
      "整輪刷完會顯示「這一輪刷完了」，按「開始新一輪」才會重新隨機排；新加入的卡會排進這一輪還沒刷的部分。",
      "複習頁上方的「重新整理」改成「重新一輪」，按下去會把目前模式重新隨機排一輪。",
    ],
    note: "注意：三個模式各算一輪，進度分開記。更新後請滑掉重開一次。",
  },
  {
    version: 12,
    feature: true,
    date: "2026-12-21",
    time: "01:15",
    summary: "首頁有「使用介紹」按鈕。",
    items: [
      "首頁「補齊舊卡」旁邊新增「使用介紹」按鈕，所有人都能隨時點開看網站怎麼用。",
      "第一次進來的人還是會先自動看到使用介紹，看完才會跳 API Key 教學。",
    ],
    note: "注意：更新後請滑掉重開一次，才會看到新按鈕。",
  },
  {
    version: 14,
    feature: true,
    date: "2026-12-22",
    time: "16:17",
    summary: "拍照可選抓字模型、看今日次數，失敗會寫原因。",
    items: [
      "拍照頁可以自己選抓字模型：Gemini 4 Hydrogen 最準、Gemini 3.8 Flash 次準、Gemini 3.5 Flash Lite 最穩定、最快、額度最多。只用選的那個，失敗就停、不會自動換。",
      "拍照頁會顯示每個模型今天已用幾次、免費上限和還剩幾次（Hydrogen／3.8 各 20 次、Lite 500 次，抓字和生成都算；是手機自己算的估算）。",
      "辨識失敗不再只寫「額度不足或失敗」：會寫明哪個模型、為什麼失敗（額度用完、Key 錯誤、模型沒開通、網路等）和下一步怎麼做；Key 錯誤會立刻停，不再浪費其他模型額度。",
    ],
    note: "注意：次數是估算，換 Key 或在別的地方用過同一把 Key，實際額度可能不同。更新後請滑掉重開一次。",
  },
  {
    version: 16,
    feature: true,
    date: "2026-12-22",
    time: "16:58",
    summary: "卡片可按星星，字庫／複習有「標記單字」。",
    items: [
      "單字卡右上角多了星星：在字庫或複習時按星星，就能把重點單字標記起來。",
      "字庫和複習都有「標記單字」入口，按下去只看按過星星的卡，再按一次星星就取消標記。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 17,
    feature: true,
    date: "2026-12-22",
    time: "19:14",
    summary: "錯題可測常錯10／20題；一般測驗一輪不重複。",
    items: [
      "測驗頁「錯題」裡的「累積錯題」最上面新增「測常錯10題」和「測常錯20題」兩個按鈕。",
      "按下去會挑累積錯最多次的字來測，錯題不到 10 或 20 個就測全部；答完後對錯次數會照常更新。",
      "一般測驗改成一輪一輪測：先把字隨機排好，答過的字這一輪不會重複出現，全部測完才會排新一輪，不會一直測到同樣的字。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 18,
    date: "2026-12-22",
    time: "19:20",
    summary: "補齊結果分完全／部分／失敗，列出缺什麼和原因。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "首頁「補齊舊卡」結果會顯示在按鈕下方整行，按鈕不會再被擠成直排；結果分完全補完、部分補齊、失敗幾張。",
      "沒補完的卡會逐一列出哪個單字、還缺什麼、為什麼。",
      "動詞原形會依原文檢查，不用改的卡不會算失敗。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 19,
    date: "2026-12-22",
    time: "19:31",
    summary: "沒原文不拆，直接補例句。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "「補齊舊卡」修正：沒有原文的卡不再要求拆分，會直接補例句；已有內容不覆蓋。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 20,
    date: "2026-12-22",
    time: "19:38",
    summary: "動詞依原文還原，已有原形卡自動合併。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "「補齊舊卡」依原文判斷：動詞還原原形，已有原形卡會自動合併（紀錄、星星、原圖保留）；-ed／-ing 形容詞保留。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 21,
    feature: true,
    date: "2026-12-23",
    time: "17:28",
    summary: "生成改分批，沒生成到的請按「補生成」。",
    items: [
      "拍照辨識後卡片改成分批生成，逐張填入，不用等全部寫完。",
      "有卡片沒生成到或缺中文、例句，會寫明是哪幾張、缺什麼，旁邊有紅字提醒：請按「補生成」補齊，不會自動一直等。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 22,
    feature: true,
    date: "2026-12-23",
    time: "17:57",
    summary: "原文只抓文章句，正確答案會填回題幹。",
    items: [
      "拍照辨識的原文只抓文章或題幹的句子；正確答案是選項時，會填回題幹空格那一句。",
      "錯誤選項和單字清單不會再被當成原文。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 23,
    feature: true,
    date: "2026-12-23",
    time: "20:59",
    summary: "辨識失敗可一鍵換模型，請求不擠、不亂重送。",
    items: [
      "辨識失敗時，「確認單字」區下方會出現「改用其他模型再試」按鈕，按了才換模型重跑，不會自動換。",
      "請求改成排隊送出，不再自己擠爆；失敗原因會寫清楚。",
      "模型次數顯示成功和已送出，剩餘次數不把失敗亂扣。",
    ],
    note: "注意：更新後請滑掉重開一次。抓字模型還是自己選，失敗不會自動換。",
  },
  {
    version: 24,
    feature: true,
    date: "2026-12-23",
    time: "21:06",
    summary: "辨識結果會存草稿，模型說明可查紀錄與 Key。",
    items: [
      "抓好的單字會自動存草稿：跳出再回來還在，不用重抓；存入單字庫後草稿會清掉。",
      "拍照頁「模型說明」裡有最近 10 次請求紀錄可一鍵複製，也有「檢查 Key 與模型」按鈕，不耗生成額度。",
      "形容詞不再誤合併、手動輸入不洗掉拍照結果、舊單字會掛上新原圖。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 25,
    feature: true,
    date: "2026-12-23",
    time: "21:29",
    summary: "塞車會等一下重試，兩張照片合併辨識。",
    items: [
      "Google 塞車很快失敗時，會等 3 秒自動重試 1 次；等太久才失敗就不重試，不讓你乾等。",
      "選 Gemini 4 Hydrogen 或 Gemini 3.8 Flash 時，兩張照片合併成一次辨識，省一次額度。",
      "生成和 Lite 抓字改逐批排隊送出，比較不撞每分鐘上限。",
    ],
    note: "注意：更新後請滑掉重開一次。抓字模型還是自己選，不會自動換。",
  },
  {
    version: 26,
    feature: true,
    date: "2026-12-23",
    time: "21:38",
    summary: "Lite 辨識更清楚，局部出現的字會提醒確認。",
    items: [
      "選 Gemini 3.5 Flash Lite 時，改用原圖切上半／下半辨識，顏色不加重，紅筆和鉛筆比較不會混。",
      "只在局部切圖出現、整張沒看到的字，會標「局部出現，請確認」，不會自動刪掉。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 27,
    date: "2026-12-23",
    time: "22:33",
    summary: "句首大寫的普通單字會存成小寫，專有名詞保留。",
    items: [
      "辨識到句首大寫的普通單字，存入字庫時自動改小寫；專有名詞仍保留大寫。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 28,
    feature: true,
    date: "2026-12-24",
    time: "08:49",
    summary: "辨識結果可一鍵清除全部。",
    items: [
      "辨識結果上方有「清除全部」：按了先確認，只清還沒存入字庫的這批卡和草稿，字庫裡已存的不會被刪。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 29,
    date: "2026-12-24",
    time: "09:02",
    summary: "動詞原形改由 AI 逐張檢查，舊卡請按補齊舊卡。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "補齊舊卡不再先用程式篩：沒檢查過的動詞卡全部給 AI 依原文判斷原形，rose→rise 這種不規則變化也查得到；檢查過的之後不再重送。",
    ],
    note: "注意：第一次按補齊舊卡請求會比較多。更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 30,
    feature: true,
    date: "2026-12-24",
    time: "09:44",
    summary: "字庫新增『已合併』篩選。",
    items: [
      "到字庫按『已合併』，只看出現 2 次以上、已合成一張的單字，次數多的排前面。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 31,
    feature: true,
    date: "2026-12-24",
    time: "12:00",
    summary: "預設改用 Gemini 3.5 Flash Lite，最穩定、最快。",
    must: "辨識完請自己再檢查一次有沒有多抓或漏抓。",
    items: [
      "更新後抓字模型會先改成 Gemini 3.5 Flash Lite，之後自己改選其他模型會記住。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 32,
    feature: true,
    date: "2026-12-24",
    time: "17:46",
    summary: "中文意思壞掉的卡，按補齊舊卡可修好。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "測驗選項一整坨、或中文意思塞了音標例句的卡，按補齊舊卡會自動修好；之後生成也會擋下壞意思。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 33,
    feature: true,
    date: "2026-12-24",
    time: "17:57",
    summary: "詞性塞錯欄位的卡，按補齊舊卡可修好。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "字庫或測驗選項一整坨、詞性塞了音標例句的卡，按補齊舊卡會自動修好；之後生成也會擋下壞詞性。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 34,
    feature: true,
    date: "2026-12-24",
    time: "18:02",
    summary: "字庫搜尋只搜單字和中文意思。",
    items: [
      "例句裡有這個字的其他卡不會再跑出來，完全一樣的單字排第一。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 35,
    date: "2026-12-26",
    time: "14:02",
    summary: "片語所有格改成 one's，固定的保留。",
    items: [
      "辨識片語時 my/your/his/her 等會改成 one's（do his best→do one's best），固定用法不改。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 36,
    date: "2026-12-26",
    time: "14:11",
    summary: "舊卡片語所有格改 one's，請按補齊舊卡。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "按補齊舊卡會檢查舊卡：片語的 my/your/his/her 等改成 one's，固定用法保留；改完跟已有的 one's 卡重複會自動合併。檢查過的之後不再重送。",
    ],
    note: "注意：第一次按補齊舊卡請求會比較多。更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 37,
    date: "2026-12-28",
    time: "19:46",
    summary: "拼字不同不再算重複。",
    items: [
      "beside/besides、concern/concerning 這種不同字，不再叫你合併；拼字完全相同才算重複。",
    ],
    note: "注意：更新後請滑掉重開一次。",
  },
  {
    version: 38,
    date: "2026-12-29",
    time: "14:58",
    summary: "中文意思不再重複詞性，舊卡請按補齊舊卡。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "中文意思開頭重複的詞性會拿掉：例如「v. 培養」只留「培養」，詞性看上方詞性欄就好。",
      "舊卡按「補齊舊卡」會在本機清理，不送 AI、不花額度，清完會告訴你清了幾張。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 39,
    date: "2026-12-31",
    time: "12:08",
    summary: "單字複數改單數，舊卡請按補齊舊卡。",
    must: "請按一次「補齊舊卡」。",
    items: [
      "新卡的複數名詞會存單數：students 存 student、children 存 child；news、glasses（眼鏡）這種必要的保留，拿不準不改。",
      "舊卡按「補齊舊卡」會檢查一次，改完列出改了哪些，跟已有單數卡重複會自動合併。檢查過的之後不再重送。",
    ],
    note: "注意：第一次按補齊舊卡請求會比較多。更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
  {
    version: 40,
    date: "2026-12-31",
    time: "15:27",
    summary: "補齊改名加方向檢查，舊卡請再按補齊。",
    must: "請再按一次「補齊舊卡」。",
    items: [
      "上一版補齊有幾張改錯方向（單數被加 s、換詞性），這版程式會擋下這種改名，只准複數改單數、動詞改原形、所有格改 one's。",
      "再按一次「補齊舊卡」，被加 s 的會自動改回單數；改完一樣列出改了哪些。檢查過的之後不再重送。",
    ],
    note: "注意：更新後請滑掉重開一次，再按「補齊舊卡」。",
  },
];

function initUpdateReminder() {
  const modal = $("updateReminder");
  const body = $("updateReminderBody");
  if (!modal || !body || boundEls.has(modal)) return;
  boundEls.add(modal);
  const latest = CHANGELOG.reduce((m, e) => Math.max(m, e.version), 0);
  if (!latest) return;
  const rawSeen = localStorage.getItem("gsat_seen_update_version");
  let unseen;
  if (rawSeen === null) {
    let hasCards = false;
    try { hasCards = VocabStore.getCards().length > 0; } catch { hasCards = false; }
    const hasKey = Boolean((localStorage.getItem("gsat_gemini_api_key") || "").trim());
    if (!hasCards && !hasKey) {
      /* 全新使用者不跳更新提醒，只看 API Key 教學 */
      localStorage.setItem("gsat_seen_update_version", String(latest));
      return;
    }
    unseen = CHANGELOG.slice();
  } else {
    const seen = Number(rawSeen) || 0;
    unseen = CHANGELOG.filter((e) => e.version > seen);
  }
  if (!unseen.length) return;

  body.textContent = "";
  const musts = [...new Set(unseen.map((e) => e.must).filter(Boolean))];
  if (musts.length) {
    const h = document.createElement("p");
    h.style.cssText = "font-weight:700;color:#c62828;margin:0 0 4px;";
    h.textContent = "最重要，請先做："; body.appendChild(h);
    const ul = document.createElement("ul"); ul.className = "apikey-guide-steps";
    musts.forEach((m) => { const li = document.createElement("li"); li.style.cssText = "color:#c62828;font-weight:700;"; li.textContent = m; ul.appendChild(li); });
    body.appendChild(ul);
  }
  const intro = document.createElement("p"); intro.className = "apikey-guide-intro"; intro.textContent = "重點整理："; body.appendChild(intro);
  const sumUl = document.createElement("ul"); sumUl.className = "apikey-guide-steps";
  const seenSummaries = new Set();
  unseen.forEach((e) => {
    if (!e.summary || seenSummaries.has(e.summary)) return;
    seenSummaries.add(e.summary);
    const li = document.createElement("li");
    if (e.feature) { li.style.cssText = "color:#c62828;font-weight:700;"; li.textContent = `新增功能：${e.summary}`; }
    else li.textContent = e.summary;
    sumUl.appendChild(li);
  });
  body.appendChild(sumUl);
  const details = document.createElement("details");
  const summaryEl = document.createElement("summary"); summaryEl.textContent = "看詳細更新"; summaryEl.style.cssText = "cursor:pointer;margin:10px 0;"; details.appendChild(summaryEl);
  const seenNotes = new Set();
  unseen.forEach((entry) => {
    const h = document.createElement("p"); h.style.cssText = "font-weight:700;margin:12px 0 4px;";
    h.textContent = entry.time ? `${entry.date} ${entry.time}` : entry.date; details.appendChild(h);
    const ul = document.createElement("ul"); ul.className = "apikey-guide-steps";
    entry.items.forEach((item) => { const li = document.createElement("li"); li.textContent = item; ul.appendChild(li); });
    details.appendChild(ul);
    if (entry.note) {
      const text = entry.note.replace(/更新後請滑掉重開一次[，。]?/g, "").replace(/^注意：[，。\s]+/, "注意：").trim();
      if (text && text !== "注意：" && !seenNotes.has(text)) { seenNotes.add(text); const note = document.createElement("p"); note.className = "apikey-guide-note"; note.textContent = text; details.appendChild(note); }
    }
  });
  body.appendChild(details);
  const reopen = document.createElement("p"); reopen.className = "apikey-guide-note"; reopen.textContent = "更新後請滑掉重開一次。"; body.appendChild(reopen);

  const dismiss = () => {
    localStorage.setItem("gsat_seen_update_version", String(latest));
    modal.classList.add("hidden");
  };
  $("updateReminderOk")?.addEventListener("click", dismiss);
  $("updateReminderClose")?.addEventListener("click", dismiss);

  /* API Key 教學或靜音提醒開著時先等，避免兩個視窗打架 */
  const blockers = ["firstIntro", "apiKeyGuide", "silentReminder"]
    .map((id) => $(id))
    .filter(Boolean);
  const showWhenClear = () => {
    if (blockers.some((el) => !el.classList.contains("hidden"))) return false;
    localStorage.setItem("gsat_seen_update_version", String(latest));
    modal.classList.remove("hidden");
    return true;
  };
  if (!showWhenClear() && window.MutationObserver) {
    const observer = new MutationObserver(() => {
      if (showWhenClear()) observer.disconnect();
    });
    blockers.forEach((el) => observer.observe(el, { attributes: true, attributeFilter: ["class"] }));
  }
}
initUpdateReminder();

document.addEventListener("DOMContentLoaded", () => {
  VocabStore.init("guest");
  updateStatsUI(VocabStore.getStats());
  const keyInput = $("staticApiKeyInput");
  if (keyInput) keyInput.value = localStorage.getItem("gsat_gemini_api_key") || "";
  initApiKeyGuide();
  if ($("saveStaticApiKeyBtn")) {
    $("saveStaticApiKeyBtn").addEventListener("click", () => {
      const v = (keyInput?.value || "").trim();
      localStorage.setItem("gsat_gemini_api_key", v);
      renderModelUsage();
      showToast("Gemini API Key 已儲存於此瀏覽器");
      if (v) maybeShowSilentReminder();
    });
  }
});

// Spotify 自動續播 UI
(function initSpotifyUi() {
  const btn = document.getElementById("spotifyConnectBtn");
  const toggle = document.getElementById("spotifyResumeToggle");
  if (!btn || !toggle || !window.SpotifyResume) return;
  const refresh = () => {
    const label = document.getElementById("spotifyConnectLabel");
    if (label) label.textContent = SpotifyResume.connected() ? "已連結" : "連結 Spotify";
    toggle.checked = SpotifyResume.enabled();
  };
  const guide = document.getElementById("spotifyGuide");
  const openGuide = () => guide?.classList.remove("hidden");
  document.getElementById("spotifyGuideClose")?.addEventListener("click", () => guide?.classList.add("hidden"));
  document.getElementById("spotifyCopyRedirect")?.addEventListener("click", async () => {
    const v = document.getElementById("spotifyRedirectUri")?.value || "";
    try { await navigator.clipboard.writeText(v); showToast("Redirect URI 已複製"); }
    catch { document.getElementById("spotifyRedirectUri")?.select(); }
  });
  const idInput = document.getElementById("spotifyClientIdInput");
  if (idInput) idInput.value = localStorage.getItem("spotify_client_id") || "";
  const savedNote = document.getElementById("spotifyIdSaved");
  if (idInput?.value) savedNote?.classList.remove("hidden");
  idInput?.addEventListener("input", () => {
    const v = (idInput.value || "").trim();
    if (v.length < 20) { savedNote?.classList.add("hidden"); return; }
    localStorage.setItem("spotify_client_id", v);
    savedNote?.classList.remove("hidden");
  });
  document.getElementById("spotifyGuideConnectBtn")?.addEventListener("click", () => {
    const v = (idInput?.value || "").trim();
    if (v.length >= 20) localStorage.setItem("spotify_client_id", v);
    if (!SpotifyResume.clientId()) { showToast("先把 Client ID 貼在上面"); return; }
    SpotifyResume.connect();
  });
  btn.addEventListener("click", () => { openGuide(); });
  toggle.addEventListener("change", () => SpotifyResume.setEnabled(toggle.checked));
  refresh();
})();
