import assert from "node:assert/strict";
import test from "node:test";
import { createTranslationClient } from "../src/components/localTranslationClient.ts";

const rows = [
  { id: "a", original: "谢谢", translated: "អរគុណ" },
  { id: "b", original: "你好", translated: "" },
  { id: "c", original: "再见", translated: "" },
];
const video = "/movie.mp4";
const missing = () => Response.json({ detail: "Not Found" }, { status: 404 });
const project = (segments = rows) => Response.json({ video, segments });
const change = { index: 1, id: "b", original: "你好", translated: "សួស្តី" };
const translated = rows.map((r, index) => index === 1 ? { ...r, translated: change.translated } : r);

function setup(t, replies) {
  const requests = [];
  const synced = [];
  const notices = [];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url: new URL(url), init });
    assert.ok(replies.length, "Unexpected request to " + url);
    return replies.shift()();
  });
  const client = createTranslationClient({ projectId: "abcdef123456", video, source: "zho_Hant", rows,
    signal: controller.signal, onSync: changes => synced.push(...changes), onNotice: s => notices.push(s) });
  return { client, requests, synced, notices, controller };
}

test("uses the optimized route on an updated backend, including a scoped dialogue repair", async t => {
  const batch = { changes: [], checked: 1, next_index: 2, more: true, remaining: 2, retry: [1], review: [], error: null };
  const { client, requests, notices } = setup(t, [() => Response.json(batch), () => Response.json({ ...batch, changes: [change] })]);
  assert.deepEqual((await client.next("fast", 0, 1)).retry, [1]);
  assert.deepEqual((await client.next("repair", 1, 1, 2)).changes, [change]);
  assert.equal(client.usingLegacy, false);
  assert.deepEqual(JSON.parse(requests[1].init.body), { mode: "repair", source: "zho_Hant", video, start_index: 1, end_index: 2, limit: 1 });
  assert.deepEqual(notices, []);
});

test("returns checked dialogue immediately and scopes the larger model to an outstanding line", async t => {
  const draft = { changes: [change], checked: 2, next_index: 3, more: false, remaining: 1, retry: [2], review: [], error: null };
  const finalChange = { index: 2, id: "c", original: "再见", translated: "លាហើយ" };
  const final = { ...draft, changes: [finalChange], checked: 1, remaining: 0, retry: [] };
  const { client, requests } = setup(t, [() => Response.json(draft), () => Response.json(final)]);
  assert.deepEqual(await client.next("dialogue", 1, 8, undefined, "draft"), draft);
  assert.deepEqual(await client.next("dialogue", 2, 1, 3, "final"), final);
  assert.deepEqual(requests.map(r => JSON.parse(r.init.body)), [
    { mode: "dialogue", source: "zho_Hant", video, start_index: 1, limit: 8, dialogue_pass: "draft" },
    { mode: "dialogue", source: "zho_Hant", video, start_index: 2, end_index: 3, limit: 1, dialogue_pass: "final" },
  ]);
});

test("resumes on an older offline backend, syncs prior progress and counts only newly saved lines", async t => {
  const finished = translated.map((r, i) => i === 2 ? { ...r, translated: "លាហើយ" } : r);
  const { client, requests, synced } = setup(t, [missing, () => project(translated),
    () => Response.json({ segments: finished, remaining: 0, translated_now: 1, error: null })]);
  const result = await client.next("fast", 0, 1);
  assert.equal(client.usingLegacy, true);
  assert.deepEqual(synced, [change]);
  assert.deepEqual(result.changes, [{ index: 2, id: "c", original: "再见", translated: "លាហើយ" }]);
  assert.equal(result.saved, 1);
  assert.equal(result.more, false);
  assert.equal(requests[2].url.searchParams.get("source"), "zho_Hant");
  assert.equal(requests[2].url.searchParams.get("limit"), "1");
});

test("can translate using only the older local dialogue endpoint", async t => {
  const { client, requests } = setup(t, [missing, project, missing,
    () => Response.json({ segments: translated, remaining: 1, translated: 1 })]);
  assert.deepEqual((await client.next("fast", 0, 1)).changes, [change]);
  assert.ok(requests[3].url.pathname.endsWith("/translate-local-next"));
  assert.equal(JSON.parse(requests[3].init.body).limit, 1);
});

test("delivers a partially saved batch before switching a failed model", async t => {
  const finished = translated.map((r, i) => i === 2 ? { ...r, translated: "លាហើយ" } : r);
  const { client, requests } = setup(t, [missing, project,
    () => Response.json({ segments: translated, remaining: 1, translated: 1, error: "Invalid Khmer" }),
    () => Response.json({ segments: finished, remaining: 0, translated_now: 1 })]);
  const first = await client.next("dialogue", 0, 2);
  assert.deepEqual(first.changes, [change]);
  assert.equal(first.error, null);
  assert.equal(first.more, true);
  const second = await client.next("dialogue", first.next_index, 1);
  assert.equal(second.changes[0].index, 2);
  assert.ok(requests[2].url.pathname.endsWith("/translate-local-next"));
  assert.ok(requests[3].url.pathname.endsWith("/translate"));
});

test("an explicit model error with zero saves tries the other model once and reports the failed line", async t => {
  const fail = () => Response.json({ segments: rows, translated: 0, remaining: 2, error: "Model offline" });
  const { client, requests } = setup(t, [missing, project, fail, fail]);
  const result = await client.next("fast", 0, 1);
  assert.match(result.error, /Line 2.*Model offline/);
  assert.equal(result.saved, 0);
  assert.equal(requests.length, 4);
});

for (const [label, reply, expected] of [
  ["missing project", () => Response.json({ detail: "Project not found" }, { status: 404 }), /Project not found/],
  ["project conflict", () => Response.json({ detail: "Source changed" }, { status: 409 }), /Source changed/],
  ["lost response", () => { throw new TypeError("Failed to fetch"); }, /fetch|reach/i],
]) {
  test("does not repeat a write after " + label, async t => {
    const { client, requests } = setup(t, [reply]);
    await assert.rejects(client.next("fast", 0, 1), expected);
    assert.equal(requests.length, 1);
  });
}

test("a replaced video or an aborted request cannot start legacy translation", async t => {
  const { client, requests, controller } = setup(t, [missing, () => Response.json({ video: "/new.mp4", segments: rows })]);
  await assert.rejects(client.next("fast", 0, 1), /source video changed/i);
  controller.abort();
  await assert.rejects(client.next("fast", 0, 1), { name: "AbortError" });
  assert.equal(requests.length, 2);
});

test("a restart during a scoped repair cannot translate another pending line", async t => {
  const { client, requests } = setup(t, [missing]);
  await assert.rejects(client.next("repair", 1, 1, 2), /resume/);
  assert.equal(requests.length, 1);
});
