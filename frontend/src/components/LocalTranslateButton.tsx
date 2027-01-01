import { useEffect, useRef, useState } from "react";
import { Languages, Square } from "lucide-react";
import { createTranslationClient, type DialoguePass, type TranslationMode, type TranslationChange } from "./localTranslationClient";
import type { SubtitleSegment } from "./SubtitleEditor";
import { SUBTITLE_ACTION } from "./tailwindClasses";

type Props = {
  projectId: string;
  video: string | null;
  source: string;
  rows: SubtitleSegment[];
  running: boolean;
  disabled: boolean;
  hasDrafts: boolean;
  saveDrafts: () => Promise<void>;
  onRunning: (running: boolean) => void;
  onTranslated: (changes: TranslationChange[]) => void;
};

const MAX_LINES = 1000;

export default function LocalTranslateButton({
  projectId, video, source, rows, running, disabled, hasDrafts, saveDrafts, onRunning, onTranslated,
}: Props) {
  const [mode, setMode] = useState<TranslationMode>("dialogue");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<TranslationChange>();
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => {
    active.current?.abort();
  }, []);

  async function translate() {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    stop.current = false;
    setStopping(false);
    setPreview(undefined);
    onRunning(true);
    setMessage(hasDrafts ? "Saving subtitle edits…" : "Translating the first line…");
    let saved = 0;
    let remaining: number | undefined;
    const review = new Map<number, string>();
    let serviceMessage = "";
    let dialogueAvailable = true;

    function status() {
      const first = review.entries().next().value;
      const details = first ? " " + review.size + " need review. Line " + (first[0] + 1) + " · " + first[1] : "";
      return saved + " saved." + (remaining === undefined ? "" : " " + remaining + " untranslated.")
        + details + (serviceMessage ? " " + serviceMessage : "");
    }

    const client = createTranslationClient({
      projectId, video, source, rows, signal: controller.signal, onSync: onTranslated,
      onNotice(text) { serviceMessage = text; setMessage(status()); },
    });

    async function batch(engine: TranslationMode | "repair", start: number, limit: number, end?: number, pass?: DialoguePass) {
      const data = await client.next(engine, start, limit, end, pass);
      controller.signal.throwIfAborted();
      if (data.changes.length) {
        onTranslated(data.changes);
        setPreview(data.changes[data.changes.length - 1]);
      }
      saved += data.saved ?? data.changes.length;
      remaining = data.remaining;
      for (const issue of data.review) review.set(issue.index, issue.reason);
      setMessage(status());
      return data;
    }

    try {
      if (hasDrafts) await saveDrafts();
      let engine = mode;
      let cursor = 0;
      let checked = 0;
      let more = true;
      const retries: { index: number; checkedInContext: boolean }[] = [];
      while (!stop.current && (more || retries.length)) {
        controller.signal.throwIfAborted();
        // Show quick results first, including when the very first line needs context.
        if (more && (!retries.length || (engine === "fast" && checked === 1 && saved === 0))) {
          let size = saved === 0 ? 3 : 8;
          if (engine === "dialogue") size = client.usingLegacy ? 1 : 8;
          const limit = checked === 0 ? 1 : Math.min(size, MAX_LINES - checked);
          // Show checked lines before waiting for the larger model on harder cues.
          const pass = engine === "dialogue" && !client.usingLegacy && checked > 0 ? "draft" : undefined;
          const result = await batch(engine, cursor, limit, undefined, pass);
          checked += result.checked;
          cursor = result.next_index;
          more = result.more && result.checked > 0 && checked < MAX_LINES;
          retries.push(...result.retry.map(index => ({ index, checkedInContext: pass === "draft" })));
          if (result.error) {
            if (client.usingLegacy || engine === "dialogue") throw new Error(result.error);
            serviceMessage = "Using the dialogue model because fast translation is unavailable.";
            engine = "dialogue";
          }
        } else {
          const { index, checkedInContext } = retries.shift()!;
          if (!dialogueAvailable) {
            review.set(index, "Dialogue translation is unavailable.");
            continue;
          }
          setMessage(status() + " Checking line " + (index + 1) + " in context…");
          const result = engine === "fast"
            ? await batch("repair", index, 1, index + 1)
            : await batch("dialogue", index, 1, index + 1, checkedInContext ? "final" : undefined);
          if (result.error) {
            dialogueAvailable = false;
            serviceMessage = result.error;
            review.set(index, "Dialogue translation is unavailable.");
            if (engine === "dialogue") break;
          }
        }
      }
      controller.signal.throwIfAborted();
      setMessage(!stop.current && saved === 0 && remaining === 0
        ? "There are no Chinese lines waiting for Khmer translation."
        : (stop.current ? "Stopped. " : "") + status());
    } catch (error) {
      if (!controller.signal.aborted) setMessage(status() + " " + (error instanceof Error ? error.message : String(error)));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) onRunning(false);
    }
  }

  return (
    <div className="grid max-w-[28rem] content-start gap-1.5">
      <select
        className={SUBTITLE_ACTION}
        aria-label="Khmer translation mode"
        value={mode}
        disabled={running || disabled}
        onChange={event => setMode(event.target.value as TranslationMode)}
      >
        <option value="dialogue">Dialogue context for every line</option>
        <option value="fast">Fast with dialogue checks</option>
      </select>
      <button type="button" className={SUBTITLE_ACTION} disabled={running || disabled} onClick={() => void translate()}>
        <Languages size={17} />
        {running ? "Translating to Khmer…" : hasDrafts ? "Save edits & translate to Khmer" : "Translate next 1000 to Khmer"}
      </button>
      {running && (
        <button type="button" className={SUBTITLE_ACTION} disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>
          <Square size={15} /> {stopping ? "Stopping…" : "Stop after current batch"}
        </button>
      )}
      {message && (
        <p className="m-0 rounded-lg border border-[rgba(96,165,250,0.28)] bg-[rgba(59,130,246,0.12)] px-2.5 py-2 leading-[1.6] text-[#cbd5f5] [overflow-wrap:anywhere]" role="status">{message}</p>
      )}
      {preview && (
        <p className="m-0 leading-[1.6] [overflow-wrap:anywhere]">
          Line {preview.index + 1} · <span className="text-sm text-[#eeeafa]" lang="km">{preview.translated}</span>
        </p>
      )}
    </div>
  );
}
