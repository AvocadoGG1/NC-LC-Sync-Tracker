const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const extensionDir = process.env.NC_LC_EXTENSION_DIR || resolve(__dirname, "../chrome_extension");
const workerSource = readFileSync(resolve(extensionDir, "background.js"), "utf8");
const twoSum = { title: "Two Sum", titleSlug: "two-sum", difficulty: "Easy" };
const validAnagram = { title: "Valid Anagram", titleSlug: "valid-anagram", difficulty: "Medium" };
const containsDuplicate = { title: "Contains Duplicate", titleSlug: "contains-duplicate", difficulty: "Hard" };

const HOUR_MS = 60 * 60 * 1000;

function jwt(expirationMs) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expirationMs / 1000) })).toString("base64url");
  return `eyJfixture.${payload}.signature`;
}

// `direct` controls what LeetCode answers to the worker itself; pages always get the normal reply.
function fixture({
  completed = [], completedEnvelope = null, manualMappings = {}, graphQLError = false, direct = {}, signedIn = true,
  catalog = [twoSum, validAnagram, containsDuplicate], idToken = "eyJfixture", stsExtra = {},
  hasAuth = true, authExtra = {}, statusUnknown = false, refreshStatus = 200, openTabs = [], session = {}, lightPageFails = false, sleepingTabs = false, neetcodeHangs = false, leetcodeHangs = false, rejectTokens = [], brokenTokens = [], otherLogins = [], failuresBeforeSuccess = 0,
  emptyPageSkips = [], alwaysEmptySkip = null, totalInflation = 0,
  quota = Infinity, loginCookie = true, local = {}, alarm = null, badgeFails = false
} = {}) {
  const storage = { manualRefMappings: manualMappings, ...local };
  const alarms = { current: alarm, created: 0, fire: null };
  const badge = { text: null };
  const state = { loginCookie, completed, completedEnvelope, catalog, signedIn, requests: [], writes: [], urls: [], tabsCreated: 0, dbOpen: 0, peak: 0, failuresBeforeSuccess, emptyPageSkips: [...emptyPageSkips], alwaysEmptySkip, totalInflation };
  const tabs = new Map(openTabs.map((tab) => [tab.id, { status: "complete", active: false, ...tab }]));
  let nextId = 100;
  let listener;
  let active = 0;

  const area = (values) => ({
    async get(keys) {
      return structuredClone(Object.fromEntries([keys].flat().map((key) => [key, values[key]])));
    },
    async set(next) {
      if (JSON.stringify({ ...values, ...next }).length > quota) throw new Error("Quota exceeded");
      state.writes.push(...Object.keys(next)); Object.assign(values, structuredClone(next));
    },
    async remove(keys) { for (const key of [keys].flat()) delete values[key]; }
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
      const rows = { result: hasAuth ? [{ value: { stsTokenManager: { accessToken: idToken, ...stsExtra }, apiKey: "key", ...authExtra } }, ...otherLogins] : [] };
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
      if (leetcodeHangs) return new Promise(() => {});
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
      const solvedList = state.solved || [twoSum, validAnagram];
      const isSignedIn = state.signedIn && !(from === "worker" && direct.signedOut);
      const all = solved ? (isSignedIn ? solvedList : []) : state.catalog;
      const dropIdx = solved ? state.emptyPageSkips.indexOf(skip) : -1;
      const forceEmpty = solved && (state.alwaysEmptySkip === skip || dropIdx >= 0);
      if (dropIdx >= 0) state.emptyPageSkips.splice(dropIdx, 1);
      const questions = forceEmpty ? [] : all.slice(skip, skip + limit);
      return reply({ data: {
        userStatus: statusUnknown ? null : { isSignedIn },
        problemsetQuestionList: { total: all.length + (solved ? state.totalInflation : 0), questions }
      } });
    }
    if (url.startsWith("https://securetoken.googleapis.com/")) {
      request.kind = "refresh";
      if (refreshStatus !== 200) return refuse(refreshStatus);
      return reply({ id_token: jwt(Date.now() + HOUR_MS) });
    }
    assert.equal(url, "https://neetcode.io/api/callableFunctionHttp");
    assert.equal(JSON.parse(body).data.functionId, "getCompletedProblems");
    request.kind = "neetcode";
    if (neetcodeHangs) return new Promise(() => {});
    const token = headers.Authorization.replace("Bearer ", "");
    if (rejectTokens.includes(token)) return refuse(401);
    if (brokenTokens.includes(token)) return refuse(500);
    return reply(state.completedEnvelope !== null ? state.completedEnvelope : { data: state.completed });
  };

  // Short waits run 50x faster. Longer ones (request and tab timeouts) keep their length but
  // do not hold the test process open.
  const globals = () => ({
    URL, URLSearchParams, AbortController, atob, structuredClone, setInterval, clearInterval, clearTimeout,
    setTimeout: (callback, ms) =>
      ms <= 5000 ? setTimeout(callback, ms / 50) : setTimeout(callback, ms).unref()
  });

  const chrome = {
    runtime: {
      onMessage: { addListener: (handler) => { listener = handler; } },
      getManifest: () => ({ version: "test" }),
      getPlatformInfo: (callback) => callback({}),
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    cookies: {
      async get({ url, name }) {
        assert.equal(url, "https://leetcode.com/");
        if (state.loginCookie === "error") throw new Error("Cookies unavailable");
        return name === "LEETCODE_SESSION" && state.loginCookie ? { name, value: "fixture" } : null;
      }
    },
    alarms: {
      onAlarm: { addListener: (handler) => { alarms.fire = handler; } },
      async get() { return alarms.current; },
      async clear() { alarms.current = null; },
      async create(name, options) { alarms.created += 1; alarms.current = { name, ...options }; }
    },
    action: {
      async setBadgeText({ text }) {
        if (badgeFails) throw new Error("Badge unavailable");
        badge.text = text;
      },
      async setBadgeBackgroundColor() {}
    },
    storage: { local: area(storage), session: area(session) },
    tabs: {
      onUpdated,
      onRemoved,
      async create({ url }) {
        state.tabsCreated += 1;
        state.urls.push(url);
        if (lightPageFails && url.endsWith("/robots.txt")) url = "chrome-error://chromewebdata/";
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
      async executeScript({ target, func, args = [] }) {
        if (sleepingTabs && openTabs.some((tab) => tab.id === target.tabId)) return new Promise(() => {});
        const page = { ...globals(), indexedDB, fetch: makeFetch("page") };
        const result = await runInNewContext(`(${func})(...${JSON.stringify(args)})`, page);
        return [{ result: structuredClone(result) }];
      }
    }
  };
  runInNewContext(workerSource, { ...globals(), chrome, console: { warn() {} }, fetch: makeFetch("worker") });
  return {
    storage, session, tabs, state, alarms, badge, onUpdated, onRemoved,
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

test("a repeat sync reuses the cached catalog and only opens a light NeetCode page", async () => {
  const f = fixture({ completed: ["two-sum"], idToken: jwt(Date.now() + HOUR_MS) });
  const first = await f.send({ type: "runSync" });
  assert.equal(first.ok, true);
  assert.equal(f.count("catalog"), 1);
  assert.equal(f.state.dbOpen, 0);

  f.state.requests.length = 0;
  const second = await f.send({ type: "runSync" });
  assert.deepEqual(second.result.totals, first.result.totals);
  assert.deepEqual(f.state.urls, Array(2).fill("https://neetcode.io/robots.txt"));
  assert.deepEqual(f.state.requests.map((r) => `${r.from}:${r.kind}`).sort(), ["page:neetcode", "worker:solved"]);
  assert.equal(f.onUpdated.handlers.size + f.onRemoved.handlers.size, 0);
});

test("refetches the catalog when a new unknown ref appears, but only once per ref", async () => {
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
});

test("replaces an old catalog after the sync instead of making it wait", async () => {
  const f = fixture({ completed: ["two-sum", "never-on-leetcode"] });
  await f.send({ type: "runSync" });
  f.storage.leetcodeCatalog.fetchedAt = 1;
  f.state.catalog = [...f.state.catalog, { title: "Brand New", titleSlug: "brand-new" }];
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.storage.leetcodeCatalog.fetchedAt, 1);
  await new Promise((done) => setTimeout(done, 100));
  assert.ok(f.storage.leetcodeCatalog.fetchedAt > 1);
  assert.equal(f.storage.leetcodeCatalog.slugToTitle["brand-new"], "Brand New");
  assert.deepEqual(f.storage.leetcodeCatalog.missingKeys, ["never-on-leetcode"]);
  assert.equal(f.count("catalog"), 2);
});

test("requests all expected solved pages together, whatever the real count turns out to be", async () => {
  const f = fixture();
  const make = (n) => Array.from({ length: n }, (_, i) => ({ title: `P ${i}`, titleSlug: `p-${i}` }));
  for (const n of [350, 350, 420, 90, 900]) {
    f.state.solved = make(n);
    assert.equal((await f.send({ type: "runSync" })).result.totals.leetcodeSolved, n);
  }
});

test("saves the catalog only when it changed", async () => {
  const f = fixture({ completed: ["two-sum", "never-on-leetcode"] });
  const savesCatalog = async () => {
    f.state.writes.length = 0;
    assert.equal((await f.send({ type: "runSync" })).ok, true);
    return f.state.writes.includes("leetcodeCatalog");
  };
  assert.equal(await savesCatalog(), true);
  assert.equal(await savesCatalog(), false);
  f.state.solved = [twoSum, { title: "Brand New", titleSlug: "brand-new", difficulty: "Hard" }];
  assert.equal(await savesCatalog(), true);
  assert.equal(f.storage.leetcodeCatalog.slugToDifficulty["brand-new"], "Hard");
  f.state.completed = ["another-unknown"];
  assert.equal(await savesCatalog(), true);
  assert.equal(await savesCatalog(), false);
});

test("a sync after the popup opened needs no further requests or tabs", async () => {
  const f = fixture({ completed: ["two-sum"] });
  await f.send({ type: "runSync" });
  const open = (extra) => Promise.all(["leetcode", "neetcode"].map((site) =>
    f.send({ type: "checkSignIn", site, ...extra })));
  await open();
  const { requests: { length }, tabsCreated } = f.state;
  await open({ reuse: true });
  assert.equal((await f.send({ type: "runSync" })).result.totals.both, 1);
  assert.equal(f.state.requests.length, length);
  assert.equal(f.state.tabsCreated, tabsCreated);
  // Reopening the popup reads again, so a problem solved in between is not missed.
  await open();
  f.state.completed = ["two-sum", "contains-duplicate"];
  await open();
  assert.equal((await f.send({ type: "runSync" })).result.totals.neetcodeCompleted, 2);
});

test("a sync uses the LeetCode data read when the popup opened, once", async () => {
  const f = fixture();
  await f.send({ type: "runSync" });
  f.state.requests.length = 0;
  await f.send({ type: "checkSignIn", site: "leetcode" });
  assert.equal(f.count("solved"), 1);
  assert.equal((await f.send({ type: "runSync" })).result.totals.leetcodeSolved, 2);
  assert.equal(f.count("solved"), 1);
  await f.send({ type: "runSync" });
  assert.equal(f.count("solved"), 2);

  // A failed early read does not fail the sync.
  f.state.signedIn = false;
  await f.send({ type: "checkSignIn", site: "leetcode" });
  f.state.signedIn = true;
  assert.equal((await f.send({ type: "runSync" })).ok, true);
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
  assert.match(nc.error, /signed out of NeetCode/);
});

test("refreshes an expired NeetCode token before using it", async () => {
  const f = fixture({ idToken: jwt(Date.now() + 30_000), stsExtra: { refreshToken: "refresh" } });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.count("refresh"), 1);
  assert.equal(f.count("neetcode"), 1);
});

test("loads the full pages when the light ones fail", async () => {
  const f = fixture({ lightPageFails: true, direct: { status: 403 } });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.deepEqual(f.state.urls.sort(), [
    "https://leetcode.com/problemset/", "https://leetcode.com/robots.txt",
    "https://neetcode.io/profile", "https://neetcode.io/robots.txt"
  ]);
  assert.equal(f.tabs.size, 0);
});

test("checks each site's sign-in without syncing", async () => {
  const check = async (f) => {
    const replies = await Promise.all(["leetcode", "neetcode"].map((site) => f.send({ type: "checkSignIn", site })));
    return replies.map((reply) => reply.result.signedOut);
  };
  const out = fixture({ signedIn: false, hasAuth: false });
  assert.deepEqual(await check(out), [true, true]);
  assert.ok(out.state.urls.every((url) => url.endsWith("/robots.txt")));
  assert.equal(out.tabs.size, 0);
  out.state.signedIn = true;
  assert.deepEqual(await check(out), [false, true]);

  const f = fixture();
  assert.deepEqual(await check(f), [false, false]);
  assert.equal(f.storage.lastSyncResult, undefined);
  f.state.signedIn = false;
  await f.send({ type: "runSync" });
  assert.deepEqual(await check(f), [true, false]);
  assert.deepEqual(await check(fixture({ graphQLError: true })), [null, false]);
});

test("applies mapping edits locally without any requests", async () => {
  const f = fixture({ completed: ["duplicate-value"] });
  const initial = await f.send({ type: "runSync" });
  f.state.requests.length = 0;
  const saved = await f.send({ type: "saveManualMapping", ref: "duplicate-value", title: "Contains Duplicate" });
  assert.equal(saved.result.syncResult.totals.uniqueSolved, 3);
  assert.deepEqual(f.storage.lastSyncResult, saved.result.syncResult);
  assert.equal((await f.send({ type: "getDiagnostics" })).result.lastSyncSummary.mappedByManual, 1);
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

test("breaks solved problems down by difficulty, including manual mappings", async () => {
  const f = fixture({ completed: ["two-sum", "duplicate-value"], manualMappings: { "duplicate-value": "contains-DUPLICATE" } });
  const { result } = await f.send({ type: "runSync" });
  assert.deepEqual(result.difficulties, {
    unique: { easy: 1, medium: 1, hard: 1, unknown: 0 }
  });
  assert.equal(result.problemDifficulties["contains-DUPLICATE"], "Hard");
  assert.equal(result.problemSlugs["contains-DUPLICATE"], "contains-duplicate");
});

test("refetches a fresh catalog that was cached before difficulties existed", async () => {
  const f = fixture({ local: { leetcodeCatalog: {
    fetchedAt: Date.now(), slugToTitle: { "two-sum": "Two Sum" }, missingKeys: []
  } } });
  await f.send({ type: "runSync" });
  assert.equal(f.count("catalog"), 1);
  assert.equal(f.storage.leetcodeCatalog.slugToDifficulty["contains-duplicate"], "Hard");
});

test("shows the solved count on the badge and hides it when turned off", async () => {
  const f = fixture();
  await f.send({ type: "runSync" });
  assert.equal(f.badge.text, "2");
  await f.send({ type: "saveSettings", settings: { showBadge: false } });
  assert.equal(f.badge.text, "");
  await f.send({ type: "runSync" });
  assert.equal(f.badge.text, "");
});

test("a badge failure does not fail the sync", async () => {
  const f = fixture({ badgeFails: true });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.storage.lastSyncHealth.status, "success");
});

test("schedules, runs and cancels automatic syncs", async () => {
  const f = fixture();
  const saved = await f.send({ type: "saveSettings", settings: { autoSyncIntervalMinutes: 360 } });
  assert.deepEqual(saved.result, { showBadge: true, autoSyncIntervalMinutes: 360 });
  assert.deepEqual(f.alarms.current, { name: "ncLcAutoSync", periodInMinutes: 360 });
  f.alarms.fire({ name: "ncLcAutoSync" });
  assert.equal((await f.send({ type: "getSyncStatus" })).isSyncing, true);
  await f.send({ type: "runSync" });
  assert.equal(f.count("solved"), 1);
  await f.send({ type: "saveSettings", settings: { autoSyncIntervalMinutes: 7 } });
  assert.equal(f.alarms.current, null);
});

test("keeps the auto-sync countdown when the worker restarts, and restores a lost alarm", async () => {
  const local = { syncSettings: { showBadge: true, autoSyncIntervalMinutes: 60 } };
  const running = fixture({ local, alarm: { name: "ncLcAutoSync", periodInMinutes: 60 } });
  await running.send({ type: "saveSettings", settings: { showBadge: false } });
  assert.equal(running.alarms.created, 0);
  const lost = fixture({ local });
  await lost.send({ type: "saveSettings", settings: {} });
  assert.equal(lost.alarms.created, 1);
});

test("backs up mappings and merges them back, rejecting unusable data", async () => {
  const f = fixture({ completed: ["duplicate-value"], manualMappings: { "duplicate-value": "Contains Duplicate" } });
  const backup = (await f.send({ type: "exportManualMappings" })).result;
  assert.deepEqual(backup.mappings, { "duplicate-value": "Contains Duplicate" });

  const g = fixture({ completed: ["duplicate-value"], manualMappings: { other: "Two Sum" } });
  await g.send({ type: "runSync" });
  const restored = await g.send({ type: "importManualMappings", mappings: { ...backup.mappings, bad: {}, empty: " " } });
  assert.equal(restored.result.importedCount, 1);
  assert.equal(restored.result.syncResult.totals.uniqueSolved, 3);
  assert.deepEqual(g.storage.manualRefMappings, { other: "Two Sum", "duplicate-value": "Contains Duplicate" });
  for (const mappings of [undefined, [], "x", {}, { a: 1 }]) {
    assert.equal((await g.send({ type: "importManualMappings", mappings })).ok, false);
  }
});

for (const [name, options, sites] of [
  ["both sites are signed out", { signedIn: false, hasAuth: false }, ["leetcode", "neetcode"]],
  ["LeetCode returns zero without a sign-in status", { signedIn: false, statusUnknown: true }, ["leetcode"]],
  ["NeetCode only has a guest session", { authExtra: { isAnonymous: true } }, ["neetcode"]],
  ["NeetCode rejects the login", { rejectTokens: ["eyJfixture"] }, ["neetcode"]],
  ["the NeetCode login was revoked", {
    idToken: jwt(Date.now() - HOUR_MS), stsExtra: { refreshToken: "refresh" }, refreshStatus: 400
  }, ["neetcode"]]
]) {
  test(`asks for sign-in instead of saving zeros when ${name}`, async () => {
    const f = fixture(options);
    assert.equal((await f.send({ type: "runSync" })).ok, false);
    assert.deepEqual(f.storage.lastSyncHealth.signedOutSites, sites);
    assert.equal(f.storage.lastSyncResult, undefined);
    assert.equal(f.tabs.size, 0);
  });
}

test("does not blame sign-in for other failures, and clears the flag after a good sync", async () => {
  const f = fixture({ graphQLError: true });
  await f.send({ type: "runSync" });
  assert.deepEqual(f.storage.lastSyncHealth.signedOutSites, []);
  const g = fixture({ signedIn: false });
  await g.send({ type: "runSync" });
  g.state.signedIn = true;
  await g.send({ type: "runSync" });
  assert.deepEqual(g.storage.lastSyncHealth.signedOutSites, []);
});

test("reports a signed-out site without waiting for the other one to finish", async () => {
  const f = fixture({ signedIn: false, neetcodeHangs: true });
  assert.equal((await f.send({ type: "runSync" })).ok, false);
  assert.deepEqual(f.storage.lastSyncHealth.signedOutSites, ["leetcode"]);
  assert.deepEqual(Object.keys(f.storage.lastSyncHealth.siteDurationsMs), ["leetcode"]);
  assert.equal((await f.send({ type: "getSyncStatus" })).isSyncing, false);
});

test("without a LeetCode login cookie, reports signed out with no requests or tabs", async () => {
  const f = fixture({ loginCookie: false });
  assert.equal((await f.send({ type: "checkSignIn", site: "leetcode" })).result.signedOut, true);
  assert.match((await f.send({ type: "runSync" })).error, /signed out of LeetCode/);
  assert.deepEqual(f.storage.lastSyncHealth.signedOutSites, ["leetcode"]);
  assert.equal(f.state.requests.length + f.state.tabsCreated, 0);

  f.state.loginCookie = true;
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal((await fixture({ loginCookie: "error" }).send({ type: "runSync" })).ok, true);
});

test("does not report a time for a site that had not finished", async () => {
  const f = fixture({ hasAuth: false, leetcodeHangs: true });
  await f.send({ type: "runSync" });
  assert.deepEqual(f.storage.lastSyncHealth.signedOutSites, ["neetcode"]);
  assert.deepEqual(Object.keys(f.storage.lastSyncHealth.siteDurationsMs), ["neetcode"]);
});

test("skips an open tab that is asleep", async () => {
  const f = fixture({ sleepingTabs: true, openTabs: [{ id: 2, url: "https://neetcode.io/practice" }] });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.deepEqual(f.state.urls, ["https://neetcode.io/robots.txt"]);
  assert.deepEqual([...f.tabs.keys()], [2]);
});

test("rejects unusable NeetCode replies instead of overwriting totals with zero", async () => {
  const f = fixture({ completed: ["two-sum", "contains-duplicate"] });
  const initial = await f.send({ type: "runSync" });
  assert.equal(initial.result.totals.uniqueSolved, 3);
  assert.equal(initial.result.totals.neetcodeCompleted, 2);
  const saved = structuredClone(f.storage.lastSyncResult);

  for (const envelope of [
    { data: null },
    {},
    { error: { message: "Backend error" } },
    { data: { error: "Failed to load" } },
    { data: { ok: false, message: "Bad request" } },
    { data: { status: "error", message: "Boom" } }
  ]) {
    f.state.completedEnvelope = envelope;
    const response = await f.send({ type: "runSync" });
    assert.equal(response.ok, false, `Expected failure for ${JSON.stringify(envelope)}`);
    assert.equal(f.storage.lastSyncHealth.status, "error");
    assert.deepEqual(f.storage.lastSyncResult, saved);
  }

  for (const empty of [{ data: [] }, { data: {} }]) {
    f.state.completedEnvelope = empty;
    const response = await f.send({ type: "runSync" });
    assert.equal(response.ok, true, `Expected genuine empty reply ${JSON.stringify(empty)} to succeed`);
    assert.equal(response.result.totals.neetcodeCompleted, 0);
  }
});

test("treats an empty LeetCode page before total as an error and tolerates slight total inflation", async () => {
  const make = (n) => Array.from({ length: n }, (_, i) => ({ title: `P ${i}`, titleSlug: `p-${i}` }));
  const f = fixture();
  f.state.solved = make(350);
  const good = await f.send({ type: "runSync" });
  assert.equal(good.result.totals.leetcodeSolved, 350);
  const saved = structuredClone(f.storage.lastSyncResult);

  // Persistent empty middle page must fail and keep the previous sync result.
  f.state.alwaysEmptySkip = 200;
  const broken = await f.send({ type: "runSync" });
  assert.equal(broken.ok, false);
  assert.equal(f.storage.lastSyncHealth.status, "error");
  assert.deepEqual(f.storage.lastSyncResult, saved);

  // A transient empty page should be retried and succeed with the full count.
  f.state.alwaysEmptySkip = null;
  f.state.emptyPageSkips = [200];
  f.state.requests.length = 0;
  const retried = await f.send({ type: "runSync" });
  assert.equal(retried.ok, true);
  assert.equal(retried.result.totals.leetcodeSolved, 350);
  assert.equal(f.count("solved", "page"), 0);

  // Slightly inflated total at the tail should still succeed.
  for (const count of [348, 300]) {
    f.state.solved = make(count);
    f.state.totalInflation = 2;
    const inflated = await f.send({ type: "runSync" });
    assert.equal(inflated.ok, true);
    assert.equal(inflated.result.totals.leetcodeSolved, count);
  }
});

test("keeps the previous totals when LeetCode repeats a page or sends blank rows", async () => {
  const all = Array.from({ length: 350 }, (_, i) => ({ title: `P ${i}`, titleSlug: `p-${i}` }));
  const f = fixture();
  f.state.solved = all;
  await f.send({ type: "runSync" });
  const saved = structuredClone(f.storage.lastSyncResult);
  assert.equal(saved.totals.leetcodeSolved, 350);

  for (const solved of [
    { length: 350, slice: () => all.slice(0, 100) },
    all.map((question) => ({ ...question, title: null }))
  ]) {
    f.state.solved = solved;
    assert.match((await f.send({ type: "runSync" })).error, /of 350 expected/);
    assert.deepEqual(f.storage.lastSyncResult, saved);
  }
});

test("keeps the previous totals when NeetCode's reply changes shape", async () => {
  const f = fixture({ completed: ["two-sum", "valid-anagram"] });
  await f.send({ type: "runSync" });
  const saved = structuredClone(f.storage.lastSyncResult);
  f.state.completed = { "two-sum": { done: true }, "valid-anagram": { done: true } };
  assert.match((await f.send({ type: "runSync" })).error, /not recognized/);
  assert.deepEqual(f.storage.lastSyncResult, saved);

  // A new user's only problem can be unmatched, and must still be offered for mapping.
  const g = fixture({ completed: ["brand-new"] });
  assert.equal((await g.send({ type: "runSync" })).result.mapping.unresolvedCount, 1);
});

test("uses another saved NeetCode login only when the first one is rejected", async () => {
  const otherLogins = [{ value: { stsTokenManager: { accessToken: "eyJother" }, apiKey: "key" } }];
  const broken = fixture({ otherLogins, brokenTokens: ["eyJfixture"] });
  assert.match((await broken.send({ type: "runSync" })).error, /500/);
  assert.equal(broken.storage.lastSyncResult, undefined);
  const rejected = fixture({ otherLogins, rejectTokens: ["eyJfixture"] });
  assert.equal((await rejected.send({ type: "runSync" })).ok, true);
});

test("leaves a background tab open once the user has switched to it", async () => {
  const f = fixture();
  f.onUpdated.addListener((id) => { f.tabs.get(id).active = true; });
  assert.equal((await f.send({ type: "runSync" })).ok, true);
  assert.equal(f.tabs.size, 1);
  assert.deepEqual(f.session.temporaryTabIds, []);
});

test("counts mappings with non-Latin titles separately", async () => {
  const f = fixture({ completed: ["aaa", "bbb"], manualMappings: { aaa: "两数之和", bbb: "有效的字母异位词" } });
  assert.equal((await f.send({ type: "runSync" })).result.totals.neetcodeCompleted, 2);
});

test("rejects a huge mapping backup instead of filling storage and blocking syncs", async () => {
  const f = fixture({ quota: 10 * 1024 * 1024 });
  await f.send({ type: "runSync" });
  const mappings = { aaa: "x".repeat(6 * 1024 * 1024) };
  assert.equal((await f.send({ type: "importManualMappings", mappings })).ok, false);
  assert.equal((await f.send({ type: "runSync" })).ok, true);
});

test("keeps emails and tokens out of the debug report", async () => {
  const error = `No user someone@example.com for ${jwt(Date.now())}`;
  const f = fixture({ completedEnvelope: { data: { error } } });
  await f.send({ type: "runSync" });
  const { lastError } = (await f.send({ type: "getDiagnostics" })).result.health;
  assert.equal(lastError, "NeetCode error: No user [email hidden] for [value hidden]");
});

test("manifest requests only required permissions and omits unused tabs permission", () => {
  const manifest = JSON.parse(readFileSync(resolve(extensionDir, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.permissions, ["storage", "scripting", "alarms", "cookies"]);
  assert.deepEqual(manifest.host_permissions, ["https://leetcode.com/*", "https://neetcode.io/*"]);
});
