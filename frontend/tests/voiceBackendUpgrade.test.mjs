import assert from "node:assert/strict";
import test from "node:test";
import { voiceUpgradeHandler } from "../voiceBackendUpgrade.ts";

const req = () => ({ method: "POST", socket: { remoteAddress: "::ffff:127.0.0.1" },
  headers: { host: "localhost:5173", origin: "http://localhost:5173", "x-kkd-studio": "voice-update" } });
const res = () => ({ setHeader() {}, end(body) { this.data = JSON.parse(body); } });

test("two local editor tabs share an in-flight update", async () => {
  let calls = 0, finish;
  const handler = voiceUpgradeHandler("/project/frontend", async root => {
    assert.equal(root, "/project/frontend"); calls++;
    return new Promise(resolve => { finish = resolve; });
  });
  const first = res(), second = res();
  const requests = [handler(req(), first), handler(req(), second)];
  assert.equal(calls, 1);
  finish("ready"); await Promise.all(requests);
  assert.ok([first, second].every(r => r.statusCode === 200 && r.data.status === "ready"));
});

test("only same-origin loopback editor requests can activate Studio", async () => {
  const handler = voiceUpgradeHandler("/project/frontend", () => assert.fail("unexpected activation"));
  const attempts = [r => { r.headers.origin = "http://another.test"; }, r => { r.method = "GET"; },
    r => { delete r.headers["x-kkd-studio"]; }, r => { r.socket.remoteAddress = "192.0.2.10"; },
    r => { r.headers.host = "other.test"; r.headers.origin = "http://other.test"; }];
  for (const change of attempts) {
    const request = req(), response = res(); change(request); await handler(request, response);
    assert.equal(response.statusCode, 403);
  }
});

test("the launcher can report an active project without starting another batch", async () => {
  const response = res(); await voiceUpgradeHandler("/project/frontend", async () => "busy")(req(), response);
  assert.equal(response.statusCode, 409); assert.equal(response.data.status, "busy");
});
