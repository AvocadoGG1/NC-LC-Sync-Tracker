const SYNC_RESULT_KEY = "lastSyncResult";
const MANUAL_MAPPINGS_KEY = "manualRefMappings";
const SYNC_HEALTH_KEY = "lastSyncHealth";
const LEETCODE_PROBLEMSET_URL = "https://leetcode.com/problemset/";
const NEETCODE_PROFILE_URL = "https://neetcode.io/profile";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "runSync") {
    runSync()
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === "getLastSyncResult") {
    chrome.storage.local
      .get(SYNC_RESULT_KEY)
      .then((data) => sendResponse({ ok: true, result: data[SYNC_RESULT_KEY] || null }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === "saveManualMapping") {
    saveManualMapping(message?.ref, message?.title)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === "deleteManualMapping") {
    deleteManualMapping(message?.ref)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === "getDiagnostics") {
    getDiagnostics()
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  return false;
});

async function runSync() {
  const startedAtIso = new Date().toISOString();
  const startedAtMs = Date.now();

  try {
    const lc = await collectLeetCodeSolved();
    const nc = await collectNeetCodeSolved(lc.slugToTitle);
    const manualMappings = await readManualMappings();
    const mappingResult = applyManualMappings({
      unresolvedRefs: nc.unresolvedRefs,
      manualMappings,
      leetcodeSlugToTitle: lc.slugToTitle
    });
    const mergedNeetCodeTitles = new Set([...nc.titles, ...mappingResult.mappedTitles]);

    const report = buildReport({
      leetcodeTitles: lc.titles,
      neetcodeTitles: mergedNeetCodeTitles,
      unresolvedNeetcodeRefs: mappingResult.unresolvedRefs
    });
    report.mapping = {
      mappedByManual: mappingResult.mappedRefs.length,
      unresolvedCount: mappingResult.unresolvedRefs.length,
      unresolvedDetails: mappingResult.unresolvedDetails,
      neetcodeRawRefCount: nc.rawRefCount,
      neetcodeMatchedRefCount: nc.matchedRefCount,
      manualMappings
    };

    const result = {
      ...report,
      generatedAt: new Date().toISOString()
    };

    await chrome.storage.local.set({
      [SYNC_RESULT_KEY]: result
    });

    await writeSyncHealth({
      status: "success",
      startedAt: startedAtIso,
      endedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAtMs,
      error: null,
      result
    });

    return result;
  } catch (error) {
    await writeSyncHealth({
      status: "error",
      startedAt: startedAtIso,
      endedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAtMs,
      error: String(error?.message || error),
      result: null
    });
    throw error;
  }
}

async function writeSyncHealth({ status, startedAt, endedAt, durationMs, error, result }) {
  const data = await chrome.storage.local.get(SYNC_HEALTH_KEY);
  const previous = data?.[SYNC_HEALTH_KEY] || {};

  const next = {
    status,
    lastStartedAt: startedAt || null,
    lastRunAt: endedAt || null,
    lastDurationMs: Number(durationMs || 0),
    lastError: error || null,
    lastSuccessAt: status === "success" ? endedAt || null : previous?.lastSuccessAt || null,
    uniqueSolved:
      status === "success"
        ? Number(result?.totals?.uniqueSolved || 0)
        : Number(previous?.uniqueSolved || 0),
    unresolvedCount:
      status === "success"
        ? Number(result?.mapping?.unresolvedCount || 0)
        : Number(previous?.unresolvedCount || 0),
    mappedByManual:
      status === "success"
        ? Number(result?.mapping?.mappedByManual || 0)
        : Number(previous?.mappedByManual || 0)
  };
  await chrome.storage.local.set({ [SYNC_HEALTH_KEY]: next });
  return next;
}

async function getDiagnostics() {
  const data = await chrome.storage.local.get([
    SYNC_HEALTH_KEY,
    SYNC_RESULT_KEY,
    MANUAL_MAPPINGS_KEY
  ]);

  const lastResult = data?.[SYNC_RESULT_KEY] || null;
  const rawMappings = data?.[MANUAL_MAPPINGS_KEY];
  const mappingCount =
    rawMappings && typeof rawMappings === "object" ? Object.keys(rawMappings).length : 0;

  const diagnostics = {
    generatedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version,
    health: data?.[SYNC_HEALTH_KEY] || null,
    lastSyncSummary: summarizeLastSync(lastResult),
    manualMappingCount: mappingCount
  };

  return diagnostics;
}

function summarizeLastSync(result) {
  if (!result || typeof result !== "object") return null;
  return {
    generatedAt: result.generatedAt || null,
    totals: result.totals || null,
    unresolvedCount: Number(result?.mapping?.unresolvedCount || 0),
    mappedByManual: Number(result?.mapping?.mappedByManual || 0),
    neetcodeRawRefCount: Number(result?.mapping?.neetcodeRawRefCount || 0),
    neetcodeMatchedRefCount: Number(result?.mapping?.neetcodeMatchedRefCount || 0)
  };
}

async function readManualMappings() {
  const data = await chrome.storage.local.get(MANUAL_MAPPINGS_KEY);
  const raw = data?.[MANUAL_MAPPINGS_KEY];
  if (!raw || typeof raw !== "object") return {};

  const cleaned = {};
  for (const [key, title] of Object.entries(raw)) {
    const normalizedKey = normalizeRefKey(key);
    const normalizedTitle = String(title || "").trim();
    if (!normalizedKey || !normalizedTitle) continue;
    cleaned[normalizedKey] = normalizedTitle;
  }
  return cleaned;
}

async function saveManualMapping(ref, title) {
  const mappingKey = refToMappingKey(ref);
  const cleanTitle = String(title || "").trim();
  if (!mappingKey) throw new Error("Invalid ref: could not derive mapping key.");
  if (!cleanTitle) throw new Error("Title is required for manual mapping.");

  const mappings = await readManualMappings();
  mappings[mappingKey] = cleanTitle;
  await chrome.storage.local.set({ [MANUAL_MAPPINGS_KEY]: mappings });
  return { key: mappingKey, title: cleanTitle };
}

async function deleteManualMapping(ref) {
  const mappingKey = refToMappingKey(ref);
  if (!mappingKey) return;

  const mappings = await readManualMappings();
  if (!(mappingKey in mappings)) return;
  delete mappings[mappingKey];
  await chrome.storage.local.set({ [MANUAL_MAPPINGS_KEY]: mappings });
}

async function collectLeetCodeSolved() {
  const tab = await createHiddenTab(LEETCODE_PROBLEMSET_URL, "leetcode.com");
  try {
    const [execResult] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: scrapeLeetCodeSolvedInPage
    });
    if (!execResult?.result?.ok) {
      throw new Error(execResult?.result?.error || "Failed to fetch LeetCode solved data.");
    }

    const rows = execResult.result.solvedRows || execResult.result.rows || [];
    const titles = new Set();
    const slugToTitle = { ...(execResult.result.slugToTitle || {}) };
    for (const row of rows) {
      if (!row?.title || !row?.slug) continue;
      titles.add(row.title);
      if (!slugToTitle[row.slug]) slugToTitle[row.slug] = row.title;
    }
    return { titles, slugToTitle };
  } finally {
    await closeTabIfExists(tab.id);
  }
}

