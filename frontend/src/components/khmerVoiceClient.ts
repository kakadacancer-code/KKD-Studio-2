import type { SubtitleSegment } from "./SubtitleEditor";
import { waitForGenderWrites } from "./voiceGender.ts";

type VoiceSettings = { voices?: Record<string, string>; rate?: number; video?: string | null };
type VoiceBatch = {
  segments: SubtitleSegment[]; generated: number; ready: number; remaining?: number;
  video?: string | null; error?: string | null; seconds?: number; retries?: number;
};
type VoiceUpdate = (segments: SubtitleSegment[]) => void;
class MissingVoiceRoute extends Error {}
const restart = "Finish any running job, stop the old Studio backend in its own terminal, then run npm run dev in the frontend folder to activate the updated voice generator.";

export function voiceTime(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  return whole < 60 ? whole + "s" : Math.floor(whole / 60) + "m " + whole % 60 + "s";
}

function serviceRetries(count = 0) {
  return count > 0 ? `${count} service ${count === 1 ? "retry" : "retries"}` : "";
}

export function voiceBatchMessage(batch: VoiceBatch) {
  const retries = serviceRetries(batch.retries);
  const elapsed = batch.seconds === undefined ? "" : ` in ${voiceTime(batch.seconds)}`;
  const saved = `${batch.generated} Khmer ${batch.generated === 1 ? "voice" : "voices"} saved${elapsed}.`;
  return [saved, `${batch.ready} ${batch.ready === 1 ? "clip" : "clips"} ready.`, retries && retries + ".", batch.error].filter(Boolean).join(" ");
}

async function postVoiceBatch(url: string, body: VoiceSettings & { limit: number }) {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.ok) return response;
  const { detail } = await response.json().catch(() => ({}));
  if ((response.status === 404 && detail === "Not Found") ||
      (response.status === 405 && detail === "Method Not Allowed")) throw new MissingVoiceRoute();
  throw new Error(typeof detail === "string" ? detail : "Studio returned HTTP " + response.status + ".");
}

function checkedBatch(data: VoiceBatch, limit: number): VoiceBatch {
  if (!Array.isArray(data?.segments) || !Number.isInteger(data.ready) || !Number.isInteger(data.generated)
      || data.generated < 0 || data.generated > limit) {
    throw new Error("Studio returned an incomplete voice result. Reopen the project to see its saved clips.");
  }
  return data;
}

function savedError(saved: number, error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(saved ? `${saved} Khmer voices were saved before the request stopped. ${reason}` : reason);
}

async function readVoiceStream(response: Response, onRows: VoiceUpdate, onStatus: (message: string) => void, started: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Studio returned an empty voice response.");
  const decoder = new TextDecoder();
  let buffer = "";
  let saved = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let end = buffer.indexOf("\n");
      while (end >= 0) {
        const event = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event.event === "error") throw new Error(event.detail);
        if (!Number.isFinite(event.seconds) || event.seconds < 0) throw new Error("Studio returned an invalid elapsed time.");
        const seconds = Math.max(event.seconds, Math.round((performance.now() - started) / 1000));
        if (event.event === "done") {
          const result = checkedBatch(event.result, 100);
          if (result.generated < saved) throw new Error("Studio returned an inconsistent saved voice count.");
          return { ...result, seconds, retries: event.retries };
        }
        if (event.event !== "progress" || !Number.isInteger(event.saved) || !Number.isInteger(event.total)
            || event.saved < saved || event.saved > event.total || event.total > 100) {
          throw new Error("Studio returned invalid voice progress.");
        }
        saved = event.saved;
        if (Array.isArray(event.segments)) onRows(event.segments);
        const info = event.waiting ? "Waiting for the current voice job" : `${saved} of ${event.total} Khmer voices saved`;
        const received = event.prepared > saved ? ` · ${event.prepared - saved} more received` : "";
        const retries = serviceRetries(event.retries);
        onStatus([info + received, retries, voiceTime(seconds) + " elapsed"].filter(Boolean).join(" · "));
        end = buffer.indexOf("\n");
      }
      if (chunk.done) throw new Error("The voice connection ended. Reopen the project to see its saved clips.");
    }
  } catch (error) {
    throw savedError(saved, error);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function activateVoiceBackend() {
  let response: Response;
  try {
    response = await fetch("/__kkd/voice-backend", {
      method: "POST", headers: { "X-KKD-Studio": "voice-update" },
    });
  } catch {
    // A separately hosted editor can still use a backend with the parallel v2 API.
    return false;
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 409 && data.status === "busy") {
    throw new Error("Another Studio job is running. Let it finish, then click Generate again.");
  }
  return response.ok && data.status === "ready";
}

// Older parallel backends return one JSON response per request.
async function generateWithV2(path: string, settings: VoiceSettings, onRows: VoiceUpdate, onStatus: (message: string) => void, started: number) {
  let saved = 0;
  let video = settings.video;
  try {
    while (true) {
      const limit = Math.min(saved ? 24 : 4, 100 - saved);
      const response = await postVoiceBatch(path + "/v2", { ...settings, video, limit });
      const batch = checkedBatch(await response.json(), limit);
      saved += batch.generated;
      if (batch.video !== undefined) video = batch.video;
      const result = { ...batch, generated: saved, seconds: (performance.now() - started) / 1000 };
      onRows(result.segments);
      onStatus(`${saved} Khmer voices saved · ${voiceTime(result.seconds)} elapsed`);
      if (result.error || saved === 100 || result.remaining === 0 || batch.generated < limit) return result;
    }
  } catch (error) {
    throw savedError(saved, error instanceof MissingVoiceRoute ? new Error(restart) : error);
  }
}

export async function generateKhmerVoices(
  projectId: string, settings: VoiceSettings, onRows: VoiceUpdate, onStatus: (message: string) => void = () => {},
): Promise<VoiceBatch> {
  const started = performance.now();
  const api = (() => {
    try {
      return import.meta.env.DEV ? "http://localhost:8000" : "";
    } catch {
      return "http://localhost:8000";
    }
  })();
  const path = api + "/api/projects/" + encodeURIComponent(projectId) + "/dub-next";
  const start = () => postVoiceBatch(path + "/v3", { ...settings, limit: 100 });
  await waitForGenderWrites();
  let response: Response;
  try {
    response = await start();
  } catch (error) {
    // Only a positively missing route establishes that the first POST did no work.
    if (!(error instanceof MissingVoiceRoute)) throw error;
    onStatus("Connecting to the updated Khmer voice generator…");
    if (!(await activateVoiceBackend())) return generateWithV2(path, settings, onRows, onStatus, started);
    try {
      response = await start();
    } catch (retryError) {
      if (retryError instanceof MissingVoiceRoute) throw new Error(restart);
      throw retryError;
    }
  }
  const result = await readVoiceStream(response, onRows, onStatus, started);
  onRows(result.segments);
  return result;
}
