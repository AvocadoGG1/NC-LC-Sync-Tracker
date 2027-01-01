const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const extensionDir = process.env.NC_LC_EXTENSION_DIR || resolve(__dirname, "../chrome_extension");
const popupSource = readFileSync(resolve(extensionDir, "popup.js"), "utf8");

class FakeClassList {
  constructor() {
    this.classes = new Set();
  }
  add(...names) {
    for (const name of names) this.classes.add(name);
  }
  remove(...names) {
    for (const name of names) this.classes.delete(name);
  }
  contains(name) {
    return this.classes.has(name);
  }
}

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = "";
    this.classList = new FakeClassList();
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.style = {};
    this.disabled = false;
    this.value = "";
    this.textContent = "";
    this._innerHTML = "";
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(val) {
    this._innerHTML = String(val);
    if (this._innerHTML === "") this.children = [];
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    return child;
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  async click() {
    if (!this.disabled) await this.fire("click");
  }

  async fire(type) {
    for (const handler of this.listeners.get(type) || []) {
      await handler();
    }
  }

  matchesSelector(selector) {
    const classes = this.className.split(/\s+/).filter(Boolean);
    return selector.split(",").some((part) => {
      const trimmed = part.trim();
      if (trimmed.startsWith(".")) {
        const cls = trimmed.slice(1);
        return classes.includes(cls) || this.classList.contains(cls);
      }
      return this.tagName === trimmed.toUpperCase();
    });
  }

  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matchesSelector(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function flushMicrotasks(turns = 10) {
  let chain = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    chain = chain.then(() => {});
  }
  return chain;
}

function makeSyncResult({
  uniqueSolved = 2,
  leetcodeSolved = 2,
  neetcodeCompleted = 1,
  both = 1,
  unresolvedDetails = [],
  manualMappings = {}
} = {}) {
  return {
    generatedAt: "2026-12-20T00:00:00.000Z",
    totals: {
      uniqueSolved,
      leetcodeSolved,
      neetcodeCompleted,
      both,
      leetcodeOnly: leetcodeSolved - both,
      neetcodeOnly: neetcodeCompleted - both
    },
    sets: {
      both: [],
      leetcodeOnly: [],
      neetcodeOnly: [],
      neetcodeUnresolvedRefs: unresolvedDetails.map((d) => d.ref)
    },
    mapping: {
      mappedByManual: Object.keys(manualMappings).length,
      unresolvedCount: unresolvedDetails.length,
      unresolvedDetails,
      neetcodeRawRefCount: unresolvedDetails.length + both,
      neetcodeMatchedRefCount: both,
      manualMappings
    }
  };
}

function popupFixture(handler, manifest = { version: "1.2.3" }, diskVersion = manifest.version) {
  const ids = [
    "syncBtn", "copyDebugBtn", "status", "totals", "mappingSection",
    "savedMappingBlock", "savedMappingList", "unresolvedMappingBlock", "mappingList",
    "diagHealth", "diagNeetCodeRefs", "detailsOutput",
    "uniqueSolved", "leetcodeSolved", "neetcodeSolved", "bothSolved",
    "difficulty", "problemsSection", "problemSearch", "problemList", "exportCsvBtn", "exportJsonBtn",
    "showBothBtn", "showLeetcodeBtn", "showNeetcodeBtn", "badgeToggle", "autoSyncSelect",
    "backupBtn", "restoreBtn", "restoreFile",
    "timer", "devReload", "devReloadText", "reloadBtn",
    "version", "signInNotice", "signInText", "signInLeetcode", "signInNeetcode"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement("div", id)]));
  const body = new FakeElement("body");
  const document = {
    body,
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => new FakeElement(tag)
  };
  const messages = [];
  const downloads = [];
  class FakeURL extends URL {
    static createObjectURL(blob) { downloads.push(blob); return "blob:fixture"; }
    static revokeObjectURL() {}
  }
  const chrome = {
    runtime: {
      getManifest: () => manifest,
      getURL: (path) => `chrome-extension://fixture/${path}`,
      reload() { messages.push("reload"); },
      async sendMessage(payload) {
        messages.push(payload);
        return structuredClone(await handler(payload));
      }
    }
  };
  const navigator = { clipboard: { writeText: async () => {} } };
  const context = { document, chrome, navigator, URL: FakeURL, Blob, setTimeout: () => {}, console,
    performance: { now: () => 0 }, setInterval: () => 1, clearInterval() {},
    fetch: async () => ({ json: async () => ({ ...manifest, version: diskVersion }) }) };
  runInNewContext(popupSource, context);
  return { elements, messages, downloads };
}

