const SYNC_RESULT_KEY = "lastSyncResult";
const SYNC_INPUTS_KEY = "lastSyncInputs";
const MANUAL_MAPPINGS_KEY = "manualRefMappings";
const SYNC_HEALTH_KEY = "lastSyncHealth";
const CATALOG_KEY = "leetcodeCatalog";
const SETTINGS_KEY = "syncSettings";
const AUTO_SYNC_ALARM = "ncLcAutoSync";
const DEFAULT_SETTINGS = {
  showBadge: true,
  autoSyncIntervalMinutes: 0
};
const ALLOWED_AUTO_SYNC_INTERVALS = new Set([0, 60, 360, 1440]);
// chrome.storage.session keys: kept in memory only, cleared when the browser restarts.
const TEMP_TABS_KEY = "temporaryTabIds";

const LEETCODE_PROBLEMSET_URL = "https://leetcode.com/problemset/";
const NEETCODE_PROFILE_URL = "https://neetcode.io/profile";
// Tiny same-origin files: they give a tab the site's cookies and storage without loading the app.
const LEETCODE_LIGHT_URL = "https://leetcode.com/robots.txt";
const NEETCODE_LIGHT_URL = "https://neetcode.io/robots.txt";
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const PREFETCH_MAX_AGE_MS = 30_000;
const LIGHT_TAB_LOAD_TIMEOUT_MS = 8_000;
const FULL_TAB_LOAD_TIMEOUT_MS = 30_000;
const TAB_PING_TIMEOUT_MS = 1_000;
const SIGNED_OUT_GRACE_MS = 2_500;
const EXISTING_TAB_TIMEOUT_MS = 30_000;
const NEW_TAB_SCRIPT_TIMEOUT_MS = 120_000;
const KEEP_ALIVE_MS = 20_000;

const enqueueStateWrite = createQueue();
const enqueueTabWrite = createQueue();
let inFlightSync = null;
const prefetches = {}; // By site: { startedAt, promise }
let catalogRefresh = null;
// Tab IDs still recorded when the worker starts belong to a sync that was killed midway.
const orphanedTabCleanup = closeOrphanedTabs().catch(() => {});

const messageHandlers = {
  runSync: async () => ({ result: await runSync() }),
  checkSignIn: async (message) => ({ result: await checkSignIn(message.site, message.reuse) }),
  getSyncStatus: async () => ({ isSyncing: inFlightSync !== null }),
  getLastSyncResult: async () => {
    const data = await chrome.storage.local.get(SYNC_RESULT_KEY);
    return { result: data[SYNC_RESULT_KEY] || null };
  },
  saveManualMapping: async (message) => ({
    result: await saveManualMapping(message.ref, message.title)
  }),
  deleteManualMapping: async (message) => ({ result: await deleteManualMapping(message.ref) }),
  exportManualMappings: async () => ({ result: await exportManualMappings() }),
  importManualMappings: async (message) => ({
    result: await importManualMappings(message.mappings)
  }),
  getSettings: async () => ({ result: await readSettings() }),
  saveSettings: async (message) => ({ result: await saveSettings(message.settings) }),
  getDiagnostics: async () => ({ result: await getDiagnostics() })
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type;
  if (!Object.hasOwn(messageHandlers, type)) return false;
  messageHandlers[type](message)
    .then((payload) => sendResponse({ ok: true, ...payload }))
    .catch((error) => sendResponse({ ok: false, error: errorMessage(error) }));
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_SYNC_ALARM) runSync().catch(() => {});
});

// These listeners only wake the worker after an update or browser start, when Chrome may have
// dropped the badge and alarm. Loading the worker restores both.
chrome.runtime.onInstalled.addListener(() => {});
chrome.runtime.onStartup.addListener(() => {});
enqueueStateWrite(restoreBadgeAndAlarm).catch(() => {});

function errorMessage(error) {
  return String(error?.message || error);
}

// Runs async jobs one at a time, so read-modify-write storage updates cannot interleave.
function createQueue() {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Concurrent requests (e.g. the popup reopened mid-sync) share the sync already running.
function runSync() {
  if (!inFlightSync) {
    // Extension API calls reset the worker's idle timer, so long syncs are not suspended.
    const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), KEEP_ALIVE_MS);
    inFlightSync = performSync().finally(() => {
      clearInterval(keepAlive);
      inFlightSync = null;
    });
  }
  return inFlightSync;
}

