import DialoguePages from "./DialoguePages";
import LocalTranslateButton from "./LocalTranslateButton";
import type { TranslationChange } from "./localTranslationClient";
import { generateKhmerVoices, voiceBatchMessage } from "./khmerVoiceClient";
import {
  GENDER_OPTIONS,
  clearGenderDrafts,
  genderForRow,
  genderLabel,
  genderRowIds,
  trackGenderWrite,
} from "./voiceGender";

import { useMemo, useState } from "react";
import { Languages, Save, Download } from "lucide-react";
import { SUBTITLE_ACTION } from "./tailwindClasses";

const ROW_FIELD =
  "w-full rounded-lg px-2.5 py-[9px] outline-none transition-[border-color,box-shadow] duration-[160ms] focus:border-[rgba(124,92,255,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.14)]";

const ROW_INPUT =
  `${ROW_FIELD} border border-line-strong bg-[rgba(7,13,25,0.72)] text-text`;

const ROW_GENDER =
  `${ROW_FIELD} border border-[rgba(124,92,255,0.45)] bg-[rgba(124,92,255,0.12)] text-[#e5dcff] shadow-[0_0_14px_rgba(124,92,255,0.18)]`;

const SPECIAL_ACTION_BASE =
  "relative isolate inline-flex items-center gap-[7px] overflow-hidden rounded-[10px] border px-3 py-[9px] text-xs font-bold text-white transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:saturate-[1.1]";

const SPECIAL_COOL =
  `${SPECIAL_ACTION_BASE} border-[rgba(165,243,252,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_6s_ease_infinite] enabled:hover:border-[rgba(186,230,253,0.65)] enabled:hover:shadow-[0_12px_30px_rgba(56,189,248,0.38),0_0_24px_rgba(45,212,191,0.28)]`;

const SPECIAL_AI =
  `${SPECIAL_ACTION_BASE} border-[rgba(221,214,254,0.45)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_4.8s_ease_infinite] enabled:hover:border-[rgba(221,214,254,0.65)] enabled:hover:shadow-[0_12px_30px_rgba(139,92,246,0.45),0_0_24px_rgba(34,211,238,0.3)]`;

const ROW_GRID =
  "grid min-w-[940px] grid-cols-[150px_135px_190px_minmax(200px,1fr)_minmax(220px,1.1fr)] items-start gap-2.5 p-2.5";

const TRANSLATION_BUTTON =
  "mr-1.5 mt-1 rounded-[7px] border border-line-strong bg-[rgba(255,255,255,0.05)] px-[9px] py-[5px] text-[11.5px] text-[#e7e9f6] enabled:hover:border-[rgba(124,92,255,0.45)] enabled:hover:bg-[rgba(124,92,255,0.16)]";

export type SubtitleSegment = {
  id: string;
  start: number;
  end: number;
  original: string;
  translated: string;
  speaker: string;
  gender?: string;
  voice: string;
  tts_rate?: number;
  audio?: string | null;
  tts_key?: string;
  dub_seconds?: number;
  fit_speed?: number;
};

type Props = {
  projectId: string;
  video: string | null;
  segments: SubtitleSegment[];
  onUpdated: (segments: SubtitleSegment[]) => void;
  onTranslated: (changes: TranslationChange[]) => void;
};

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

type TranslationSuggestion = {
  segment_id: string;
  original: string;
  current: string;
  speaker: string;
  suggestion: string;
};

