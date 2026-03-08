const syncBtn = document.getElementById("syncBtn");
const checkAuthBtn = document.getElementById("checkAuthBtn");
const copyDebugBtn = document.getElementById("copyDebugBtn");
const statusEl = document.getElementById("status");
const totalsEl = document.getElementById("totals");
const trackerEl = document.getElementById("tracker");
const mappingSectionEl = document.getElementById("mappingSection");
const mappingListEl = document.getElementById("mappingList");
const diagHealthEl = document.getElementById("diagHealth");
const diagLeetCodeEl = document.getElementById("diagLeetCode");
const diagNeetCodeEl = document.getElementById("diagNeetCode");
const diagNeetCodeGapEl = document.getElementById("diagNeetCodeGap");
const detailsOutput = document.getElementById("detailsOutput");

const uniqueSolvedEl = document.getElementById("uniqueSolved");
const leetcodeSolvedEl = document.getElementById("leetcodeSolved");
const neetcodeSolvedEl = document.getElementById("neetcodeSolved");
const bothSolvedEl = document.getElementById("bothSolved");
const currentStreakEl = document.getElementById("currentStreak");
const longestStreakEl = document.getElementById("longestStreak");
const activeDaysEl = document.getElementById("activeDays");
const solvedTodayEl = document.getElementById("solvedToday");
let isSyncing = false;
let isCheckingAuth = false;
let lastDiagnostics = null;

syncBtn.addEventListener("click", async () => {
  await runSync();
});

checkAuthBtn.addEventListener("click", async () => {
  await runCheckAuth();
});

copyDebugBtn.addEventListener("click", async () => {
  await copyDebugReport();
});

init().catch((error) => {
  setStatus(`Failed to initialize: ${String(error?.message || error)}`);
});

async function init() {
  const response = await sendMessage({ type: "getLastSyncResult" });
  if (response?.ok && response.result) {
    renderResult(response.result, true);
  }
  await refreshDiagnostics(false);
}

async function runSync() {
  if (isSyncing) return;
  isSyncing = true;
  syncBtn.disabled = true;
  setStatus("Syncing... this can take up to ~30s.");
  try {
    const response = await sendMessage({ type: "runSync" });
    if (!response?.ok) {
      throw new Error(response?.error || "Unknown sync error.");
    }
    renderResult(response.result, false);
    await refreshDiagnostics(false);
    setStatus("Sync completed.");
  } catch (error) {
    setStatus(`Sync failed: ${String(error?.message || error)}`);
  } finally {
    syncBtn.disabled = false;
    isSyncing = false;
  }
}

function renderResult(result, fromCache) {
  const totals = result?.totals || {};
  uniqueSolvedEl.textContent = String(totals.uniqueSolved ?? 0);
  leetcodeSolvedEl.textContent = String(totals.leetcodeSolved ?? 0);
  neetcodeSolvedEl.textContent = String(totals.neetcodeCompleted ?? 0);
  bothSolvedEl.textContent = String(totals.both ?? 0);
  totalsEl.classList.remove("hidden");

  const tracker = result?.tracker || {};
  currentStreakEl.textContent = String(tracker.currentStreak ?? 0);
  longestStreakEl.textContent = String(tracker.longestStreak ?? 0);
  activeDaysEl.textContent = String(tracker.activeDays ?? 0);
  solvedTodayEl.textContent = tracker.solvedToday ? "Yes" : "No";
  trackerEl.classList.remove("hidden");
  renderMappingSection(result?.mapping || {});

  const details = {
    generatedAt: result.generatedAt || null,
    totals: result.totals || {},
    tracker,
    mapping: result?.mapping || {},
    unresolvedNeetcodeRefs: result?.sets?.neetcodeUnresolvedRefs || [],
    note: fromCache ? "Loaded from previous sync result." : "Fresh sync result."
  };
  detailsOutput.textContent = JSON.stringify(details, null, 2);
}

async function refreshDiagnostics(includeAuth) {
  const response = await sendMessage({
    type: "getDiagnostics",
    includeAuth: Boolean(includeAuth)
  });
  if (!response?.ok) {
    throw new Error(response?.error || "Could not load diagnostics.");
  }
  lastDiagnostics = response.result || null;
  renderDiagnostics(lastDiagnostics);
}

