const syncBtn = document.getElementById("syncBtn");
const copyDebugBtn = document.getElementById("copyDebugBtn");
const statusEl = document.getElementById("status");
const totalsEl = document.getElementById("totals");
const mappingSectionEl = document.getElementById("mappingSection");
const savedMappingBlockEl = document.getElementById("savedMappingBlock");
const savedMappingListEl = document.getElementById("savedMappingList");
const unresolvedMappingBlockEl = document.getElementById("unresolvedMappingBlock");
const mappingListEl = document.getElementById("mappingList");
const diagHealthEl = document.getElementById("diagHealth");
const diagNeetCodeRefsEl = document.getElementById("diagNeetCodeRefs");
const detailsOutput = document.getElementById("detailsOutput");

const uniqueSolvedEl = document.getElementById("uniqueSolved");
const leetcodeSolvedEl = document.getElementById("leetcodeSolved");
const neetcodeSolvedEl = document.getElementById("neetcodeSolved");
const bothSolvedEl = document.getElementById("bothSolved");
const difficultyEl = document.getElementById("difficulty");
const problemsSectionEl = document.getElementById("problemsSection");
const problemSearchEl = document.getElementById("problemSearch");
const problemListEl = document.getElementById("problemList");
const exportCsvBtn = document.getElementById("exportCsvBtn");
const exportJsonBtn = document.getElementById("exportJsonBtn");
const badgeToggleEl = document.getElementById("badgeToggle");
const autoSyncSelectEl = document.getElementById("autoSyncSelect");
const backupBtn = document.getElementById("backupBtn");
const restoreBtn = document.getElementById("restoreBtn");
const restoreFileEl = document.getElementById("restoreFile");
const problemFilters = [
  { set: "both", label: "Both", button: document.getElementById("showBothBtn") },
  { set: "leetcodeOnly", label: "LC only", button: document.getElementById("showLeetcodeBtn") },
  { set: "neetcodeOnly", label: "NC only", button: document.getElementById("showNeetcodeBtn") }
];
const signInNoticeEl = document.getElementById("signInNotice");
const signInTextEl = document.getElementById("signInText");
const signInSites = [
  { site: "leetcode", name: "LeetCode", total: "leetcodeSolved", link: document.getElementById("signInLeetcode") },
  { site: "neetcode", name: "NeetCode", total: "neetcodeCompleted", link: document.getElementById("signInNeetcode") }
];
let activeProblemSet = "both";
let currentResult = null;
let isSyncing = false;
let syncCount = 0;
let lastDiagnostics = null;
let liveSignedOutSites = null;
let currentSettings = { showBadge: false, autoSyncIntervalMinutes: 0 };

syncBtn.addEventListener("click", async () => {
  await runSync();
});

copyDebugBtn.addEventListener("click", async () => {
  await copyDebugReport();
});

for (const { set, button } of problemFilters) {
  button.addEventListener("click", () => {
    activeProblemSet = set;
    renderProblems();
  });
}
problemSearchEl.addEventListener("input", renderProblems);
exportCsvBtn.addEventListener("click", () => {
  downloadFile("solved-problems.csv", "text/csv", problemsToCsv(listProblems(currentResult)));
});
exportJsonBtn.addEventListener("click", () => {
  const payload = {
    generatedAt: currentResult?.generatedAt || null,
    problems: listProblems(currentResult)
  };
  downloadFile("solved-problems.json", "application/json", JSON.stringify(payload, null, 2));
});
badgeToggleEl.addEventListener("change", () => saveSettings({ showBadge: badgeToggleEl.checked }));
autoSyncSelectEl.addEventListener("change", () =>
  saveSettings({ autoSyncIntervalMinutes: Number(autoSyncSelectEl.value) })
);
backupBtn.addEventListener("click", backUpMappings);
restoreBtn.addEventListener("click", () => restoreFileEl.click());
restoreFileEl.addEventListener("change", restoreMappings);

