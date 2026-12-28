/**
 * Silent Spring (silentspring.online) Static Encrypted Archive Viewer
 * Works seamlessly on both GitHub Pages (https://) and offline local ZIP (file://).
 */
(function () {
  "use strict";

  const SESSION_PW_KEY = "ss_archive_gate_pw_v1";
  const SESSION_DM_CODES_KEY = "ss_archive_dm_codes_v1";
  const PAGE_SIZE = 60;

  // Post tuple indices:
  // [0:id, 1:accIdx, 2:ts, 3:vis, 4:parentId, 5:rootId, 6:text, 7:cw, 8:mediaIdxs, 9:favAccIdxs, 10:mentAccIdxs, 11:reblogId, 12:pollIdx]
  const P_ID = 0,
    P_ACC = 1,
    P_TS = 2,
    P_VIS = 3,
    P_PARENT = 4,
    P_ROOT = 5,
    P_TEXT = 6,
    P_CW = 7,
    P_MEDIA = 8,
    P_FAVS = 9,
    P_MENTS = 10,
    P_REBLOG = 11,
    P_POLL = 12;

  const state = {
    unlocked: false,
    gateKey: null,
    core: null, // { site, accounts, media, polls }
    accByUsernameLower: new Map(),
    posts: [], // chronological ascending
    postById: new Map(),
    threadsByRoot: new Map(), // rootId -> { rootId, posts:[], participants:Set, hasSystem:bool, firstTs, lastTs, mediaCount }
    conversationThreads: [], // threads with >= 2 posts
    months: [], // ["2025-03", ...]
    monthFirstTs: new Map(),

    // Encrypted Media State
    masterMediaKeyBytes: null,
    dmMediaKeyByPath: new Map(), // encPath -> Uint8Array(32)
    mediaBlobCache: new Map(), // encPath -> blob: URL
    mediaPending: new Map(), // encPath -> Promise<string>

    // DM Vault
    dmEnvelopes: null, // decrypted outer list [{ wraps, payload }]
    unlockedAccountKeys: new Map(), // kid -> { accIdx, keyBytes }
    unlockedMaster: false,
    dmThreads: new Map(), // rootId -> threadObj
    dmPostById: new Map(),

    // Current UI View State
    view: "timeline", // timeline | threads | characters | profile | gallery | search | dms
    autoExpandCw: false,
    activeThreadRootId: null,
    activeThreadIsDm: false,

    // View Filters
    timeline: {
      mode: "roots", // roots (퍼블트/시작툿) | all (답글 포함 전체) | story (스토리·시스템만)
      order: "asc", // asc (시간순 정주행) | desc (최신순)
      dateJump: "",
    },
    threads: {
      charA: -1,
      charB: -1,
      pairStrict: false,
      excludeSystem: true,
      minLen: 2,
      sort: "asc", // asc | desc | longest
    },
    characters: {
      roleFilter: "all", // all | character | npc | system
      query: "",
    },
    profile: {
      accIdx: 0,
      tab: "roots", // roots | all | threads | media | dms
      order: "asc",
    },
    gallery: {
      accIdx: -1,
      order: "asc",
      onlyAlt: false,
    },
    search: {
      q: "",
      accIdx: -1,
      vis: "all",
      dateFrom: "",
      dateTo: "",
      onlyCw: false,
      onlyPoll: false,
      order: "asc",
    },
    dms: {
      cat: "all", // all | char | system | admin
      accFilter: -1,
      q: "",
      order: "asc",
    },

    // Pagination for current rendered list
    currentItems: [],
    renderedCount: 0,
    lastRenderedDateStr: "",
    renderKind: "posts", // posts | threads | gallery

    // Lightbox
    lightboxList: [],
    lightboxIdx: 0,
    lightboxPostId: null,
  };

  // ==================== SCRIPT LOADER (WORKS ON file:// AND https://) ====================
  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => {
        s.remove();
        resolve();
      };
      s.onerror = () => reject(new Error(`데이터 파일을 불러오지 못했습니다: ${src}`));
      document.head.appendChild(s);
    });
  }

  // ==================== FORMATTING HELPERS ====================
  function escapeHtml(str) {
    if (!str) return "";
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  const kstFmtFull = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  function formatKstDateKey(tsSec) {
    // KST = UTC + 9h
    const d = new Date((tsSec + 9 * 3600) * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatKstTime(tsSec) {
    const d = new Date((tsSec + 9 * 3600) * 1000);
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    return `${d.getUTCFullYear()}.${m}.${day} ${hh}:${mm}`;
  }

  function formatDateHeaderKor(dateKey) {
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const days = ["일", "월", "화", "수", "목", "금", "토"];
    return `${y}년 ${m}월 ${d}일 (${days[dt.getUTCDay()]})`;
  }

  function visIcon(vis) {
    if (vis === 0) return { icon: "🌐", label: "전체 공개" };
    if (vis === 1) return { icon: "🌙", label: "조용한 공개" };
    if (vis === 2) return { icon: "🔒", label: "팔로워 전용" };
    if (vis === 3) return { icon: "✉️", label: "다이렉트 메시지(DM)" };
    if (vis === 4) return { icon: "✨", label: "공개 전환된 DM 역극" };
    return { icon: "•", label: "" };
  }

  function formatRichText(rawText) {
    if (!rawText) return "";
    // Tokenize URLs, @mentions, #hashtags safely
    const tokenRe = /(https?:\/\/[^\s<>"']+)|(@[A-Za-z0-9_]+)|(#[^\s#@<>"'.,!?;:()\[\]]+)/g;
    let out = "";
    let lastIdx = 0;
    let m;
    while ((m = tokenRe.exec(rawText)) !== null) {
      if (m.index > lastIdx) {
        out += escapeHtml(rawText.slice(lastIdx, m.index));
      }
      if (m[1]) {
        // Trim trailing punctuation from URL
        let url = m[1];
        let trail = "";
        while (/[.,);]$/.test(url)) {
          trail = url.slice(-1) + trail;
          url = url.slice(0, -1);
        }
        const escUrl = escapeHtml(url);
        const label = url.length > 52 ? escapeHtml(url.slice(0, 49)) + "…" : escUrl;
        out += `<a href="${escUrl}" target="_blank" rel="noopener noreferrer">${label}</a>${escapeHtml(trail)}`;
      } else if (m[2]) {
        const uname = m[2].slice(1);
        const acc = state.accByUsernameLower.get(uname.toLowerCase());
        if (acc) {
          out += `<span class="mention-chip" data-acc-idx="${acc.idx}" title="${escapeHtml(acc.displayName)} (@${escapeHtml(acc.username)})">@${escapeHtml(acc.username)}</span>`;
        } else {
          out += escapeHtml(m[2]);
        }
      } else if (m[3]) {
        const tag = m[3].slice(1);
        out += `<span class="hashtag-chip" data-hashtag="${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`;
      }
      lastIdx = tokenRe.lastIndex;
    }
    if (lastIdx < rawText.length) {
      out += escapeHtml(rawText.slice(lastIdx));
    }
    return out.replace(/\n/g, "<br/>");
  }

  const TRANSPARENT_PX = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  // ==================== ENCRYPTED MEDIA LAZY LOADER ====================
  const mediaWaiters = new Map(); // encPath -> { resolve, reject }
  const mediaQueue = [];
  let activeMediaLoads = 0;
  const MAX_CONCURRENT_MEDIA = 8;

  window.__SS_RECEIVE_MEDIA = function (encPath, mime, ctB64) {
    const w = mediaWaiters.get(encPath);
    if (w) {
      mediaWaiters.delete(encPath);
      w.resolve({ mime, ctB64 });
    }
  };

  function pumpMediaQueue() {
    while (activeMediaLoads < MAX_CONCURRENT_MEDIA && mediaQueue.length > 0) {
      const job = mediaQueue.shift();
      activeMediaLoads++;
      runMediaDecryptJob(job.encPath)
        .then(job.resolve, job.reject)
        .finally(() => {
          activeMediaLoads--;
          pumpMediaQueue();
        });
    }
  }

  async function runMediaDecryptJob(encPath) {
    if (state.mediaBlobCache.has(encPath)) return state.mediaBlobCache.get(encPath);
    const keyBytes = state.dmMediaKeyByPath.get(encPath) || state.masterMediaKeyBytes;
    if (!keyBytes) throw new Error("미디어 복호화 키가 없습니다.");

    const payload = await new Promise((resolve, reject) => {
      mediaWaiters.set(encPath, { resolve, reject });
      const s = document.createElement("script");
      s.src = encPath;
      s.async = true;
      s.onload = () => s.remove();
      s.onerror = () => {
        s.remove();
        mediaWaiters.delete(encPath);
        reject(new Error(`암호화된 미디어를 불러오지 못했습니다: ${encPath}`));
      };
      document.head.appendChild(s);
    });

    const plainBytes = await window.SSCrypto.decryptGcmB64(keyBytes, payload.ctB64);
    const blobUrl = URL.createObjectURL(new Blob([plainBytes], { type: payload.mime }));
    state.mediaBlobCache.set(encPath, blobUrl);
    return blobUrl;
  }

  function requestDecryptedMediaUrl(encPath, highPriority = false) {
    if (!encPath) return Promise.resolve("");
    if (state.mediaBlobCache.has(encPath)) return Promise.resolve(state.mediaBlobCache.get(encPath));
    if (state.mediaPending.has(encPath)) return state.mediaPending.get(encPath);

    const p = new Promise((resolve, reject) => {
      const item = { encPath, resolve, reject };
      if (highPriority) mediaQueue.unshift(item);
      else mediaQueue.push(item);
      pumpMediaQueue();
    }).finally(() => {
      state.mediaPending.delete(encPath);
    });
    state.mediaPending.set(encPath, p);
    return p;
  }

  function hydrateMediaElement(el, highPriority = false) {
    const encSrc = el.getAttribute("data-enc-src");
    if (encSrc) {
      el.removeAttribute("data-enc-src");
      requestDecryptedMediaUrl(encSrc, highPriority)
        .then((url) => {
          if (url) el.src = url;
        })
        .catch(() => {});
    }
    const encBg = el.getAttribute("data-enc-bg");
    if (encBg) {
      el.removeAttribute("data-enc-bg");
      requestDecryptedMediaUrl(encBg, highPriority)
        .then((url) => {
          if (url) el.style.backgroundImage = `url('${url}')`;
        })
        .catch(() => {});
    }
  }

  let mediaIo = null;
  function observeEncryptedMediaIn(rootEl, immediate = false) {
    if (!rootEl) return;
    const targets = rootEl.querySelectorAll("[data-enc-src], [data-enc-bg]");
    for (const el of targets) {
      if (immediate || !mediaIo) {
        hydrateMediaElement(el, immediate);
      } else {
        mediaIo.observe(el);
      }
    }
  }

  function initMediaObservers() {
    if (typeof IntersectionObserver !== "undefined") {
      mediaIo = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              mediaIo.unobserve(entry.target);
              hydrateMediaElement(entry.target, false);
            }
          }
        },
        { rootMargin: "500px 0px" }
      );
    }
    if (typeof MutationObserver !== "undefined") {
      const mo = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node.nodeType === 1) {
              const inLightbox = !!node.closest?.("#lightbox");
              if (node.hasAttribute?.("data-enc-src") || node.hasAttribute?.("data-enc-bg")) {
                if (inLightbox || !mediaIo) hydrateMediaElement(node, inLightbox);
                else mediaIo.observe(node);
              }
              observeEncryptedMediaIn(node, inLightbox);
            }
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  function encSrcAttr(encPath, isMediaEl = false) {
    if (!encPath) return "";
    if (state.mediaBlobCache.has(encPath)) {
      return `src="${state.mediaBlobCache.get(encPath)}"`;
    }
    return `${isMediaEl ? "" : `src="${TRANSPARENT_PX}" `}data-enc-src="${escapeHtml(encPath)}"`;
  }

  function encBgAttr(encPath) {
    if (!encPath) return "";
    if (state.mediaBlobCache.has(encPath)) {
      return `style="background-image:url('${state.mediaBlobCache.get(encPath)}')"`;
    }
    return `data-enc-bg="${escapeHtml(encPath)}"`;
  }

  function avatarSrcAttr(acc) {
    if (acc && acc.avatar) return encSrcAttr(acc.avatar);
    const ch = escapeHtml(((acc && (acc.displayName || acc.username)) || "?").slice(0, 1));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#2c364c"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#a8b8d8" font-family="sans-serif" font-size="32" font-weight="bold">${ch}</text></svg>`;
    return `src="data:image/svg+xml;utf8,${encodeURIComponent(svg)}"`;
  }

  // ==================== INDEXING AFTER DECRYPTION ====================
  function buildIndexes() {
    state.accByUsernameLower.clear();
    for (const a of state.core.accounts) {
      state.accByUsernameLower.set(a.username.toLowerCase(), a);
      a.publicPosts = 0;
      a.rootPosts = 0;
      a.threadCount = 0;
      a.mediaPosts = 0;
    }

    state.posts.sort((a, b) => a[P_TS] - b[P_TS] || (a[P_ID] < b[P_ID] ? -1 : 1));
    state.postById.clear();
    state.threadsByRoot.clear();
    const monthSet = new Set();

    for (const p of state.posts) {
      state.postById.set(p[P_ID], p);
      const acc = state.core.accounts[p[P_ACC]];
      if (acc) {
        acc.publicPosts++;
        if (!p[P_PARENT]) acc.rootPosts++;
        if (p[P_MEDIA].length > 0) acc.mediaPosts++;
      }

      const dateKey = formatKstDateKey(p[P_TS]);
      const ym = dateKey.slice(0, 7);
      if (!monthSet.has(ym)) {
        monthSet.add(ym);
        state.monthFirstTs.set(ym, dateKey);
      }

      const rootId = p[P_ROOT];
      let th = state.threadsByRoot.get(rootId);
      if (!th) {
        th = {
          rootId,
          posts: [],
          participants: new Set(),
          hasSystem: false,
          firstTs: p[P_TS],
          lastTs: p[P_TS],
          mediaCount: 0,
        };
        state.threadsByRoot.set(rootId, th);
      }
      th.posts.push(p);
      th.participants.add(p[P_ACC]);
      const role = acc ? acc.role : "";
      if (role === "system" || role === "story" || role === "admin") {
        th.hasSystem = true;
      }
      if (p[P_TS] < th.firstTs) th.firstTs = p[P_TS];
      if (p[P_TS] > th.lastTs) th.lastTs = p[P_TS];
      th.mediaCount += p[P_MEDIA].length;
    }

    state.months = Array.from(monthSet).sort();
    state.conversationThreads = [];
    for (const th of state.threadsByRoot.values()) {
      th.participantArr = Array.from(th.participants);
      if (th.posts.length >= 2) {
        state.conversationThreads.push(th);
        for (const aIdx of th.participantArr) {
          if (state.core.accounts[aIdx]) state.core.accounts[aIdx].threadCount++;
        }
      }
    }
  }

  // ==================== GATE UNLOCK FLOW ====================
  async function unlockArchive(password, rememberSession) {
    const errEl = document.getElementById("gate-error");
    const progWrap = document.getElementById("gate-progress");
    const progFill = document.getElementById("gate-progress-fill");
    const progText = document.getElementById("gate-progress-text");
    const submitBtn = document.getElementById("gate-submit");

    errEl.hidden = true;
    submitBtn.disabled = true;
    progWrap.hidden = false;
    progFill.style.width = "8%";
    progText.textContent = "비밀번호 확인 중...";

    try {
      const manifest = window.__SS_MANIFEST;
      if (!manifest) throw new Error("아카이브 매니페스트(data/manifest.js)를 찾을 수 없습니다.");

      const gateKey = await window.SSCrypto.deriveKeyBytes(password, manifest.gateSalt, manifest.iters);
      let checkStr = "";
      try {
        const chkBytes = await window.SSCrypto.decryptGcmB64(gateKey, manifest.gateCheck);
        checkStr = window.SSCrypto.bytesToUtf8(chkBytes);
      } catch {
        throw new Error("WRONG_PASSWORD");
      }
      if (checkStr !== "SILENTSPRING_ARCHIVE_V1_OK") {
        throw new Error("WRONG_PASSWORD");
      }

      state.gateKey = gateKey;
      if (rememberSession) {
        try { sessionStorage.setItem(SESSION_PW_KEY, password); } catch {}
      }

      progFill.style.width = "18%";
      progText.textContent = "캐릭터 프로필 및 메타데이터 복호화 중...";
      await loadScriptOnce("data/core.enc.js");
      state.core = await window.SSCrypto.decryptJsonGzip(gateKey, window.__SS_CORE);
      delete window.__SS_CORE;
      if (state.core.mediaKey) {
        state.masterMediaKeyBytes = window.SSCrypto.b64ToBytes(state.core.mediaKey);
      }

      const totalChunks = manifest.chunks.length;
      state.posts = [];
      for (let i = 0; i < totalChunks; i++) {
        const pct = Math.round(22 + ((i + 1) / totalChunks) * 70);
        progFill.style.width = `${pct}%`;
        progText.textContent = `타임라인 기록 복호화 중... (${i + 1} / ${totalChunks})`;
        await loadScriptOnce(manifest.chunks[i]);
        const chunkEnc = window.__SS_POST_CHUNKS[i];
        delete window.__SS_POST_CHUNKS[i];
        const arr = await window.SSCrypto.decryptJsonGzip(gateKey, chunkEnc);
        for (let j = 0; j < arr.length; j++) state.posts.push(arr[j]);
      }

      progFill.style.width = "96%";
      progText.textContent = "타임라인 및 역극 타래 인덱싱 중...";
      await new Promise((r) => setTimeout(r, 15));
      buildIndexes();

      state.unlocked = true;
      document.getElementById("gate-screen").hidden = true;
      document.getElementById("app-shell").hidden = false;

      initAppAfterUnlock();

      // Restore any saved DM codes in this session
      try {
        const savedCodes = JSON.parse(sessionStorage.getItem(SESSION_DM_CODES_KEY) || "[]");
        for (const c of savedCodes) {
          await unlockDmCode(c, false);
        }
      } catch {}
    } catch (err) {
      progWrap.hidden = true;
      submitBtn.disabled = false;
      errEl.hidden = false;
      if (err && err.message === "WRONG_PASSWORD") {
        errEl.textContent = "비밀번호가 일치하지 않습니다. 공용 입장 비밀번호를 다시 확인해 주세요.";
        try { sessionStorage.removeItem(SESSION_PW_KEY); } catch {}
      } else {
        errEl.textContent = `오류: ${err.message || err}`;
      }
    }
  }

  // ==================== DM DECRYPTION FLOW ====================
  async function ensureDmOuterLoaded() {
    if (state.dmEnvelopes) return;
    await loadScriptOnce("data/dms.enc.js");
    state.dmEnvelopes = await window.SSCrypto.decryptJsonGzip(state.gateKey, window.__SS_DMS);
    delete window.__SS_DMS;
  }

  async function unlockDmCode(rawCode, saveToSession = true) {
    const code = (rawCode || "").trim().toUpperCase();
    if (!code) throw new Error("열람 코드를 입력해 주세요.");
    await ensureDmOuterLoaded();

    const manifest = window.__SS_MANIFEST;
    const newKids = [];

    if (code.startsWith("MASTER-")) {
      const mKey = await window.SSCrypto.deriveKeyBytes(code, manifest.dmMaster.salt, manifest.iters);
      let masterData;
      try {
        const plain = await window.SSCrypto.decryptGcmB64(mKey, manifest.dmMaster.wrapped);
        masterData = JSON.parse(window.SSCrypto.bytesToUtf8(plain));
      } catch {
        throw new Error("유효하지 않은 마스터 코드입니다.");
      }
      state.unlockedMaster = true;
      for (const item of masterData.keys) {
        if (!state.unlockedAccountKeys.has(item.kid)) {
          state.unlockedAccountKeys.set(item.kid, {
            accIdx: item.accIdx,
            keyBytes: window.SSCrypto.b64ToBytes(item.key),
          });
          newKids.push(item.kid);
        }
      }
    } else {
      // Format: SS07-XXXX-XXXX
      const m = /^SS(\d{2})-/.exec(code);
      if (!m || !manifest.dmSlots[m[1]]) {
        throw new Error("코드 형식이 올바르지 않습니다. (예: SS01-XXXX-XXXX)");
      }
      const slotInfo = manifest.dmSlots[m[1]];
      const cKey = await window.SSCrypto.deriveKeyBytes(code, slotInfo.salt, manifest.iters);
      let slotData;
      try {
        const plain = await window.SSCrypto.decryptGcmB64(cKey, slotInfo.wrapped);
        slotData = JSON.parse(window.SSCrypto.bytesToUtf8(plain));
      } catch {
        throw new Error("개인 DM 열람 코드가 일치하지 않습니다.");
      }
      if (!state.unlockedAccountKeys.has(slotData.kid)) {
        state.unlockedAccountKeys.set(slotData.kid, {
          accIdx: slotData.accIdx,
          keyBytes: window.SSCrypto.b64ToBytes(slotData.key),
        });
        newKids.push(slotData.kid);
      }
    }

    // Decrypt all matching DM envelopes
    let newlyDecrypted = 0;
    for (const env of state.dmEnvelopes) {
      let matchedKid = null;
      for (const kid of state.unlockedAccountKeys.keys()) {
        if (env.wraps[kid]) {
          matchedKid = kid;
          break;
        }
      }
      if (!matchedKid) continue;
      if (env._decryptedRootId && state.dmThreads.has(env._decryptedRootId)) continue;

      const accKeyObj = state.unlockedAccountKeys.get(matchedKid);
      const threadKeyBytes = await window.SSCrypto.decryptGcmB64(accKeyObj.keyBytes, env.wraps[matchedKid]);
      const thObj = await window.SSCrypto.decryptJsonGzip(threadKeyBytes, env.payload);

      // Register any DM-exclusive media keys & ALT descriptions
      if (thObj.mediaKeys) {
        for (const [encP, kB64] of Object.entries(thObj.mediaKeys)) {
          state.dmMediaKeyByPath.set(encP, window.SSCrypto.b64ToBytes(kB64));
        }
      }
      if (thObj.mediaDescs) {
        for (const [mIdxStr, descStr] of Object.entries(thObj.mediaDescs)) {
          const mEntry = state.core.media[Number(mIdxStr)];
          if (mEntry) mEntry[4] = descStr;
        }
      }

      // Classify DM category: admin | system | char
      const roles = new Set(thObj.participants.map((idx) => state.core.accounts[idx]?.role));
      if (roles.has("admin")) thObj.dmCat = "admin";
      else if (roles.has("system") || roles.has("story")) thObj.dmCat = "system";
      else thObj.dmCat = "char";

      env._decryptedRootId = thObj.rootId;
      state.dmThreads.set(thObj.rootId, thObj);
      for (const p of thObj.posts) {
        state.dmPostById.set(p[P_ID], p);
      }
      newlyDecrypted++;
    }

    // Update badge
    const badge = document.getElementById("nav-dm-badge");
    badge.hidden = state.dmThreads.size === 0;
    badge.textContent = String(state.dmThreads.size);

    if (saveToSession) {
      try {
        const cur = new Set(JSON.parse(sessionStorage.getItem(SESSION_DM_CODES_KEY) || "[]"));
        cur.add(code);
        sessionStorage.setItem(SESSION_DM_CODES_KEY, JSON.stringify(Array.from(cur)));
      } catch {}
    }

    return newlyDecrypted;
  }

  // ==================== RENDERING POSTS & CARDS ====================
  function renderPostCardHtml(post, opts = {}) {
    const isDm = opts.isDm || post[P_VIS] === 3;
    const lookupMap = isDm ? state.dmPostById : state.postById;

    // Handle Boost / Reblog
    let displayPost = post;
    let reblogBannerHtml = "";
    if (post[P_REBLOG]) {
      const booster = state.core.accounts[post[P_ACC]];
      const orig = state.postById.get(post[P_REBLOG]) || state.dmPostById.get(post[P_REBLOG]);
      if (orig) {
        displayPost = orig;
        reblogBannerHtml = `<div class="reblog-banner">🔁 <span>${escapeHtml(booster?.displayName || booster?.username || "")} 님이 부스트함</span></div>`;
      }
    }

    const acc = state.core.accounts[displayPost[P_ACC]] || { username: "unknown", displayName: "Unknown", role: "" };
    const vInfo = visIcon(displayPost[P_VIS]);
    const isStoryOrSys = acc.role === "story" || acc.role === "system" || acc.role === "admin";
    const cardClasses = ["toot-card"];
    if (isStoryOrSys) cardClasses.push("is-story");
    if (isDm) cardClasses.push("is-dm");
    if (opts.highlightId === post[P_ID]) cardClasses.push("is-highlighted");

    let roleBadge = "";
    if (acc.role === "story") roleBadge = `<span class="role-pill">STORY</span>`;
    else if (acc.role === "system") roleBadge = `<span class="role-pill">SYSTEM</span>`;
    else if (acc.role === "admin") roleBadge = `<span class="role-pill">총괄</span>`;
    else if (acc.role === "npc") roleBadge = `<span class="role-pill">NPC</span>`;
    if (isDm) roleBadge += ` <span class="role-pill dm">DM</span>`;

    // Reply parent indicator
    let replyTagHtml = "";
    if (displayPost[P_PARENT]) {
      const parentPost = lookupMap.get(displayPost[P_PARENT]) || state.postById.get(displayPost[P_PARENT]);
      if (parentPost) {
        const pAcc = state.core.accounts[parentPost[P_ACC]];
        replyTagHtml = `<div class="reply-context-tag">↳ @${escapeHtml(pAcc?.username || "")} (${escapeHtml(pAcc?.displayName || "")}) 님에게 답글</div>`;
      }
    }

    // CW (spoiler_text)
    const hasCw = !!displayPost[P_CW];
    const showBody = !hasCw || state.autoExpandCw;
    const cwHtml = hasCw
      ? `<div class="cw-box">
           <span class="cw-title">⚠️ ${escapeHtml(displayPost[P_CW])}</span>
           <button type="button" class="btn-ghost btn-sm cw-toggle-btn">${showBody ? "접기" : "열람주의 펼치기"}</button>
         </div>`
      : "";

    // Poll
    let pollHtml = "";
    if (displayPost[P_POLL] >= 0 && state.core.polls[displayPost[P_POLL]]) {
      const [options, tallies, votesCount] = state.core.polls[displayPost[P_POLL]];
      const total = votesCount || tallies.reduce((a, b) => a + b, 0) || 1;
      const optsHtml = options
        .map((opt, idx) => {
          const cnt = tallies[idx] || 0;
          const pct = Math.round((cnt / total) * 1000) / 10;
          return `<div class="poll-opt">
            <div class="poll-bar" style="width:${pct}%"></div>
            <span>${escapeHtml(opt)}</span>
            <span><strong>${pct}%</strong> (${cnt}표)</span>
          </div>`;
        })
        .join("");
      pollHtml = `<div class="poll-box">${optsHtml}<div class="poll-footer">총 ${votesCount}표 참여</div></div>`;
    }

    // Media attachments
    let mediaHtml = "";
    if (displayPost[P_MEDIA] && displayPost[P_MEDIA].length > 0) {
      const cnt = Math.min(displayPost[P_MEDIA].length, 4);
      const itemsHtml = displayPost[P_MEDIA]
        .map((mIdx, pos) => {
          const m = state.core.media[mIdx];
          if (!m) return "";
          const [mPath, mType, , , mDesc] = m;
          const altBadge = mDesc ? `<span class="alt-badge" title="${escapeHtml(mDesc)}">ALT 설명</span>` : "";
          if (mType === 1) {
            return `<div class="media-item" data-no-lightbox="1"><video ${encSrcAttr(mPath, true)} controls preload="metadata"></video></div>`;
          }
          if (mType === 2) {
            return `<div class="media-item" data-no-lightbox="1" style="padding:12px"><audio ${encSrcAttr(mPath, true)} controls preload="metadata"></audio></div>`;
          }
          return `<div class="media-item" data-lightbox-post="${displayPost[P_ID]}" data-lightbox-pos="${pos}" data-is-dm="${isDm ? "1" : "0"}">
            <img ${encSrcAttr(mPath)} alt="${escapeHtml(mDesc || "첨부 이미지")}" />
            ${altBadge}
          </div>`;
        })
        .join("");
      mediaHtml = `<div class="media-grid count-${cnt}">${itemsHtml}</div>`;
    }

    // Favourites (마음 찍은 캐릭터 목록)
    let favHtml = "";
    if (displayPost[P_FAVS] && displayPost[P_FAVS].length > 0) {
      const favNames = displayPost[P_FAVS]
        .map((aIdx) => state.core.accounts[aIdx]?.displayName || state.core.accounts[aIdx]?.username)
        .filter(Boolean)
        .join(", ");
      favHtml = `<span class="fav-pill" title="마음 누른 사람: ${escapeHtml(favNames)}">♥ ${displayPost[P_FAVS].length}${opts.inDrawer && displayPost[P_FAVS].length <= 4 ? ` (${escapeHtml(favNames)})` : ""}</span>`;
    }

    // Thread open button (when not already inside drawer)
    let threadBtnHtml = "";
    if (!opts.inDrawer) {
      const rootId = displayPost[P_ROOT];
      if (isDm) {
        const dth = state.dmThreads.get(rootId);
        if (dth && dth.posts.length >= 1) {
          threadBtnHtml = `<button type="button" class="thread-open-btn" data-open-thread="${rootId}" data-dm="1" data-focus-post="${displayPost[P_ID]}">💬 DM 타래 보기 (${dth.posts.length})</button>`;
        }
      } else {
        const th = state.threadsByRoot.get(rootId);
        if (th && th.posts.length >= 2) {
          threadBtnHtml = `<button type="button" class="thread-open-btn" data-open-thread="${rootId}" data-dm="0" data-focus-post="${displayPost[P_ID]}">💬 대화 타래 (${th.posts.length}툿)</button>`;
        } else if (displayPost[P_PARENT]) {
          threadBtnHtml = `<button type="button" class="thread-open-btn" data-open-thread="${rootId}" data-dm="0" data-focus-post="${displayPost[P_ID]}">💬 문맥 보기</button>`;
        }
      }
    }

    return `<article class="${cardClasses.join(" ")}" data-post-id="${post[P_ID]}">
      ${reblogBannerHtml}
      <div class="toot-head">
        <img class="avatar-img" ${avatarSrcAttr(acc)} alt="" data-acc-idx="${acc.idx}" />
        <div class="toot-author">
          <div class="author-name-row">
            <span class="author-display" data-acc-idx="${acc.idx}">${escapeHtml(acc.displayName)}</span>
            ${acc.locked ? '<span title="잠금(팔로워 전용) 계정">🔒</span>' : ""}
            ${roleBadge}
          </div>
          <div class="author-handle">@${escapeHtml(acc.username)}</div>
        </div>
        <div class="toot-meta" title="${escapeHtml(vInfo.label)}">
          <span>${vInfo.icon}</span>
          <span>${formatKstTime(displayPost[P_TS])}</span>
        </div>
      </div>
      ${replyTagHtml}
      ${cwHtml}
      <div class="toot-body-wrap" ${showBody ? "" : "hidden"}>
        ${displayPost[P_TEXT] ? `<div class="toot-content">${formatRichText(displayPost[P_TEXT])}</div>` : ""}
        ${pollHtml}
        ${mediaHtml}
      </div>
      ${favHtml || threadBtnHtml ? `<div class="toot-foot"><div class="toot-stats">${favHtml}</div>${threadBtnHtml}</div>` : ""}
    </article>`;
  }

  function renderThreadCardHtml(th, isDm = false) {
    const partAccs = (th.participantArr || th.participants || []).map((idx) => state.core.accounts[idx]).filter(Boolean);
    const avatarsHtml = partAccs
      .slice(0, 6)
      .map((a) => `<img class="avatar-img avatar-sm" ${avatarSrcAttr(a)} alt="${escapeHtml(a.displayName)}" title="${escapeHtml(a.displayName)} (@${escapeHtml(a.username)})" />`)
      .join("");
    const names = partAccs.map((a) => a.displayName).join(" · ");
    const firstPost = th.posts[0];
    const lastPost = th.posts[th.posts.length - 1];
    const previewText = firstPost[P_CW]
      ? `[열람주의: ${firstPost[P_CW]}]`
      : firstPost[P_TEXT] || (firstPost[P_MEDIA].length ? "[이미지 첨부]" : "");

    return `<div class="thread-card" data-open-thread="${th.rootId}" data-dm="${isDm ? "1" : "0"}">
      <div class="thread-card-top">
        <div class="avatar-stack">
          ${avatarsHtml}
          <span class="participant-names">${escapeHtml(names)}</span>
        </div>
        <span class="thread-count-pill">${isDm ? "🔒 " : ""}${th.posts.length}툿</span>
      </div>
      <div class="thread-preview">${escapeHtml(previewText)}</div>
      <div class="thread-card-meta">
        <span>시작: ${formatKstTime(th.firstTs)}</span>
        <span>마지막: ${formatKstTime(lastPost[P_TS])}</span>
      </div>
    </div>`;
  }

  // ==================== RIGHT THREAD DRAWER ====================
  function openThreadDrawer(rootId, isDm = false, focusPostId = null) {
    const th = isDm ? state.dmThreads.get(rootId) : state.threadsByRoot.get(rootId);
    if (!th) return;

    state.activeThreadRootId = rootId;
    state.activeThreadIsDm = isDm;

    const drawer = document.getElementById("thread-drawer");
    const titleEl = document.getElementById("drawer-title");
    const subEl = document.getElementById("drawer-subtitle");
    const bodyEl = document.getElementById("drawer-body");
    const copyBtn = document.getElementById("drawer-copy-btn");

    const pArr = th.participantArr || th.participants || [];
    const names = pArr.map((idx) => state.core.accounts[idx]?.displayName).filter(Boolean).join(" · ");
    titleEl.textContent = `${isDm ? "🔒 DM 대화" : "대화 타래"} (${th.posts.length}툿)`;
    subEl.textContent = `${names} · #${rootId}`;
    copyBtn.hidden = false;

    // Detect if thread branches (more than 1 reply to same parent)
    const childCount = new Map();
    for (const p of th.posts) {
      if (p[P_PARENT]) childCount.set(p[P_PARENT], (childCount.get(p[P_PARENT]) || 0) + 1);
    }
    const hasBranching = Array.from(childCount.values()).some((c) => c > 1);

    let html = "";
    if (!hasBranching) {
      // Pure linear RP thread: render cleanly top-to-bottom!
      html = th.posts.map((p) => renderPostCardHtml(p, { isDm, inDrawer: true, highlightId: focusPostId })).join("");
    } else {
      // Tree DFS order so branched sub-conversations stay grouped together cleanly
      const childrenMap = new Map();
      const inThreadIds = new Set(th.posts.map((p) => p[P_ID]));
      const roots = [];
      for (const p of th.posts) {
        if (!p[P_PARENT] || !inThreadIds.has(p[P_PARENT])) {
          roots.push(p);
        } else {
          if (!childrenMap.has(p[P_PARENT])) childrenMap.set(p[P_PARENT], []);
          childrenMap.get(p[P_PARENT]).push(p);
        }
      }
      function renderNode(p, depth, branched) {
        const card = renderPostCardHtml(p, { isDm, inDrawer: true, highlightId: focusPostId });
        const kids = childrenMap.get(p[P_ID]) || [];
        const nextBranched = kids.length > 1;
        const kidsHtml = kids
          .map((k) => renderNode(k, nextBranched ? Math.min(depth + 1, 4) : depth, nextBranched))
          .join("");
        if (branched && depth > 0) {
          return `<div class="branch-indent">${card}${kidsHtml}</div>`;
        }
        return card + kidsHtml;
      }
      html = roots.map((r) => renderNode(r, 0, false)).join("");
    }

    bodyEl.innerHTML = html;
    drawer.classList.add("open");

    if (focusPostId) {
      const targetEl = bodyEl.querySelector(`[data-post-id="${focusPostId}"]`);
      if (targetEl) {
        setTimeout(() => targetEl.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
        return;
      }
    }
    bodyEl.scrollTop = 0;
  }

  function copyActiveThreadText() {
    const th = state.activeThreadIsDm
      ? state.dmThreads.get(state.activeThreadRootId)
      : state.threadsByRoot.get(state.activeThreadRootId);
    if (!th) return;
    const lines = [];
    const pArr = th.participantArr || th.participants || [];
    const names = pArr.map((idx) => state.core.accounts[idx]?.displayName).filter(Boolean).join(", ");
    lines.push(`[침묵의 봄 대화 로그] 참여: ${names} (${th.posts.length}툿)`);
    lines.push("========================================");
    for (const p of th.posts) {
      const acc = state.core.accounts[p[P_ACC]];
      lines.push(`\n■ ${acc?.displayName || ""} (@${acc?.username || ""}) · ${formatKstTime(p[P_TS])}`);
      if (p[P_CW]) lines.push(`[CW: ${p[P_CW]}]`);
      if (p[P_TEXT]) lines.push(p[P_TEXT]);
    }
    navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      const btn = document.getElementById("drawer-copy-btn");
      const orig = btn.textContent;
      btn.textContent = "✅ 복사됨!";
      setTimeout(() => (btn.textContent = orig), 1600);
    });
  }

  // ==================== PAGINATED FEED RENDERER ====================
  function resetPaginatedFeed(items, kind, opts = {}) {
    state.currentItems = items;
    state.renderedCount = 0;
    state.lastRenderedDateStr = "";
    state.renderKind = kind;
    state.renderIsDm = !!opts.isDm;
    document.getElementById("view-body").innerHTML = "";
    renderNextPage();
  }

  function renderNextPage() {
    const bodyEl = document.getElementById("view-body");
    const footerEl = document.getElementById("feed-footer");
    const total = state.currentItems.length;

    if (total === 0) {
      bodyEl.innerHTML = `<div class="drawer-empty" style="padding:64px 20px"><div class="drawer-empty-icon">🌿</div><p>조건에 맞는 기록이 없습니다.</p></div>`;
      footerEl.innerHTML = "";
      return;
    }

    const slice = state.currentItems.slice(state.renderedCount, state.renderedCount + PAGE_SIZE);
    if (slice.length === 0) return;

    if (state.renderKind === "gallery") {
      let grid = bodyEl.querySelector(".gallery-grid");
      if (!grid) {
        grid = document.createElement("div");
        grid.className = "gallery-grid";
        bodyEl.appendChild(grid);
      }
      const fragHtml = slice
        .map(({ post, pos, mIdx }) => {
          const m = state.core.media[mIdx];
          const acc = state.core.accounts[post[P_ACC]];
          const [mPath, mType, , , mDesc] = m;
          const thumb =
            mType === 0
              ? `<img ${encSrcAttr(mPath)} alt="" />`
              : `<div style="display:flex;height:100%;align-items:center;justify-content:center;font-size:28px">${mType === 1 ? "🎬 영상" : "🎵 음성"}</div>`;
          return `<div class="gallery-tile" data-lightbox-post="${post[P_ID]}" data-lightbox-pos="${pos}" data-is-dm="0">
            ${thumb}
            ${mDesc ? `<span class="alt-badge" style="bottom:28px">ALT</span>` : ""}
            <div class="gallery-tile-caption">${escapeHtml(acc?.displayName || "")} · ${formatKstDateKey(post[P_TS])}</div>
          </div>`;
        })
        .join("");
      grid.insertAdjacentHTML("beforeend", fragHtml);
    } else if (state.renderKind === "threads") {
      const fragHtml = slice.map((th) => renderThreadCardHtml(th, state.renderIsDm)).join("");
      bodyEl.insertAdjacentHTML("beforeend", fragHtml);
    } else {
      // Posts with automatic date dividers!
      const chunks = [];
      for (const p of slice) {
        const dk = formatKstDateKey(p[P_TS]);
        if (dk !== state.lastRenderedDateStr) {
          state.lastRenderedDateStr = dk;
          chunks.push(`<div class="date-divider">${formatDateHeaderKor(dk)}</div>`);
        }
        chunks.push(renderPostCardHtml(p, { isDm: state.renderIsDm }));
      }
      bodyEl.insertAdjacentHTML("beforeend", chunks.join(""));
    }

    state.renderedCount += slice.length;
    if (state.renderedCount < total) {
      footerEl.innerHTML = `<button type="button" id="load-more-btn" class="btn-ghost">더 불러오기 (${state.renderedCount.toLocaleString()} / ${total.toLocaleString()})</button>`;
    } else {
      footerEl.innerHTML = `<span>마지막 기록입니다 (총 ${total.toLocaleString()}건)</span>`;
    }
  }

  // ==================== VIEW 1: TIMELINE ====================
  function renderTimelineView() {
    document.getElementById("hero-banner").hidden = !state.core.site.banner;
    const headerEl = document.getElementById("view-header");
    const tl = state.timeline;

    // Filter posts
    let filtered = [];
    for (let i = 0; i < state.posts.length; i++) {
      const p = state.posts[i];
      if (tl.mode === "roots") {
        if (p[P_PARENT]) continue;
      } else if (tl.mode === "story") {
        const role = state.core.accounts[p[P_ACC]]?.role;
        if (role !== "story" && role !== "system" && role !== "admin") continue;
      }
      filtered.push(p);
    }

    if (tl.order === "desc") {
      filtered.reverse();
    }

    // If dateJump is specified, slice starting from that date!
    if (tl.dateJump) {
      const idx = filtered.findIndex((p) => {
        const dk = formatKstDateKey(p[P_TS]);
        return tl.order === "asc" ? dk >= tl.dateJump : dk <= tl.dateJump;
      });
      if (idx > 0) filtered = filtered.slice(idx);
    }

    const monthChips = state.months
      .map((ym) => {
        const active = tl.dateJump && tl.dateJump.startsWith(ym) ? "active" : "";
        return `<button type="button" class="chip-btn ${active}" data-jump-ym="${ym}">${ym}</button>`;
      })
      .join("");

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">🕒 퍼블트 타임라인</h2>
          <span class="toolbar-count">${filtered.length.toLocaleString()}개의 기록</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <input type="date" id="tl-date-input" class="input-field btn-sm" value="${escapeHtml(tl.dateJump)}" min="2025-01-29" max="2026-05-25" title="원하는 날짜로 바로 점프" />
          ${tl.dateJump ? `<button type="button" id="tl-date-clear" class="btn-ghost btn-sm">처음부터</button>` : ""}
          <button type="button" id="tl-order-btn" class="btn-ghost btn-sm">${tl.order === "asc" ? "⬆️ 시간순 (정주행)" : "⬇️ 최신순"}</button>
        </div>
      </div>
      <div class="toolbar-row">
        <button type="button" class="chip-btn ${tl.mode === "roots" ? "active" : ""}" data-tl-mode="roots">단독 · 첫 툿만 (퍼블트 흐름)</button>
        <button type="button" class="chip-btn ${tl.mode === "all" ? "active" : ""}" data-tl-mode="all">답글 포함 전체 툿</button>
        <button type="button" class="chip-btn ${tl.mode === "story" ? "active" : ""}" data-tl-mode="story">📜 STORY · SYSTEM 진행만</button>
      </div>
      <div class="month-bar">${monthChips}</div>
    `;

    resetPaginatedFeed(filtered, "posts");
  }

  // ==================== VIEW 2: CONVERSATION THREADS ====================
  function buildAccountOptionsHtml(selectedIdx, placeholder) {
    const activeAccs = state.core.accounts.filter((a) => a.role !== "inactive");
    return (
      `<option value="-1">${escapeHtml(placeholder)}</option>` +
      activeAccs
        .map(
          (a) =>
            `<option value="${a.idx}" ${a.idx === selectedIdx ? "selected" : ""}>${escapeHtml(a.displayName)} (@${escapeHtml(a.username)})</option>`
        )
        .join("")
    );
  }

  function renderThreadsView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const tf = state.threads;

    let list = state.conversationThreads.filter((th) => {
      if (th.posts.length < tf.minLen) return false;
      if (tf.excludeSystem && th.hasSystem) return false;
      if (tf.charA >= 0 && !th.participants.has(tf.charA)) return false;
      if (tf.charB >= 0 && !th.participants.has(tf.charB)) return false;
      if (tf.pairStrict && tf.charA >= 0 && tf.charB >= 0) {
        const expected = tf.charA === tf.charB ? 1 : 2;
        if (th.participants.size !== expected) return false;
      }
      return true;
    });

    if (tf.sort === "asc") list.sort((a, b) => a.firstTs - b.firstTs);
    else if (tf.sort === "desc") list.sort((a, b) => b.lastTs - a.lastTs);
    else if (tf.sort === "longest") list.sort((a, b) => b.posts.length - a.posts.length);

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">💬 역극 · 대화 타래</h2>
          <span class="toolbar-count">${list.length.toLocaleString()}개의 대화 타래</span>
        </div>
        <select id="th-sort" class="select-field btn-sm">
          <option value="asc" ${tf.sort === "asc" ? "selected" : ""}>시간순 (오래된 순)</option>
          <option value="desc" ${tf.sort === "desc" ? "selected" : ""}>최신순</option>
          <option value="longest" ${tf.sort === "longest" ? "selected" : ""}>장편 역극순 (툿 많은 순)</option>
        </select>
      </div>
      <div class="toolbar-row">
        <select id="th-char-a" class="select-field btn-sm">${buildAccountOptionsHtml(tf.charA, "참여 캐릭터 1 (전체)")}</select>
        <span style="color:var(--text-muted);font-weight:700">×</span>
        <select id="th-char-b" class="select-field btn-sm">${buildAccountOptionsHtml(tf.charB, "참여 캐릭터 2 (페어 선택)")}</select>
        ${
          tf.charA >= 0 && tf.charB >= 0
            ? `<label class="toggle-row"><input type="checkbox" id="th-pair-strict" ${tf.pairStrict ? "checked" : ""}/> <span>두 사람만 있는 1:1 타래</span></label>`
            : ""
        }
      </div>
      <div class="toolbar-row">
        <button type="button" class="chip-btn ${tf.excludeSystem ? "active" : ""}" id="th-excl-sys">✨ 순수 캐릭터 대화만 (시스템 제외)</button>
        <button type="button" class="chip-btn ${tf.minLen === 2 ? "active" : ""}" data-th-min="2">전체 (2툿+)</button>
        <button type="button" class="chip-btn ${tf.minLen === 5 ? "active" : ""}" data-th-min="5">5툿 이상</button>
        <button type="button" class="chip-btn ${tf.minLen === 15 ? "active" : ""}" data-th-min="15">15툿 이상 장편</button>
      </div>
    `;

    resetPaginatedFeed(list, "threads");
  }

  // ==================== VIEW 3: CHARACTERS DIRECTORY & PROFILE ====================
  function renderCharactersView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const bodyEl = document.getElementById("view-body");
    document.getElementById("feed-footer").innerHTML = "";
    const cf = state.characters;

    const activeAccs = state.core.accounts.filter((a) => a.role !== "inactive");
    const counts = {
      all: activeAccs.length,
      character: activeAccs.filter((a) => a.role === "character").length,
      npc: activeAccs.filter((a) => a.role === "npc").length,
      system: activeAccs.filter((a) => a.role === "story" || a.role === "system" || a.role === "admin").length,
    };

    const q = cf.query.trim().toLowerCase();
    const list = activeAccs.filter((a) => {
      if (cf.roleFilter === "character" && a.role !== "character") return false;
      if (cf.roleFilter === "npc" && a.role !== "npc") return false;
      if (cf.roleFilter === "system" && !["story", "system", "admin"].includes(a.role)) return false;
      if (q) {
        const hay = `${a.displayName} ${a.username} ${a.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">👥 캐릭터 도감</h2>
          <span class="toolbar-count">총 ${list.length}명</span>
        </div>
        <input type="search" id="char-search" class="input-field btn-sm" placeholder="이름 · 아이디 · 소개 검색" value="${escapeHtml(cf.query)}" />
      </div>
      <div class="toolbar-row">
        <button type="button" class="chip-btn ${cf.roleFilter === "all" ? "active" : ""}" data-char-role="all">전체 (${counts.all})</button>
        <button type="button" class="chip-btn ${cf.roleFilter === "character" ? "active" : ""}" data-char-role="character">러너 캐릭터 (${counts.character})</button>
        <button type="button" class="chip-btn ${cf.roleFilter === "npc" ? "active" : ""}" data-char-role="npc">NPC (${counts.npc})</button>
        <button type="button" class="chip-btn ${cf.roleFilter === "system" ? "active" : ""}" data-char-role="system">스토리 · 시스템 · 총괄 (${counts.system})</button>
      </div>
    `;

    const cardsHtml = list
      .map((a) => {
        return `<div class="char-card" data-acc-idx="${a.idx}">
          <div class="char-card-banner" ${encBgAttr(a.header)}></div>
          <div class="char-card-body">
            <img class="char-card-avatar" ${avatarSrcAttr(a)} alt="" />
            <div class="char-card-name">${escapeHtml(a.displayName)} ${a.locked ? "🔒" : ""}</div>
            <div class="char-card-handle">@${escapeHtml(a.username)}</div>
            <div class="char-card-bio">${escapeHtml(a.note || "")}</div>
            <div class="char-card-stats">
              <span>툿 ${a.publicPosts.toLocaleString()}</span>
              <span>타래 ${a.threadCount.toLocaleString()}</span>
              <span>미디어 ${a.mediaPosts.toLocaleString()}</span>
            </div>
          </div>
        </div>`;
      })
      .join("");

    bodyEl.innerHTML = `<div class="char-grid">${cardsHtml}</div>`;
  }

  function renderProfileView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const pf = state.profile;
    const acc = state.core.accounts[pf.accIdx];
    if (!acc) return;

    // Count unlocked DMs for this character if any
    const charDms = Array.from(state.dmThreads.values()).filter((d) => d.participants.includes(acc.idx));

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div style="display:flex;align-items:center;gap:8px">
          <button type="button" id="profile-back-btn" class="btn-ghost btn-sm">← 도감으로</button>
          <h2 class="toolbar-title">${escapeHtml(acc.displayName)}</h2>
          <span class="toolbar-count">@${escapeHtml(acc.username)}</span>
        </div>
        <button type="button" id="pf-order-btn" class="btn-ghost btn-sm">${pf.order === "asc" ? "⬆️ 시간순" : "⬇️ 최신순"}</button>
      </div>
      <div class="toolbar-row">
        <button type="button" class="chip-btn ${pf.tab === "roots" ? "active" : ""}" data-pf-tab="roots">퍼블트 (${acc.rootPosts.toLocaleString()})</button>
        <button type="button" class="chip-btn ${pf.tab === "all" ? "active" : ""}" data-pf-tab="all">전체 툿 (${acc.publicPosts.toLocaleString()})</button>
        <button type="button" class="chip-btn ${pf.tab === "threads" ? "active" : ""}" data-pf-tab="threads">참여한 타래 (${acc.threadCount.toLocaleString()})</button>
        <button type="button" class="chip-btn ${pf.tab === "media" ? "active" : ""}" data-pf-tab="media">미디어 (${acc.mediaPosts.toLocaleString()})</button>
        ${charDms.length > 0 ? `<button type="button" class="chip-btn ${pf.tab === "dms" ? "active" : ""}" data-pf-tab="dms">🔒 복호화된 DM (${charDms.length})</button>` : ""}
      </div>
    `;

    const fieldsHtml =
      acc.fields && acc.fields.length > 0
        ? `<div class="profile-fields">${acc.fields
            .map(
              (f) =>
                `<div class="profile-field-item"><div class="profile-field-label">${escapeHtml(f.name)}</div><div>${formatRichText(f.value)}</div></div>`
            )
            .join("")}</div>`
        : "";

    const pinsHtml =
      pf.tab === "roots" && acc.pins && acc.pins.length > 0
        ? acc.pins
            .map((pid) => state.postById.get(pid))
            .filter(Boolean)
            .map((p) => `<div style="margin-bottom:8px"><div style="font-size:12px;color:var(--story-accent);font-weight:700;margin:0 0 4px 4px">📌 고정된 툿</div>${renderPostCardHtml(p)}</div>`)
            .join("")
        : "";

    const heroHtml = `<div class="profile-hero">
      <div class="profile-header-img" ${encBgAttr(acc.header)}></div>
      <div class="profile-info">
        <img class="profile-avatar-lg" ${avatarSrcAttr(acc)} alt="" />
        <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
          <div>
            <div style="font-size:19px;font-weight:800">${escapeHtml(acc.displayName)} ${acc.locked ? "🔒" : ""}</div>
            <div style="font-size:13px;color:var(--text-muted)">@${escapeHtml(acc.username)}</div>
          </div>
          <button type="button" class="btn-ghost btn-sm" id="pf-jump-pair">💬 이 캐릭터와의 역극 타래 검색</button>
        </div>
        ${acc.note ? `<div class="profile-bio">${formatRichText(acc.note)}</div>` : ""}
        ${fieldsHtml}
      </div>
    </div>${pinsHtml}`;

    if (pf.tab === "threads") {
      const list = state.conversationThreads.filter((th) => th.participants.has(acc.idx));
      list.sort((a, b) => (pf.order === "asc" ? a.firstTs - b.firstTs : b.lastTs - a.lastTs));
      resetPaginatedFeed(list, "threads");
    } else if (pf.tab === "dms") {
      charDms.sort((a, b) => (pf.order === "asc" ? a.firstTs - b.firstTs : b.lastTs - a.lastTs));
      resetPaginatedFeed(charDms, "threads", { isDm: true });
    } else {
      const list = state.posts.filter((p) => {
        if (p[P_ACC] !== acc.idx) return false;
        if (pf.tab === "roots") return !p[P_PARENT];
        if (pf.tab === "media") return p[P_MEDIA].length > 0;
        return true;
      });
      if (pf.order === "desc") list.reverse();
      resetPaginatedFeed(list, "posts");
    }

    document.getElementById("view-body").insertAdjacentHTML("afterbegin", heroHtml);
  }

  // ==================== VIEW 4: MEDIA GALLERY ====================
  function renderGalleryView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const gf = state.gallery;

    const items = [];
    for (const p of state.posts) {
      if (p[P_REBLOG]) continue;
      if (gf.accIdx >= 0 && p[P_ACC] !== gf.accIdx) continue;
      if (!p[P_MEDIA] || p[P_MEDIA].length === 0) continue;
      for (let pos = 0; pos < p[P_MEDIA].length; pos++) {
        const mIdx = p[P_MEDIA][pos];
        const m = state.core.media[mIdx];
        if (!m) continue;
        if (gf.onlyAlt && !m[4]) continue;
        items.push({ post: p, pos, mIdx });
      }
    }
    if (gf.order === "desc") items.reverse();

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">🖼️ 미디어 갤러리</h2>
          <span class="toolbar-count">${items.length.toLocaleString()}개의 미디어</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <select id="gal-acc" class="select-field btn-sm">${buildAccountOptionsHtml(gf.accIdx, "모든 캐릭터")}</select>
          <button type="button" id="gal-order-btn" class="btn-ghost btn-sm">${gf.order === "asc" ? "⬆️ 시간순" : "⬇️ 최신순"}</button>
        </div>
      </div>
      <div class="toolbar-row">
        <button type="button" class="chip-btn ${!gf.onlyAlt ? "active" : ""}" id="gal-all-btn">전체 미디어</button>
        <button type="button" class="chip-btn ${gf.onlyAlt ? "active" : ""}" id="gal-alt-btn">📝 ALT 설명(프로필·텍스트) 있는 이미지만</button>
      </div>
    `;

    resetPaginatedFeed(items, "gallery");
  }

  // ==================== VIEW 5: FULL-TEXT SEARCH ====================
  function renderSearchView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const sf = state.search;

    const terms = sf.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const results = [];

    for (let i = 0; i < state.posts.length; i++) {
      const p = state.posts[i];
      if (sf.accIdx >= 0 && p[P_ACC] !== sf.accIdx) continue;
      if (sf.vis !== "all" && String(p[P_VIS]) !== sf.vis) continue;
      if (sf.onlyCw && !p[P_CW]) continue;
      if (sf.onlyPoll && p[P_POLL] < 0) continue;
      if (sf.dateFrom || sf.dateTo) {
        const dk = formatKstDateKey(p[P_TS]);
        if (sf.dateFrom && dk < sf.dateFrom) continue;
        if (sf.dateTo && dk > sf.dateTo) continue;
      }
      if (terms.length > 0) {
        const textLow = (p[P_TEXT] || "").toLowerCase();
        const cwLow = (p[P_CW] || "").toLowerCase();
        let altLow = "";
        if (p[P_MEDIA].length > 0) {
          altLow = p[P_MEDIA].map((mi) => state.core.media[mi]?.[4] || "").join(" ").toLowerCase();
        }
        let ok = true;
        for (const t of terms) {
          if (!textLow.includes(t) && !cwLow.includes(t) && !altLow.includes(t)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
      }
      results.push(p);
    }

    if (sf.order === "desc") results.reverse();

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">🔍 통합 검색</h2>
          <span class="toolbar-count">${results.length.toLocaleString()}건 검색됨 (본문 · CW · 이미지 ALT 포함)</span>
        </div>
        <button type="button" id="srch-order-btn" class="btn-ghost btn-sm">${sf.order === "asc" ? "⬆️ 시간순" : "⬇️ 최신순"}</button>
      </div>
      <form id="search-form" class="toolbar-row" style="margin-top:10px">
        <input type="search" id="srch-q" class="input-field" style="flex:1;min-width:180px" placeholder="검색어 입력 (띄어쓰기로 여러 단어 동시 검색, #해시태그 등)" value="${escapeHtml(sf.q)}" />
        <select id="srch-acc" class="select-field">${buildAccountOptionsHtml(sf.accIdx, "모든 작성자")}</select>
        <button type="submit" class="btn-primary" style="padding:9px 16px">검색</button>
      </form>
      <div class="toolbar-row">
        <input type="date" id="srch-from" class="input-field btn-sm" value="${escapeHtml(sf.dateFrom)}" min="2025-01-29" max="2026-05-25" />
        <span style="color:var(--text-muted)">~</span>
        <input type="date" id="srch-to" class="input-field btn-sm" value="${escapeHtml(sf.dateTo)}" min="2025-01-29" max="2026-05-25" />
        <select id="srch-vis" class="select-field btn-sm">
          <option value="all" ${sf.vis === "all" ? "selected" : ""}>모든 공개 범위</option>
          <option value="1" ${sf.vis === "1" ? "selected" : ""}>🌙 조용한 공개만</option>
          <option value="2" ${sf.vis === "2" ? "selected" : ""}>🔒 팔로워 전용(자물쇠)만</option>
        </select>
        <button type="button" class="chip-btn ${sf.onlyCw ? "active" : ""}" id="srch-cw-btn">⚠️ CW(열람주의)만</button>
        <button type="button" class="chip-btn ${sf.onlyPoll ? "active" : ""}" id="srch-poll-btn">📊 투표만</button>
      </div>
    `;

    resetPaginatedFeed(results, "posts");
  }

  // ==================== VIEW 6: ENCRYPTED PERSONAL DM VAULT ====================
  function renderDmsView() {
    document.getElementById("hero-banner").hidden = true;
    const headerEl = document.getElementById("view-header");
    const df = state.dms;

    const unlockedNames = Array.from(state.unlockedAccountKeys.values())
      .map((v) => state.core.accounts[v.accIdx])
      .filter(Boolean);

    const allUnlockedDms = Array.from(state.dmThreads.values());
    const qLow = df.q.trim().toLowerCase();

    const filtered = allUnlockedDms.filter((th) => {
      if (df.cat !== "all" && th.dmCat !== df.cat) return false;
      if (df.accFilter >= 0 && !th.participants.includes(df.accFilter)) return false;
      if (qLow) {
        const matchPost = th.posts.some(
          (p) => (p[P_TEXT] || "").toLowerCase().includes(qLow) || (p[P_CW] || "").toLowerCase().includes(qLow)
        );
        const matchPart = th.participants.some((idx) => {
          const a = state.core.accounts[idx];
          return a && (`${a.displayName} ${a.username}`).toLowerCase().includes(qLow);
        });
        if (!matchPost && !matchPart) return false;
      }
      return true;
    });

    filtered.sort((a, b) => (df.order === "asc" ? a.firstTs - b.firstTs : b.lastTs - a.lastTs));

    headerEl.innerHTML = `
      <div class="toolbar-top">
        <div>
          <h2 class="toolbar-title">🔒 개인 DM 보관함</h2>
          <span class="toolbar-count">복호화된 DM 타래 ${filtered.length.toLocaleString()}개 (전체 해제 ${allUnlockedDms.length}개)</span>
        </div>
        ${
          allUnlockedDms.length > 0
            ? `<button type="button" id="dm-order-btn" class="btn-ghost btn-sm">${df.order === "asc" ? "⬆️ 시간순" : "⬇️ 최신순"}</button>`
            : ""
        }
      </div>
      ${
        allUnlockedDms.length > 0
          ? `<div class="toolbar-row">
               <button type="button" class="chip-btn ${df.cat === "all" ? "active" : ""}" data-dm-cat="all">전체 (${allUnlockedDms.length})</button>
               <button type="button" class="chip-btn ${df.cat === "char" ? "active" : ""}" data-dm-cat="char">💬 캐릭터 · 러너 간 DM</button>
               <button type="button" class="chip-btn ${df.cat === "system" ? "active" : ""}" data-dm-cat="system">🎲 시스템 · 스토리 DM</button>
               <button type="button" class="chip-btn ${df.cat === "admin" ? "active" : ""}" data-dm-cat="admin">✉️ 총괄(@admin) 포함 문의 · 조율</button>
               <input type="search" id="dm-search-q" class="input-field btn-sm" style="margin-left:auto" placeholder="DM 내용 · 상대방 검색" value="${escapeHtml(df.q)}" />
             </div>`
          : ""
      }
    `;

    const unlockBoxHtml = `
      <div class="dm-unlock-box">
        <div style="font-weight:800;font-size:15px;margin-bottom:4px">🔑 캐릭터 개인 DM 열람 코드 입력</div>
        <div style="font-size:13px;color:var(--text-secondary);margin-bottom:12px">
          총괄에게 전달받은 본인 캐릭터의 개인 코드(예: <code>SS01-XXXX-XXXX</code>)를 입력하면, <strong>해당 캐릭터가 작성하거나 태그된 DM 타래만</strong> 브라우저에서 실시간 복호화됩니다. (다른 러너의 사적 조율이나 문의는 열리지 않습니다.)
        </div>
        <form id="dm-unlock-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="password" id="dm-code-input" class="input-field" style="flex:1;min-width:210px" placeholder="개인 DM 열람 코드 입력 (여러 캐릭터 추가 입력 가능)" autocomplete="off" />
          <button type="submit" class="btn-primary">DM 잠금 해제</button>
          ${
            unlockedNames.length > 0
              ? `<button type="button" id="dm-lock-all-btn" class="btn-ghost">DM 다시 잠그기</button>`
              : ""
          }
        </form>
        <div id="dm-unlock-msg" style="margin-top:8px;font-size:13px" hidden></div>
        ${
          unlockedNames.length > 0
            ? `<div class="dm-unlocked-list">
                ${
                  state.unlockedMaster
                    ? `<span class="dm-key-tag">👑 총괄 마스터 코드 활성화됨 (전체 ${allUnlockedDms.length}개 타래)</span>`
                    : unlockedNames.map((a) => `<span class="dm-key-tag">🔓 ${escapeHtml(a.displayName)} (@${escapeHtml(a.username)})</span>`).join("")
                }
               </div>`
            : ""
        }
      </div>
    `;

    resetPaginatedFeed(filtered, "threads", { isDm: true });
    document.getElementById("view-body").insertAdjacentHTML("afterbegin", unlockBoxHtml);
  }

  // ==================== VIEW ROUTER ====================
  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName || (viewName === "profile" && btn.dataset.view === "characters"));
    });
    closeMobileSidebar();
    window.scrollTo({ top: 0 });

    if (viewName === "timeline") renderTimelineView();
    else if (viewName === "threads") renderThreadsView();
    else if (viewName === "characters") renderCharactersView();
    else if (viewName === "profile") renderProfileView();
    else if (viewName === "gallery") renderGalleryView();
    else if (viewName === "search") renderSearchView();
    else if (viewName === "dms") renderDmsView();
  }

  function openCharacterProfile(accIdx) {
    state.profile.accIdx = Number(accIdx);
    state.profile.tab = "roots";
    switchView("profile");
  }

  // ==================== LIGHTBOX ====================
  function openLightboxForPost(postId, pos, isDm) {
    const p = isDm ? state.dmPostById.get(postId) : state.postById.get(postId);
    if (!p || !p[P_MEDIA]) return;
    state.lightboxList = p[P_MEDIA].map((mi) => state.core.media[mi]).filter(Boolean);
    state.lightboxIdx = Number(pos) || 0;
    state.lightboxPostId = postId;
    state.lightboxIsDm = isDm;
    updateLightboxDom();
    document.getElementById("lightbox").hidden = false;
  }

  function updateLightboxDom() {
    const item = state.lightboxList[state.lightboxIdx];
    if (!item) return;
    const [mPath, , , , mDesc] = item;
    document.getElementById("lightbox-media-wrap").innerHTML = `<img ${encSrcAttr(mPath)} alt="${escapeHtml(mDesc || "")}" />`;
    observeEncryptedMediaIn(document.getElementById("lightbox-media-wrap"), true);
    const altEl = document.getElementById("lightbox-alt");
    if (mDesc) {
      altEl.hidden = false;
      altEl.textContent = mDesc;
    } else {
      altEl.hidden = true;
    }
    document.getElementById("lightbox-prev").style.visibility = state.lightboxIdx > 0 ? "visible" : "hidden";
    document.getElementById("lightbox-next").style.visibility = state.lightboxIdx < state.lightboxList.length - 1 ? "visible" : "hidden";
  }

  // ==================== MOBILE SIDEBAR ====================
  function closeMobileSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebar-backdrop").hidden = true;
  }

  // ==================== EVENT LISTENERS ====================
  function initAppAfterUnlock() {
    initMediaObservers();
    const site = state.core.site;
    document.getElementById("brand-stats").textContent = `${site.totalPublicPosts.toLocaleString()}툿 · 2025.01–2026.05`;
    if (site.banner) {
      const heroImg = document.getElementById("hero-banner-img");
      heroImg.setAttribute("data-enc-src", site.banner);
      hydrateMediaElement(heroImg, true);
      document.getElementById("hero-banner-sub").textContent = `${site.domain} · 총 ${site.totalPublicPosts.toLocaleString()}개의 공개 기록과 ${state.conversationThreads.length.toLocaleString()}개의 대화 타래`;
    }

    switchView("timeline");
  }

  document.addEventListener("DOMContentLoaded", () => {
    // Gate Submit
    document.getElementById("gate-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const pw = document.getElementById("gate-pw").value;
      const rem = document.getElementById("gate-remember-chk").checked;
      unlockArchive(pw, rem);
    });

    // Auto-unlock if saved in sessionStorage
    try {
      const savedPw = sessionStorage.getItem(SESSION_PW_KEY);
      if (savedPw) {
        document.getElementById("gate-pw").value = savedPw;
        unlockArchive(savedPw, true);
      }
    } catch {}

    // Sidebar navigation
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Mobile sidebar & DM quick button
    document.getElementById("mobile-menu-btn").addEventListener("click", () => {
      document.getElementById("sidebar").classList.add("open");
      document.getElementById("sidebar-backdrop").hidden = false;
    });
    document.getElementById("sidebar-backdrop").addEventListener("click", closeMobileSidebar);
    document.getElementById("mobile-dm-btn").addEventListener("click", () => switchView("dms"));

    // CW global toggle
    document.getElementById("auto-expand-cw").addEventListener("change", (e) => {
      state.autoExpandCw = e.target.checked;
      switchView(state.view);
    });

    // Theme toggle
    document.getElementById("theme-toggle-btn").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      document.getElementById("theme-toggle-btn").textContent = next === "dark" ? "☀️ 라이트 모드" : "🌙 다크 모드";
    });

    // Lock archive button
    document.getElementById("lock-archive-btn").addEventListener("click", () => {
      try {
        sessionStorage.removeItem(SESSION_PW_KEY);
        sessionStorage.removeItem(SESSION_DM_CODES_KEY);
      } catch {}
      window.location.reload();
    });

    // Drawer controls
    document.getElementById("drawer-close-btn").addEventListener("click", () => {
      document.getElementById("thread-drawer").classList.remove("open");
    });
    document.getElementById("drawer-copy-btn").addEventListener("click", copyActiveThreadText);

    // Drawer Mouse Drag Resizer + Quick Wide Toggle
    const DRAWER_WIDTH_KEY = "ss_archive_drawer_width_v1";
    const DEFAULT_DRAWER_W = 540;
    const WIDE_DRAWER_W = 820;
    const drawerEl = document.getElementById("thread-drawer");
    const resizerEl = document.getElementById("drawer-resizer");
    const wideBtnEl = document.getElementById("drawer-wide-btn");

    function clampDrawerWidth(px) {
      const isSplitDesktop = window.innerWidth > 1180;
      const maxAllowed = isSplitDesktop
        ? Math.max(420, Math.min(1180, window.innerWidth - 580))
        : Math.max(360, window.innerWidth - 24);
      return Math.round(Math.min(maxAllowed, Math.max(350, px)));
    }

    function applyDrawerWidth(px, persist = true) {
      const w = clampDrawerWidth(px);
      document.documentElement.style.setProperty("--drawer-width", `${w}px`);
      if (wideBtnEl) {
        wideBtnEl.textContent = w >= 700 ? "⤡ 기본 폭" : "⤢ 넓게";
      }
      if (persist) {
        try { localStorage.setItem(DRAWER_WIDTH_KEY, String(w)); } catch {}
      }
    }

    try {
      const savedW = Number(localStorage.getItem(DRAWER_WIDTH_KEY));
      if (savedW >= 340) applyDrawerWidth(savedW, false);
    } catch {}

    window.addEventListener("resize", () => {
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--drawer-width"), 10);
      if (cur > 0) applyDrawerWidth(cur, false);
    });

    if (wideBtnEl) {
      wideBtnEl.addEventListener("click", () => {
        const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--drawer-width"), 10) || DEFAULT_DRAWER_W;
        applyDrawerWidth(cur >= 700 ? DEFAULT_DRAWER_W : WIDE_DRAWER_W, true);
      });
    }

    if (resizerEl && drawerEl) {
      let dragging = false;
      let rightAnchor = 0;

      resizerEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragging = true;
        rightAnchor = drawerEl.getBoundingClientRect().right;
        document.body.classList.add("is-resizing-drawer");
        try { resizerEl.setPointerCapture(e.pointerId); } catch {}
      });

      resizerEl.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        applyDrawerWidth(rightAnchor - e.clientX, false);
      });

      function endDrag(e) {
        if (!dragging) return;
        dragging = false;
        document.body.classList.remove("is-resizing-drawer");
        try { resizerEl.releasePointerCapture(e.pointerId); } catch {}
        const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--drawer-width"), 10) || DEFAULT_DRAWER_W;
        applyDrawerWidth(cur, true);
      }

      resizerEl.addEventListener("pointerup", endDrag);
      resizerEl.addEventListener("pointercancel", endDrag);
      resizerEl.addEventListener("dblclick", () => applyDrawerWidth(DEFAULT_DRAWER_W, true));
    }

    // Infinite scroll auto-loader
    window.addEventListener("scroll", () => {
      if (!state.unlocked) return;
      if (state.renderedCount >= state.currentItems.length) return;
      const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 700;
      if (nearBottom) renderNextPage();
    });

    // Delegated clicks across dynamic UI
    document.addEventListener("click", (e) => {
      const t = e.target;

      // Load more button
      if (t.id === "load-more-btn") {
        renderNextPage();
        return;
      }

      // CW individual toggle
      const cwBtn = t.closest(".cw-toggle-btn");
      if (cwBtn) {
        const card = cwBtn.closest(".toot-card");
        const wrap = card?.querySelector(".toot-body-wrap");
        if (wrap) {
          wrap.hidden = !wrap.hidden;
          cwBtn.textContent = wrap.hidden ? "열람주의 펼치기" : "접기";
        }
        return;
      }

      // Lightbox open
      const mediaEl = t.closest("[data-lightbox-post]");
      if (mediaEl) {
        e.stopPropagation();
        openLightboxForPost(
          mediaEl.dataset.lightboxPost,
          Number(mediaEl.dataset.lightboxPos || 0),
          mediaEl.dataset.isDm === "1"
        );
        return;
      }

      // Character profile click (avatar, name, @mention, character card)
      const accEl = t.closest("[data-acc-idx]");
      if (accEl && !accEl.closest(".thread-card")) {
        e.stopPropagation();
        openCharacterProfile(Number(accEl.dataset.accIdx));
        return;
      }

      // Hashtag click -> jump to search
      const tagEl = t.closest("[data-hashtag]");
      if (tagEl) {
        e.stopPropagation();
        state.search.q = "#" + tagEl.dataset.hashtag;
        switchView("search");
        return;
      }

      // Open Thread Drawer
      const thEl = t.closest("[data-open-thread]");
      if (thEl) {
        openThreadDrawer(thEl.dataset.openThread, thEl.dataset.dm === "1", thEl.dataset.focusPost || null);
        return;
      }

      // Timeline toolbar buttons
      if (t.dataset.tlMode) {
        state.timeline.mode = t.dataset.tlMode;
        renderTimelineView();
        return;
      }
      if (t.id === "tl-order-btn") {
        state.timeline.order = state.timeline.order === "asc" ? "desc" : "asc";
        renderTimelineView();
        return;
      }
      if (t.dataset.jumpYm) {
        state.timeline.order = "asc";
        state.timeline.dateJump = state.monthFirstTs.get(t.dataset.jumpYm) || `${t.dataset.jumpYm}-01`;
        renderTimelineView();
        return;
      }
      if (t.id === "tl-date-clear") {
        state.timeline.dateJump = "";
        renderTimelineView();
        return;
      }

      // Threads toolbar buttons
      if (t.id === "th-excl-sys") {
        state.threads.excludeSystem = !state.threads.excludeSystem;
        renderThreadsView();
        return;
      }
      if (t.dataset.thMin) {
        state.threads.minLen = Number(t.dataset.thMin);
        renderThreadsView();
        return;
      }

      // Characters directory role chips
      if (t.dataset.charRole) {
        state.characters.roleFilter = t.dataset.charRole;
        renderCharactersView();
        return;
      }

      // Profile buttons
      if (t.id === "profile-back-btn") {
        switchView("characters");
        return;
      }
      if (t.dataset.pfTab) {
        state.profile.tab = t.dataset.pfTab;
        renderProfileView();
        return;
      }
      if (t.id === "pf-order-btn") {
        state.profile.order = state.profile.order === "asc" ? "desc" : "asc";
        renderProfileView();
        return;
      }
      if (t.id === "pf-jump-pair") {
        state.threads.charA = state.profile.accIdx;
        state.threads.charB = -1;
        switchView("threads");
        return;
      }

      // Gallery buttons
      if (t.id === "gal-order-btn") {
        state.gallery.order = state.gallery.order === "asc" ? "desc" : "asc";
        renderGalleryView();
        return;
      }
      if (t.id === "gal-all-btn") {
        state.gallery.onlyAlt = false;
        renderGalleryView();
        return;
      }
      if (t.id === "gal-alt-btn") {
        state.gallery.onlyAlt = true;
        renderGalleryView();
        return;
      }

      // Search buttons
      if (t.id === "srch-order-btn") {
        state.search.order = state.search.order === "asc" ? "desc" : "asc";
        renderSearchView();
        return;
      }
      if (t.id === "srch-cw-btn") {
        state.search.onlyCw = !state.search.onlyCw;
        renderSearchView();
        return;
      }
      if (t.id === "srch-poll-btn") {
        state.search.onlyPoll = !state.search.onlyPoll;
        renderSearchView();
        return;
      }

      // DM buttons
      if (t.dataset.dmCat) {
        state.dms.cat = t.dataset.dmCat;
        renderDmsView();
        return;
      }
      if (t.id === "dm-order-btn") {
        state.dms.order = state.dms.order === "asc" ? "desc" : "asc";
        renderDmsView();
        return;
      }
      if (t.id === "dm-lock-all-btn") {
        for (const encP of state.dmMediaKeyByPath.keys()) {
          const bUrl = state.mediaBlobCache.get(encP);
          if (bUrl) {
            try { URL.revokeObjectURL(bUrl); } catch {}
            state.mediaBlobCache.delete(encP);
          }
        }
        state.dmMediaKeyByPath.clear();
        state.unlockedAccountKeys.clear();
        state.unlockedMaster = false;
        state.dmThreads.clear();
        state.dmPostById.clear();
        if (state.dmEnvelopes) {
          for (const env of state.dmEnvelopes) delete env._decryptedRootId;
        }
        document.getElementById("nav-dm-badge").hidden = true;
        try { sessionStorage.removeItem(SESSION_DM_CODES_KEY); } catch {}
        renderDmsView();
        return;
      }
    });

    // Delegated form & input changes
    document.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "tl-date-input") {
        state.timeline.dateJump = t.value;
        renderTimelineView();
      } else if (t.id === "th-sort") {
        state.threads.sort = t.value;
        renderThreadsView();
      } else if (t.id === "th-char-a") {
        state.threads.charA = Number(t.value);
        renderThreadsView();
      } else if (t.id === "th-char-b") {
        state.threads.charB = Number(t.value);
        renderThreadsView();
      } else if (t.id === "th-pair-strict") {
        state.threads.pairStrict = t.checked;
        renderThreadsView();
      } else if (t.id === "gal-acc") {
        state.gallery.accIdx = Number(t.value);
        renderGalleryView();
      } else if (t.id === "srch-acc") {
        state.search.accIdx = Number(t.value);
        renderSearchView();
      } else if (t.id === "srch-from") {
        state.search.dateFrom = t.value;
        renderSearchView();
      } else if (t.id === "srch-to") {
        state.search.dateTo = t.value;
        renderSearchView();
      } else if (t.id === "srch-vis") {
        state.search.vis = t.value;
        renderSearchView();
      }
    });

    document.addEventListener("input", (e) => {
      const t = e.target;
      if (t.id === "char-search") {
        state.characters.query = t.value;
        // Re-render only grid so input keeps focus!
        const cf = state.characters;
        const q = cf.query.trim().toLowerCase();
        const list = state.core.accounts.filter((a) => {
          if (a.role === "inactive") return false;
          if (cf.roleFilter === "character" && a.role !== "character") return false;
          if (cf.roleFilter === "npc" && a.role !== "npc") return false;
          if (cf.roleFilter === "system" && !["story", "system", "admin"].includes(a.role)) return false;
          if (q && !`${a.displayName} ${a.username} ${a.note}`.toLowerCase().includes(q)) return false;
          return true;
        });
        document.querySelector("#view-header .toolbar-count").textContent = `총 ${list.length}명`;
        document.getElementById("view-body").innerHTML = `<div class="char-grid">${list
          .map((a) => {
            return `<div class="char-card" data-acc-idx="${a.idx}">
              <div class="char-card-banner" ${encBgAttr(a.header)}></div>
              <div class="char-card-body">
                <img class="char-card-avatar" ${avatarSrcAttr(a)} alt="" />
                <div class="char-card-name">${escapeHtml(a.displayName)} ${a.locked ? "🔒" : ""}</div>
                <div class="char-card-handle">@${escapeHtml(a.username)}</div>
                <div class="char-card-bio">${escapeHtml(a.note || "")}</div>
                <div class="char-card-stats">
                  <span>툿 ${a.publicPosts.toLocaleString()}</span>
                  <span>타래 ${a.threadCount.toLocaleString()}</span>
                  <span>미디어 ${a.mediaPosts.toLocaleString()}</span>
                </div>
              </div>
            </div>`;
          })
          .join("")}</div>`;
      } else if (t.id === "dm-search-q") {
        state.dms.q = t.value;
        const pos = t.selectionStart;
        renderDmsView();
        const newInput = document.getElementById("dm-search-q");
        if (newInput) {
          newInput.focus();
          newInput.setSelectionRange(pos, pos);
        }
      }
    });

    document.addEventListener("submit", async (e) => {
      if (e.target.id === "search-form") {
        e.preventDefault();
        state.search.q = document.getElementById("srch-q").value;
        state.search.accIdx = Number(document.getElementById("srch-acc").value);
        renderSearchView();
      } else if (e.target.id === "dm-unlock-form") {
        e.preventDefault();
        const input = document.getElementById("dm-code-input");
        const msgEl = document.getElementById("dm-unlock-msg");
        const code = input.value;
        msgEl.hidden = false;
        msgEl.style.color = "var(--text-secondary)";
        msgEl.textContent = "열람 코드 확인 및 DM 타래 복호화 중...";
        try {
          const cnt = await unlockDmCode(code, true);
          input.value = "";
          renderDmsView();
          const afterMsg = document.getElementById("dm-unlock-msg");
          if (afterMsg) {
            afterMsg.hidden = false;
            afterMsg.style.color = "var(--boost-color)";
            afterMsg.textContent = `✅ 잠금 해제 완료! (${cnt}개의 새로운 DM 타래가 복호화되었습니다.)`;
          }
        } catch (err) {
          msgEl.style.color = "var(--heart-color)";
          msgEl.textContent = `❌ ${err.message || err}`;
        }
      }
    });

    // Lightbox events
    document.getElementById("lightbox-close").addEventListener("click", () => {
      document.getElementById("lightbox").hidden = true;
    });
    document.getElementById("lightbox-backdrop").addEventListener("click", () => {
      document.getElementById("lightbox").hidden = true;
    });
    document.getElementById("lightbox-prev").addEventListener("click", () => {
      if (state.lightboxIdx > 0) {
        state.lightboxIdx--;
        updateLightboxDom();
      }
    });
    document.getElementById("lightbox-next").addEventListener("click", () => {
      if (state.lightboxIdx < state.lightboxList.length - 1) {
        state.lightboxIdx++;
        updateLightboxDom();
      }
    });
    document.getElementById("lightbox-jump-post").addEventListener("click", () => {
      document.getElementById("lightbox").hidden = true;
      const pid = state.lightboxPostId;
      const isDm = state.lightboxIsDm;
      const p = isDm ? state.dmPostById.get(pid) : state.postById.get(pid);
      if (p) openThreadDrawer(p[P_ROOT], isDm, pid);
    });
    document.addEventListener("keydown", (e) => {
      const lb = document.getElementById("lightbox");
      if (!lb.hidden) {
        if (e.key === "Escape") lb.hidden = true;
        else if (e.key === "ArrowLeft" && state.lightboxIdx > 0) {
          state.lightboxIdx--;
          updateLightboxDom();
        } else if (e.key === "ArrowRight" && state.lightboxIdx < state.lightboxList.length - 1) {
          state.lightboxIdx++;
          updateLightboxDom();
        }
      }
    });
  });
})();