test("safeHref links http(s) and relative problem refs and renders unsafe or plain refs as spans", async () => {
  const unresolvedDetails = [
    { ref: "https://neetcode.io/problems/two-sum/question", key: "two-sum", suggestions: [] },
    { ref: "/problems/sum-of-pair/question", key: "sum-of-pair", suggestions: [] },
    { ref: "problems/duplicate-value", key: "duplicate-value", suggestions: [] },
    { ref: "javascript:alert(1)", key: "js", suggestions: [] },
    { ref: "data:text/html,hi", key: "data", suggestions: [] },
    { ref: "plain-slug", key: "plain-slug", suggestions: [] }
  ];
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: makeSyncResult({ unresolvedDetails }) };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: null } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    throw new Error(`Unexpected message: ${msg.type}`);
  });

  await flushMicrotasks();
  const refEls = elements.mappingList.querySelectorAll(".mapping-ref");
  assert.equal(refEls.length, 6);

  assert.equal(refEls[0].tagName, "A");
  assert.equal(refEls[0].href, "https://neetcode.io/problems/two-sum/question");
  assert.equal(refEls[0].rel, "noopener noreferrer");

  assert.equal(refEls[1].tagName, "A");
  assert.equal(refEls[1].href, "https://neetcode.io/problems/sum-of-pair/question");

  assert.equal(refEls[2].tagName, "A");
  assert.equal(refEls[2].href, "https://neetcode.io/problems/duplicate-value");

  for (const idx of [3, 4, 5]) {
    assert.equal(refEls[idx].tagName, "SPAN");
    assert.equal(refEls[idx].href, undefined);
  }
});

test("save and remove mapping update UI locally when syncResult is returned without calling runSync", async () => {
  const initial = makeSyncResult({
    uniqueSolved: 2,
    unresolvedDetails: [{ ref: "duplicate-value", key: "duplicate-value", suggestions: ["Contains Duplicate"] }]
  });
  const mapped = makeSyncResult({
    uniqueSolved: 3,
    neetcodeCompleted: 2,
    manualMappings: { "duplicate-value": "Contains Duplicate" }
  });
  let diagCalls = 0;

  const { elements, messages } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: initial };
    if (msg.type === "getDiagnostics") {
      diagCalls += 1;
      return { ok: true, result: { health: { status: "success" }, lastSyncSummary: { mappedByManual: diagCalls > 1 ? 1 : 0 } } };
    }
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "saveManualMapping") return { ok: true, result: { key: "duplicate-value", title: msg.title, syncResult: mapped } };
    if (msg.type === "deleteManualMapping") return { ok: true, result: { key: "duplicate-value", syncResult: initial } };
    throw new Error(`Unexpected message: ${msg.type}`);
  });

  await flushMicrotasks();
  assert.equal(elements.uniqueSolved.textContent, "2");

  const input = elements.mappingList.querySelectorAll(".mapping-input")[0];
  const saveBtn = elements.mappingList.querySelectorAll(".save-btn")[0];
  input.value = "Contains Duplicate";
  await saveBtn.click();

  assert.equal(elements.uniqueSolved.textContent, "3");
  assert.equal(elements.status.textContent, "Mapping saved.");
  assert.equal(messages.some((m) => m.type === "runSync"), false);

  const deleteBtn = elements.savedMappingList.querySelectorAll(".delete-btn")[0];
  await deleteBtn.click();

  assert.equal(elements.uniqueSolved.textContent, "2");
  assert.equal(elements.status.textContent, "Mapping removed.");
  assert.equal(messages.some((m) => m.type === "runSync"), false);
});