async function performSync() {
  const startedAtIso = new Date().toISOString();
  const startedAtMs = Date.now();
  const siteDurationsMs = {};
  const healthTiming = () => ({
    siteDurationsMs,
    startedAt: startedAtIso,
    endedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAtMs
  });

  try {
    // Without a LeetCode login the sync cannot succeed, so stop before any request or tab.
    await timeSite("leetcode", requireLeetCodeLogin(), siteDurationsMs);
    delete siteDurationsMs.leetcode; // Signed in, so only the real read below should count.
    await orphanedTabCleanup;
    const [lcOutcome, ncOutcome] = await settleUnlessSignedOut([
      timeSite("leetcode", takeSiteData("leetcode"), siteDurationsMs),
      timeSite("neetcode", takeSiteData("neetcode"), siteDurationsMs)
    ]);
    const failures = [lcOutcome, ncOutcome].filter((outcome) => outcome.status === "rejected");
    if (failures.length) {
      const error = new Error(failures.map((outcome) => errorMessage(outcome.reason)).join(" | "));
      error.signedOutSites = [];
      if (lcOutcome.reason?.signedOut) error.signedOutSites.push("leetcode");
      if (ncOutcome.reason?.signedOut) error.signedOutSites.push("neetcode");
      throw error;
    }

    const neetcodeRefs = ncOutcome.value;
    const { solvedRows } = lcOutcome.value;
    const catalog = await ensureCatalogCoversRefs(lcOutcome.value, neetcodeRefs);
    const inputs = {
      syncedAt: new Date().toISOString(),
      leetcodeTitles: [...new Set(solvedRows.map((row) => row.title))],
      neetcodeRefs
    };

    const synced = await enqueueStateWrite(async () => {
      const result = computeResult(
        inputs,
        catalog.slugToTitle,
        await readManualMappings(),
        catalog.slugToDifficulty || {}
      );
      await chrome.storage.local.set({
        [SYNC_RESULT_KEY]: result,
        [SYNC_INPUTS_KEY]: inputs,
        // Saving thousands of problems is the slowest step here, so skip it when nothing changed.
        ...(lcOutcome.value.catalogIsSaved && catalog === lcOutcome.value.catalog
          ? {}
          : { [CATALOG_KEY]: catalog })
      });
      await writeSyncHealth({ status: "success", ...healthTiming(), error: null, result });
      await updateBadge(result);
      return result;
    });
    if (!isCatalogFresh(catalog)) void refreshCatalog();
    return synced;
  } catch (error) {
    await writeSyncHealth({
      status: "error",
      ...healthTiming(),
      error: errorMessage(error),
      signedOutSites: error?.signedOutSites,
      result: null
    });
    throw error;
  }
}

function normalizeDifficulty(value) {
  const clean = String(value || "").trim().toLowerCase();
  if (clean === "easy") return "Easy";
  if (clean === "medium") return "Medium";
  if (clean === "hard") return "Hard";
  return "";
}

function buildTitleToDifficulty(slugToTitle, slugToDifficulty) {
  const out = new Map();
  if (!slugToTitle || !slugToDifficulty) return out;
  for (const [slug, title] of Object.entries(slugToTitle)) {
    const difficulty = normalizeDifficulty(slugToDifficulty[slug]);
    if (!difficulty) continue;
    const key = normalizeTitle(title);
    if (key && !out.has(key)) out.set(key, difficulty);
  }
  return out;
}

function buildTitleToSlug(slugToTitle) {
  const out = new Map();
  for (const [slug, title] of Object.entries(slugToTitle || {})) {
    const key = normalizeTitle(title);
    if (key && !out.has(key)) out.set(key, slug);
  }
  return out;
}

function timeSite(site, promise, durations) {
  const startedAtMs = Date.now();
  return promise.finally(() => { durations[site] = Date.now() - startedAtMs; });
}

// Waits for every site, except that once one is signed out the sync cannot succeed, so the
// others only get a moment to report their own sign-in state. Unfinished ones are "pending".
async function settleUnlessSignedOut(promises) {
  const outcomes = promises.map(() => ({ status: "pending" }));
  const settled = promises.map(async (promise, i) => {
    [outcomes[i]] = await Promise.allSettled([promise]);
  });
  const signedOut = new Promise((resolve) => {
    for (const promise of promises) promise.catch((error) => { if (error?.signedOut) resolve(); });
  });
  await Promise.race([
    Promise.all(settled),
    signedOut.then(() => new Promise((resolve) => setTimeout(resolve, SIGNED_OUT_GRACE_MS)))
  ]);
  return [...outcomes];
}

function computeResult(inputs, slugToTitle, manualMappings, slugToDifficulty = {}) {
  const nc = matchNeetCodeRefs(inputs.neetcodeRefs, slugToTitle);
  const mappingResult = applyManualMappings({
    unresolvedRefs: nc.unresolvedRefs,
    manualMappings,
    leetcodeSlugToTitle: slugToTitle
  });
  const report = buildReport({
    leetcodeTitles: inputs.leetcodeTitles,
    neetcodeTitles: new Set([...nc.titles, ...mappingResult.mappedTitles]),
    unresolvedNeetcodeRefs: mappingResult.unresolvedRefs,
    titleToDifficulty: buildTitleToDifficulty(slugToTitle, slugToDifficulty),
    titleToSlug: buildTitleToSlug(slugToTitle)
  });
  return {
    ...report,
    mapping: {
      mappedByManual: mappingResult.mappedRefs.length,
      unresolvedCount: mappingResult.unresolvedRefs.length,
      unresolvedDetails: mappingResult.unresolvedDetails,
      neetcodeRawRefCount: inputs.neetcodeRefs.length,
      neetcodeMatchedRefCount: nc.matchedRefCount,
      manualMappings
    },
    generatedAt: inputs.syncedAt
  };
}

// Lets the popup report a signed-out site before the user starts a sync, and gives that sync a head
// start. `signedOut` is null when unknown: a sync is already finding out, or the site could not be
// reached. `reuse` accepts data the same popup already asked for.
async function checkSignIn(site, reuse) {
  if (inFlightSync) return { signedOut: null };
  try {
    if (site === "leetcode" && !(await hasLeetCodeLogin())) return { signedOut: true };
    if (!reuse || !isPrefetchRecent(prefetches[site])) {
      prefetches[site] = {
        startedAt: Date.now(),
        promise: orphanedTabCleanup.then(siteReaders[site])
      };
    }
    await prefetches[site].promise;
    return { signedOut: false };
  } catch (error) {
    return { signedOut: error?.signedOut ? true : null };
  }
}

