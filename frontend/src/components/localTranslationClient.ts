export type TranslationMode = "fast" | "dialogue";
export type DialoguePass = "draft" | "final";
type Engine = TranslationMode | "repair";
type SavedLine = { id?: string | null; original?: string; translated?: string };
export type TranslationChange = { index: number; id: string | null; original: string; translated: string };
export type TranslationBatch = {
  changes: TranslationChange[];
  checked: number;
  next_index: number;
  more: boolean;
  remaining: number;
  retry: number[];
  review: { index: number; reason: string }[];
  error: string | null;
  saved?: number;
};

type LegacyBatch = {
  segments: SavedLine[];
  translated?: number;
  translated_now?: number;
  remaining: number;
  error?: string | null;
};

class MissingRoute extends Error {}

async function readJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if ((response.status === 404 && data.detail === "Not Found") ||
        (response.status === 405 && data.detail === "Method Not Allowed")) throw new MissingRoute();
    throw new Error(typeof data.detail === "string" ? data.detail : "Studio returned HTTP " + response.status + ".");
  }
  return response.json();
}

function addedTranslations(before: SavedLine[], after: SavedLine[]): TranslationChange[] {
  const changes: TranslationChange[] = [];
  after.forEach((row, index) => {
    const old = before[index];
    const original = row.original?.trim();
    const translated = row.translated?.trim();
    if (original && translated && old && !old.translated?.trim() && old.original?.trim() === original &&
        (old.id ?? null) === (row.id ?? null)) {
      changes.push({ index, id: row.id ?? null, original, translated });
    }
  });
  return changes;
}

const legacyLabel = { fast: "offline translator", dialogue: "local dialogue translator" };

export function createTranslationClient(options: {
  projectId: string; video: string | null; source: string; signal: AbortSignal; rows: SavedLine[];
  onSync: (changes: TranslationChange[]) => void; onNotice: (text: string) => void;
}) {
  const { projectId, video, source, signal, onSync, onNotice } = options;
  const api = (() => {
    try {
      return import.meta.env.DEV ? "http://localhost:8000" : "";
    } catch {
      return "http://localhost:8000";
    }
  })();
  const base = api + "/api/projects/" + encodeURIComponent(projectId);
  const post = (body: unknown): RequestInit => ({
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  let modern = false;
  let legacy: TranslationMode[] | undefined;
  let snapshot = options.rows;
  let lastModelError = "";

  function announce(engine: TranslationMode) {
    onNotice("Using this Studio version’s " + legacyLabel[engine] + ".");
  }

  async function next(engine: Engine, start: number, limit: number, end?: number, dialoguePass?: DialoguePass): Promise<TranslationBatch> {
    signal.throwIfAborted();
    if (!legacy) {
      try {
        const result = await readJson<TranslationBatch>(base + "/translate-local-batch",
          post({ mode: engine, source, video, start_index: start, end_index: end, limit, dialogue_pass: dialoguePass }));
        modern = true;
        return result;
      } catch (error) {
        if (!(error instanceof MissingRoute)) throw error;
        if (modern || engine === "repair" || end !== undefined) {
          throw new Error("Studio changed versions during translation. Click Translate again to resume.");
        }
      }
      // Older APIs always start at the first missing line and return the whole project.
      // Verify the video and take a baseline before asking either of them to write.
      const project = await readJson<{ video: string | null; segments: SavedLine[] }>(base, { signal, cache: "no-store" });
      signal.throwIfAborted();
      if (project.video !== video || !Array.isArray(project.segments)) {
        throw new Error("The source video changed. Reopen the project to continue.");
      }
      const existing = addedTranslations(snapshot, project.segments);
      if (existing.length) onSync(existing);
      snapshot = project.segments;
      legacy = engine === "fast" ? ["fast", "dialogue"] : ["dialogue", "fast"];
      announce(legacy[0]);
    }

    while (legacy.length) {
      signal.throwIfAborted();
      const method = legacy[0];
      let result: LegacyBatch;
      try {
        result = method === "fast"
          ? await readJson<LegacyBatch>(base + "/translate?" + new URLSearchParams({ source, limit: String(limit) }),
            { method: "POST", signal })
          : await readJson<LegacyBatch>(base + "/translate-local-next", post({ limit }));
      } catch (error) {
        if (!(error instanceof MissingRoute)) throw error;
        legacy.shift();
        if (legacy.length) announce(legacy[0]);
        continue;
      }
      signal.throwIfAborted();
      if (!Array.isArray(result.segments) || !Number.isInteger(result.remaining)) {
        throw new Error("Studio returned an incomplete translation result. Reopen the project to see its saved lines.");
      }
      const changes = addedTranslations(snapshot, result.segments);
      snapshot = result.segments;
      const saved = result.translated_now ?? result.translated ?? changes.length;
      const firstMissing = snapshot.findIndex(row => row.original?.trim() && !row.translated?.trim());
      let error = result.error || (saved === 0 && result.remaining > 0 ? "No Khmer was returned for this line." : null);
      if (error) {
        lastModelError = (firstMissing < 0 ? "" : "Line " + (firstMissing + 1) + " · ") + error;
        legacy.shift();
        if (legacy.length) {
          announce(legacy[0]);
          if (!saved && !changes.length) continue;
          error = null; // Deliver this provider’s saved rows before using the other one.
        } else {
          error = lastModelError;
        }
      }
      return { changes, checked: saved, saved, next_index: firstMissing < 0 ? snapshot.length : firstMissing,
        more: result.remaining > 0, remaining: result.remaining, retry: [], review: [], error };
    }
    throw new Error(lastModelError || "This backend has no Khmer translator. Relaunch Studio from this project.");
  }

  return { next, get usingLegacy() { return legacy !== undefined; } };
}
