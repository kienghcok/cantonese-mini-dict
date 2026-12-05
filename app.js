(function () {
  const rawEntries = Array.isArray(window.DICT_ENTRIES) ? window.DICT_ENTRIES : [];
  if (!rawEntries.length) return;

  const PREFS_KEY = "cantonese_dict_prefs_v2";
  const FAV_KEY = "cantonese_dict_favs_v1";
  const PAGE_SIZE = 48;
  const LETTERS = [
    "ALL", "A", "B", "C", "D", "E", "F", "G", "H",
    "J", "K", "L", "M", "N", "O", "P", "Q", "S",
    "T", "U", "V", "W", "X", "Y", "Z"
  ];

  // ==================== 廣州話拼音 → 香港粵拼（Jyutping）轉換 ====================
  const SUP_TONE_MAP = { "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6" };
  const JQX_INIT_MAP = { j: "z", q: "c", x: "s" };
  const YU_FINAL_MAP = { u: "yu", un: "yun", ud: "yut" };
  const Y_U_FINAL_MAP = { u: "yu", un: "yun", ud: "yut", ug: "uk", ung: "ung" };
  const GZ_FINAL_TO_JP = {
    a: "aa", ai: "aai", ao: "aau", am: "aam", an: "aan", ang: "aang",
    ab: "aap", ad: "aat", ag: "aak",
    ei: "ai", eo: "au", em: "am", en: "an", eng: "ang",
    eb: "ap", ed: "at", eg: "ak",
    "é": "e", "éi": "ei", "ém": "em", "éng": "eng", "éb": "ep", "éd": "et", "ég": "ek",
    "ê": "oe", "êu": "eoi", "ên": "eon", "êd": "eot", "êng": "oeng", "êg": "oek",
    i: "i", iu: "iu", im: "im", in: "in", ing: "ing",
    ib: "ip", id: "it", ig: "ik",
    o: "o", oi: "oi", ou: "ou", on: "on", ong: "ong",
    od: "ot", og: "ok",
    u: "u", ui: "ui", un: "un", ung: "ung", ud: "ut", ug: "uk",
    "ü": "yu", "ün": "yun", "üd": "yut"
  };

  function convertSyllableGzToJp(base, toneSup) {
    const tone = toneSup.replace(/[¹²³⁴⁵⁶]/g, (c) => SUP_TONE_MAP[c] || c);
    const lower = base.toLowerCase();
    if (lower === "ceon") return "ceon" + tone;

    // 修正原書零星異寫（如 í→i、è/ē→ê、cén/yén→cên/yên、heu→hêu、gég/yég→gêg/yêg）
    let s = lower.replace(/í/g, "i").replace(/[èē]/g, "ê");
    if (s === "cén" || s === "yén" || s === "gég" || s === "yég") {
      s = s.replace("é", "ê");
    } else if (s === "heu") {
      s = "hêu";
    }

    if (s === "m" || s === "ng") return s + tone;

    let init = "";
    let fin = s;
    if (/^(?:gu|ku)[aeoéê]/.test(s)) {
      init = s[0] + "w";
      fin = s.slice(2);
    } else if (s.startsWith("ng") && s.length > 2) {
      init = "ng";
      fin = s.slice(2);
    } else if (/^[bpmfdtnlgkhzcsjqxyw]/.test(s)) {
      init = s[0];
      fin = s.slice(1);
    }

    if (JQX_INIT_MAP[init]) {
      const jpInit = JQX_INIT_MAP[init];
      if (YU_FINAL_MAP[fin]) return jpInit + YU_FINAL_MAP[fin] + tone;
      init = jpInit;
    } else if (init === "y") {
      if (Y_U_FINAL_MAP[fin]) return "j" + Y_U_FINAL_MAP[fin] + tone;
      init = "j";
    }

    const mappedFin = GZ_FINAL_TO_JP[fin];
    return mappedFin ? init + mappedFin + tone : base + tone;
  }

  function gzToJyutping(pinyinStr) {
    if (!pinyinStr) return "";
    return String(pinyinStr).replace(
      /([A-Za-zêéüèēí]+)([¹²³⁴⁵⁶]+)/g,
      (_, base, tone) => convertSyllableGzToJp(base, tone)
    );
  }

  function normalizePinyin(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[¹²³⁴⁵⁶0-9]/g, "")
      .replace(/[êéèē]/g, "e")
      .replace(/í/g, "i")
      .replace(/ü/g, "u")
      .replace(/[^a-z\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // ==================== 資料索引初始化 ====================
  const audioFiles = window.DICT_AUDIO_FILES || {};
  const audioTimes = window.DICT_AUDIO_TIMES || {};
  const letterCounts = {};

  const entries = rawEntries.map((item) => {
    const jp = gzToJyutping(item.pinyin);
    const gzNorm = normalizePinyin(item.pinyin);
    const jpNorm = normalizePinyin(jp);
    letterCounts[item.letter] = (letterCounts[item.letter] || 0) + 1;

    return {
      ...item,
      _jp: jp,
      _headLower: String(item.head || "").toLowerCase(),
      _gzNorm: gzNorm,
      _gzCompact: gzNorm.replace(/\s+/g, ""),
      _jpNorm: jpNorm,
      _jpCompact: jpNorm.replace(/\s+/g, ""),
      _bodyLower: `${item.def || ""} ${item.yue || ""} ${item.pth || ""}`.toLowerCase()
    };
  });

  function safeReadJSON(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
    } catch {
      return fallback;
    }
  }

  const savedPrefs = safeReadJSON(PREFS_KEY, {});
  const favSet = new Set(safeReadJSON(FAV_KEY, []));

  const state = {
    letter: "ALL",
    query: "",
    onlyFav: false,
    page: 1,
    pinyinScheme: savedPrefs.pinyinScheme === "jp" ? "jp" : "gz",
    loadedFilePath: "",
    playToken: 0,
    playingId: "",
    segmentStart: 0,
    segmentEnd: null,
    isSeeking: false,
    currentPlayingEl: null,
    rafId: null,
    toastTimer: null
  };

  const els = {
    brandBtn: document.getElementById("brandBtn"),
    entryCountBadge: document.getElementById("entryCountBadge"),
    searchInput: document.getElementById("searchInput"),
    clearSearchBtn: document.getElementById("clearSearchBtn"),
    pinyinSchemeBtn: document.getElementById("pinyinSchemeBtn"),
    favFilterBtn: document.getElementById("favFilterBtn"),
    favCount: document.getElementById("favCount"),
    alphaRail: document.getElementById("alphaRail"),
    statusText: document.getElementById("statusText"),
    dictGrid: document.getElementById("dictGrid"),
    paginationBar: document.getElementById("paginationBar"),
    miniPlayer: document.getElementById("miniPlayer"),
    miniPlayerText: document.getElementById("miniPlayerText"),
    miniProgressFill: document.getElementById("miniProgressFill"),
    miniStopBtn: document.getElementById("miniStopBtn"),
    toast: document.getElementById("toast")
  };

  const audio = new Audio();
  audio.preload = "auto";

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getEntryPinyin(entry) {
    return state.pinyinScheme === "jp" ? entry._jp : (entry.pinyin || "");
  }

  function showToast(msg) {
    clearTimeout(state.toastTimer);
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    state.toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2400);
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ pinyinScheme: state.pinyinScheme }));
    } catch {}
  }

  function saveFavs() {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(Array.from(favSet)));
    } catch {}
    els.favCount.textContent = String(favSet.size);
  }

  // ==================== 時間解析與切片播放引擎 ====================
  function parseTimeToSeconds(str) {
    if (str === null || str === undefined || str === "") return null;
    const clean = String(str).trim();
    if (!clean.includes(":")) {
      const n = parseFloat(clean);
      return Number.isNaN(n) ? null : n;
    }
    const parts = clean.split(":").map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  function resolveEntryAudio(entry) {
    const raw = audioTimes[entry.id] || entry.audio || "";
    if (!raw || !raw.trim()) return "";
    const parts = raw.split("|").map((s) => s.trim());
    if (parts.length >= 3) return `${parts[0]}|${parts[1]}|${parts[2]}`;
    const defaultFile = audioFiles[entry.letter] || "";
    if (!defaultFile) return "";
    return parts.length === 2
      ? `${defaultFile}|${parts[0]}|${parts[1]}`
      : `${defaultFile}|${parts[0]}|`;
  }

  function cancelPlaybackLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  function setCardPlaying(cardEl, playing) {
    if (!cardEl) return;
    cardEl.classList.toggle("is-playing", playing);
    const icon = cardEl.querySelector(".js-play-icon");
    if (icon) icon.textContent = playing ? "■" : "▶";
  }

  function stopAudio() {
    state.playToken += 1;
    state.isSeeking = false;
    state.segmentEnd = null;
    cancelPlaybackLoop();
    audio.pause();
    audio.muted = false;
    setCardPlaying(state.currentPlayingEl, false);
    state.currentPlayingEl = null;
    state.playingId = "";
    els.miniPlayer.classList.remove("show");
    els.miniProgressFill.style.width = "0%";
    document.body.classList.remove("audio-active");
  }

  function trackPlayback() {
    if (audio.paused) {
      state.rafId = null;
      return;
    }
    if (!audio.seeking && !state.isSeeking) {
      const effEnd = state.segmentEnd !== null ? state.segmentEnd : (audio.duration || 0);
      const span = effEnd - state.segmentStart;
      if (span > 0) {
        const pct = Math.min(100, Math.max(0, ((audio.currentTime - state.segmentStart) / span) * 100));
        els.miniProgressFill.style.width = pct + "%";
      }
      if (state.segmentEnd !== null && audio.currentTime >= state.segmentEnd) {
        stopAudio();
        return;
      }
    }
    state.rafId = requestAnimationFrame(trackPlayback);
  }

  function playSegment(spec, cardEl, label) {
    const entryId = cardEl ? cardEl.dataset.id : "";
    if (state.playingId && state.playingId === entryId && !audio.paused) {
      stopAudio();
      return;
    }

    const token = ++state.playToken;
    cancelPlaybackLoop();
    setCardPlaying(state.currentPlayingEl, false);

    if (!spec) {
      stopAudio();
      showToast("此詞頭暫無對應讀音");
      return;
    }

    const [rawPath, startStr, endStr] = spec.split("|");
    const filePath = (rawPath || "").trim();
    const parsedStart = parseTimeToSeconds(startStr);
    const startTime = parsedStart !== null ? parsedStart : 0;
    const endTime = parseTimeToSeconds(endStr);

    state.segmentStart = startTime;
    state.segmentEnd = endTime;
    state.currentPlayingEl = cardEl;
    state.playingId = entryId;
    setCardPlaying(cardEl, true);

    els.miniPlayerText.textContent = label || "正在播放詞頭…";
    els.miniProgressFill.style.width = "0%";
    els.miniPlayer.classList.add("show");
    document.body.classList.add("audio-active");

    const sameFile = state.loadedFilePath === filePath && audio.readyState >= 1;
    if (sameFile) {
      audio.muted = false;
      if (Math.abs(audio.currentTime - startTime) > 0.05) {
        state.isSeeking = true;
        audio.currentTime = startTime;
      } else {
        state.isSeeking = false;
      }
    } else {
      state.loadedFilePath = filePath;
      state.isSeeking = startTime > 0;
      audio.muted = startTime > 0;
      audio.src = filePath;
      audio.load();
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (state.playToken !== token) return;
          if (startTime > 0) {
            audio.currentTime = startTime;
          } else {
            state.isSeeking = false;
            audio.muted = false;
          }
        },
        { once: true }
      );
    }

    const p = audio.play();
    if (p && typeof p.catch === "function") {
      p.catch((err) => {
        if (state.playToken !== token || (err && err.name === "AbortError")) return;
        stopAudio();
        showToast("找不到音頻檔：" + filePath);
      });
    }
  }

  audio.addEventListener("play", () => {
    cancelPlaybackLoop();
    state.rafId = requestAnimationFrame(trackPlayback);
  });

  audio.addEventListener("seeked", () => {
    state.isSeeking = false;
    audio.muted = false;
  });

  audio.addEventListener("ended", stopAudio);

  // ==================== 檢索與過濾 ====================
  function getFilteredEntries() {
    const q = state.query.trim().toLowerCase();
    const qPy = normalizePinyin(q);
    const qPyCompact = qPy.replace(/\s+/g, "");

    let list = entries;
    if (state.onlyFav) list = list.filter((e) => favSet.has(e.id));
    if (state.letter !== "ALL") list = list.filter((e) => e.letter === state.letter);
    if (!q) return list;

    const scored = [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      let score = 0;
      if (e._headLower === q) score = 100;
      else if (e._headLower.startsWith(q)) score = 80;
      else if (e._headLower.includes(q)) score = 60;
      else if (
        qPy &&
        (e._gzNorm === qPy || e._gzCompact === qPyCompact || e._jpNorm === qPy || e._jpCompact === qPyCompact)
      ) {
        score = 70;
      } else if (
        qPy &&
        (e._gzNorm.includes(qPy) ||
          e._jpNorm.includes(qPy) ||
          (qPyCompact.length >= 2 && (e._gzCompact.includes(qPyCompact) || e._jpCompact.includes(qPyCompact))))
      ) {
        score = 45;
      } else if (e._bodyLower.includes(q)) {
        score = 20;
      }
      if (score > 0) scored.push({ e, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((x) => x.e);
  }

  function highlightText(rawText, query) {
    const escaped = esc(rawText);
    if (!query) return escaped;
    const safeQ = esc(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return escaped.replace(new RegExp(`(${safeQ})`, "gi"), `<mark class="hl-mark">$1</mark>`);
  }

  function formatDefWithXref(rawDef, query) {
    return String(rawDef || "")
      .split(/(【[^】]+】)/g)
      .map((part) => {
        const m = part.match(/^【([^】]+)】$/);
        if (m) {
          return `<button type="button" class="xref-link js-xref" data-term="${esc(m[1])}">【${esc(m[1])}】</button>`;
        }
        return highlightText(part, query);
      })
      .join("");
  }

  // ==================== 視圖渲染 ====================
  function renderAlphaRail() {
    els.alphaRail.innerHTML = LETTERS.map((lt) => {
      const count = lt === "ALL" ? entries.length : (letterCounts[lt] || 0);
      const active = state.letter === lt ? "active" : "";
      const label = lt === "ALL" ? "全部" : lt;
      return `<button type="button" class="alpha-btn ${active}" data-letter="${lt}" ${count === 0 ? "disabled" : ""}>${label}</button>`;
    }).join("");
  }

  function renderCards() {
    const filtered = getFilteredEntries();
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (state.page > totalPages) state.page = totalPages;

    const start = (state.page - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    const scopeLabel = state.onlyFav
      ? "★ 收藏詞條"
      : state.letter === "ALL"
      ? "全部詞條"
      : `字母 ${state.letter}`;
    els.statusText.textContent =
      `${scopeLabel} · 共 ${filtered.length} 條詞條` + (state.query ? `（搜尋：「${state.query}」）` : "");

    if (!pageItems.length) {
      els.dictGrid.innerHTML = `<div class="empty-state">搵唔到相符嘅詞條喎，試下換個關鍵字或者清除篩選！</div>`;
      els.paginationBar.innerHTML = "";
      state.currentPlayingEl = null;
      return;
    }

    const q = state.query.trim();
    els.dictGrid.innerHTML = pageItems
      .map((entry) => {
        const spec = resolveEntryAudio(entry);
        const hasAudio = Boolean(spec);
        const isFav = favSet.has(entry.id);
        const isPlaying = Boolean(state.playingId && state.playingId === entry.id && !audio.paused);
        const displayPy = getEntryPinyin(entry);
        const hasEx = Boolean(entry.yue || entry.pth);
        const label = displayPy ? `${entry.head}  ${displayPy}` : entry.head;

        return `
          <article class="entry-card ${isPlaying ? "is-playing" : ""}" data-id="${esc(entry.id)}" data-audio="${esc(spec)}" data-label="${esc(label)}">
            <div class="entry-head">
              <div class="head-left">
                <button type="button" class="play-head-btn ${hasAudio ? "has-audio" : ""} js-play-head" title="${hasAudio ? "播放詞頭讀音" : "暫無音頻"}">
                  <span class="js-play-icon">${isPlaying ? "■" : "▶"}</span>
                </button>
                <div class="head-title-wrap">
                  <div class="head-main-line">
                    <span class="headword">${highlightText(entry.head, q)}</span>
                    ${entry.sense ? `<span class="head-sense-tag">${esc(entry.sense)}</span>` : ""}
                  </div>
                  ${displayPy ? `<div class="head-pinyin">${highlightText(displayPy, q)}</div>` : ""}
                </div>
              </div>
              <div class="head-right">
                <span class="letter-tag">${esc(entry.letter)}</span>
                <button type="button" class="fav-btn ${isFav ? "is-fav" : ""} js-fav-btn" data-id="${esc(entry.id)}" aria-label="收藏詞條">${isFav ? "★" : "☆"}</button>
              </div>
            </div>

            <div class="sense-item">
              <div class="sense-def">${formatDefWithXref(entry.def, q)}</div>
              ${hasEx ? `
                <div class="example-box">
                  ${entry.yue ? `<div class="ex-row"><span class="lang-tag tag-yue">粵</span><span class="ex-yue-text">${highlightText(entry.yue, q)}</span></div>` : ""}
                  ${entry.pth ? `<div class="ex-row"><span class="lang-tag tag-pth">普</span><span class="ex-pth-text">${highlightText(entry.pth, q)}</span></div>` : ""}
                </div>
              ` : ""}
            </div>
          </article>
        `;
      })
      .join("");

    if (state.playingId && !audio.paused) {
      const safeId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(state.playingId) : state.playingId;
      state.currentPlayingEl = els.dictGrid.querySelector(`.entry-card[data-id="${safeId}"]`);
      if (state.currentPlayingEl) {
        els.miniPlayerText.textContent = state.currentPlayingEl.dataset.label || els.miniPlayerText.textContent;
      }
    } else {
      state.currentPlayingEl = null;
    }

    if (totalPages > 1) {
      els.paginationBar.innerHTML = `
        <button type="button" class="action-pill js-page-btn" data-page="${state.page - 1}" ${state.page <= 1 ? "disabled" : ""}>← 上一頁</button>
        <span class="page-info">第 ${state.page} / ${totalPages} 頁</span>
        <button type="button" class="action-pill js-page-btn" data-page="${state.page + 1}" ${state.page >= totalPages ? "disabled" : ""}>下一頁 →</button>
      `;
    } else {
      els.paginationBar.innerHTML = "";
    }
  }

  function syncTopbarUI() {
    const isJp = state.pinyinScheme === "jp";
    els.pinyinSchemeBtn.textContent = isJp ? "粵拼" : "廣拼";
    els.pinyinSchemeBtn.classList.toggle("active", isJp);
    els.favFilterBtn.classList.toggle("active", state.onlyFav);
    els.favCount.textContent = String(favSet.size);
    els.clearSearchBtn.classList.toggle("show", Boolean(state.query));
  }

  // ==================== 事件綁定 ====================
  let searchTimer = null;
  els.searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.searchInput.value;
      state.page = 1;
      syncTopbarUI();
      renderCards();
    }, 120);
  });

  els.clearSearchBtn.addEventListener("click", () => {
    state.query = "";
    els.searchInput.value = "";
    state.page = 1;
    syncTopbarUI();
    renderCards();
    els.searchInput.focus();
  });

  els.brandBtn.addEventListener("click", () => {
    state.letter = "ALL";
    state.query = "";
    state.onlyFav = false;
    state.page = 1;
    els.searchInput.value = "";
    syncTopbarUI();
    renderAlphaRail();
    renderCards();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  els.alphaRail.addEventListener("click", (e) => {
    const btn = e.target.closest(".alpha-btn");
    if (!btn || btn.disabled) return;
    stopAudio();
    state.letter = btn.dataset.letter;
    state.page = 1;
    renderAlphaRail();
    renderCards();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  els.dictGrid.addEventListener("click", (e) => {
    const playBtn = e.target.closest(".js-play-head");
    if (playBtn) {
      const card = playBtn.closest(".entry-card");
      playSegment(card.dataset.audio, card, card.dataset.label);
      return;
    }

    const favBtn = e.target.closest(".js-fav-btn");
    if (favBtn) {
      const id = favBtn.dataset.id;
      const nowFav = !favSet.has(id);
      if (nowFav) favSet.add(id);
      else favSet.delete(id);
      saveFavs();

      if (state.onlyFav) {
        renderCards();
      } else {
        favBtn.classList.toggle("is-fav", nowFav);
        favBtn.textContent = nowFav ? "★" : "☆";
      }
      return;
    }

    const xref = e.target.closest(".js-xref");
    if (xref) {
      state.letter = "ALL";
      state.onlyFav = false;
      state.query = xref.dataset.term;
      state.page = 1;
      els.searchInput.value = state.query;
      syncTopbarUI();
      renderAlphaRail();
      renderCards();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  els.paginationBar.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-page-btn");
    if (!btn || btn.disabled) return;
    stopAudio();
    state.page = Number(btn.dataset.page);
    renderCards();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  els.pinyinSchemeBtn.addEventListener("click", () => {
    state.pinyinScheme = state.pinyinScheme === "gz" ? "jp" : "gz";
    syncTopbarUI();
    savePrefs();
    renderCards();
    showToast(
      state.pinyinScheme === "jp"
        ? "已切換為通用香港粵拼（Jyutping）"
        : "已切換為《廣州話拼音方案》"
    );
  });

  els.favFilterBtn.addEventListener("click", () => {
    state.onlyFav = !state.onlyFav;
    state.page = 1;
    syncTopbarUI();
    renderCards();
  });

  els.miniStopBtn.addEventListener("click", stopAudio);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !audio.paused) stopAudio();
  });

  // 初始化
  els.entryCountBadge.textContent = `收錄 ${entries.length} 詞頭`;
  syncTopbarUI();
  renderAlphaRail();
  renderCards();
})();