async function writeSyncHealth({
  status, startedAt, endedAt, durationMs, siteDurationsMs, error, signedOutSites = [], result
}) {
  const data = await chrome.storage.local.get(SYNC_HEALTH_KEY);
  const previous = data?.[SYNC_HEALTH_KEY] || {};

  const next = {
    status,
    lastStartedAt: startedAt || null,
    lastRunAt: endedAt || null,
    lastDurationMs: Number(durationMs || 0),
    siteDurationsMs,
    lastError: error || null,
    signedOutSites,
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

  const cleaned = Object.create(null);
  for (const [key, title] of Object.entries(raw)) {
    const legacyKey = normalizeRefKey(key);
    const normalizedKey = isRelativeProblemRef(legacyKey) ? refToMappingKey(legacyKey) : legacyKey;
    const normalizedTitle = String(title || "").trim();
    if (!normalizedKey || !normalizedTitle) continue;
    if (normalizedKey === legacyKey || !Object.hasOwn(cleaned, normalizedKey)) {
      cleaned[normalizedKey] = normalizedTitle;
    }
  }
  return cleaned;
}

async function saveManualMapping(ref, title) {
  const mappingKey = refToMappingKey(ref);
  const cleanTitle = String(title || "").trim();
  if (!mappingKey) throw new Error("Invalid ref: could not derive mapping key.");
  if (!cleanTitle) throw new Error("Title is required for manual mapping.");

  const syncResult = await updateManualMappings((mappings) => { mappings[mappingKey] = cleanTitle; });
  return { key: mappingKey, title: cleanTitle, syncResult };
}

async function deleteManualMapping(ref) {
  const mappingKey = refToMappingKey(ref);
  if (!mappingKey) throw new Error("Invalid ref: could not derive mapping key.");

  const syncResult = await updateManualMappings((mappings) => { delete mappings[mappingKey]; });
  return { key: mappingKey, syncResult };
}

async function exportManualMappings() {
  const mappings = await readManualMappings();
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    mappings: { ...mappings }
  };
}

async function importManualMappings(rawMappings) {
  if (!rawMappings || typeof rawMappings !== "object" || Array.isArray(rawMappings)) {
    throw new Error("Invalid mappings payload: expected an object of ref-to-title pairs.");
  }

  const normalized = Object.create(null);
  for (const [ref, title] of Object.entries(rawMappings)) {
    const key = refToMappingKey(ref);
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    if (!key || !cleanTitle) continue;
    normalized[key] = cleanTitle;
  }
  const importedCount = Object.keys(normalized).length;
  if (!importedCount) {
    throw new Error("No valid manual mappings found to import.");
  }

  const syncResult = await updateManualMappings((mappings) => Object.assign(mappings, normalized));
  return { importedCount, syncResult };
}

function normalizeSettings(raw) {
  const interval = Number(raw?.autoSyncIntervalMinutes ?? DEFAULT_SETTINGS.autoSyncIntervalMinutes);
  return {
    showBadge: raw?.showBadge === undefined ? DEFAULT_SETTINGS.showBadge : Boolean(raw.showBadge),
    autoSyncIntervalMinutes: ALLOWED_AUTO_SYNC_INTERVALS.has(interval) ? interval : 0
  };
}

async function readSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data?.[SETTINGS_KEY]);
}

function saveSettings(partial) {
  return enqueueStateWrite(async () => {
    const next = normalizeSettings({ ...(await readSettings()), ...partial });
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    await restoreBadgeAndAlarm();
    return next;
  });
}

async function syncAutoSyncAlarm(settings) {
  const period = settings.autoSyncIntervalMinutes;
  const existing = await chrome.alarms.get(AUTO_SYNC_ALARM);
  // This runs on every worker start, and recreating the alarm would restart its countdown.
  if ((existing?.periodInMinutes || 0) === period) return;
  await chrome.alarms.clear(AUTO_SYNC_ALARM);
  if (period > 0) await chrome.alarms.create(AUTO_SYNC_ALARM, { periodInMinutes: period });
}

// The badge is cosmetic, so a failure here must not fail the sync that triggered it.
async function updateBadge(result, settings) {
  try {
    const { showBadge } = settings || (await readSettings());
    const count = result?.totals?.uniqueSolved;
    const text = showBadge && count ? String(count) : "";
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color: "#34d399" });
  } catch (error) {
    console.warn("Could not update the badge:", error);
  }
}

async function restoreBadgeAndAlarm() {
  const [settings, data] = await Promise.all([
    readSettings(),
    chrome.storage.local.get(SYNC_RESULT_KEY)
  ]);
  await syncAutoSyncAlarm(settings);
  await updateBadge(data?.[SYNC_RESULT_KEY] || null, settings);
}

function updateManualMappings(update) {
  return enqueueStateWrite(async () => {
    const mappings = await readManualMappings();
    update(mappings);
    await chrome.storage.local.set({ [MANUAL_MAPPINGS_KEY]: mappings });
    return recomputeLastResult(mappings);
  });
}

// Re-applies mappings to the last synced data without any network access.
// Returns null when there is nothing stored to recompute from.
async function recomputeLastResult(mappings) {
  const data = await chrome.storage.local.get([SYNC_INPUTS_KEY, CATALOG_KEY, SYNC_HEALTH_KEY]);
  const inputs = data[SYNC_INPUTS_KEY];
  const catalog = data[CATALOG_KEY];
  if (!inputs || !catalog?.slugToTitle) return null;

  const result = computeResult(
    inputs,
    catalog.slugToTitle,
    mappings,
    catalog.slugToDifficulty || {}
  );
  const updates = { [SYNC_RESULT_KEY]: result };
  if (data[SYNC_HEALTH_KEY]) {
    updates[SYNC_HEALTH_KEY] = {
      ...data[SYNC_HEALTH_KEY],
      uniqueSolved: result.totals.uniqueSolved,
      unresolvedCount: result.mapping.unresolvedCount,
      mappedByManual: result.mapping.mappedByManual
    };
  }
  await chrome.storage.local.set(updates);
  await updateBadge(result);
  return result;
}