// The version the browser has loaded, which can lag behind the files on disk until a reload.
// Only store installs have an update_url.
const manifest = chrome.runtime.getManifest();
document.getElementById("version").textContent =
  `v${manifest.version}${manifest.update_url ? "" : " (local copy)"}`;

// Development aids, shown only for a copy loaded from a folder.
const isLocalCopy = !manifest.update_url;
const timerEl = document.getElementById("timer");
if (isLocalCopy) {
  document.getElementById("reloadBtn").addEventListener("click", () => chrome.runtime.reload());
  document.getElementById("devReload").classList.remove("hidden");
  void showReloadState();
}

// The popup's files are read fresh from disk, but the background worker and manifest are not.
async function showReloadState() {
  const textEl = document.getElementById("devReloadText");
  textEl.textContent = "Changed the files?";
  const onDisk = await fetch(chrome.runtime.getURL("manifest.json"))
    .then((response) => response.json())
    .catch(() => null);
  if (!onDisk || onDisk.version === manifest.version) return;
  textEl.textContent = `Still running v${manifest.version}. Reload to use v${onDisk.version}.`;
  document.getElementById("devReload").classList.add("outdated");
}

// Counts up while a sync runs. Calling the returned function stops it.
function startTimer() {
  if (!isLocalCopy) return () => {};
  const startedAt = performance.now();
  const show = () => {
    timerEl.textContent = `Timer: ${formatDuration(performance.now() - startedAt)}`;
  };
  show();
  timerEl.classList.remove("hidden");
  const interval = setInterval(show, 50);
  return () => {
    clearInterval(interval);
    show();
  };
}

function addSiteTimes(siteDurationsMs) {
  for (const { site, name } of signInSites) {
    const ms = siteDurationsMs?.[site];
    if (Number.isFinite(ms)) timerEl.textContent += ` · ${name} ${formatDuration(ms)}`;
  }
}

function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

init().catch((error) => {
  setStatus(`Failed to initialize: ${String(error?.message || error)}`);
});

async function init() {
  const [resultResponse, diagResponse, statusResponse, settingsResponse] = await Promise.all([
    sendMessage({ type: "getLastSyncResult" }),
    sendMessage({ type: "getDiagnostics" }),
    sendMessage({ type: "getSyncStatus" }).catch(() => null),
    sendMessage({ type: "getSettings" }).catch(() => null)
  ]);

  if (resultResponse?.ok && resultResponse.result) {
    renderResult(resultResponse.result, true);
  }
  if (diagResponse?.ok) {
    lastDiagnostics = diagResponse.result || null;
    renderDiagnostics(lastDiagnostics);
  }
  if (settingsResponse?.ok) renderSettings(settingsResponse.result);
  if (statusResponse?.ok && statusResponse.isSyncing) {
    await runSync();
  } else {
    void checkSignIn();
    if (!diagResponse?.ok) throw new Error(diagResponse?.error || "Could not load diagnostics.");
  }
}

// Best effort: a sync reports sign-in problems itself, so answers from before it started are dropped.
async function checkSignIn(reuse = false) {
  const startedAtSync = syncCount;
  const signedOut = new Set(liveSignedOutSites ?? (lastDiagnostics?.health?.signedOutSites || []));
  await Promise.all(signInSites.map(async ({ site }) => {
    const response = await sendMessage({ type: "checkSignIn", site, reuse }).catch(() => null);
    const answer = response?.result?.signedOut;
    if (syncCount !== startedAtSync || typeof answer !== "boolean") return;
    if (answer) signedOut.add(site);
    else signedOut.delete(site);
    liveSignedOutSites = [...signedOut];
    renderSignInNotice(liveSignedOutSites);
  }));
}

