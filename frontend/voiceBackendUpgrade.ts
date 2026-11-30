import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";

const exec = promisify(execFile);
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

async function updateBackend(root: string) {
  try {
    await exec("python3", [resolve(root, "../scripts/repair_backend.py"), "--ensure-voice"], { cwd: root });
    return "ready";
  } catch (error) {
    if ((error as { code?: number }).code === 75) return "busy";
    console.error("Studio voice update failed.", (error as { stdout?: string; stderr?: string }).stdout,
      (error as { stderr?: string }).stderr);
    return "unavailable";
  }
}

export function voiceUpgradeHandler(root: string, update = updateBackend) {
  let active: Promise<string> | undefined;
  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    let origin: URL | undefined;
    try { origin = new URL(req.headers.origin ?? ""); } catch { /* A browser POST supplies its origin. */ }
    if (req.method !== "POST" || req.headers["x-kkd-studio"] !== "voice-update"
        || !loopback.has(req.socket.remoteAddress ?? "") || !origin || !localHosts.has(origin.hostname)
        || !["http:", "https:"].includes(origin.protocol) || origin.host !== req.headers.host) {
      res.statusCode = 403;
      res.end(JSON.stringify({ detail: "Open the local Studio editor to update its voice generator." }));
      return;
    }
    active ??= update(root).finally(() => { active = undefined; });
    const status = await active;
    res.statusCode = status === "ready" ? 200 : status === "busy" ? 409 : 503;
    res.end(JSON.stringify({ status }));
  };
}

export function voiceBackendUpgrade(): Plugin {
  const register = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use("/__kkd/voice-backend", voiceUpgradeHandler(server.config.root));
  };
  return { name: "kkd-voice-backend", configureServer: register, configurePreviewServer: register };
}
