const syncBtn = document.getElementById("syncBtn");
const statusEl = document.getElementById("status");
const totalsEl = document.getElementById("totals");
const detailsOutput = document.getElementById("detailsOutput");

const uniqueSolvedEl = document.getElementById("uniqueSolved");
const leetcodeSolvedEl = document.getElementById("leetcodeSolved");
const neetcodeSolvedEl = document.getElementById("neetcodeSolved");
const bothSolvedEl = document.getElementById("bothSolved");

syncBtn.addEventListener("click", async () => {
  await runSync();
});

init().catch((error) => {
  setStatus(`Failed to initialize: ${String(error?.message || error)}`);
});

async function init() {
  const response = await sendMessage({ type: "getLastSyncResult" });
  if (!response?.ok || !response.result) return;
  renderResult(response.result, true);
}

async function runSync() {
  syncBtn.disabled = true;
  setStatus("Syncing... this can take up to ~30s.");
  try {
    const response = await sendMessage({ type: "runSync" });
    if (!response?.ok) {
      throw new Error(response?.error || "Unknown sync error.");
    }
    renderResult(response.result, false);
    setStatus("Sync completed.");
  } catch (error) {
    setStatus(`Sync failed: ${String(error?.message || error)}`);
  } finally {
    syncBtn.disabled = false;
  }
}

function renderResult(result, fromCache) {
  const totals = result?.totals || {};
  uniqueSolvedEl.textContent = String(totals.uniqueSolved ?? 0);
  leetcodeSolvedEl.textContent = String(totals.leetcodeSolved ?? 0);
  neetcodeSolvedEl.textContent = String(totals.neetcodeCompleted ?? 0);
  bothSolvedEl.textContent = String(totals.both ?? 0);
  totalsEl.classList.remove("hidden");

  const details = {
    generatedAt: result.generatedAt || null,
    totals: result.totals || {},
    unresolvedNeetcodeRefs: result?.sets?.neetcodeUnresolvedRefs || [],
    note: fromCache ? "Loaded from previous sync result." : "Fresh sync result."
  };
  detailsOutput.textContent = JSON.stringify(details, null, 2);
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