async function readCatalog() {
  const data = await chrome.storage.local.get(CATALOG_KEY);
  const catalog = data[CATALOG_KEY];
  return catalog?.slugToTitle ? catalog : null;
}

function isCatalogFresh(catalog) {
  const ageMs = Date.now() - Number(catalog.fetchedAt || 0);
  return ageMs >= 0 && ageMs < CATALOG_TTL_MS;
}

// Downloading the catalog takes dozens of requests, so an old one is replaced after the sync
// instead of making the sync wait. Best effort: the next sync tries again.
function refreshCatalog() {
  catalogRefresh ||= (async () => {
    const data = await scrapeLeetCodeInPage({ includeCatalog: true, maxAttempts: 2 });
    if (!data.ok) return;
    await enqueueStateWrite(async () => {
      const current = await readCatalog();
      await chrome.storage.local.set({
        [CATALOG_KEY]: {
          fetchedAt: Date.now(),
          slugToTitle: { ...current?.slugToTitle, ...data.catalog },
          slugToDifficulty: { ...current?.slugToDifficulty, ...data.catalogDifficulties },
          missingKeys: current?.missingKeys || []
        }
      });
    });
  })().catch(() => {}).finally(() => { catalogRefresh = null; });
  return catalogRefresh;
}

const siteReaders = { leetcode: () => collectLeetCode(), neetcode: () => collectNeetCodeRefs() };

function isPrefetchRecent(prefetch) {
  return Boolean(prefetch) && Date.now() - prefetch.startedAt < PREFETCH_MAX_AGE_MS;
}

// Uses what was read when the popup opened, if any. That is good for one sync and only briefly,
// so results are never stale.
async function takeSiteData(site) {
  const prefetch = prefetches[site];
  delete prefetches[site];
  if (isPrefetchRecent(prefetch)) {
    try {
      return await prefetch.promise;
    } catch (_error) {
      // Try again below.
    }
  }
  return siteReaders[site]();
}

async function collectLeetCode() {
  const [cachedCatalog, stored] = await Promise.all([
    readCatalog(),
    chrome.storage.local.get(SYNC_INPUTS_KEY)
  ]);
  const hasDifficultyMap = Boolean(cachedCatalog?.slugToDifficulty);
  const data = await fetchLeetCode({
    includeSolved: true,
    expectedSolved: stored[SYNC_INPUTS_KEY]?.leetcodeTitles?.length || 0,
    includeCatalog: !hasDifficultyMap,
    catalogOptional: Boolean(cachedCatalog)
  });

  const catalog = data.catalog
    ? {
        fetchedAt: Date.now(),
        slugToTitle: data.catalog,
        slugToDifficulty: data.catalogDifficulties || {},
        missingKeys: []
      }
    : {
        ...cachedCatalog,
        // A catalog saved before difficulties existed stays stale until a refetch succeeds.
        fetchedAt: hasDifficultyMap ? cachedCatalog.fetchedAt : 0,
        slugToTitle: { ...cachedCatalog.slugToTitle },
        slugToDifficulty: { ...(cachedCatalog.slugToDifficulty || {}) }
      };
  const changed = addSolvedTitles(catalog, data.solvedRows);
  return {
    solvedRows: data.solvedRows,
    catalog,
    catalogIsCurrent: Boolean(data.catalog),
    catalogIsSaved: hasDifficultyMap && !changed
  };
}

// Returns whether anything in the catalog changed.
function addSolvedTitles(catalog, solvedRows) {
  let changed = false;
  const put = (map, slug, value) => {
    if (map[slug] === value) return;
    map[slug] = value;
    changed = true;
  };
  catalog.slugToDifficulty ||= {};
  for (const row of solvedRows) {
    put(catalog.slugToTitle, row.slug, row.title);
    const difficulty = normalizeDifficulty(row.difficulty);
    if (difficulty) put(catalog.slugToDifficulty, row.slug, difficulty);
  }
  return changed;
}

// A cached catalog may predate a new problem. Refetch it when an unknown ref appears, but
// remember refs that a current catalog also lacks so they do not cause a refetch every sync.
async function ensureCatalogCoversRefs({ solvedRows, catalog, catalogIsCurrent }, neetcodeRefs) {
  const manualMappings = await readManualMappings();
  const findMissingKeys = (slugToTitle) =>
    matchNeetCodeRefs(neetcodeRefs, slugToTitle)
      .unresolvedRefs.map(refToMappingKey)
      .filter((key) => !Object.hasOwn(manualMappings, key));

  let current = catalog;
  let missingKeys = findMissingKeys(current.slugToTitle);
  if (!catalogIsCurrent) {
    const known = new Set(catalog.missingKeys || []);
    if (missingKeys.every((key) => known.has(key))) return catalog;
    try {
      const data = await fetchLeetCode({
        includeSolved: false,
        includeCatalog: true,
        catalogOptional: false
      });
      current = {
        fetchedAt: Date.now(),
        slugToTitle: data.catalog,
        slugToDifficulty: data.catalogDifficulties || {}
      };
      addSolvedTitles(current, solvedRows);
      missingKeys = findMissingKeys(current.slugToTitle);
    } catch (_error) {
      return catalog; // The cached catalog is still usable; retry on the next sync.
    }
  }
  return { ...current, missingKeys };
}