function setSyncUiState(syncing) {
  isSyncing = Boolean(syncing);
  syncBtn.disabled = isSyncing;
  copyDebugBtn.disabled = isSyncing;
  restoreBtn.disabled = isSyncing;
  const mappingControls = mappingSectionEl.querySelectorAll(
    ".save-btn, .delete-btn, .mapping-input"
  );
  mappingControls.forEach((el) => {
    el.disabled = isSyncing;
  });
}

async function runSync() {
  if (isSyncing) return;
  syncCount += 1;
  liveSignedOutSites = null;
  setSyncUiState(true);
  setStatus("Syncing LeetCode and NeetCode...");
  const stopTimer = startTimer();
  try {
    const response = await sendMessage({ type: "runSync" }).finally(stopTimer);
    if (!response?.ok) {
      throw new Error(response?.error || "Unknown sync error.");
    }
    renderResult(response.result, false);
    await refreshDiagnostics();
    setStatus("Sync completed.");
  } catch (error) {
    setStatus(`Sync failed: ${String(error?.message || error)}`);
    await refreshDiagnostics().catch(() => {});
    if (lastDiagnostics?.health?.signedOutSites?.length) {
      setStatus("Sync stopped: sign-in needed.");
      // The sync stops at the first signed-out site, so find out about the other one too.
      void checkSignIn(true);
    }
  } finally {
    addSiteTimes(lastDiagnostics?.health?.siteDurationsMs);
    setSyncUiState(false);
  }
}

function renderResult(result, fromCache) {
  const totals = result?.totals || {};
  uniqueSolvedEl.textContent = String(totals.uniqueSolved ?? 0);
  leetcodeSolvedEl.textContent = String(totals.leetcodeSolved ?? 0);
  neetcodeSolvedEl.textContent = String(totals.neetcodeCompleted ?? 0);
  bothSolvedEl.textContent = String(totals.both ?? 0);
  totalsEl.classList.remove("hidden");
  renderDifficulty(result?.difficulties?.unique);
  currentResult = result;
  renderProblems();
  renderMappingSection(result?.mapping || {});

  const details = {
    generatedAt: result.generatedAt || null,
    totals: result.totals || {},
    mapping: result?.mapping || {},
    unresolvedNeetcodeRefs: result?.sets?.neetcodeUnresolvedRefs || [],
    note: fromCache ? "Loaded from previous sync result." : "Fresh sync result."
  };
  detailsOutput.textContent = JSON.stringify(details, null, 2);
}

// Results saved by older versions have no difficulty data.
function renderDifficulty(counts) {
  difficultyEl.classList.add("hidden");
  if (!counts) return;
  const parts = [`Easy ${counts.easy}`, `Medium ${counts.medium}`, `Hard ${counts.hard}`];
  if (counts.unknown) parts.push(`Unknown ${counts.unknown}`);
  difficultyEl.textContent = parts.join(" · ");
  difficultyEl.classList.remove("hidden");
}

