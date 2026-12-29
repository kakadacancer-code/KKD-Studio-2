import DialoguePages from "./DialoguePages";
import LocalTranslateButton from "./LocalTranslateButton";
import type { TranslationChange } from "./localTranslationClient";
import { generateKhmerVoices, voiceBatchMessage } from "./khmerVoiceClient";

import { useMemo, useState } from "react";
import { Languages, Save, Download } from "lucide-react";
import "./SubtitleEditor.css";

export type SubtitleSegment = {
  id: string;
  start: number;
  end: number;
  original: string;
  translated: string;
  speaker: string;
  voice: string;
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
    setMessage("Generating Khmer voices from saved subtitles...");

    try {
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

  async function saveDrafts() {
    setBusy(true);
    try {
      const data = await send(
        `/api/projects/${projectId}/segments`,
        "PUT",
        { segments: rows }
      );

      onUpdated(data.segments);
      setDrafts({});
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
    <section className="subtitle-editor">
      <div className="subtitle-toolbar">
        <div>
          <h3>AI Speech & Subtitle Editor</h3>
          <p>Detect Chinese speech, then edit Khmer translations.</p>
        </div>

        <div className="subtitle-actions">
          <select
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="tiny">Tiny · Faster</option>
            <option value="base">Base · Balanced</option>
            <option value="small">Small · More accurate</option>
          </select>

          <button onClick={transcribe} disabled={!video || busy || translating}>
            <Languages size={16} />
            Transcribe Chinese
          </button>


          <select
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


          <button onClick={save} disabled={!Object.keys(drafts).length || busy || translating}>
            <Save size={16} />
            Save Subtitles
          </button>

          {rows.length > 0 && (
            <a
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
        <div className="subtitle-message" role="status">{message}</div>
      )}

      {rows.length === 0 ? (
        <div className="subtitle-empty">
          {video ? 'Click “Transcribe Chinese” to create the source subtitles.' : 'Upload a video, then click “Transcribe Chinese”.'}
        </div>
      ) : (
        <>
          <DialoguePages rows={rows} label="Subtitle pages">{pageRows => (
            <div className="subtitle-table">
              <div className="subtitle-table-head">
                <span>Time</span>
                <span>Speaker</span>
                <span>Chinese Dialogue</span>
                <span>Khmer Translation</span>
              </div>

              {pageRows.map(row => {
                const suggestion = translationSuggestion?.segment_id === String(row.id)
                  && translationSuggestion.original === row.original?.trim()
                  && translationSuggestion.speaker === (row.speaker ?? "")
                  ? translationSuggestion.suggestion : undefined;
                return (
                  <div className="subtitle-row" key={row.id}>
                    <div className="subtitle-time">
                      <input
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
                      disabled={busy}
                      value={row.speaker}
                      onChange={(event) =>
                        edit(row.id, "speaker", event.target.value)
                      }
                    />

                    <textarea
                      disabled={busy}
                      value={row.original}
                      onChange={(event) =>
                        edit(row.id, "original", event.target.value)
                      }
                    />

                    <div className="subtitle-translation">
                      <textarea
                        lang="km"
                        disabled={busy}
                        value={row.translated}
                        placeholder="Enter Khmer translation..."
                        onChange={(event) => edit(row.id, "translated", event.target.value)}
                      />
                      {suggestion ? (
                        <>
                          <p lang="km">{suggestion}</p>
                          <button type="button" disabled={busy || translating} onClick={() => {
                            edit(row.id, "translated", suggestion);
                            setTranslationSuggestion(undefined);
                            setMessage("Suggestion added. Click Save Subtitles to keep it.");
                          }}>Use suggestion</button>
                          <button type="button" disabled={busy} onClick={() => setTranslationSuggestion(undefined)}>Dismiss</button>
                        </>
                      ) : (
                        <button type="button" disabled={busy || translating || !row.original?.trim()}
                          onClick={() => void suggestKhmer(row)}>Suggest Khmer</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

          )}</DialoguePages>

          <p className="subtitle-count">
            {rows.length} dialogue segments
          </p>
        </>
      )}
    </section>
  );
}