function renderDiagnostics(diagnostics) {
  if (!diagnostics) {
    diagHealthEl.textContent = "Last sync: unknown";
    diagNeetCodeGapEl.textContent = "NeetCode count gap: unknown";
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

  if (diagnostics.auth) {
    renderAuthStatus(diagnostics.auth);
  }

  renderNeetCodeGap(diagnostics);
}

function renderAuthStatus(auth) {
  if (!auth) return;

  const lc = auth.leetcode || null;
  if (!lc) {
    diagLeetCodeEl.textContent = "LeetCode auth: unknown";
  } else if (!lc.ok) {
    diagLeetCodeEl.textContent = `LeetCode auth: error (${lc.error || "unknown"})`;
  } else if (!lc.signedIn) {
    diagLeetCodeEl.textContent = "LeetCode auth: signed out";
  } else {
    diagLeetCodeEl.textContent = `LeetCode auth: signed in (${lc.username || "unknown"})`;
  }

  const nc = auth.neetcode || null;
  if (!nc) {
    diagNeetCodeEl.textContent = "NeetCode auth: unknown";
  } else if (!nc.ok) {
    diagNeetCodeEl.textContent = `NeetCode auth: error (${nc.error || "unknown"})`;
  } else if (!nc.signedIn) {
    const reason = nc.reason ? ` (${nc.reason})` : "";
    diagNeetCodeEl.textContent = `NeetCode auth: signed out${reason}`;
  } else {
    diagNeetCodeEl.textContent = `NeetCode auth: signed in (${Number(nc.userSolvedCount || 0)} solved)`;
  }
}

function renderNeetCodeGap(diagnostics) {
  const leaderboardCount = Number(diagnostics?.auth?.neetcode?.userSolvedCount || 0);
  const rawRefCount = Number(diagnostics?.lastSyncSummary?.neetcodeRawRefCount || 0);
  const matchedRefCount = Number(diagnostics?.lastSyncSummary?.neetcodeMatchedRefCount || 0);

  if (!diagnostics?.lastSyncSummary) {
    diagNeetCodeGapEl.textContent = "NeetCode count gap: no sync summary yet";
    return;
  }

  if (!diagnostics?.auth?.neetcode?.signedIn) {
    diagNeetCodeGapEl.textContent = `NeetCode count gap: raw refs ${rawRefCount}, matched ${matchedRefCount}`;
    return;
  }

  const difference = leaderboardCount - rawRefCount;
  const label = difference === 0 ? "aligned" : difference > 0 ? `+${difference}` : String(difference);
  diagNeetCodeGapEl.textContent =
    `NeetCode count gap: leaderboard ${leaderboardCount}, raw refs ${rawRefCount}, matched ${matchedRefCount}, diff ${label}`;
}

async function runCheckAuth() {
  if (isCheckingAuth || isSyncing) return;
  isCheckingAuth = true;
  checkAuthBtn.disabled = true;
  setStatus("Checking auth...");
  try {
    const response = await sendMessage({ type: "checkAuth" });
    if (!response?.ok) {
      throw new Error(response?.error || "Auth check failed.");
    }

    const auth = response.result || null;
    if (!lastDiagnostics || typeof lastDiagnostics !== "object") {
      lastDiagnostics = {
        generatedAt: new Date().toISOString(),
        health: null,
        auth
      };
    } else {
      lastDiagnostics = {
        ...lastDiagnostics,
        auth
      };
    }

    renderAuthStatus(auth);
    setStatus("Auth check completed.");
  } catch (error) {
    setStatus(`Auth check failed: ${String(error?.message || error)}`);
  } finally {
    checkAuthBtn.disabled = false;
    isCheckingAuth = false;
  }
}

async function copyDebugReport() {
  if (isSyncing || isCheckingAuth) return;
  copyDebugBtn.disabled = true;
  setStatus("Building debug report...");
  try {
    await refreshDiagnostics(true);
    const payload = JSON.stringify(lastDiagnostics || {}, null, 2);
    const copied = await copyToClipboard(payload);
    if (!copied) {
      throw new Error("Clipboard write was blocked.");
    }
    setStatus("Debug report copied.");
  } catch (error) {
    setStatus(`Copy debug failed: ${String(error?.message || error)}`);
  } finally {
    copyDebugBtn.disabled = false;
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

  mappingListEl.innerHTML = "";
  if (!unresolvedDetails.length) {
    mappingSectionEl.classList.add("hidden");
    return;
  }

  unresolvedDetails.forEach((item, idx) => {
    const wrapper = document.createElement("div");
    wrapper.className = "mapping-item";

    const refLink = document.createElement("a");
    refLink.className = "mapping-ref";
    refLink.href = safeHref(item.ref);
    refLink.target = "_blank";
    refLink.rel = "noreferrer";
    refLink.textContent = item.ref || "(empty ref)";
    if (!refLink.href) {
      refLink.removeAttribute("href");
      refLink.removeAttribute("target");
      refLink.removeAttribute("rel");
    }

    const input = document.createElement("input");
    input.className = "mapping-input";
    input.type = "text";
    input.placeholder = "LeetCode title (e.g. Contains Duplicate)";
    input.value = manualMappings[item.key] || "";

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
    saveBtn.addEventListener("click", async () => {
      await saveMapping(item.ref, input.value, saveBtn);
    });

    actions.appendChild(saveBtn);

    if (manualMappings[item.key]) {
      const deleteBtn = document.createElement("button");
      deleteBtn.className = "delete-btn";
      deleteBtn.type = "button";
      deleteBtn.textContent = "Remove";
      deleteBtn.addEventListener("click", async () => {
        await deleteMapping(item.ref, deleteBtn);
      });
      actions.appendChild(deleteBtn);
    }

    wrapper.appendChild(refLink);
    wrapper.appendChild(input);
    wrapper.appendChild(datalist);
    wrapper.appendChild(actions);
    mappingListEl.appendChild(wrapper);
  });

  mappingSectionEl.classList.remove("hidden");
}

function safeHref(value) {
  const candidate = String(value || "").trim();
  if (!candidate) return "";
  try {
    const parsed = new URL(candidate);
    return parsed.href;
  } catch (_error) {
    return "";
  }
}

async function saveMapping(ref, title, buttonEl) {
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) {
    setStatus("Enter a LeetCode title before saving.");
    return;
  }

  buttonEl.disabled = true;
  try {
    const response = await sendMessage({
      type: "saveManualMapping",
      ref,
      title: cleanTitle
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Failed to save mapping.");
    }
    setStatus("Mapping saved. Running sync...");
    await runSync();
  } catch (error) {
    setStatus(`Save mapping failed: ${String(error?.message || error)}`);
  } finally {
    buttonEl.disabled = false;
  }
}

async function deleteMapping(ref, buttonEl) {
  buttonEl.disabled = true;
  try {
    const response = await sendMessage({
      type: "deleteManualMapping",
      ref
    });
    if (!response?.ok) {
      throw new Error(response?.error || "Failed to delete mapping.");
    }
    setStatus("Mapping removed. Running sync...");
    await runSync();
  } catch (error) {
    setStatus(`Remove mapping failed: ${String(error?.message || error)}`);
  } finally {
    buttonEl.disabled = false;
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