// NeetCode renames some LeetCode problems. Every other problem uses the same slug on both sites.
const NEETCODE_SLUGS = {
  "3sum": "three-integer-sum",
  "alien-dictionary": "foreign-dictionary",
  "best-time-to-buy-and-sell-stock": "buy-and-sell-crypto",
  "best-time-to-buy-and-sell-stock-with-cooldown": "buy-and-sell-crypto-with-cooldown",
  "binary-tree-level-order-traversal": "level-order-traversal-of-binary-tree",
  "cheapest-flights-within-k-stops": "cheapest-flight-path",
  "combination-sum": "combination-target-sum",
  "combination-sum-ii": "combination-target-sum-ii",
  "construct-binary-tree-from-preorder-and-inorder-traversal": "binary-tree-from-preorder-and-inorder-traversal",
  "container-with-most-water": "max-water-container",
  "contains-duplicate": "duplicate-integer",
  "copy-list-with-random-pointer": "copy-linked-list-with-random-pointer",
  "design-add-and-search-words-data-structure": "design-word-search-data-structure",
  "design-twitter": "design-twitter-feed",
  "detect-squares": "count-squares",
  "diameter-of-binary-tree": "binary-tree-diameter",
  "distinct-subsequences": "count-subsequences",
  "encode-and-decode-strings": "string-encode-and-decode",
  "find-median-from-data-stream": "find-median-in-a-data-stream",
  "find-the-duplicate-number": "find-duplicate-integer",
  "graph-valid-tree": "valid-tree",
  "group-anagrams": "anagram-groups",
  "happy-number": "non-cyclical-number",
  "implement-trie-prefix-tree": "implement-prefix-tree",
  "insert-interval": "insert-new-interval",
  "invert-binary-tree": "invert-a-binary-tree",
  "koko-eating-bananas": "eating-bananas",
  "kth-largest-element-in-a-stream": "kth-largest-integer-in-a-stream",
  "kth-smallest-element-in-a-bst": "kth-smallest-integer-in-bst",
  "letter-combinations-of-a-phone-number": "combinations-of-a-phone-number",
  "linked-list-cycle": "linked-list-cycle-detection",
  "longest-increasing-path-in-a-matrix": "longest-increasing-path-in-matrix",
  "longest-repeating-character-replacement": "longest-repeating-substring-with-replacement",
  "longest-substring-without-repeating-characters": "longest-substring-without-duplicates",
  "lowest-common-ancestor-of-a-binary-search-tree": "lowest-common-ancestor-in-binary-search-tree",
  "maximum-depth-of-binary-tree": "depth-of-binary-tree",
  "meeting-rooms": "meeting-schedule",
  "meeting-rooms-ii": "meeting-schedule-ii",
  "merge-k-sorted-lists": "merge-k-sorted-linked-lists",
  "merge-triplets-to-form-target-triplet": "merge-triplets-to-form-target",
  "merge-two-sorted-lists": "merge-two-sorted-linked-lists",
  "min-cost-to-connect-all-points": "min-cost-to-connect-points",
  "min-stack": "minimum-stack",
  "minimum-interval-to-include-each-query": "minimum-interval-including-query",
  "minimum-window-substring": "minimum-window-with-characters",
  "number-of-1-bits": "number-of-one-bits",
  "number-of-connected-components-in-an-undirected-graph": "count-connected-components",
  "number-of-islands": "count-number-of-islands",
  "permutation-in-string": "permutation-string",
  "powx-n": "pow-x-n",
  "product-of-array-except-self": "products-of-array-discluding-self",
  "reconstruct-itinerary": "reconstruct-flight-path",
  "remove-nth-node-from-end-of-list": "remove-node-from-end-of-linked-list",
  "reorder-list": "reorder-linked-list",
  "reverse-linked-list": "reverse-a-linked-list",
  "rotate-image": "rotate-matrix",
  "rotting-oranges": "rotting-fruit",
  "same-tree": "same-binary-tree",
  "search-a-2d-matrix": "search-2d-matrix",
  "search-in-rotated-sorted-array": "find-target-in-rotated-sorted-array",
  "set-matrix-zeroes": "set-zeroes-in-matrix",
  "subtree-of-another-tree": "subtree-of-a-binary-tree",
  "task-scheduler": "task-scheduling",
  "top-k-frequent-elements": "top-k-elements-in-list",
  "two-sum": "two-integer-sum",
  "two-sum-ii-input-array-is-sorted": "two-integer-sum-ii",
  "unique-paths": "count-paths",
  "valid-anagram": "is-anagram",
  "valid-palindrome": "is-palindrome",
  "valid-parentheses": "validate-parentheses",
  "validate-binary-search-tree": "valid-binary-search-tree",
  "walls-and-gates": "islands-and-treasure",
  "word-search": "search-for-word",
  "word-search-ii": "search-for-word-ii"
};
// NeetCode lists these but has no problem page for them, so they open on LeetCode.
const NO_NEETCODE_PAGE = new Set([
  "allow-one-function-call", "apply-transform-over-each-element-in-array",
  "array-of-objects-to-matrix", "array-prototype-last", "array-reduce-transformation",
  "array-wrapper", "cache-with-time-limit", "call-function-with-custom-context",
  "check-if-object-instance-of-class", "chunk-array", "convert-object-to-json-string",
  "counter", "counter-ii", "create-hello-world-function", "curry", "debounce",
  "differences-between-two-objects", "event-emitter", "filter-elements-from-array",
  "flatten-deeply-nested-array", "function-composition", "generate-fibonacci-sequence",
  "group-by", "json-deep-equal", "memoize", "nested-array-generator", "promise-pool",
  "promise-time-limit", "sleep", "throttle"
]);