test("reattaches to an in-flight sync on popup open and disables controls until done", async () => {
  let resolveSync;
  const fresh = makeSyncResult({ uniqueSolved: 10, leetcodeSolved: 8, neetcodeCompleted: 5, both: 3 });

  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: makeSyncResult({ uniqueSolved: 2 }) };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "success" } } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: true };
    if (msg.type === "runSync") {
      return new Promise((resolve) => {
        resolveSync = () => resolve({ ok: true, result: fresh });
      });
    }
    throw new Error(`Unexpected message: ${msg.type}`);
  });

  await flushMicrotasks();
  assert.equal(elements.syncBtn.disabled, true);
  assert.equal(elements.copyDebugBtn.disabled, true);
  assert.equal(elements.status.textContent, "Syncing LeetCode and NeetCode...");

  resolveSync();
  await flushMicrotasks();
  assert.equal(elements.syncBtn.disabled, false);
  assert.equal(elements.copyDebugBtn.disabled, false);
  assert.equal(elements.uniqueSolved.textContent, "10");
  assert.equal(elements.status.textContent, "Sync completed.");
});

test("refreshes diagnostics when runSync fails", async () => {
  let failed = false;
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: null };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "runSync") {
      failed = true;
      return { ok: false, error: "You are signed out of LeetCode." };
    }
    if (msg.type === "getDiagnostics") {
      return {
        ok: true,
        result: {
          health: failed
            ? { status: "error", lastError: "You are signed out of LeetCode." }
            : { status: "success" }
        }
      };
    }
    throw new Error(`Unexpected message: ${msg.type}`);
  });

  await flushMicrotasks();
  await elements.syncBtn.click();
  await flushMicrotasks();

  assert.match(elements.status.textContent, /Sync failed:.*signed out of LeetCode/);
  assert.match(elements.diagHealth.textContent, /Last sync: error.*signed out of LeetCode/);
});

test("renders cached results even if getSyncStatus fails during init", async () => {
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: makeSyncResult({ uniqueSolved: 7 }) };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "success" } } };
    if (msg.type === "getSyncStatus") throw new Error("Channel closed");
    throw new Error(`Unexpected message: ${msg.type}`);
  });

  await flushMicrotasks();
  assert.equal(elements.uniqueSolved.textContent, "7");
  assert.match(elements.diagHealth.textContent, /Last sync: success/);
});

function featureFixture() {
  const result = {
    ...makeSyncResult(),
    difficulties: { unique: { easy: 1, medium: 1, hard: 1, unknown: 0 } },
    problemSlugs: { "Two Sum": "two-sum" },
    problemDifficulties: { "Two Sum": "Easy", 'Say "Hi", Bob': "Hard" },
    sets: { both: ["Two Sum", "Valid Anagram"], leetcodeOnly: ['Say "Hi", Bob'], neetcodeOnly: [], neetcodeUnresolvedRefs: [] }
  };
  return popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: null } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "getSettings") return { ok: true, result: { showBadge: true, autoSyncIntervalMinutes: 60 } };
    if (msg.type === "saveSettings") return { ok: true, result: { showBadge: false, autoSyncIntervalMinutes: 60 } };
    if (msg.type === "importManualMappings") return { ok: true, result: { importedCount: 1, syncResult: result } };
    throw new Error(`Unexpected message: ${msg.type}`);
  });
}

test("shows difficulties and filters the problem list by source and search", async () => {
  const { elements } = featureFixture();
  await flushMicrotasks();
  const titles = () => elements.problemList.children.map((row) => row.children[0]?.textContent ?? row.textContent);
  assert.equal(elements.difficulty.textContent, "Easy 1 · Medium 1 · Hard 1");
  assert.equal(elements.showBothBtn.textContent, "Both (2)");
  assert.deepEqual(titles(), ["Two Sum", "Valid Anagram"]);
  elements.problemSearch.value = " ANAGRAM ";
  await elements.problemSearch.fire("input");
  assert.deepEqual(titles(), ["Valid Anagram"]);
  await elements.showNeetcodeBtn.click();
  assert.deepEqual(titles(), ["No matching problems."]);
  assert.equal(elements.showNeetcodeBtn.getAttribute("aria-pressed"), "true");
  assert.equal(elements.showBothBtn.getAttribute("aria-pressed"), "false");
});

