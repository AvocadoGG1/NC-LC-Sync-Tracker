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
let isSyncing = false;
let lastDiagnostics = null;

syncBtn.addEventListener("click", async () => {
  await runSync();
});

copyDebugBtn.addEventListener("click", async () => {
  await copyDebugReport();
});

init().catch((error) => {
  setStatus(`Failed to initialize: ${String(error?.message || error)}`);
});

async function init() {
  const [resultResponse, diagResponse, statusResponse] = await Promise.all([
    sendMessage({ type: "getLastSyncResult" }),
    sendMessage({ type: "getDiagnostics" }),
    sendMessage({ type: "getSyncStatus" }).catch(() => null)
  ]);

  if (resultResponse?.ok && resultResponse.result) {
    renderResult(resultResponse.result, true);
  }
  if (diagResponse?.ok) {
    lastDiagnostics = diagResponse.result || null;
    renderDiagnostics(lastDiagnostics);
  }
  if (statusResponse?.ok && statusResponse.isSyncing) {
    await runSync();
  } else if (!diagResponse?.ok) {
    throw new Error(diagResponse?.error || "Could not load diagnostics.");
  }
}

function setSyncUiState(syncing) {
  isSyncing = Boolean(syncing);
  syncBtn.disabled = isSyncing;
  copyDebugBtn.disabled = isSyncing;
  const mappingControls = mappingSectionEl.querySelectorAll(
    ".save-btn, .delete-btn, .mapping-input"
  );
  mappingControls.forEach((el) => {
    el.disabled = isSyncing;
  });
}

async function runSync() {
  if (isSyncing) return;
  setSyncUiState(true);
  setStatus("Syncing LeetCode and NeetCode...");
  try {
    const response = await sendMessage({ type: "runSync" });
    if (!response?.ok) {
      throw new Error(response?.error || "Unknown sync error.");
    }
    renderResult(response.result, false);
    await refreshDiagnostics();
    setStatus("Sync completed.");
  } catch (error) {
    setStatus(`Sync failed: ${String(error?.message || error)}`);
    await refreshDiagnostics().catch(() => {});
  } finally {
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

async function refreshDiagnostics() {
  const response = await sendMessage({ type: "getDiagnostics" });
  if (!response?.ok) {
    throw new Error(response?.error || "Could not load diagnostics.");
  }
  lastDiagnostics = response.result || null;
  renderDiagnostics(lastDiagnostics);
}

function renderDiagnostics(diagnostics) {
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