function problemUrl(slug, set) {
  if (set === "neetcodeOnly" && !NO_NEETCODE_PAGE.has(slug)) {
    const neetcodeSlug = Object.hasOwn(NEETCODE_SLUGS, slug) ? NEETCODE_SLUGS[slug] : slug;
    return `https://neetcode.io/problems/${encodeURIComponent(neetcodeSlug)}/question`;
  }
  return `https://leetcode.com/problems/${encodeURIComponent(slug)}/`;
}

function renderProblems() {
  const sets = currentResult?.sets || {};
  for (const { set, label, button } of problemFilters) {
    button.textContent = `${label} (${sets[set]?.length || 0})`;
    button.setAttribute("aria-pressed", String(set === activeProblemSet));
  }

  const search = problemSearchEl.value.trim().toLowerCase();
  const titles = (sets[activeProblemSet] || []).filter((title) => title.toLowerCase().includes(search));
  problemListEl.innerHTML = "";
  for (const title of titles) {
    const row = document.createElement("li");
    row.className = "problem-item";
    // Results saved by older versions have no slugs, so those titles stay plain text.
    const slug = currentResult?.problemSlugs?.[title];
    const titleEl = document.createElement(slug ? "a" : "span");
    titleEl.textContent = title;
    if (slug) {
      titleEl.className = "problem-link";
      titleEl.href = problemUrl(slug, activeProblemSet);
      titleEl.target = "_blank";
      titleEl.rel = "noopener noreferrer";
    }
    row.appendChild(titleEl);

    const difficulty = currentResult?.problemDifficulties?.[title];
    if (difficulty) {
      const difficultyTag = document.createElement("span");
      difficultyTag.className = "problem-difficulty";
      difficultyTag.setAttribute("data-level", difficulty);
      difficultyTag.textContent = difficulty;
      row.appendChild(difficultyTag);
    }
    problemListEl.appendChild(row);
  }
  if (!titles.length) {
    const emptyRow = document.createElement("li");
    emptyRow.className = "problem-item";
    emptyRow.textContent = search ? "No matching problems." : "No problems here yet.";
    problemListEl.appendChild(emptyRow);
  }
  problemsSectionEl.classList.remove("hidden");
}

function listProblems(result) {
  const sets = result?.sets || {};
  const toRows = (titles, leetcode, neetcode) =>
    (titles || []).map((title) => ({
      title,
      difficulty: result?.problemDifficulties?.[title] || "",
      leetcode,
      neetcode
    }));
  return [
    ...toRows(sets.both, true, true),
    ...toRows(sets.leetcodeOnly, true, false),
    ...toRows(sets.neetcodeOnly, false, true)
  ].sort((a, b) => a.title.localeCompare(b.title));
}

function problemsToCsv(problems) {
  const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const rows = problems.map((problem) => [
    problem.title,
    problem.difficulty,
    problem.leetcode ? "yes" : "no",
    problem.neetcode ? "yes" : "no"
  ]);
  return [["Title", "Difficulty", "LeetCode", "NeetCode"], ...rows]
    .map((row) => row.map(quote).join(","))
    .join("\r\n");
}

function downloadFile(name, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  setStatus(`Exported ${name}.`);
}

