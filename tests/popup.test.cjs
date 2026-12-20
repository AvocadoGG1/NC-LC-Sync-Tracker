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
    if (this.disabled) return;
    for (const handler of this.listeners.get("click") || []) {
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

function popupFixture(handler) {
  const ids = [
    "syncBtn", "copyDebugBtn", "status", "totals", "mappingSection",
    "savedMappingBlock", "savedMappingList", "unresolvedMappingBlock", "mappingList",
    "diagHealth", "diagNeetCodeRefs", "detailsOutput",
    "uniqueSolved", "leetcodeSolved", "neetcodeSolved", "bothSolved"
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement("div", id)]));
  const body = new FakeElement("body");
  const document = {
    body,
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => new FakeElement(tag),
    execCommand: () => true
  };
  const messages = [];
  const chrome = {
    runtime: {
      lastError: null,
      sendMessage(payload, callback) {
        messages.push(payload);
        Promise.resolve()
          .then(() => handler(payload))
          .then(
            (response) => {
              chrome.runtime.lastError = null;
              callback(structuredClone(response));
            },
            (error) => {
              chrome.runtime.lastError = { message: String(error?.message || error) };
              callback(undefined);
              chrome.runtime.lastError = null;
            }
          );
      }
    }
  };
  const navigator = { clipboard: { writeText: async () => {} } };
  const context = { document, chrome, navigator, URL, console };
  runInNewContext(popupSource, context);
  return { elements, messages, context };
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
      return { ok: true, result: { health: { status: "success", mappedByManual: diagCalls > 1 ? 1 : 0 } } };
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
