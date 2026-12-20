const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const extensionDir = process.env.NC_LC_EXTENSION_DIR || resolve(__dirname, "../chrome_extension");
const workerSource = readFileSync(resolve(extensionDir, "background.js"), "utf8");
const twoSum = { title: "Two Sum", titleSlug: "two-sum" };
const validAnagram = { title: "Valid Anagram", titleSlug: "valid-anagram" };
const containsDuplicate = { title: "Contains Duplicate", titleSlug: "contains-duplicate" };

const HOUR_MS = 60 * 60 * 1000;

function jwt(expirationMs) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expirationMs / 1000) })).toString("base64url");
  return `eyJfixture.${payload}.signature`;
}

// `direct` controls what LeetCode answers to the worker itself; pages always get the normal reply.
function fixture({
  completed = [], manualMappings = {}, graphQLError = false, direct = {}, signedIn = true,
  catalog = [twoSum, validAnagram, containsDuplicate], idToken = "eyJfixture", stsExtra = {},
  hasAuth = true, openTabs = [], session = {}, rejectTokens = [], failuresBeforeSuccess = 0
} = {}) {
  const storage = { manualRefMappings: manualMappings };
  const state = { completed, catalog, signedIn, requests: [], tabsCreated: 0, dbOpen: 0, peak: 0, failuresBeforeSuccess };
  const tabs = new Map(openTabs.map((tab) => [tab.id, { status: "complete", active: false, ...tab }]));
  let nextId = 100;
  let listener;
  let active = 0;

  const area = (values) => ({
    async get(keys) {
      return structuredClone(Object.fromEntries([keys].flat().map((key) => [key, values[key]])));
    },
    async set(next) { Object.assign(values, structuredClone(next)); },
    async remove(key) { delete values[key]; }
  });
  const event = () => {
    const handlers = new Set();
    return {
      addListener: (handler) => handlers.add(handler),
      removeListener: (handler) => handlers.delete(handler),
      emit: (...args) => [...handlers].forEach((handler) => handler(...args)),
      handlers
    };
  };
  const onUpdated = event();
  const onRemoved = event();

  const indexedDB = {
    open() {
      const request = {};
      const rows = { result: hasAuth ? [{ value: { stsTokenManager: { accessToken: idToken, ...stsExtra }, apiKey: "key" } }] : [] };
      state.dbOpen += 1;
      request.result = {
        close: () => { state.dbOpen -= 1; },
        objectStoreNames: { contains: () => true },
        transaction: () => ({ objectStore: () => ({ getAll: () => {
          queueMicrotask(() => rows.onsuccess());
          return rows;
        } }) })
      };
      queueMicrotask(() => request.onsuccess());
      return request;
    }
  };

  const reply = (payload) => ({ ok: true, status: 200, json: async () => structuredClone(payload) });
  const refuse = (status) => ({ ok: false, status, text: async () => "refused" });
  const makeFetch = (from) => async (url, { body, headers }) => {
    const request = { from, url };
    state.requests.push(request);
    if (url === "https://leetcode.com/graphql/") {
      const { filters, skip, limit } = JSON.parse(body).variables;
      const solved = filters.status === "AC";
      request.kind = solved ? "solved" : "catalog";
      state.peak = Math.max(state.peak, ++active);
      await new Promise((done) => setTimeout(done, 1));
      active -= 1;
      if (state.failuresBeforeSuccess > 0) {
        state.failuresBeforeSuccess -= 1;
        return refuse(429);
      }
      if (from === "worker" && direct.status) return refuse(direct.status);
      if (graphQLError && solved) return reply({ errors: [{ message: "Fixture query failed" }] });
      const isSignedIn = state.signedIn && !(from === "worker" && direct.signedOut);
      const all = solved ? (isSignedIn ? [twoSum, validAnagram] : []) : state.catalog;
      return reply({ data: {
        userStatus: { isSignedIn },
        problemsetQuestionList: { total: all.length, questions: all.slice(skip, skip + limit) }
      } });
    }
    if (url.startsWith("https://securetoken.googleapis.com/")) {
      request.kind = "refresh";
      return reply({ id_token: jwt(Date.now() + HOUR_MS) });
    }
    assert.equal(url, "https://neetcode.io/api/callableFunctionHttp");
    assert.equal(JSON.parse(body).data.functionId, "getCompletedProblems");
    request.kind = "neetcode";
    if (rejectTokens.includes(headers.Authorization.replace("Bearer ", ""))) return refuse(401);
    return reply({ data: state.completed });
  };

  // Retry delays are shortened; everything longer (request and tab timeouts) keeps its length.
  const globals = () => ({
    URL, URLSearchParams, AbortController, atob, structuredClone, setInterval, clearInterval, clearTimeout,
    setTimeout: (callback, ms) => setTimeout(callback, ms <= 5000 ? 1 : ms)
  });

  const chrome = {
    runtime: {
      onMessage: { addListener: (handler) => { listener = handler; } },
      getManifest: () => ({ version: "test" }),
      getPlatformInfo: (callback) => callback({})
    },
    storage: { local: area(storage), session: area(session) },
    tabs: {
      onUpdated,
      onRemoved,
      async create({ url }) {
        state.tabsCreated += 1;
        const tab = { id: ++nextId, url, status: "loading", active: false };
        tabs.set(tab.id, tab);
        setTimeout(() => {
          tab.status = "complete";
          onUpdated.emit(tab.id, { status: "complete" }, { ...tab });
        }, 2);
        return { ...tab };
      },
      async query({ url, status }) {
        return [...tabs.values()].filter((tab) => tab.url.startsWith(url.replace("*", "")) && tab.status === status);
      },
      async get(id) {
        if (!tabs.has(id)) throw new Error(`No tab with id: ${id}.`);
        return { ...tabs.get(id) };
      },
      async remove(id) { tabs.delete(id); }
    },
    scripting: {
      // Like Chrome, serialize the function and run it in a context without the worker's globals.
      async executeScript({ func, args = [] }) {
        const page = { ...globals(), indexedDB, fetch: makeFetch("page") };
        const result = await runInNewContext(`(${func})(...${JSON.stringify(args)})`, page);
        return [{ result: structuredClone(result) }];
      }
    }
  };
  runInNewContext(workerSource, { ...globals(), chrome, fetch: makeFetch("worker") });
  return {
    storage, session, tabs, state, onUpdated, onRemoved,
    count: (kind, from) => state.requests.filter((r) => r.kind === kind && (!from || r.from === from)).length,
    send: (message) => new Promise((resolve) => listener(message, {}, (reply) => resolve(structuredClone(reply))))
  };
}