function renderSettings(settings) {
  currentSettings = {
    showBadge: Boolean(settings?.showBadge),
    autoSyncIntervalMinutes: settings?.autoSyncIntervalMinutes ?? 0
  };
  badgeToggleEl.checked = currentSettings.showBadge;
  autoSyncSelectEl.value = String(currentSettings.autoSyncIntervalMinutes);
}

async function saveSettings(settings) {
  try {
    const response = await sendMessage({ type: "saveSettings", settings });
    if (!response?.ok) throw new Error(response?.error || "Unknown error.");
    renderSettings(response.result);
    setStatus("Settings saved.");
  } catch (error) {
    renderSettings(currentSettings);
    setStatus(`Save settings failed: ${String(error?.message || error)}`);
  }
}

async function backUpMappings() {
  try {
    const response = await sendMessage({ type: "exportManualMappings" });
    if (!response?.ok) throw new Error(response?.error || "Unknown error.");
    if (!Object.keys(response.result.mappings).length) {
      setStatus("There are no saved mappings to back up.");
      return;
    }
    downloadFile("nc-lc-mappings.json", "application/json", JSON.stringify(response.result, null, 2));
  } catch (error) {
    setStatus(`Backup failed: ${String(error?.message || error)}`);
  }
}

// Restored mappings are merged into the saved ones; matching refs are overwritten.
async function restoreMappings() {
  const file = restoreFileEl.files?.[0];
  restoreFileEl.value = ""; // Lets the same file be chosen again.
  if (!file || isSyncing) return;
  try {
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch (_error) {
      throw new Error("That file is not valid JSON.");
    }
    const response = await sendMessage({ type: "importManualMappings", mappings: backup?.mappings });
    if (!response?.ok) throw new Error(response?.error || "Unknown error.");
    const { importedCount, syncResult } = response.result;
    if (syncResult) {
      renderResult(syncResult, false);
      await refreshDiagnostics();
    }
    setStatus(`Restored ${importedCount} mapping${importedCount === 1 ? "" : "s"}.`);
  } catch (error) {
    setStatus(`Restore failed: ${String(error?.message || error)}`);
  }
}

async function refreshDiagnostics() {
  const response = await sendMessage({ type: "getDiagnostics" });
  if (!response?.ok) {
    throw new Error(response?.error || "Could not load diagnostics.");
  }
  lastDiagnostics = response.result || null;
  renderDiagnostics(lastDiagnostics);
}

function renderSignInNotice(signedOutSites) {
  const signedOut = signInSites.filter(({ site }) => signedOutSites.includes(site));
  for (const entry of signInSites) {
    if (signedOut.includes(entry)) entry.link.classList.remove("hidden");
    else entry.link.classList.add("hidden");
  }
  signInNoticeEl.classList.add("hidden");

  // A zero for a signed-out site is not a real count, so do not show results based on it.
  const hasRealTotals = currentResult && signedOut.every(({ total }) => currentResult.totals?.[total] > 0);
  if (hasRealTotals) {
    totalsEl.classList.remove("hidden");
    problemsSectionEl.classList.remove("hidden");
    if (currentResult.difficulties?.unique) difficultyEl.classList.remove("hidden");
  } else {
    for (const el of [totalsEl, difficultyEl, problemsSectionEl]) el.classList.add("hidden");
  }
  if (!signedOut.length) return;

  const names = signedOut.map(({ name }) => name).join(" or ");
  signInTextEl.textContent =
    `You're not signed in to ${names}. Sign in, then run sync again.` +
    (hasRealTotals ? " The totals below are from your last successful sync." : "");
  signInNoticeEl.classList.remove("hidden");
}