function scrapeError(data, fallbackMessage) {
  const error = new Error(data?.error || fallbackMessage);
  error.signedOut = Boolean(data?.signedOut);
  return error;
}

// Reads LeetCode's login cookie from the browser, which takes under a millisecond. No cookie means
// signed out; having one is not proof of a valid login, so the requests still check that.
async function hasLeetCodeLogin() {
  try {
    return Boolean(await chrome.cookies.get({ url: "https://leetcode.com/", name: "LEETCODE_SESSION" }));
  } catch (_error) {
    return true; // Unknown: let the requests find out.
  }
}

async function requireLeetCodeLogin() {
  if (await hasLeetCodeLogin()) return;
  const error = new Error("You are signed out of LeetCode. Open leetcode.com, sign in, then retry.");
  error.signedOutSites = ["leetcode"];
  throw error;
}

// Cheapest source first: the worker itself, then a tab the user has open, then a new tab.
// The worker's "signed out" is confirmed in a tab because the browser may withhold cookies from it.
async function fetchLeetCode(options) {
  const direct = await scrapeLeetCodeInPage({ ...options, maxAttempts: 2 });
  if (direct.ok) return direct;
  if (direct.graphQLError) throw new Error(direct.error);

  const inTab = { func: scrapeLeetCodeInPage, args: [{ ...options, maxAttempts: 3 }] };
  const existing = await runInExistingTab("https://leetcode.com/*", inTab);
  if (existing?.ok) return existing;
  if (existing?.signedOut || existing?.graphQLError) throw scrapeError(existing);

  const created = await runInTemporaryTab(
    [LEETCODE_LIGHT_URL, LEETCODE_PROBLEMSET_URL], "leetcode.com", inTab
  );
  if (!created?.ok) throw scrapeError(created, "Failed to fetch LeetCode solved data.");
  return created;
}

async function collectNeetCodeRefs() {
  return extractCompletedRefs((await fetchNeetCode()).payload);
}

// NeetCode keeps its login in page storage, so it can only be read from a tab.
async function fetchNeetCode() {
  const inTab = { func: scrapeNeetCodeCompletedInPage, args: [] };
  const existing = await runInExistingTab("https://neetcode.io/*", inTab);
  if (existing?.ok) return existing;
  if (existing?.signedOut) throw scrapeError(existing);

  const created = await runInTemporaryTab(
    [NEETCODE_LIGHT_URL, NEETCODE_PROFILE_URL], "neetcode.io", inTab
  );
  if (!created?.ok) throw scrapeError(created, "Failed to fetch NeetCode completed data.");
  return created;
}

function matchNeetCodeRefs(refs, slugToTitle) {
  const titles = new Set();
  const unresolvedRefs = [];
  for (const ref of refs) {
    const key = refCandidateKeys(ref).find((candidate) => Object.hasOwn(slugToTitle, candidate));
    if (key) titles.add(slugToTitle[key]);
    else unresolvedRefs.push(ref);
  }
  return { titles, unresolvedRefs, matchedRefCount: refs.length - unresolvedRefs.length };
}

function extractCompletedRefs(raw) {
  const metadataKeys = new Set([
    "status", "success", "ok", "message", "error", "code", "count", "total", "version",
    "timestamp", "createdat", "updatedat", "lastupdated", "userid", "uid", "email"
  ]);
  const refs = new Set();
  const addRef = (value) => {
    const trimmed = value.trim();
    if (trimmed) refs.add(trimmed);
  };
  const isFlag = (value) => typeof value === "boolean" || typeof value === "number";

  function walk(value) {
    if (typeof value === "string") {
      addRef(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value && typeof value === "object") {
      const entries = Object.entries(value).filter(
        ([key, item]) =>
          item != null && (typeof item === "object" || !metadataKeys.has(key.toLowerCase()))
      );
      if (entries.every(([, item]) => isFlag(item))) {
        for (const [key, flag] of entries) if (flag) addRef(key);
      } else {
        for (const [, item] of entries) walk(item);
      }
    }
  }

  walk(raw && typeof raw === "object" && "data" in raw ? raw.data : raw);
  return [...refs];
}

async function runInTab(tabId, { func, args }, timeoutMs) {
  const [execResult] = await withTimeout(
    chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args }),
    timeoutMs,
    "Timed out waiting for the page to respond."
  );
  return execResult?.result;
}

// Returns null when no open tab could run the script; callers fall back to another source.
async function runInExistingTab(urlPattern, script) {
  try {
    const tabs = await chrome.tabs.query({ url: urlPattern, status: "complete" });
    const tab = tabs.find((item) => !item.discarded && !item.frozen);
    if (!tab) return null;
    // A sleeping tab never answers; find that out quickly instead of waiting for the real script.
    await runInTab(tab.id, { func: () => true, args: [] }, TAB_PING_TIMEOUT_MS);
    return await runInTab(tab.id, script, EXISTING_TAB_TIMEOUT_MS);
  } catch (_error) {
    return null;
  }
}

// Tries the light page first and loads the full site only if that gives no clear answer.
async function runInTemporaryTab([lightUrl, fullUrl], expectedHost, script) {
  try {
    const data = await runInNewTab(lightUrl, expectedHost, script, 1, LIGHT_TAB_LOAD_TIMEOUT_MS);
    if (data?.ok || data?.signedOut || data?.graphQLError) return data;
  } catch (_error) {
    // Fall through to the full page.
  }
  return runInNewTab(fullUrl, expectedHost, script, 2, FULL_TAB_LOAD_TIMEOUT_MS);
}