test("links problems to LeetCode when their slug is known", async () => {
  const { elements } = featureFixture();
  await flushMicrotasks();
  const [linked, plain] = elements.problemList.children.map((row) => row.children[0]);
  assert.equal(linked.tagName, "A");
  assert.equal(linked.href, "https://leetcode.com/problems/two-sum/");
  assert.equal(linked.target, "_blank");
  assert.equal(plain.tagName, "SPAN");
});

test("links each tab's problems to the matching site", async () => {
  const slugs = {
    "Contains Duplicate": "contains-duplicate",
    "Design HashMap": "design-hashmap",
    "No Page": "allow-one-function-call"
  };
  const result = makeSyncResult();
  result.sets.leetcodeOnly = Object.keys(slugs);
  result.sets.neetcodeOnly = Object.keys(slugs);
  result.problemSlugs = slugs;
  const { elements } = popupFixture((msg) =>
    msg.type === "getLastSyncResult" ? { ok: true, result } : { ok: true, result: {} });
  await flushMicrotasks();
  const links = () => elements.problemList.children.map((row) => row.children[0].href);
  const leetcode = Object.values(slugs).map((slug) => `https://leetcode.com/problems/${slug}/`);

  await elements.showLeetcodeBtn.click();
  assert.deepEqual(links(), leetcode);
  await elements.showNeetcodeBtn.click();
  assert.deepEqual(links(), [
    "https://neetcode.io/problems/duplicate-integer/question",
    "https://neetcode.io/problems/design-hashmap/question",
    leetcode[2]
  ]);
});

test("exports solved problems as CSV and JSON", async () => {
  const { elements, downloads } = featureFixture();
  await flushMicrotasks();
  await elements.exportCsvBtn.click();
  await elements.exportJsonBtn.click();
  assert.deepEqual((await downloads[0].text()).split("\r\n"), [
    '"Title","Difficulty","LeetCode","NeetCode"',
    '"Say ""Hi"", Bob","Hard","yes","no"',
    '"Two Sum","Easy","yes","yes"',
    '"Valid Anagram","","yes","yes"'
  ]);
  assert.equal(JSON.parse(await downloads[1].text()).problems.length, 3);
});

test("CSV export does not let a title run as a spreadsheet formula", async () => {
  const titles = ["=HYPERLINK(\"https://example.com\")", "+1", "-1", "@SUM(A1)", "3Sum"];
  const result = { ...makeSyncResult(), sets: { both: titles } };
  const { elements, downloads } = popupFixture(async ({ type }) =>
    type === "getLastSyncResult" ? { ok: true, result } : { ok: true, result: null }
  );
  await flushMicrotasks();
  await elements.exportCsvBtn.click();
  const cells = (await downloads[0].text()).split("\r\n").slice(1).map((row) => row.split('","')[0].slice(1));
  assert.deepEqual(cells.sort(), ["'+1", "'-1", "'=HYPERLINK(\"\"https://example.com\"\")", "'@SUM(A1)", "3Sum"]);
});

test("loads and saves settings, and restores a mapping backup", async () => {
  const { elements, messages } = featureFixture();
  await flushMicrotasks();
  assert.equal(elements.badgeToggle.checked, true);
  assert.equal(elements.autoSyncSelect.value, "60");
  elements.badgeToggle.checked = false;
  await elements.badgeToggle.fire("change");
  assert.deepEqual(structuredClone(messages.at(-1)), { type: "saveSettings", settings: { showBadge: false } });

  elements.restoreFile.files = [{ text: async () => "not json" }];
  await elements.restoreFile.fire("change");
  assert.match(elements.status.textContent, /not valid JSON/);
  elements.restoreFile.files = [{ text: async () => '{"mappings":{"a":"Two Sum"}}' }];
  await elements.restoreFile.fire("change");
  assert.equal(elements.status.textContent, "Restored 1 mapping.");
  assert.deepEqual(structuredClone(messages.find((m) => m.type === "importManualMappings").mappings), { a: "Two Sum" });
});