function renderDiagnostics(diagnostics) {
  renderSignInNotice(liveSignedOutSites ?? (diagnostics?.health?.signedOutSites || []));
  if (!diagnostics) {
    diagHealthEl.textContent = "Last sync: unknown";
    diagNeetCodeRefsEl.textContent = "NeetCode refs: unknown";
    return;
  }

  const health = diagnostics.health || null;
  if (!health) {
    diagHealthEl.textContent = "Last sync: none";
  } else {
    const status = String(health.status || "unknown");
    const at = health.lastRunAt ? new Date(health.lastRunAt).toLocaleString() : "unknown time";
    const durationMs = Number(health.lastDurationMs || 0);
    const unresolved = Number(health.unresolvedCount || 0);
    const mapped = Number(health.mappedByManual || 0);
    const errorSuffix = health.lastError ? `, error: ${health.lastError}` : "";
    diagHealthEl.textContent =
      `Last sync: ${status} at ${at}, ${durationMs}ms, unresolved ${unresolved}, mapped ${mapped}` +
      errorSuffix;
  }

  renderNeetCodeRefs(diagnostics);
}

function renderNeetCodeRefs(diagnostics) {
  const rawRefCount = Number(diagnostics?.lastSyncSummary?.neetcodeRawRefCount || 0);
  const matchedRefCount = Number(diagnostics?.lastSyncSummary?.neetcodeMatchedRefCount || 0);
  const unresolvedCount = Number(diagnostics?.lastSyncSummary?.unresolvedCount || 0);

  if (!diagnostics?.lastSyncSummary) {
    diagNeetCodeRefsEl.textContent = "NeetCode refs: no sync summary yet";
    return;
  }

  diagNeetCodeRefsEl.textContent =
    `NeetCode refs: raw ${rawRefCount}, matched ${matchedRefCount}, unresolved ${unresolvedCount}`;
}

async function copyDebugReport() {
  if (isSyncing) return;
  copyDebugBtn.disabled = true;
  setStatus("Building debug report...");
  try {
    await refreshDiagnostics();
    const payload = JSON.stringify(lastDiagnostics || {}, null, 2);
    const copied = await copyToClipboard(payload);
    if (!copied) {
      throw new Error("Clipboard write was blocked.");
    }
    setStatus("Debug report copied.");
  } catch (error) {
    setStatus(`Copy debug failed: ${String(error?.message || error)}`);
  } finally {
    copyDebugBtn.disabled = isSyncing;
  }
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_error) {
      // Fall back to execCommand.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch (_error) {
    copied = false;
  }
  document.body.removeChild(textarea);
  return copied;
}