export default function SubtitleEditor({
  projectId,
  video,
  segments,
  onUpdated,
  onTranslated,
}: Props) {
  const [drafts, setDrafts] = useState<Record<string, Partial<SubtitleSegment>>>({});
  const rows = useMemo(() => segments.map(row => drafts[row.id] ? { ...row, ...drafts[row.id] } : row),
    [segments, drafts]);
  const [model, setModel] = useState("base");
  const [sourceLanguage, setSourceLanguage] = useState("zho_Hans");
  const [busy, setBusy] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [message, setMessage] = useState("");
  const [translationSuggestion, setTranslationSuggestion] = useState<TranslationSuggestion>();

  function edit(
    id: string,
    field: keyof SubtitleSegment,
    value: string | number
  ) {
    setDrafts(current => {
      const draft = current[id];
      // A translation arriving for the old wording must not attach to an edited source.
      const keepEmpty = field === "original" && draft?.translated === undefined
        && !segments.find(row => row.id === id)?.translated?.trim();
      return { ...current, [id]: { ...draft, ...(keepEmpty ? { translated: "" } : {}), [field]: value } };
    });
  }

  async function changeGender(id: string, gender: string) {
    const row = rows.find(item => item.id === id);
    if (!row) return;
    const targetIds = genderRowIds(rows, row);
    setBusy(true);
    setMessage(`Saving ${genderLabel(gender)}...`);
    try {
      // A renamed character must be saved before applying the gender to all of its lines.
      if (Object.values(drafts).some(draft => draft.speaker !== undefined)) {
        await persistDrafts();
      }
      const data = await trackGenderWrite(
        send(
          `/api/projects/${projectId}/gender`,
          "PUT",
          { segment_id: id, gender },
        ),
      );
      onUpdated(data.segments);
      setDrafts(current => clearGenderDrafts(current, targetIds));
      const changed = Array.isArray(data.changed) ? data.changed.length : 0;
      setMessage(
        changed
          ? `${genderLabel(gender)}. Updated ${changed} ${changed === 1 ? "line" : "lines"}; old clips with another voice were cleared. Generate voices before rendering.`
          : `${genderLabel(gender)}.`
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function send(
    url: string,
    method: string,
    body?: unknown
  ) {
    const response = await fetch(`${API}${url}`, {
      method,
      headers: body
        ? { "Content-Type": "application/json" }
        : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.detail || "Request failed");
    }

    return data;
  }

  async function suggestKhmer(row: SubtitleSegment) {
    setTranslationSuggestion(undefined);
    if (drafts[row.id]?.original !== undefined || drafts[row.id]?.speaker !== undefined) {
      setMessage("Save your Chinese dialogue and speaker edits to use them in the suggestion.");
      return;
    }
    setBusy(true);
    setMessage("Preparing a Khmer suggestion from the scene…");
    try {
      const saved = segments.find(segment => segment.id === row.id);
      const suggestion: TranslationSuggestion = await send(
        `/api/projects/${projectId}/translate-local-preview/${encodeURIComponent(row.id)}?source=${sourceLanguage}`,
        "POST",
      );
      if (suggestion.original !== row.original.trim() || suggestion.speaker !== (row.speaker ?? "")
        || suggestion.current !== (saved?.translated?.trim() ?? "")) {
        throw new Error("The saved subtitle changed. Open the latest subtitles and try again.");
      }
      if (suggestion.suggestion === row.translated?.trim()) {
        setMessage("The local model returned the same Khmer wording.");
      } else {
        setTranslationSuggestion(suggestion);
        setMessage("");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function transcribe() {
    if (rows.length > 0) {
      const confirmed = window.confirm(
        "Transcribing again will replace your current subtitles. Continue?"
      );
      if (!confirmed) return;
    }

    setBusy(true);
    setMessage("Analyzing Chinese dialogue. This may take some time...");

    try {
      const data = await send(
        `/api/projects/${projectId}/transcribe?model_size=${model}`,
        "POST"
      );

      onUpdated(data.segments);
      setDrafts({});
      setMessage(`Created ${data.segments.length} Chinese subtitles.`);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }





  // Translate only subtitles missing Khmer text.
  // Do not overwrite existing translations or voice clips.

  // Gemini: translate up to 100 missing lines per click.
  // Save each completed batch to avoid losing progress.

  async function translateKhmer() {
    if (!rows.some((row) => String(row.original ?? "").trim())) {
      setMessage("Transcribe Chinese dialogue first.");
      return;
    }

    const MAX_LINES = 1000;
    const BATCH_SIZE = 8;

    let processed = 0;
    let saved = 0;
    let skippedCount = 0;
    let skippedOffset = 0;
    let consecutiveSkips = 0;

    const skippedLines: number[] = [];
    let latestRows: SubtitleSegment[] = rows;

    setBusy(true);
    setMessage("Gemini translation: starting 1000-line batch...");

    try {
      while (processed < MAX_LINES) {
        const limit = Math.min(
          BATCH_SIZE,
          MAX_LINES - processed
        );

        const preview = await send(
          `/api/projects/${projectId}/gemini-translate-preview`,
          "POST",
          {
            source: sourceLanguage,
            mode: "missing",
            limit,
            offset: skippedOffset,
          }
        );

        const suggestions = (preview.suggestions ?? []) as Array<{
          index: number;
          original: string;
          current: string;
          suggestion: string;
        }>;

        const skipped = (preview.skipped ?? []) as Array<{
          index: number;
          reason: string;
        }>;

        const checked = suggestions.length + skipped.length;

        if (checked === 0) break;

        let applied = 0;

        if (suggestions.length > 0) {
          const result = await send(
            `/api/projects/${projectId}/gemini-translate-apply`,
            "POST",
            {
              items: suggestions.map((item) => ({
                index: item.index,
                original: item.original,
                current: item.current,
                suggestion: item.suggestion,
              })),
            }
          );

          if (!Array.isArray(result.segments)) {
            throw new Error(
              "Gemini translations could not be saved."
            );
          }

          latestRows = result.segments as SubtitleSegment[];
          applied = Number(result.applied ?? 0);

          if (applied === 0) {
            throw new Error(
              "No translations were saved. "
              + "Review the Chinese subtitles."
            );
          }

          saved += applied;
          onUpdated(latestRows);
        }

        processed += checked;
        skippedCount += skipped.length;

        for (const item of skipped) {
          skippedLines.push(item.index + 1);
        }

        // After saving valid lines, unresolved lines
        // remain in the missing list. Skip past them.
        skippedOffset += skipped.length;

        consecutiveSkips = suggestions.length > 0
          ? 0
          : consecutiveSkips + skipped.length;

        const remaining = latestRows.filter(
          (row) =>
            String(row.original ?? "").trim() &&
            !String(row.translated ?? "").trim()
        ).length;

        setMessage(
          `Gemini: ${processed}/${MAX_LINES} checked · ` +
          `${saved} saved · ${skippedCount} need review · ` +
          `${remaining} untranslated in the movie.`
        );

        if (
          remaining === 0 ||
          consecutiveSkips >= 24
        ) {
          break;
        }

        if (processed < MAX_LINES) {
          await new Promise<void>((resolve) =>
            setTimeout(resolve, 1500)
          );
        }
      }

      const remaining = latestRows.filter(
        (row) =>
          String(row.original ?? "").trim() &&
          !String(row.translated ?? "").trim()
      ).length;

      const sample = skippedLines.slice(0, 10).join(", ");

      setMessage(
        `${saved} Khmer translations saved. ` +
        `${remaining} untranslated lines remain. ` +
        (skippedCount
          ? `${skippedCount} need review` +
            (sample ? ` (lines ${sample}). ` : ". ")
          : "") +
        (consecutiveSkips >= 24
          ? "Stopped because too many consecutive lines failed."
          : "You can continue with the next batch.")
      );

    } catch (error) {
      setMessage(
        `Stopped after saving ${saved} translations. ` +
        (error instanceof Error
          ? error.message
          : String(error)) +
        " Completed batches remain saved."
      );
    } finally {
      setBusy(false);
    }
  }

  async function generateKhmerVoiceBatch() {
    setBusy(true);
    setMessage("Preparing Khmer voice generation...");

    try {
      if (Object.keys(drafts).length) {
        setMessage("Saving subtitle and character voice changes...");
        await persistDrafts();
      }

      setMessage("Generating Khmer voices from saved subtitles...");
      const result = await generateKhmerVoices(projectId, { video }, onUpdated, setMessage);

      setMessage(voiceBatchMessage(result));
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : String(error)
      );
    } finally {
      setBusy(false);
    }
  }

  async function persistDrafts() {
    const data = await send(
      `/api/projects/${projectId}/segments`,
      "PUT",
      { segments: rows }
    );

    onUpdated(data.segments);
    setDrafts({});
  }

  async function saveDrafts() {
    setBusy(true);
    try {
      await persistDrafts();
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    try {
      await saveDrafts();
      setMessage("Subtitle changes saved.");
    } catch (error) {
      setMessage(String(error));
    }
  }

  return (
    <section className="mx-0 my-4 rounded-[18px] border border-[rgba(139,92,246,0.26)] p-5 shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(34,211,238,0.1),transparent_65%),radial-gradient(480px_260px_at_0%_100%,rgba(139,92,246,0.12),transparent_65%),rgba(13,22,40,0.78)] max-[640px]:rounded-[15px] max-[640px]:p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-5">
        <div>
          <h3 className="mt-0 mb-1 w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_65%,#67e8f9)] bg-clip-text text-[17px] font-bold tracking-[-0.015em] text-transparent">AI Speech & Subtitle Editor</h3>
          <p className="m-0 text-xs text-muted">Detect Chinese speech, then edit Khmer translations and each character's gender voice.</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            className={SUBTITLE_ACTION}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="tiny">Tiny · Faster</option>
            <option value="base">Base · Balanced</option>
            <option value="small">Small · More accurate</option>
          </select>

          <button className={SPECIAL_COOL} onClick={transcribe} disabled={!video || busy || translating}>
            <Languages size={16} />
            Transcribe Chinese
          </button>


          <select
            className={SUBTITLE_ACTION}
            value={sourceLanguage}
            onChange={(event) =>
              setSourceLanguage(event.target.value)
            }
            aria-label="Chinese source language"
            disabled={busy || translating}
          >
            <option value="zho_Hant">
              Chinese Traditional
            </option>
            <option value="zho_Hans">
              Chinese Simplified
            </option>
          </select>

          <LocalTranslateButton
            projectId={projectId} video={video} source={sourceLanguage} rows={rows}
            running={translating} disabled={busy || !rows.length}
            hasDrafts={Object.keys(drafts).length > 0} saveDrafts={saveDrafts}
            onRunning={setTranslating} onTranslated={onTranslated}
          />
<span style={{ display: "none" }}>
<button
            type="button"
            onClick={translateKhmer}
            disabled={!rows.length || busy || translating}
          >
            ✦ Translate Next 1000 with Gemini
          </button>
</span>


          <button
            type="button"
            className={SPECIAL_AI}
            onClick={generateKhmerVoiceBatch}
            disabled={
              busy || translating ||
              !rows.some((row) =>
                String(row.translated ?? "").trim()
              )
            }
          >
            Generate Next 100 Khmer Voices
          </button>


          <button
            className={`${SUBTITLE_ACTION} enabled:hover:-translate-y-px enabled:hover:border-[rgba(94,234,212,0.5)] enabled:hover:bg-[linear-gradient(120deg,rgba(45,212,191,0.22),rgba(56,189,248,0.18))] enabled:hover:shadow-[0_8px_20px_rgba(45,212,191,0.2)]`}
            onClick={save}
            disabled={!Object.keys(drafts).length || busy || translating}
          >
            <Save size={16} />
            Save Subtitles
          </button>

          {rows.length > 0 && (
            <a
              className={SUBTITLE_ACTION}
              href={`${API}/api/projects/${projectId}/subtitles.srt`}
              target="_blank"
              rel="noreferrer"
            >
              <Download size={16} /> SRT
            </a>
          )}
        </div>
      </div>

      {message && (
        <div className="mt-[15px] rounded-[11px] border border-[rgba(139,92,246,0.28)] bg-[linear-gradient(105deg,rgba(30,45,72,0.7),rgba(124,92,255,0.08))] px-3.5 py-[13px] text-[13px] text-[#cbd7ee]" role="status">{message}</div>
      )}

      {rows.length === 0 ? (
        <div className="mt-[15px] rounded-[11px] border border-[rgba(139,92,246,0.28)] bg-[linear-gradient(105deg,rgba(30,45,72,0.7),rgba(124,92,255,0.08))] px-3.5 py-[13px] text-[13px] text-[#cbd7ee]">
          {video ? 'Click “Transcribe Chinese” to create the source subtitles.' : 'Upload a video, then click “Transcribe Chinese”.'}
        </div>
      ) : (
        <>
          <DialoguePages rows={rows} label="Subtitle pages">{pageRows => (
            <div className="mx-0 my-5 overflow-x-auto rounded-[13px] border border-line">
              <div className="grid min-w-[940px] grid-cols-[150px_135px_190px_minmax(200px,1fr)_minmax(220px,1.1fr)] items-start gap-2.5 border-b border-line bg-[linear-gradient(100deg,rgba(139,92,246,0.2),rgba(34,211,238,0.12))] p-2.5 text-[11px] font-semibold tracking-[0.02em] text-[#d6def2]">
                <span>Time</span>
                <span>Speaker</span>
                <span>Character / AI Voice</span>
                <span>Chinese Dialogue</span>
                <span>Khmer Translation</span>
              </div>

              {pageRows.map(row => {
                const suggestion = translationSuggestion?.segment_id === String(row.id)
                  && translationSuggestion.original === row.original?.trim()
                  && translationSuggestion.speaker === (row.speaker ?? "")
                  ? translationSuggestion.suggestion : undefined;
                return (
                  <div
                    className={`${ROW_GRID} border-b border-line transition-[background] duration-150 last:border-b-0 hover:bg-[linear-gradient(100deg,rgba(139,92,246,0.08),rgba(34,211,238,0.04))] focus-within:bg-[rgba(139,92,246,0.06)]`}
                    key={row.id}
                  >
                    <div className="flex flex-col gap-1.5">
                      <input
                        className={ROW_INPUT}
                        type="number"
                        disabled={busy}
                        step="0.01"
                        value={row.start}
                        onChange={(event) =>
                          edit(
                            row.id,
                            "start",
                            Number(event.target.value)
                          )
                        }
                      />
                      <input
                        className={ROW_INPUT}
                        type="number"
                        disabled={busy}
                        step="0.01"
                        value={row.end}
                        onChange={(event) =>
                          edit(
                            row.id,
                            "end",
                            Number(event.target.value)
                          )
                        }
                      />
                    </div>

                    <input
                      className={ROW_INPUT}
                      disabled={busy}
                      value={row.speaker}
                      onChange={(event) =>
                        edit(row.id, "speaker", event.target.value)
                      }
                    />

                    <select
                      className={ROW_GENDER}
                      aria-label={`AI voice for ${row.speaker || "Speaker 1"}`}
                      title="The AI voice is chosen automatically from the character gender. Changing a named character changes all of their lines. Voice changes save immediately."
                      disabled={busy}
                      value={genderForRow(row)}
                      onChange={(event) => {
                        const gender = event.target.value;
                        if (gender) void changeGender(row.id, gender);
                      }}
                    >
                      {GENDER_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>

                    <textarea
                      className={`${ROW_INPUT} min-h-[74px] resize-y`}
                      disabled={busy}
                      value={row.original}
                      onChange={(event) =>
                        edit(row.id, "original", event.target.value)
                      }
                    />

                    <div>
                      <textarea
                        className={`${ROW_INPUT} min-h-[74px] resize-y`}
                        lang="km"
                        disabled={busy}
                        value={row.translated}
                        placeholder="Enter Khmer translation..."
                        onChange={(event) => edit(row.id, "translated", event.target.value)}
                      />
                      {suggestion ? (
                        <>
                          <p className="rounded-lg border border-line bg-[rgba(30,45,72,0.65)] px-2.5 py-2 [overflow-wrap:anywhere]" lang="km">{suggestion}</p>
                          <button type="button" className={TRANSLATION_BUTTON} disabled={busy || translating} onClick={() => {
                            edit(row.id, "translated", suggestion);
                            setTranslationSuggestion(undefined);
                            setMessage("Suggestion added. Click Save Subtitles to keep it.");
                          }}>Use suggestion</button>
                          <button type="button" className={TRANSLATION_BUTTON} disabled={busy} onClick={() => setTranslationSuggestion(undefined)}>Dismiss</button>
                        </>
                      ) : (
                        <button type="button" className={TRANSLATION_BUTTON} disabled={busy || translating || !row.original?.trim()}
                          onClick={() => void suggestKhmer(row)}>Suggest Khmer</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

          )}</DialoguePages>

          <p className="mt-1 text-xs text-muted">
            {rows.length} dialogue segments
          </p>
        </>
      )}
    </section>
  );
}