async function runInNewTab(url, expectedHost, script, maxAttempts, loadTimeoutMs) {
  const tab = await createHiddenTab(url, expectedHost, maxAttempts, loadTimeoutMs);
  try {
    return await runInTab(tab.id, script, NEW_TAB_SCRIPT_TIMEOUT_MS);
  } finally {
    await closeTemporaryTab(tab.id);
  }
}

async function createHiddenTab(url, expectedHost, maxAttempts, loadTimeoutMs) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let tabId = null;
    try {
      tabId = (await chrome.tabs.create({ url, active: false })).id;
      await updateTemporaryTabs((ids) => [...ids, tabId]);
      await waitForTabComplete(tabId, loadTimeoutMs);
      const current = await chrome.tabs.get(tabId);
      if (isErrorPageUrl(current?.url)) {
        throw new Error(`Opened browser error page: ${current?.url || "unknown"}`);
      }
      if (!tabUrlMatchesHost(current?.url, expectedHost)) {
        throw new Error(`Unexpected tab URL: ${current?.url || "unknown"}`);
      }
      return current;
    } catch (error) {
      lastError = error;
      await closeTemporaryTab(tabId);
    }
  }

  throw new Error(
    `Could not open ${url} in extension tab (${errorMessage(lastError)}). ` +
      `Open https://${expectedHost} manually in a normal tab, confirm it loads and you are signed in, then retry.`
  );
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      settle(value);
    };
    const check = (tab) => {
      // A new tab can briefly report its initial about:blank document as complete.
      if (tab?.status === "complete" && tab.url && !tab.url.startsWith("about:")) finish(resolve);
    };
    const onUpdated = (id, _changeInfo, tab) => {
      if (id === tabId) check(tab);
    };
    const onRemoved = (id) => {
      if (id === tabId) finish(reject, new Error("Tab was closed before it finished loading."));
    };
    const timer = setTimeout(
      () => finish(reject, new Error("Timed out waiting for tab to finish loading.")),
      timeoutMs
    );

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    // The tab may have finished loading before the listeners were attached.
    chrome.tabs.get(tabId).then(check, (error) => finish(reject, error));
  });
}

function updateTemporaryTabs(update) {
  return enqueueTabWrite(async () => {
    const data = await chrome.storage.session.get(TEMP_TABS_KEY);
    await chrome.storage.session.set({ [TEMP_TABS_KEY]: update(data[TEMP_TABS_KEY] || []) });
  });
}

async function closeTemporaryTab(tabId) {
  if (!tabId) return;
  try {
    await chrome.tabs.remove(tabId);
  } catch (_error) {
    // Tab may have already been closed; ignore.
  }
  await updateTemporaryTabs((ids) => ids.filter((id) => id !== tabId));
}