function renderMappingSection(mapping) {
  const unresolvedDetails = Array.isArray(mapping?.unresolvedDetails) ? mapping.unresolvedDetails : [];
  const manualMappings = mapping?.manualMappings || {};
  const savedMappings = Object.entries(manualMappings).sort((a, b) => a[0].localeCompare(b[0]));

  savedMappingListEl.innerHTML = "";
  mappingListEl.innerHTML = "";
  savedMappingBlockEl.classList.add("hidden");
  unresolvedMappingBlockEl.classList.add("hidden");

  if (!savedMappings.length && !unresolvedDetails.length) {
    mappingSectionEl.classList.add("hidden");
    return;
  }

  savedMappings.forEach(([key, title]) => {
    const wrapper = document.createElement("div");
    wrapper.className = "mapping-item";

    const keyEl = document.createElement("div");
    keyEl.className = "mapping-meta";
    keyEl.textContent = key;

    const titleEl = document.createElement("div");
    titleEl.className = "mapping-title";
    titleEl.textContent = title;

    const actions = document.createElement("div");
    actions.className = "mapping-actions";

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-btn";
    deleteBtn.type = "button";
    deleteBtn.textContent = "Remove";
    deleteBtn.disabled = isSyncing;
    deleteBtn.addEventListener("click", async () => {
      await deleteMapping(key, deleteBtn);
    });

    actions.appendChild(deleteBtn);
    wrapper.appendChild(keyEl);
    wrapper.appendChild(titleEl);
    wrapper.appendChild(actions);
    savedMappingListEl.appendChild(wrapper);
  });

  if (savedMappings.length) {
    savedMappingBlockEl.classList.remove("hidden");
  }

  unresolvedDetails.forEach((item, idx) => {
    const wrapper = document.createElement("div");
    wrapper.className = "mapping-item";

    const href = safeHref(item.ref);
    const refEl = document.createElement(href ? "a" : "span");
    refEl.className = "mapping-ref";
    refEl.textContent = item.ref || "(empty ref)";
    if (href) {
      refEl.href = href;
      refEl.target = "_blank";
      refEl.rel = "noopener noreferrer";
    }

    const input = document.createElement("input");
    input.className = "mapping-input";
    input.type = "text";
    input.placeholder = "LeetCode title (e.g. Contains Duplicate)";
    input.value = manualMappings[item.key] || "";
    input.disabled = isSyncing;

    const datalistId = `mapping-suggestions-${idx}`;
    input.setAttribute("list", datalistId);
    const datalist = document.createElement("datalist");
    datalist.id = datalistId;
    for (const title of item?.suggestions || []) {
      const option = document.createElement("option");
      option.value = title;
      datalist.appendChild(option);
    }

    const actions = document.createElement("div");
    actions.className = "mapping-actions";

    const saveBtn = document.createElement("button");
    saveBtn.className = "save-btn";
    saveBtn.type = "button";
    saveBtn.textContent = "Save";
    saveBtn.disabled = isSyncing;
    saveBtn.addEventListener("click", async () => {
      await saveMapping(item.ref, input.value, saveBtn);
    });

    actions.appendChild(saveBtn);

    wrapper.appendChild(refEl);
    wrapper.appendChild(input);
    wrapper.appendChild(datalist);
    wrapper.appendChild(actions);
    mappingListEl.appendChild(wrapper);
  });

  if (unresolvedDetails.length) {
    unresolvedMappingBlockEl.classList.remove("hidden");
  }

  mappingSectionEl.classList.remove("hidden");
}

function safeHref(value) {
  const candidate = String(value || "").trim();
  if (!candidate) return "";
  try {
    const parsed = /^\/?problems\//i.test(candidate)
      ? new URL(candidate.startsWith("/") ? candidate : `/${candidate}`, "https://neetcode.io")
      : new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return "";
    }
    return parsed.href;
  } catch (_error) {
    return "";
  }
}

async function saveMapping(ref, title, buttonEl) {
  if (isSyncing) return;
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) {
    setStatus("Enter a LeetCode title before saving.");
    return;
  }

  if (buttonEl) buttonEl.disabled = true;
  try {
    const response = await sendMessage({
      type: "saveManualMapping",
      ref,
      title: cleanTitle
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Failed to save mapping.");
    }
    if (response?.result?.syncResult) {
      renderResult(response.result.syncResult, false);
      await refreshDiagnostics();
      setStatus("Mapping saved.");
    } else {
      setStatus("Mapping saved. Running sync...");
      await runSync();
    }
  } catch (error) {
    setStatus(`Save mapping failed: ${String(error?.message || error)}`);
  } finally {
    if (buttonEl) buttonEl.disabled = isSyncing;
  }
}

async function deleteMapping(ref, buttonEl) {
  if (isSyncing) return;
  if (buttonEl) buttonEl.disabled = true;
  try {
    const response = await sendMessage({
      type: "deleteManualMapping",
      ref
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Failed to delete mapping.");
    }
    if (response?.result?.syncResult) {
      renderResult(response.result.syncResult, false);
      await refreshDiagnostics();
      setStatus("Mapping removed.");
    } else {
      setStatus("Mapping removed. Running sync...");
      await runSync();
    }
  } catch (error) {
    setStatus(`Remove mapping failed: ${String(error?.message || error)}`);
  } finally {
    if (buttonEl) buttonEl.disabled = isSyncing;
  }
}

function setStatus(text) {
  statusEl.textContent = text;
}

function sendMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}
