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

function fixture({ completed = [], manualMappings = {}, graphQLError = false } = {}) {
  const storage = { manualRefMappings: manualMappings };
  const tabs = new Map();
  let nextId = 0;
  let listener;
  const chrome = {
    runtime: { onMessage: { addListener: (handler) => { listener = handler; } } },
    storage: { local: {
      async get(keys) {
        return structuredClone(Object.fromEntries([keys].flat().map((key) => [key, storage[key]])));
      },
      async set(values) { Object.assign(storage, structuredClone(values)); }
    } },
    tabs: {
      async create({ url }) {
        const tab = { id: ++nextId, url, status: "complete" };
        tabs.set(tab.id, tab);
        return tab;
      },
      async get(id) { return tabs.get(id); },
      async remove(id) { tabs.delete(id); }
    },
    scripting: {
      async executeScript({ func, args = [] }) {
        return [{ result: await func(...args) }];
      }
    }
  };
  const indexedDB = {
    open() {
      const request = {};
      const rows = { result: [{ value: { stsTokenManager: { accessToken: "eyJfixture" } } }] };
      request.result = {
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
  async function fetch(url, { body }) {
    if (url === "https://leetcode.com/graphql/") {
      const solved = JSON.parse(body).variables.filters.status === "AC";
      const questions = solved ? [twoSum, validAnagram] : [twoSum, validAnagram, containsDuplicate];
      const payload = graphQLError && solved
        ? { errors: [{ message: "Fixture query failed" }] }
        : { data: { problemsetQuestionList: { total: questions.length, questions } } };
      return { ok: true, json: async () => payload };
    }
    assert.equal(url, "https://neetcode.io/api/callableFunctionHttp");
    assert.equal(JSON.parse(body).data.functionId, "getCompletedProblems");
    return { ok: true, json: async () => ({ data: completed }) };
  }
  runInNewContext(workerSource, {
    chrome, indexedDB, fetch, URL, atob, structuredClone,
    setInterval: (callback) => setInterval(callback, 1), clearInterval
  });
  return {
    storage,
    tabs,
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
  const { send, storage, tabs } = fixture({ graphQLError: true });
  const response = await send({ type: "runSync" });
  assert.equal(response.ok, false);
  assert.match(response.error, /LeetCode GraphQL.*Fixture query failed/);
  assert.equal(storage.lastSyncHealth.status, "error");
  assert.equal(storage.lastSyncResult, undefined);
  assert.equal(tabs.size, 0);
});