test("deduplicates slug and URL aliases, then saves and removes an unmatched mapping", async () => {
  const ref = "https://neetcode.io/problems/duplicate-value/question";
  const { send, tabs } = fixture({ completed: [
    "two-sum", "https://leetcode.com/problems/two-sum/description/", "two-sum", ref
  ] });
  const initial = await send({ type: "runSync" });
  assert.equal(initial.ok, true);
  assert.deepEqual(initial.result.totals, {
    uniqueSolved: 2, leetcodeSolved: 2, neetcodeCompleted: 1, both: 1, leetcodeOnly: 1, neetcodeOnly: 0
  });
  assert.deepEqual(initial.result.sets.neetcodeUnresolvedRefs, [ref]);
  assert.ok(initial.result.mapping.unresolvedDetails[0].suggestions.includes("Contains Duplicate"));
  assert.equal((await send({ type: "saveManualMapping", ref, title: " contains-DUPLICATE " })).ok, true);
  const mapped = await send({ type: "runSync" });
  assert.equal(mapped.result.totals.uniqueSolved, 3);
  assert.deepEqual(mapped.result.sets.neetcodeOnly, ["contains-DUPLICATE"]);
  assert.equal(mapped.result.mapping.unresolvedCount, 0);
  assert.equal(mapped.result.mapping.mappedByManual, 1);
  const saved = await send({ type: "getLastSyncResult" });
  assert.deepEqual(saved.result.mapping.manualMappings, { "duplicate-value": "contains-DUPLICATE" });
  await send({ type: "deleteManualMapping", ref: "duplicate-value" });
  const removed = await send({ type: "runSync" });
  assert.deepEqual(removed.result.totals, initial.result.totals);
  assert.deepEqual(removed.result.sets.neetcodeUnresolvedRefs, [ref]);
  assert.equal(tabs.size, 0);
});

test("matches relative and case-varied refs without inflating the solved count", async () => {
  const { send } = fixture({ completed: {
    "/problems/Two-Sum/question?list=practice": true,
    "https://neetcode.io/problems/TWO-SUM": true,
    "problems/contains-duplicate/question": 1,
    "valid-anagram": false
  } });
  const { result } = await send({ type: "runSync" });
  assert.deepEqual(result.sets.both, ["Two Sum"]);
  assert.deepEqual(result.sets.leetcodeOnly, ["Valid Anagram"]);
  assert.deepEqual(result.sets.neetcodeOnly, ["Contains Duplicate"]);
  assert.deepEqual(result.sets.neetcodeUnresolvedRefs, []);
  assert.equal(result.totals.uniqueSolved, 3);
});