test("asks for sign-in, hiding zero totals but keeping real ones", async () => {
  const open = async (totals, signedOutSites) => {
    const { elements } = popupFixture((msg) => {
      if (msg.type === "getLastSyncResult") return { ok: true, result: makeSyncResult(totals) };
      if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "error", signedOutSites } } };
      if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
      if (msg.type === "runSync") return { ok: false, error: "signed out" };
      throw new Error(`Unexpected message: ${msg.type}`);
    });
    await flushMicrotasks();
    return elements;
  };
  const isHidden = (el) => el.classList.contains("hidden");

  const zero = await open({ uniqueSolved: 0, leetcodeSolved: 0, neetcodeCompleted: 0, both: 0 }, ["leetcode", "neetcode"]);
  assert.equal(isHidden(zero.signInNotice), false);
  assert.match(zero.signInText.textContent, /not signed in to LeetCode or NeetCode/);
  assert.equal(isHidden(zero.totals), true);
  assert.equal(isHidden(zero.problemsSection), true);

  const real = await open({}, ["neetcode"]);
  assert.equal(isHidden(real.totals), false);
  assert.match(real.signInText.textContent, /last successful sync/);
  assert.equal(isHidden(real.signInLeetcode), true);
  assert.equal(isHidden(real.signInNeetcode), false);
  await real.syncBtn.click();
  assert.equal(real.status.textContent, "Sync stopped: sign-in needed.");

  assert.equal(isHidden((await open({}, [])).signInNotice), true);
});

test("shows the loaded version and marks local copies", () => {
  const reply = () => ({ ok: true, result: null });
  assert.equal(popupFixture(reply).elements.version.textContent, "v1.2.3 (local copy)");
  const store = { version: "1.2.3", update_url: "https://clients2.google.com/service/update2/crx" };
  assert.equal(popupFixture(reply, store).elements.version.textContent, "v1.2.3");
});

test("a local copy times syncs and offers a reload when newer files are on disk", async () => {
  const handler = (msg) => {
    if (msg.type === "runSync") return { ok: true, result: makeSyncResult() };
    if (msg.type === "getDiagnostics") {
      return { ok: true, result: { health: { siteDurationsMs: { leetcode: 4, neetcode: 1250 } } } };
    }
    return { ok: true, result: null };
  };
  const { elements, messages } = popupFixture(handler, { version: "0.1.4" }, "0.2.0");
  elements.devReload.classList.add("hidden");
  await flushMicrotasks(20);
  assert.equal(elements.devReloadText.textContent, "Still running v0.1.4. Reload to use v0.2.0.");
  await elements.reloadBtn.click();
  assert.equal(messages.at(-1), "reload");
  await elements.syncBtn.click();
  assert.equal(elements.timer.textContent, "Timer: 0 ms · LeetCode 4 ms · NeetCode 1.25 s");

  const store = popupFixture(handler, { version: "0.1.4", update_url: "https://example.com" }, "0.2.0");
  await flushMicrotasks(20);
  assert.equal(store.elements.devReloadText.textContent, "");
});

test("shows sign-in problems on open, but never over a sync's own answer", async () => {
  const pending = [];
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: null } };
    if (msg.type === "checkSignIn") return new Promise((done) => { pending.push(done); });
    if (msg.type === "runSync") return { ok: true, result: makeSyncResult() };
    return { ok: true, result: null };
  });
  await flushMicrotasks();
  const reply = { ok: true, result: { signedOut: true } };
  // LeetCode never answers, which must not delay the NeetCode message.
  const second = popupFixture((msg) => {
    if (msg.type !== "checkSignIn") return { ok: true, result: null };
    return msg.site === "neetcode" ? reply : new Promise(() => {});
  });
  await flushMicrotasks(20);
  assert.match(second.elements.signInText.textContent, /not signed in to NeetCode/);

  await elements.syncBtn.click();
  pending.forEach((done) => done(reply));
  await flushMicrotasks(20);
  assert.equal(elements.signInNotice.classList.contains("hidden"), true);
});

