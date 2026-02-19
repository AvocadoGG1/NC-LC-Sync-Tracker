const SYNC_RESULT_KEY = "lastSyncResult";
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

  return false;
});

async function runSync() {
  const lc = await collectLeetCodeSolved();
  const nc = await collectNeetCodeSolved(lc.slugToTitle);

  const report = buildReport({
    leetcodeTitles: lc.titles,
    neetcodeTitles: nc.titles,
    unresolvedNeetcodeRefs: nc.unresolvedRefs
  });

  await chrome.storage.local.set({
    [SYNC_RESULT_KEY]: {
      ...report,
      generatedAt: new Date().toISOString()
    }
  });

  return report;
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

    const rows = execResult.result.rows || [];
    const titles = new Set();
    const slugToTitle = {};
    for (const row of rows) {
      if (!row?.title || !row?.slug) continue;
      titles.add(row.title);
      slugToTitle[row.slug] = row.title;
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
    return { titles, unresolvedRefs };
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

    const rows = [];
    let skip = 0;
    const limit = 100;
    let total = null;

    while (true) {
      const body = {
        query,
        variables: {
          categorySlug: "",
          skip,
          limit,
          filters: { status: "AC" }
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
      if (total == null) total = Number(block?.total || 0);

      for (const q of questions) {
        if (!q?.title || !q?.titleSlug) continue;
        rows.push({ title: q.title, slug: q.titleSlug });
      }

      skip += questions.length;
      if (!questions.length || (total != null && skip >= total)) break;
    }

    return { ok: true, rows };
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
        const parsed = Date.parse(fallbackExpirationTime);
        if (!Number.isNaN(parsed)) return parsed;
      }
      return 0;
    }

    async function readFirebaseIdTokens() {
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
              const token = value?.stsTokenManager?.accessToken;
              if (token && String(token).startsWith("eyJ")) {
                const expirationMs = parseExpirationMs(token, value?.stsTokenManager?.expirationTime);
                candidates.push({ token, expirationMs });
              }
            }

            // Prefer non-expired tokens, newest first.
            const fresh = candidates
              .filter((entry) => entry.expirationMs === 0 || entry.expirationMs > now - 60_000)
              .sort((a, b) => b.expirationMs - a.expirationMs);
            const stale = candidates
              .filter((entry) => !(entry.expirationMs === 0 || entry.expirationMs > now - 60_000))
              .sort((a, b) => b.expirationMs - a.expirationMs);

            const ordered = [...fresh, ...stale].map((entry) => entry.token);
            // Unique preserve order.
            resolve([...new Set(ordered)]);
          };
        };
      });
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

    const tokens = await readFirebaseIdTokens();
    if (!tokens.length) {
      return {
        ok: false,
        error: "Could not read NeetCode Firebase auth token. Open neetcode.io, sign in, then retry."
      };
    }

    let payload = null;
    let lastError = null;
    for (const token of tokens) {
      try {
        payload = await callNeetCodeFunction("getCompletedProblems", token);
        lastError = null;
        break;
      } catch (error) {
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

    for (const ref of refs) {
      const keys = candidateKeysFromRef(ref);
      let matched = null;
      for (const key of keys) {
        if (leetcodeSlugToTitle?.[key]) {
          matched = leetcodeSlugToTitle[key];
          break;
        }
      }
      if (matched) titles.push(matched);
      else unresolvedRefs.push(ref);
    }

    return { ok: true, titles: [...new Set(titles)], unresolvedRefs };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