test("preserves saved relative mapping keys and applies new mappings across ref forms", async () => {
  const ref = "/problems/sum-of-pair/question";
  const { send } = fixture({ completed: [ref, "https://neetcode.io/problems/sum-of-pair"],
    manualMappings: { [ref]: "Two Sum" }
  });
  const previous = await send({ type: "runSync" });
  assert.equal(previous.result.mapping.mappedByManual, 2);
  assert.deepEqual(previous.result.sets.both, ["Two Sum"]);
  await send({ type: "saveManualMapping", ref, title: "two-SUM" });
  const { result } = await send({ type: "runSync" });
  assert.equal(result.mapping.mappedByManual, 2);
  assert.equal(result.mapping.unresolvedCount, 0);
  assert.deepEqual(result.sets.both, ["Two Sum"]);
  assert.equal(result.totals.uniqueSolved, 2);
  await send({ type: "deleteManualMapping", ref: "sum-of-pair" });
  const removed = await send({ type: "runSync" });
  assert.equal(removed.result.mapping.unresolvedCount, 2);
});

test("keeps both mappings when two saves overlap", async () => {
  const { send, storage } = fixture();
  await Promise.all([
    send({ type: "saveManualMapping", ref: "pair-sum", title: "Two Sum" }),
    send({ type: "saveManualMapping", ref: "duplicate-value", title: "Contains Duplicate" })
  ]);
  assert.deepEqual(storage.manualRefMappings, {
    "pair-sum": "Two Sum", "duplicate-value": "Contains Duplicate"
  });
});

test("reports a LeetCode GraphQL error instead of accepting a zero-solved result", async () => {
  const { send, storage, tabs, count } = fixture({ graphQLError: true });
  const response = await send({ type: "runSync" });
  assert.equal(response.ok, false);
  assert.match(response.error, /LeetCode GraphQL.*Fixture query failed/);
  assert.equal(count("solved", "worker"), 1);
  assert.equal(count("solved", "page"), 0);
  assert.equal(storage.lastSyncHealth.status, "error");
  assert.equal(storage.lastSyncResult, undefined);
  assert.equal(tabs.size, 0);
});

test("reuses the cached catalog and token, so a repeat sync opens no tabs", async () => {
  const f = fixture({ completed: ["two-sum"], idToken: jwt(Date.now() + HOUR_MS) });
  const first = await f.send({ type: "runSync" });
  assert.equal(first.ok, true);
  assert.equal(f.count("catalog"), 1);
  assert.equal(f.state.tabsCreated, 1); // NeetCode only, to read the token.
  assert.equal(f.state.dbOpen, 0);

  f.state.requests.length = 0;
  const second = await f.send({ type: "runSync" });
  assert.deepEqual(second.result.totals, first.result.totals);
  assert.equal(f.state.tabsCreated, 1);
  assert.deepEqual(f.state.requests.map((r) => `${r.from}:${r.kind}`).sort(), ["worker:neetcode", "worker:solved"]);
  assert.equal(f.onUpdated.handlers.size + f.onRemoved.handlers.size, 0);
});

test("refetches the catalog when stale or when a new unknown ref appears, but only once per ref", async () => {
  const f = fixture({ completed: ["two-sum"] });
  await f.send({ type: "runSync" });
  f.state.catalog = [...f.state.catalog, { title: "Brand New", titleSlug: "brand-new" }];
  f.state.completed = ["brand-new", "never-on-leetcode"];
  const { result } = await f.send({ type: "runSync" });
  assert.deepEqual(result.sets.neetcodeOnly, ["Brand New"]);
  assert.deepEqual(result.sets.neetcodeUnresolvedRefs, ["never-on-leetcode"]);
  assert.equal(f.count("catalog"), 2);
  await f.send({ type: "runSync" });
  assert.equal(f.count("catalog"), 2);
  f.storage.leetcodeCatalog.fetchedAt -= 25 * HOUR_MS;
  await f.send({ type: "runSync" });
  assert.equal(f.count("catalog"), 3);
});

test("pages through a large catalog with bounded concurrency", async () => {
  const catalog = Array.from({ length: 1234 }, (_, i) => ({ title: `Problem ${i}`, titleSlug: `problem-${i}` }));
  const f = fixture({ catalog });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.count("catalog"), 13);
  assert.ok(f.state.peak > 1 && f.state.peak <= 6);
  assert.equal(Object.keys(f.storage.leetcodeCatalog.slugToTitle).length, 1234 + 2);
});

test("retries rate-limited LeetCode requests", async () => {
  const f = fixture({ failuresBeforeSuccess: 1 });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.count("solved", "worker"), 2);
});