test("un-hides totals and problem list when live sign-in check clears a signed-out state", async () => {
  const result = {
    ...makeSyncResult({ uniqueSolved: 2, leetcodeSolved: 2, neetcodeCompleted: 0, both: 0 }),
    difficulties: { unique: { easy: 2, medium: 0, hard: 0, unknown: 0 } }
  };
  let resolveCheck;
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "error", signedOutSites: ["neetcode"] } } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "checkSignIn") {
      if (msg.site === "neetcode") return new Promise((resolve) => { resolveCheck = resolve; });
      return { ok: true, result: { signedOut: false } };
    }
    return { ok: true, result: null };
  });

  await flushMicrotasks(20);
  assert.equal(elements.signInNotice.classList.contains("hidden"), false);
  assert.equal(elements.totals.classList.contains("hidden"), true);
  assert.equal(elements.difficulty.classList.contains("hidden"), true);
  assert.equal(elements.problemsSection.classList.contains("hidden"), true);

  resolveCheck({ ok: true, result: { signedOut: false } });
  await flushMicrotasks(20);
  assert.equal(elements.signInNotice.classList.contains("hidden"), true);
  assert.equal(elements.totals.classList.contains("hidden"), false);
  assert.equal(elements.difficulty.classList.contains("hidden"), false);
  assert.equal(elements.problemsSection.classList.contains("hidden"), false);
});

test("keeps live sign-in state when diagnostics refresh on copy debug or mapping edits", async () => {
  // Case 1: last sync said signed out, live check found signed in -> Copy Debug must not bring notice back.
  const cleared = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: makeSyncResult() };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "error", signedOutSites: ["neetcode"] } } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "checkSignIn") return { ok: true, result: { signedOut: false } };
    return { ok: true, result: null };
  });
  await flushMicrotasks(20);
  assert.equal(cleared.elements.signInNotice.classList.contains("hidden"), true);
  await cleared.elements.copyDebugBtn.click();
  await flushMicrotasks(20);
  assert.equal(cleared.elements.signInNotice.classList.contains("hidden"), true);

  // Case 2: last sync succeeded, live check found signed out -> Copy Debug and mapping save must keep notice.
  const result = makeSyncResult({
    unresolvedDetails: [{ ref: "duplicate-value", key: "duplicate-value", suggestions: [] }]
  });
  const detected = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: { status: "success", signedOutSites: [] } } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "checkSignIn") return { ok: true, result: { signedOut: msg.site === "neetcode" } };
    if (msg.type === "saveManualMapping") return { ok: true, result: { key: "duplicate-value", title: msg.title, syncResult: makeSyncResult() } };
    return { ok: true, result: null };
  });
  await flushMicrotasks(20);
  assert.equal(detected.elements.signInNotice.classList.contains("hidden"), false);
  await detected.elements.copyDebugBtn.click();
  await flushMicrotasks(20);
  assert.equal(detected.elements.signInNotice.classList.contains("hidden"), false);

  const input = detected.elements.mappingList.querySelectorAll(".mapping-input")[0];
  const saveBtn = detected.elements.mappingList.querySelectorAll(".save-btn")[0];
  input.value = "Contains Duplicate";
  await saveBtn.click();
  await flushMicrotasks(20);
  assert.equal(detected.elements.signInNotice.classList.contains("hidden"), false);
});

test("reverts settings controls when saveSettings fails", async () => {
  const { elements } = popupFixture((msg) => {
    if (msg.type === "getLastSyncResult") return { ok: true, result: null };
    if (msg.type === "getDiagnostics") return { ok: true, result: { health: null } };
    if (msg.type === "getSyncStatus") return { ok: true, isSyncing: false };
    if (msg.type === "getSettings") return { ok: true, result: { showBadge: true, autoSyncIntervalMinutes: 60 } };
    if (msg.type === "saveSettings") return { ok: false, error: "Storage quota exceeded" };
    return { ok: true, result: null };
  });
  await flushMicrotasks(20);
  assert.equal(elements.badgeToggle.checked, true);
  assert.equal(elements.autoSyncSelect.value, "60");

  elements.badgeToggle.checked = false;
  await elements.badgeToggle.fire("change");
  assert.match(elements.status.textContent, /Save settings failed:.*Storage quota exceeded/);
  assert.equal(elements.badgeToggle.checked, true);

  elements.autoSyncSelect.value = "360";
  await elements.autoSyncSelect.fire("change");
  assert.match(elements.status.textContent, /Save settings failed:.*Storage quota exceeded/);
  assert.equal(elements.autoSyncSelect.value, "60");
});