async function closeOrphanedTabs() {
  const data = await chrome.storage.session.get(TEMP_TABS_KEY);
  for (const tabId of data[TEMP_TABS_KEY] || []) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    // Leave a tab the user has since switched to.
    if (tab?.active) await updateTemporaryTabs((ids) => ids.filter((id) => id !== tabId));
    else await closeTemporaryTab(tabId);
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

function isRelativeProblemRef(value) {
  return /^\/?problems\//i.test(value);
}

function refCandidateKeys(ref, includeTrailingSegment = false) {
  const out = [];
  const value = normalizeRefKey(ref);
  if (!value) return out;

  out.push(value);
  try {
    const parsed = isRelativeProblemRef(value) ? new URL(value, NEETCODE_PROFILE_URL) : new URL(value);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const idx = parts.indexOf("problems");
    if (idx >= 0 && idx + 1 < parts.length) out.push(parts[idx + 1]);
    if (parts.length && (idx < 0 || idx + 1 === parts.length || includeTrailingSegment)) {
      out.push(parts[parts.length - 1]);
    }
  } catch (_error) {
    // Not a URL; keep raw string.
  }

  return [...new Set(out)];
}

function refToMappingKey(ref) {
  const candidates = refCandidateKeys(ref, true);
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
  const hints = refCandidateKeys(ref, true);
  if (!hints.length || !Array.isArray(titleIndex) || !titleIndex.length) return [];

  const preparedHints = hints.map((hint) => {
    const hintNorm = hint.replace(/-/g, " ");
    return { hint, hintNorm, hintTokens: hintNorm.split(/\s+/).filter(Boolean) };
  });

  const scored = [];
  for (const item of titleIndex) {
    let score = 0;
    for (const { hint, hintNorm, hintTokens } of preparedHints) {
      if (item.slug === hint) score = Math.max(score, 120);
      if (item.slug.includes(hint)) score = Math.max(score, 80);
      if (item.titleNorm === hintNorm) score = Math.max(score, 110);
      if (item.titleNorm.includes(hintNorm)) score = Math.max(score, 70);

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
  let titleIndex = null;

  for (const ref of unresolvedRefs || []) {
    const key = refToMappingKey(ref);
    const mappedTitle = Object.hasOwn(manualMappings, key) ? manualMappings[key] : "";
    if (mappedTitle) {
      mappedTitles.add(mappedTitle);
      mappedRefs.push({ ref, key, title: mappedTitle });
      continue;
    }

    titleIndex ??= buildTitleIndex(leetcodeSlugToTitle);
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

function emptyDifficultyCounts() {
  return { easy: 0, medium: 0, hard: 0, unknown: 0 };
}

function addDifficultyCount(bucket, difficulty) {
  if (difficulty === "Easy") bucket.easy += 1;
  else if (difficulty === "Medium") bucket.medium += 1;
  else if (difficulty === "Hard") bucket.hard += 1;
  else bucket.unknown += 1;
}

function buildReport({
  leetcodeTitles, neetcodeTitles, unresolvedNeetcodeRefs, titleToDifficulty = new Map(), titleToSlug = new Map()
}) {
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
  const problemDifficulties = {};
  const problemSlugs = {};
  const difficulties = {
    unique: emptyDifficultyCounts(),
    leetcode: emptyDifficultyCounts(),
    neetcode: emptyDifficultyCounts(),
    both: emptyDifficultyCounts()
  };

  for (const key of unionKeys) {
    const lcTitle = lcNormalized.get(key);
    const ncTitle = ncNormalized.get(key);
    const title = lcTitle || ncTitle || key;
    const difficulty = titleToDifficulty.get(key) || "";
    if (difficulty) problemDifficulties[title] = difficulty;
    const slug = titleToSlug.get(key);
    if (slug) problemSlugs[title] = slug;

    addDifficultyCount(difficulties.unique, difficulty);
    if (lcTitle) addDifficultyCount(difficulties.leetcode, difficulty);
    if (ncTitle) addDifficultyCount(difficulties.neetcode, difficulty);

    if (lcTitle && ncTitle) {
      both.push(title);
      addDifficultyCount(difficulties.both, difficulty);
    } else if (lcTitle) {
      leetcodeOnly.push(title);
    } else {
      neetcodeOnly.push(title);
    }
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
    difficulties,
    problemDifficulties,
    problemSlugs,
    sets: {
      both,
      leetcodeOnly,
      neetcodeOnly,
      neetcodeUnresolvedRefs: [...unresolvedNeetcodeRefs].sort()
    }
  };
}

// Runs both in the worker and, serialized, inside a leetcode.com page, so it must not
// reference anything outside its own body.
async function scrapeLeetCodeInPage({
  includeSolved, expectedSolved = 0, includeCatalog, catalogOptional, maxAttempts
}) {
  const PAGE_SIZE = 100;
  const CONCURRENCY = 6;
  const TIMEOUT_MS = 15_000;
  const query = `
    query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
      userStatus {
        isSignedIn
      }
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
          difficulty
        }
      }
    }
  `;

  async function postOnce(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch("https://leetcode.com/graphql/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body,
        signal: controller.signal
      });
      if (!response.ok) {
        const error = new Error(`LeetCode GraphQL error: ${response.status}`);
        error.permanent = response.status !== 429 && response.status < 500;
        throw error;
      }
      return await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw new Error("LeetCode GraphQL request timed out.");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const allowedShortfall = (total) => Math.min(10, Math.ceil(total * 0.05));

  async function fetchPage(filters, skip) {
    const body = JSON.stringify({
      query,
      variables: { categorySlug: "", skip, limit: PAGE_SIZE, filters }
    });
    for (let attempt = 1; ; attempt += 1) {
      try {
        const json = await postOnce(body);
        if (json?.errors?.length) {
          const error = new Error(`LeetCode GraphQL error: ${json.errors[0]?.message || "Request failed"}`);
          error.graphQLError = true;
          error.permanent = true;
          throw error;
        }
        const block = json?.data?.problemsetQuestionList;
        const isSignedIn = json?.data?.userStatus?.isSignedIn;
        // Without a confirmed sign-in, "0 solved" cannot be told apart from being signed out.
        if (filters.status && (isSignedIn === false || (!isSignedIn && block?.total === 0))) {
          const error = new Error("You are signed out of LeetCode. Open leetcode.com, sign in, then retry.");
          error.signedOut = true;
          error.permanent = true;
          throw error;
        }
        if (!Array.isArray(block?.questions) || !Number.isInteger(block.total) || block.total < 0) {
          const error = new Error("LeetCode GraphQL returned an invalid question list.");
          error.permanent = true;
          throw error;
        }
        // Retry empty pages well before total, while tolerating a slightly inflated total at the tail.
        if (
          !block.questions.length &&
          block.total > 0 &&
          (skip === 0 || block.total - skip > allowedShortfall(block.total))
        ) {
          throw new Error(`LeetCode returned an empty question page at offset ${skip}.`);
        }
        return block;
      } catch (error) {
        if (error.permanent || attempt >= maxAttempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
      }
    }
  }

  // Pages the caller expects to exist are requested along with the first one, to save a round trip.
  async function fetchAll(filters, expectedTotal = 0) {
    const early = new Map();
    for (let skip = PAGE_SIZE; skip < expectedTotal && early.size < CONCURRENCY - 1; skip += PAGE_SIZE) {
      const promise = fetchPage(filters, skip);
      promise.catch(() => {}); // Reported when the page is used, if it is.
      early.set(skip, promise);
    }
    const first = await fetchPage(filters, 0);
    const questions = [...first.questions];
    // The server may cap pages below the requested size, so step by what it returned.
    const step = first.questions.length;
    let nextSkip = step;

    async function worker() {
      while (step > 0 && nextSkip < first.total) {
        let skip = nextSkip;
        nextSkip += step;
        const end = Math.min(nextSkip, first.total);
        while (skip < end) {
          const page = await (early.get(skip) || fetchPage(filters, skip));
          if (!page.questions.length) {
            if (end < first.total) {
              throw new Error(`LeetCode returned an empty question page at offset ${skip}.`);
            }
            break;
          }
          questions.push(...page.questions);
          skip += page.questions.length;
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (first.total - questions.length > allowedShortfall(first.total)) {
      throw new Error(`LeetCode returned ${questions.length} of ${first.total} expected questions.`);
    }
    return questions.filter((question) => question?.title && question?.titleSlug);
  }

  try {
    const solved = includeSolved ? await fetchAll({ status: "AC" }, expectedSolved) : [];
    let catalog = null;
    let catalogDifficulties = null;
    if (includeCatalog) {
      try {
        const questions = await fetchAll({});
        if (!questions.length) throw new Error("LeetCode returned an empty problem catalog.");
        catalog = Object.fromEntries(questions.map((q) => [q.titleSlug, q.title]));
        catalogDifficulties = {};
        for (const q of questions) {
          if (q.difficulty) catalogDifficulties[q.titleSlug] = q.difficulty;
        }
      } catch (error) {
        if (!catalogOptional) throw error;
      }
    }
    return {
      ok: true,
      solvedRows: solved.map((q) => ({
        title: q.title,
        slug: q.titleSlug,
        difficulty: q.difficulty || ""
      })),
      catalog,
      catalogDifficulties
    };
  } catch (error) {
    return {
      ok: false,
      signedOut: Boolean(error?.signedOut),
      graphQLError: Boolean(error?.graphQLError),
      error: String(error?.message || error)
    };
  }
}

// Serialized into a neetcode.io page, so it must not reference anything outside its own body.
async function scrapeNeetCodeCompletedInPage() {
  const TIMEOUT_MS = 15_000;
  const EXPIRY_BUFFER_MS = 60_000;

  try {
    async function postForJson(url, options, label) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetch(url, { ...options, method: "POST", signal: controller.signal });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          const error = new Error(`${label} failed: ${response.status} ${text.slice(0, 200)}`);
          error.status = response.status;
          throw error;
        }
        return await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw new Error(`${label} timed out.`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }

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
        // Opening a missing database would create an empty one and confuse Firebase; abort instead.
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("firebaseLocalStorage")) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction("firebaseLocalStorage", "readonly");
          const store = tx.objectStore("firebaseLocalStorage");
          const allReq = store.getAll();
          allReq.onerror = () => {
            db.close();
            resolve([]);
          };
          allReq.onsuccess = () => {
            db.close();
            const now = Date.now();
            const candidates = [];
            for (const row of allReq.result || []) {
              const value = row?.value || row;
              const idToken = value?.stsTokenManager?.accessToken;
              // Guest sessions have no progress of their own, so they count as signed out.
              const provider = decodeJwtPayload(idToken)?.firebase?.sign_in_provider;
              if (value?.isAnonymous === true || provider === "anonymous") continue;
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
                  tokenFresh: expirationMs === 0 || expirationMs > now + EXPIRY_BUFFER_MS,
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
      const json = await postForJson(
        `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
        {
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken
          }).toString()
        },
        "Firebase token refresh"
      ).catch((error) => {
        // Firebase answers 400 when the saved login has expired or been revoked.
        error.signedOut = error.status === 400;
        throw error;
      });
      if (!json?.id_token) {
        throw new Error("Firebase token refresh response missing id_token.");
      }
      return json.id_token;
    }

    function formatApiError(err) {
      if (err && typeof err === "object") {
        return String(err.message || err.status || JSON.stringify(err));
      }
      return String(err);
    }

    async function fetchCompletedProblems(idToken) {
      const json = await postForJson(
        "https://neetcode.io/api/callableFunctionHttp",
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`
          },
          credentials: "include",
          body: JSON.stringify({ data: { functionId: "getCompletedProblems" } })
        },
        "NeetCode callableFunctionHttp"
      );
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        throw new Error("NeetCode returned an invalid response.");
      }
      if (json.error) {
        throw new Error(`NeetCode error: ${formatApiError(json.error)}`);
      }
      const payload = json.data;
      if (payload == null || typeof payload !== "object") {
        throw new Error("NeetCode returned an empty or invalid payload.");
      }
      if (!Array.isArray(payload)) {
        if (payload.error) {
          throw new Error(`NeetCode error: ${formatApiError(payload.error)}`);
        }
        if (
          payload.ok === false ||
          payload.success === false ||
          (typeof payload.status === "string" && payload.status.toLowerCase() === "error")
        ) {
          throw new Error(`NeetCode error: ${payload.message || "Request failed"}`);
        }
      }
      return { payload };
    }

    async function fetchWithCandidate(candidate) {
      const canRefresh = Boolean(candidate.refreshToken && candidate.apiKey);
      const refresh = () => refreshIdToken(candidate.refreshToken, candidate.apiKey);

      if (canRefresh && !candidate.tokenFresh) return fetchCompletedProblems(await refresh());
      try {
        return await fetchCompletedProblems(candidate.idToken);
      } catch (error) {
        if (error?.status !== 401 || !canRefresh) throw error;
        return fetchCompletedProblems(await refresh());
      }
    }

    const authCandidates = await readFirebaseAuthCandidates();
    if (!authCandidates.length) {
      return {
        ok: false,
        signedOut: true,
        error: "You are signed out of NeetCode. Open neetcode.io, sign in, then retry."
      };
    }

    let lastError = null;
    for (const candidate of authCandidates) {
      try {
        return { ok: true, ...(await fetchWithCandidate(candidate)) };
      } catch (error) {
        lastError = error;
      }
    }

    if (lastError?.status === 401 || lastError?.signedOut) {
      return {
        ok: false,
        signedOut: true,
        error: "Your NeetCode login has expired. Open neetcode.io, sign out and back in, then retry."
      };
    }
    throw lastError;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