async function collectNeetCodeSolved(leetcodeSlugToTitle) {
  const tab = await createHiddenTab(NEETCODE_PROFILE_URL, "neetcode.io");
  try {
    const [execResult] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: scrapeNeetCodeCompletedInPage,
      args: [leetcodeSlugToTitle]
    });
    if (!execResult?.result?.ok) {
      throw new Error(execResult?.result?.error || "Failed to fetch NeetCode completed data.");
    }

    const titles = new Set(execResult.result.titles || []);
    const unresolvedRefs = execResult.result.unresolvedRefs || [];
    return {
      titles,
      unresolvedRefs,
      rawRefCount: Number(execResult.result.rawRefCount || 0),
      matchedRefCount: Number(execResult.result.matchedRefCount || 0)
    };
  } finally {
    await closeTabIfExists(tab.id);
  }
}

async function createHiddenTab(url, expectedHost = null, maxAttempts = 2) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const tab = await chrome.tabs.create({ url, active: false });
    try {
      await waitForTabComplete(tab.id);
      const current = await chrome.tabs.get(tab.id);
      if (isErrorPageUrl(current?.url)) {
        throw new Error(`Opened browser error page: ${current?.url || "unknown"}`);
      }

      if (expectedHost && !tabUrlMatchesHost(current?.url, expectedHost)) {
        throw new Error(`Unexpected tab URL: ${current?.url || "unknown"}`);
      }

      return current;
    } catch (error) {
      lastError = error;
      await closeTabIfExists(tab.id);
    }
  }

  const suffix = expectedHost
    ? `Open https://${expectedHost} manually in a normal tab, confirm it loads and you are signed in, then retry.`
    : "Open the target site manually, confirm it loads, then retry.";
  throw new Error(`Could not open ${url} in extension tab. ${suffix}`);
}

function waitForTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();

    const timer = setInterval(async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete") {
          cleanup();
          resolve();
          return;
        }

        if (Date.now() - started > timeoutMs) {
          cleanup();
          reject(new Error("Timed out waiting for tab to finish loading."));
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    }, 250);

    function cleanup() {
      clearInterval(timer);
    }
  });
}

async function closeTabIfExists(tabId) {
  if (!tabId) return;
  try {
    await chrome.tabs.remove(tabId);
  } catch (_error) {
    // Tab may have already been closed; ignore.
  }
}

function isErrorPageUrl(url) {
  return typeof url === "string" && (url.startsWith("chrome-error://") || url.startsWith("edge-error://"));
}

function tabUrlMatchesHost(url, expectedHost) {
  if (!url || !expectedHost) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname === expectedHost || parsed.hostname.endsWith(`.${expectedHost}`);
  } catch (_error) {
    return false;
  }
}

function normalizeTitle(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeRefKey(value) {
  return String(value || "").trim().toLowerCase();
}

function refCandidateKeys(ref) {
  const out = [];
  const value = String(ref || "").trim();
  if (!value) return out;

  out.push(value);
  try {
    const parsed = new URL(value);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("problems");
    if (idx >= 0 && idx + 1 < parts.length) out.push(parts[idx + 1]);
    if (parts.length) out.push(parts[parts.length - 1]);
  } catch (_error) {
    // Not a URL; keep raw string.
  }

  return [...new Set(out)];
}

function refToMappingKey(ref) {
  const candidates = refCandidateKeys(ref).map((value) => normalizeRefKey(value)).filter(Boolean);
  if (!candidates.length) return "";

  const slugLike = candidates.find((value) => /^[a-z0-9][a-z0-9-]*$/.test(value));
  if (slugLike) return slugLike;
  return candidates[candidates.length - 1];
}

function buildTitleIndex(leetcodeSlugToTitle) {
  const out = [];
  for (const [slug, title] of Object.entries(leetcodeSlugToTitle || {})) {
    const cleanSlug = String(slug || "").trim().toLowerCase();
    const cleanTitle = String(title || "").trim();
    if (!cleanSlug || !cleanTitle) continue;
    out.push({
      slug: cleanSlug,
      title: cleanTitle,
      titleNorm: normalizeTitle(cleanTitle)
    });
  }
  return out;
}

function suggestTitlesForRef(ref, titleIndex, maxResults = 8) {
  const hints = refCandidateKeys(ref).map((value) => normalizeRefKey(value)).filter(Boolean);
  if (!hints.length || !Array.isArray(titleIndex) || !titleIndex.length) return [];

  const scored = [];
  for (const item of titleIndex) {
    let score = 0;
    for (const hint of hints) {
      const hintNorm = hint.replace(/-/g, " ");
      if (item.slug === hint) score = Math.max(score, 120);
      if (item.slug.includes(hint)) score = Math.max(score, 80);
      if (item.titleNorm === hintNorm) score = Math.max(score, 110);
      if (item.titleNorm.includes(hintNorm)) score = Math.max(score, 70);

      const hintTokens = hintNorm.split(/\s+/).filter(Boolean);
      if (hintTokens.length) {
        let overlap = 0;
        for (const token of hintTokens) {
          if (item.titleNorm.includes(token)) overlap += 1;
        }
        if (overlap > 0) score = Math.max(score, 30 + overlap * 8);
      }
    }
    if (score > 0) scored.push({ title: item.title, score });
  }

  scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  const unique = [];
  const seen = new Set();
  for (const entry of scored) {
    if (seen.has(entry.title)) continue;
    seen.add(entry.title);
    unique.push(entry.title);
    if (unique.length >= maxResults) break;
  }
  return unique;
}

function applyManualMappings({ unresolvedRefs, manualMappings, leetcodeSlugToTitle }) {
  const mappedTitles = new Set();
  const mappedRefs = [];
  const unresolved = [];
  const unresolvedDetails = [];
  const titleIndex = buildTitleIndex(leetcodeSlugToTitle);

  for (const ref of unresolvedRefs || []) {
    const key = refToMappingKey(ref);
    const mappedTitle = (key && manualMappings?.[key]) || "";
    if (mappedTitle) {
      mappedTitles.add(mappedTitle);
      mappedRefs.push({ ref, key, title: mappedTitle });
      continue;
    }

    unresolved.push(ref);
    unresolvedDetails.push({
      ref,
      key,
      suggestions: suggestTitlesForRef(ref, titleIndex)
    });
  }

  return {
    mappedTitles,
    mappedRefs,
    unresolvedRefs: unresolved,
    unresolvedDetails
  };
}

function buildReport({ leetcodeTitles, neetcodeTitles, unresolvedNeetcodeRefs }) {
  const lcNormalized = new Map();
  for (const title of leetcodeTitles) lcNormalized.set(normalizeTitle(title), title);

  const ncNormalized = new Map();
  for (const title of neetcodeTitles) ncNormalized.set(normalizeTitle(title), title);

  const lcKeys = new Set(lcNormalized.keys());
  const ncKeys = new Set(ncNormalized.keys());
  const unionKeys = new Set([...lcKeys, ...ncKeys]);

  const both = [];
  const leetcodeOnly = [];
  const neetcodeOnly = [];

  for (const key of unionKeys) {
    const lcTitle = lcNormalized.get(key);
    const ncTitle = ncNormalized.get(key);
    const title = lcTitle || ncTitle || key;
    if (lcTitle && ncTitle) both.push(title);
    else if (lcTitle) leetcodeOnly.push(title);
    else neetcodeOnly.push(title);
  }

  both.sort();
  leetcodeOnly.sort();
  neetcodeOnly.sort();

  return {
    totals: {
      uniqueSolved: unionKeys.size,
      leetcodeSolved: lcKeys.size,
      neetcodeCompleted: ncKeys.size,
      both: both.length,
      leetcodeOnly: leetcodeOnly.length,
      neetcodeOnly: neetcodeOnly.length
    },
    sets: {
      both,
      leetcodeOnly,
      neetcodeOnly,
      neetcodeUnresolvedRefs: [...unresolvedNeetcodeRefs].sort()
    }
  };
}

async function scrapeLeetCodeSolvedInPage() {
  try {
    const query = `
      query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
        problemsetQuestionList: questionList(
          categorySlug: $categorySlug
          limit: $limit
          skip: $skip
          filters: $filters
        ) {
          total: totalNum
          questions: data {
            title
            titleSlug
          }
        }
      }
    `;

    async function fetchQuestionPage({ skip, limit, filters }) {
      const body = {
        query,
        variables: {
          categorySlug: "",
          skip,
          limit,
          filters
        }
      };

      const response = await fetch("https://leetcode.com/graphql/", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        credentials: "include",
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        throw new Error(`LeetCode GraphQL error: ${response.status}`);
      }

      const json = await response.json();
      const block = json?.data?.problemsetQuestionList;
      const questions = block?.questions || [];
      return {
        total: Number(block?.total || 0),
        questions
      };
    }

    const solvedRows = [];
    const slugToTitle = {};
    const limit = 100;

    let solvedSkip = 0;
    let solvedTotal = null;
    while (true) {
      const page = await fetchQuestionPage({
        skip: solvedSkip,
        limit,
        filters: { status: "AC" }
      });
      if (solvedTotal == null) solvedTotal = page.total;

      for (const q of page.questions) {
        if (!q?.title || !q?.titleSlug) continue;
        solvedRows.push({ title: q.title, slug: q.titleSlug });
        if (!slugToTitle[q.titleSlug]) slugToTitle[q.titleSlug] = q.title;
      }

      solvedSkip += page.questions.length;
      if (!page.questions.length || (solvedTotal != null && solvedSkip >= solvedTotal)) break;
    }

    let catalogSkip = 0;
    let catalogTotal = null;
    while (true) {
      const page = await fetchQuestionPage({
        skip: catalogSkip,
        limit,
        filters: {}
      });
      if (catalogTotal == null) catalogTotal = page.total;

      for (const q of page.questions) {
        if (!q?.title || !q?.titleSlug) continue;
        if (!slugToTitle[q.titleSlug]) slugToTitle[q.titleSlug] = q.title;
      }

      catalogSkip += page.questions.length;
      if (!page.questions.length || (catalogTotal != null && catalogSkip >= catalogTotal)) break;
    }

    return { ok: true, rows: solvedRows, solvedRows, slugToTitle };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

async function scrapeNeetCodeCompletedInPage(leetcodeSlugToTitle) {
  try {
    function decodeJwtPayload(token) {
      try {
        const parts = String(token || "").split(".");
        if (parts.length < 2) return null;
        const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        const json = atob(padded);
        return JSON.parse(json);
      } catch (_error) {
        return null;
      }
    }

    function parseExpirationMs(token, fallbackExpirationTime) {
      const payload = decodeJwtPayload(token);
      if (payload?.exp) return Number(payload.exp) * 1000;
      if (fallbackExpirationTime) {
        const numeric = Number(fallbackExpirationTime);
        if (!Number.isNaN(numeric) && numeric > 0) return numeric;
        const parsed = Date.parse(fallbackExpirationTime);
        if (!Number.isNaN(parsed)) return parsed;
      }
      return 0;
    }

    function parseLastLoginMs(value) {
      const numeric = Number(value?.metadata?.lastLoginAt || 0);
      return Number.isFinite(numeric) ? numeric : 0;
    }

    async function readFirebaseAuthCandidates() {
      function parseApiKeyFromRow(row, value) {
        if (value?.apiKey) return String(value.apiKey);
        const rawKey = String(row?.fbase_key || row?.key || "");
        const match = rawKey.match(/^firebase:authUser:([^:]+):/);
        return match ? String(match[1]) : "";
      }

      return new Promise((resolve) => {
        const req = indexedDB.open("firebaseLocalStorageDb");
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("firebaseLocalStorage")) {
            resolve([]);
            return;
          }
          const tx = db.transaction("firebaseLocalStorage", "readonly");
          const store = tx.objectStore("firebaseLocalStorage");
          const allReq = store.getAll();
          allReq.onerror = () => resolve([]);
          allReq.onsuccess = () => {
            const now = Date.now();
            const candidates = [];
            for (const row of allReq.result || []) {
              const value = row?.value || row;
              const idToken = value?.stsTokenManager?.accessToken;
              if (idToken && String(idToken).startsWith("eyJ")) {
                const expirationMs = parseExpirationMs(idToken, value?.stsTokenManager?.expirationTime);
                const refreshToken = String(value?.stsTokenManager?.refreshToken || "");
                const apiKey = parseApiKeyFromRow(row, value);
                const providerCount = Array.isArray(value?.providerData) ? value.providerData.length : 0;
                const isAnonymous = Boolean(value?.isAnonymous) || providerCount === 0;
                candidates.push({
                  idToken,
                  refreshToken,
                  apiKey,
                  expirationMs,
                  tokenFresh: expirationMs === 0 || expirationMs > now - 60_000,
                  providerCount,
                  isAnonymous,
                  lastLoginAtMs: parseLastLoginMs(value)
                });
              }
            }

            const ordered = [...candidates].sort((a, b) => {
              if (a.isAnonymous !== b.isAnonymous) return Number(a.isAnonymous) - Number(b.isAnonymous);
              if (a.providerCount !== b.providerCount) return b.providerCount - a.providerCount;
              if (a.tokenFresh !== b.tokenFresh) return Number(b.tokenFresh) - Number(a.tokenFresh);
              if (a.lastLoginAtMs !== b.lastLoginAtMs) return b.lastLoginAtMs - a.lastLoginAtMs;
              return b.expirationMs - a.expirationMs;
            });
            const unique = [];
            const seen = new Set();
            for (const entry of ordered) {
              if (seen.has(entry.idToken)) continue;
              seen.add(entry.idToken);
              unique.push(entry);
            }
            resolve(unique);
          };
        };
      });
    }

    async function refreshIdToken(refreshToken, apiKey) {
      const response = await fetch(
        `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken
          }).toString()
        }
      );
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`Firebase token refresh failed: ${response.status} ${text}`);
      }
      const json = await response.json();
      if (!json?.id_token) {
        throw new Error("Firebase token refresh response missing id_token.");
      }
      return json.id_token;
    }

    async function callNeetCodeFunction(functionId, idToken) {
      const response = await fetch("https://neetcode.io/api/callableFunctionHttp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        credentials: "include",
        body: JSON.stringify({ data: { functionId } })
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`NeetCode callableFunctionHttp failed: ${response.status} ${text}`);
      }
      const json = await response.json();
      return json?.data ?? {};
    }

    function extractCompletedRefs(raw) {
      const refs = new Set();
      const node = raw && typeof raw === "object" && "data" in raw ? raw.data : raw;

      function walk(value) {
        if (typeof value === "string") {
          const trimmed = value.trim();
          if (trimmed) refs.add(trimmed);
          return;
        }

        if (Array.isArray(value)) {
          for (const item of value) walk(item);
          return;
        }

        if (value && typeof value === "object") {
          const vals = Object.values(value);
          const isBooleanMap =
            vals.length > 0 &&
            vals.every((item) => typeof item === "boolean" || typeof item === "number");
          if (isBooleanMap) {
            for (const [key, flag] of Object.entries(value)) {
              if (flag && typeof key === "string" && key.trim()) refs.add(key.trim());
            }
            return;
          }

          for (const nested of vals) walk(nested);
        }
      }

      walk(node);
      return [...refs];
    }

    function candidateKeysFromRef(ref) {
      const out = [];
      const value = String(ref || "").trim();
      if (!value) return out;

      out.push(value);
      try {
        const parsed = new URL(value);
        const parts = parsed.pathname.split("/").filter(Boolean);
        const idx = parts.indexOf("problems");
        if (idx >= 0 && idx + 1 < parts.length) out.push(parts[idx + 1]);
        else if (parts.length) out.push(parts[parts.length - 1]);
      } catch (_error) {
        // Not a URL, keep raw.
      }

      return [...new Set(out)];
    }

    const authCandidates = await readFirebaseAuthCandidates();
    if (!authCandidates.length) {
      return {
        ok: false,
        error: "Could not read NeetCode Firebase auth token. Open neetcode.io, sign in, then retry."
      };
    }

    let payload = null;
    let lastError = null;
    for (const candidate of authCandidates) {
      try {
        payload = await callNeetCodeFunction("getCompletedProblems", candidate.idToken);
        lastError = null;
        break;
      } catch (error) {
        const message = String(error?.message || error || "");
        if (message.includes("401") && candidate.refreshToken && candidate.apiKey) {
          try {
            const refreshedIdToken = await refreshIdToken(candidate.refreshToken, candidate.apiKey);
            payload = await callNeetCodeFunction("getCompletedProblems", refreshedIdToken);
            lastError = null;
            break;
          } catch (refreshError) {
            lastError = refreshError;
            continue;
          }
        }
        lastError = error;
      }
    }

    if (payload == null) {
      const msg = String(lastError?.message || lastError || "");
      if (msg.includes("401")) {
        return {
          ok: false,
          error:
            "NeetCode auth token was rejected (401). Open neetcode.io, sign out/in, then run sync again."
        };
      }
      throw lastError || new Error("Failed to call NeetCode API.");
    }

    const refs = extractCompletedRefs(payload);
    const titles = [];
    const unresolvedRefs = [];
    let matchedRefCount = 0;

    for (const ref of refs) {
      const keys = candidateKeysFromRef(ref);
      let matched = null;
      for (const key of keys) {
        if (leetcodeSlugToTitle?.[key]) {
          matched = leetcodeSlugToTitle[key];
          break;
        }
      }
      if (matched) {
        titles.push(matched);
        matchedRefCount += 1;
      }
      else unresolvedRefs.push(ref);
    }

    return {
      ok: true,
      titles: [...new Set(titles)],
      unresolvedRefs,
      rawRefCount: refs.length,
      matchedRefCount
    };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
