import assert from "node:assert/strict";
import test from "node:test";
import { generateKhmerVoices, voiceBatchMessage, voiceTime } from "../src/components/khmerVoiceClient.ts";

const pid = "abcdef123456";
const video = "/movie.mp4";
const voices = { "Speaker 2": "km-KH-SreymomNeural" };
const result = (generated, ready, remaining, error = null) => ({ generated, ready, remaining, error, segments: [], video });
const missing = () => Response.json({ detail: "Not Found" }, { status: 404 });
const pack = (events) => events.map(event => JSON.stringify(event) + "\n").join("");
const progress = (saved, total, seconds, prepared = saved) => ({ event: "progress", saved, total, prepared, seconds });
const complete = (generated, ready, remaining, seconds, error = null) =>
  ({ event: "done", result: result(generated, ready, remaining, error), seconds });
function stream(events, bytesPerChunk = 31) {
  const bytes = new TextEncoder().encode(pack(events));
  let pos = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (pos === bytes.length) return controller.close();
    const chunk = bytes.subarray(pos, pos + bytesPerChunk);
    pos += chunk.length;
    controller.enqueue(chunk);
  } }), { headers: { "Content-Type": "application/x-ndjson" } });
}
function setup(t, replies) {
  const paths = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    paths.push({ path: new URL(url, "http://localhost:5173").pathname, init });
    assert.ok(replies.length, "Unexpected write to " + url);
    return replies.shift()();
  });
  return paths;
}
const base = `/api/projects/${pid}/dub-next`;
const activate = "/__kkd/voice-backend";

test("one POST handles 100 voices, preserves settings and shows real elapsed time and confirmed progress", async t => {
  const firstRows = [{ id: "first", translated: "សួស្តី", audio: "/first.mp3" }];
  const paths = setup(t, [() => stream([{ ...progress(1, 100, 7), segments: firstRows },
    progress(61, 100, 134, 95), complete(100, 123, 120, 235)])]);
  const statuses = [], snapshots = [];
  const done = await generateKhmerVoices(pid, { video, voices, rate: 10 }, r => snapshots.push(r), m => statuses.push(m));
  assert.deepEqual(paths.map(r => r.path), [base + "/v3"]);
  assert.deepEqual(JSON.parse(paths[0].init.body), { video, voices, rate: 10, limit: 100 });
  assert.deepEqual(statuses, ["1 of 100 Khmer voices saved · 7s elapsed", "61 of 100 Khmer voices saved · 34 more received · 2m 14s elapsed"]);
  assert.deepEqual(snapshots, [firstRows, done.segments]);
  assert.equal(done.ready, 123);
  assert.equal(voiceTime(done.seconds), "3m 55s");
});

test("a missing route activates the verified backend before submitting exactly one working batch", async t => {
  const paths = setup(t, [missing, () => Response.json({ status: "ready" }),
    () => stream([complete(2, 5, 8, 17, "សេវាសំឡេង")], 1)]);
  const done = await generateKhmerVoices(pid, { video }, () => {});
  assert.deepEqual(paths.map(r => r.path), [base + "/v3", activate, base + "/v3"]);
  assert.equal(paths[1].init.method, "POST");
  assert.equal(paths[1].init.headers["X-KKD-Studio"], "voice-update");
  assert.equal(done.generated, 2);
  assert.equal(done.error, "សេវាសំឡេង");
});

test("a partial batch shows its exact saved count, elapsed time, and service retries", async t => {
  const error = "The voice service returned no audio for subtitle 42. Generate again to retry.";
  setup(t, [() => stream([{ ...progress(87, 100, 140, 99), retries: 1 },
    { ...complete(99, 120, 1, 177, error), retries: 3 }])]);
  const statuses = [];
  const done = await generateKhmerVoices(pid, { video }, () => {}, message => statuses.push(message));
  assert.equal(statuses[0], "87 of 100 Khmer voices saved · 12 more received · 1 service retry · 2m 20s elapsed");
  assert.equal(voiceBatchMessage(done), "99 Khmer voices saved in 2m 57s. 120 clips ready. 3 service retries. " + error);
  assert.equal(voiceBatchMessage({ ...result(1, 1, 0), seconds: 4 }), "1 Khmer voice saved in 4s. 1 clip ready.");
});

test("an active job prevents migration and a second batch", async t => {
  const paths = setup(t, [missing, () => Response.json({ status: "busy" }, { status: 409 })]);
  await assert.rejects(generateKhmerVoices(pid, { video }, () => {}), /job is running/);
  assert.deepEqual(paths.map(r => r.path), [base + "/v3", activate]);
});

test("static hosting can use the previous parallel API while capping the whole run at 100", async t => {
  const paths = setup(t, [missing, () => new Response("<html/>"), ...[4, 28, 52, 76, 100].map((total, i) =>
    () => Response.json(result(i ? 24 : 4, total, 200 - total)))]);
  const committed = [];
  const done = await generateKhmerVoices(pid, { voices, rate: 10 }, () => {},
    message => { if (message.includes("voices saved")) committed.push(parseInt(message)); });
  assert.deepEqual(committed, [4, 28, 52, 76, 100]);
  assert.equal(done.generated, 100);
  const writes = paths.slice(2);
  assert.ok(writes.every(r => r.path === base + "/v2"));
  const bodies = writes.map(r => JSON.parse(r.init.body));
  assert.deepEqual(bodies.map(b => b.limit), [4, 24, 24, 24, 24]);
  assert.deepEqual(bodies.map(b => b.video), [undefined, video, video, video, video]);
  assert.ok(bodies.every(b => b.rate === 10 && b.voices["Speaker 2"] === voices["Speaker 2"]));
});

test("an unmanaged old backend never receives a silent serial batch", async t => {
  const paths = setup(t, [missing, () => Response.json({ status: "unavailable" }, { status: 503 }), missing]);
  await assert.rejects(generateKhmerVoices(pid, {}, () => {}), /old Studio backend/);
  assert.deepEqual(paths.map(r => r.path), [base + "/v3", activate, base + "/v2"]);
});

for (const [label, reply, reason] of [
  ["a lost HTTP response", () => { throw new TypeError("Connection lost"); }, /Connection lost/],
  ["a missing project", () => Response.json({ detail: "Project not found" }, { status: 404 }), /Project not found/],
  ["a replaced video", () => Response.json({ detail: "Source changed" }, { status: 409 }), /Source changed/],
  ["a broken stream after a save", () => stream([progress(3, 9, 11)]), /3 Khmer voices were saved.*connection ended/],
  ["a failure after a save", () => stream([progress(2, 3, 2), { event: "error", detail: "Source changed" }]), /2 Khmer voices were saved.*Source changed/],
]) {
  test("does not repeat a write after " + label, async t => {
    const paths = setup(t, [reply]);
    await assert.rejects(generateKhmerVoices(pid, { video }, () => {}), reason);
    assert.deepEqual(paths.map(r => r.path), [base + "/v3"]);
  });
}