for (const [name, direct] of [["is blocked", { status: 403 }], ["has no cookies", { signedOut: true }]]) {
  test(`falls back to a tab when the worker's direct LeetCode request ${name}`, async () => {
    const f = fixture({ direct });
    const { result } = await f.send({ type: "runSync" });
    assert.equal(result.totals.leetcodeSolved, 2);
    assert.equal(f.count("solved", "worker"), 1);
    assert.equal(f.count("solved", "page"), 1);
    assert.equal(f.tabs.size, 0);
  });
}

test("reuses open tabs and leaves them open", async () => {
  const f = fixture({ direct: { status: 403 }, openTabs: [
    { id: 1, url: "https://leetcode.com/problems/two-sum/" }, { id: 2, url: "https://neetcode.io/practice" }
  ] });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.state.tabsCreated, 0);
  assert.deepEqual([...f.tabs.keys()], [1, 2]);
});

test("reports signed-out sites and keeps the previous result", async () => {
  const f = fixture();
  await f.send({ type: "runSync" });
  const before = structuredClone(f.storage.lastSyncResult);
  f.state.signedIn = false;
  const response = await f.send({ type: "runSync" });
  assert.match(response.error, /signed out of LeetCode/);
  assert.deepEqual(f.storage.lastSyncResult, before);
  assert.equal(f.tabs.size, 0);

  const nc = await fixture({ hasAuth: false }).send({ type: "runSync" });
  assert.match(nc.error, /Could not read NeetCode Firebase auth token/);
});

test("refreshes an expired NeetCode token before using it", async () => {
  const f = fixture({ idToken: jwt(Date.now() + 30_000), stsExtra: { refreshToken: "refresh" } });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.count("refresh"), 1);
  assert.equal(f.count("neetcode"), 1);
});

test("recovers when the cached NeetCode token is rejected", async () => {
  const bad = jwt(Date.now() + 2 * HOUR_MS);
  const f = fixture({ rejectTokens: [bad], session: {
    neetcodeIdToken: { idToken: bad, expirationMs: Date.now() + 2 * HOUR_MS }
  } });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.count("neetcode", "worker"), 1);
  assert.equal(f.count("neetcode", "page"), 1);
  assert.equal(f.session.neetcodeIdToken, undefined);
});

test("applies mapping edits locally without any requests", async () => {
  const f = fixture({ completed: ["duplicate-value"] });
  const initial = await f.send({ type: "runSync" });
  f.state.requests.length = 0;
  const saved = await f.send({ type: "saveManualMapping", ref: "duplicate-value", title: "Contains Duplicate" });
  assert.equal(saved.result.syncResult.totals.uniqueSolved, 3);
  assert.deepEqual(f.storage.lastSyncResult, saved.result.syncResult);
  assert.equal((await f.send({ type: "getDiagnostics" })).result.health.mappedByManual, 1);
  const removed = await f.send({ type: "deleteManualMapping", ref: "duplicate-value" });
  assert.deepEqual(removed.result.syncResult, initial.result);
  assert.equal(f.state.requests.length, 0);
});

test("shares one run between overlapping sync requests and reports it as in flight", async () => {
  const f = fixture();
  const syncs = [f.send({ type: "runSync" }), f.send({ type: "runSync" })];
  assert.deepEqual(await f.send({ type: "getSyncStatus" }), { ok: true, isSyncing: true });
  const [a, b] = await Promise.all(syncs);
  assert.deepEqual(a, b);
  assert.equal(f.count("solved"), 1);
  assert.equal((await f.send({ type: "getSyncStatus" })).isSyncing, false);
});

test("closes tabs orphaned by a killed worker unless the user is viewing them", async () => {
  const f = fixture({ session: { temporaryTabIds: [7, 8, 9] }, openTabs: [
    { id: 7, url: "https://example.com/" }, { id: 8, url: "https://example.com/", active: true }
  ] });
  await f.send({ type: "runSync" });
  assert.deepEqual([...f.tabs.keys()], [8]);
  assert.deepEqual(f.session.temporaryTabIds, []);
});

test("ignores response metadata and null flags when reading completed problems", async () => {
  const f = fixture({ completed: { status: "ok", problems: { "two-sum": true, "valid-anagram": null, total: 1 } } });
  const { result } = await f.send({ type: "runSync" });
  assert.deepEqual(result.sets.both, ["Two Sum"]);
  assert.equal(result.mapping.neetcodeRawRefCount, 1);
});

test("preserves missing sync health when recomputing mapping edits locally", async () => {
  const f = fixture({ completed: ["duplicate-value"] });
  await f.send({ type: "runSync" });
  delete f.storage.lastSyncHealth;
  const saved = await f.send({ type: "saveManualMapping", ref: "duplicate-value", title: "Contains Duplicate" });
  assert.equal(saved.result.syncResult.totals.uniqueSolved, 3);
  assert.equal(f.storage.lastSyncHealth, undefined);
});
