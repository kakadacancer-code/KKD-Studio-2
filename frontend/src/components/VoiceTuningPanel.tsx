import DialoguePages from "./DialoguePages";
import { useState } from "react";
import { Headphones, RefreshCw, SlidersHorizontal } from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import "./VoiceTuningPanel.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

type TunedSegment = SubtitleSegment & {
  audio?: string | null;
  dub_seconds?: number | null;
  tts_rate?: number;
};

type Settings = {
  voice: string;
  rate: number;
};

type Props = {
  projectId: string;
  segments: SubtitleSegment[];
  onUpdated: (segments: SubtitleSegment[]) => void;
};

const VOICES = [
  { value: "km-KH-PisethNeural", label: "Piseth — Male" },
  { value: "km-KH-SreymomNeural", label: "Sreymom — Female" },
];

export default function VoiceTuningPanel({
  projectId,
  segments,
  onUpdated,
}: Props) {
  const [drafts, setDrafts] = useState<Record<string, Settings>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [showProblems, setShowProblems] = useState(false);

  // KKD_MANUAL_VOICE_EDITOR_V1
  const [editingId, setEditingId] = useState<string | null>(null);

  const [lineEdits, setLineEdits] = useState<
    Record<string, { text: string; end: string }>
  >({});


  const rows = segments as TunedSegment[];

  function existing(row: TunedSegment): Settings {
    return {
      voice: row.voice || "km-KH-PisethNeural",
      rate: row.tts_rate ?? 0,
    };
  }

  function settingsFor(row: TunedSegment): Settings {
    return drafts[row.id] ?? existing(row);
  }

  function change(
    row: TunedSegment,
    field: keyof Settings,
    value: string | number
  ) {
    setDrafts((previous) => ({
      ...previous,
      [row.id]: {
        ...previous[row.id],
        ...(
          previous[row.id]
            ? {}
            : existing(row)
        ),
        [field]: value,
      } as Settings,
    }));
  }

  function statusFor(row: TunedSegment) {
    if (!row.translated?.trim()) {
      return "Needs Khmer translation";
    }

    if (!row.audio) {
      return "Voice not generated";
    }

    const selected = settingsFor(row);
    const saved = existing(row);

    if (
      selected.voice !== saved.voice ||
      selected.rate !== saved.rate
    ) {
      return "Regenerate to apply changes";
    }

    const windowSeconds = row.end - row.start;
    const voiceSeconds = row.dub_seconds ?? 0;

    if (windowSeconds <= 0) {
      return "Invalid dialogue timing";
    }

    if (voiceSeconds <= 0) {
      return "Voice duration unknown";
    }

    if (voiceSeconds / windowSeconds > 1.35) {
      return "Too long — shorten text or extend timing";
    }

    if (voiceSeconds > windowSeconds) {
      return "Needs tempo adjustment on export";
    }

    return "Ready to review";
  }

  async function regenerate(row: TunedSegment) {
    const selected = settingsFor(row);

    setBusyId(row.id);
    setMessage(`Generating Khmer audio for ${row.speaker}...`);

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/dub-line/` +
          encodeURIComponent(row.id),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(selected),
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof result.detail === "string"
            ? result.detail
            : "Voice generation failed"
        );
      }


      // Fit the newly generated voice automatically.
      const fitResponse = await fetch(
        `${API}/api/projects/${projectId}/fit-voices/${encodeURIComponent(row.id)}`,
        { method: "POST" }
      );

      const fitResult = await fitResponse.json();

      if (!fitResponse.ok) {
        onUpdated(result.segments);
        throw new Error(
          "Voice saved, but fitting failed: " +
          (fitResult.detail || "Unknown error")
        );
      }

      onUpdated(fitResult.segments ?? result.segments);

      const fitWarning = fitResult.needs_edit?.length
        ? "Voice still needs a shorter Khmer translation."
        : fitResult.errors?.length
          ? `Voice fit error: ${fitResult.errors[0].error}`
          : "";


      setDrafts((previous) => {
        const next = { ...previous };
        delete next[row.id];
        return next;
      });

      setMessage(
        fitWarning ||
        `Updated and fitted ${row.speaker}'s Khmer voice.`
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusyId(null);
    }
  }


  async function autoFit(row: TunedSegment) {
    setBusyId(row.id);
    setMessage("Fitting Khmer voice to dialogue timing...");

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/fit-voices/${encodeURIComponent(row.id)}`,
        { method: "POST" }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.detail || "Auto Fit failed");
      }

      onUpdated(result.segments);

      setMessage(
        `${result.message} (${result.speed}x speed)`
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      setBusyId(null);
    }
  }



  function editValue(row: TunedSegment) {
    return lineEdits[row.id] ?? {
      text: row.translated ?? "",
      end: String(row.end),
    };
  }

  function updateEdit(
    row: TunedSegment,
    field: "text" | "end",
    value: string
  ) {
    setLineEdits((previous) => ({
      ...previous,
      [row.id]: {
        ...(
          previous[row.id] ?? {
            text: row.translated ?? "",
            end: String(row.end),
          }
        ),
        [field]: value,
      },
    }));
  }

  async function saveLineEdit(row: TunedSegment) {
    const draft = editValue(row);
    const text = draft.text.trim();
    const end = Number(draft.end);

    if (!text) {
      setMessage("Please enter a Khmer translation.");
      return;
    }

    if (!/[ក-៿]/.test(text)) {
      setMessage("The translation must contain Khmer text.");
      return;
    }

    if (!Number.isFinite(end) || end <= row.start) {
      setMessage("End time must be after the dialogue start.");
      return;
    }

    setBusyId(row.id);
    setMessage("Saving edited Khmer dialogue...");

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}`
      );

      if (!response.ok) {
        throw new Error("Could not load the project.");
      }

      const project = await response.json();

      const all = project.segments as TunedSegment[];

      if (!Array.isArray(all)) {
        throw new Error("Project subtitles are missing.");
      }

      const savedRow = all.find(
        (item) => item.id === row.id
      );

      if (!savedRow) {
        throw new Error("Dialogue not found.");
      }

      const endChanged =
        Math.abs(end - savedRow.end) > 0.001;

      if (endChanged) {
        const duration = Number(project.duration);

        if (!Number.isFinite(duration) || duration <= 0) {
          throw new Error("Movie duration is unknown.");
        }

        const later = all
          .filter(
            (item) =>
              item.id !== row.id &&
              item.start > savedRow.start + 0.001
          )
          .map((item) => item.start);

        const maxEnd = Math.min(
          duration,
          ...later
        );

        if (end > maxEnd + 0.001) {
          throw new Error(
            `End time cannot exceed ${maxEnd.toFixed(2)}s. ` +
            "Shorten the Khmer sentence or increase speaking speed."
          );
        }
      }

      const changedText =
        text !== (savedRow.translated ?? "").trim();

      const updated = all.map((item) => {
        if (item.id !== row.id) return item;

        return {
          ...item,
          translated: text,
          end,
          ...(changedText
            ? {
                audio: null,
                tts_key: null,
                dub_seconds: null,
                fit_speed: null,
              }
            : {}),
        };
      });

      const save = await fetch(
        `${API}/api/projects/${projectId}/segments`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            segments: updated,
          }),
        }
      );

      const result = await save.json();

      if (!save.ok) {
        throw new Error(
          typeof result.detail === "string"
            ? result.detail
            : "Could not save dialogue."
        );
      }

      onUpdated(result.segments ?? updated);

      setLineEdits((previous) => {
        const next = { ...previous };
        delete next[row.id];
        return next;
      });

      setEditingId(null);

      setMessage(
        changedText
          ? "Saved! Now click Regenerate This Line."
          : "Dialogue timing saved."
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : String(error)
      );
    } finally {
      setBusyId(null);
    }
  }


  // KKD_FIX_ALL_VOICES_V1
  async function fixAllVoices() {
    setBusyId("__all__");
    setMessage("Checking and fitting Khmer voice files...");

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/fit-voices`,
        { method: "POST" }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Voice fitting failed"
        );
      }

      onUpdated(data.segments);

      const fixed = data.fixed?.length ?? 0;
      const needsEdit = data.needs_edit?.length ?? 0;
      const errors = data.errors?.length ?? 0;

      setMessage(
        `Fitted ${fixed} voices. ` +
        `${needsEdit} need shorter Khmer text. ` +
        `${errors} have file or timing errors.`
      );

      if (errors) {
        console.error("Voice fitting errors:", data.errors);
      }

      if (needsEdit) {
        console.warn(
          "Voices requiring manual changes:",
          data.needs_edit
        );
      }
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : String(error)
      );
    } finally {
      setBusyId(null);
    }
  }

  const visible = showProblems
    ? rows.filter((row) => statusFor(row) !== "Ready to review")
    : rows;

  return (
    <section className="kkd-voice-tuning">
      <div className="kkd-voice-heading">
        <div>
          <h3>
            <SlidersHorizontal size={20} />
            Khmer Voice Tuning
          </h3>
          <p>
            Choose each character's voice and speaking speed,
            then regenerate only the selected dialogue.
          </p>
        </div>

        <label className="kkd-voice-filter">
          <input
            type="checkbox"
            checked={showProblems}
            onChange={(event) =>
              setShowProblems(event.target.checked)
            }
          />
          Show lines needing attention
        </label>
      </div>

      {!rows.length && (
        <p className="kkd-voice-empty">
          Transcribe and translate a video first.
        </p>
      )}


      <div className="kkd-voice-bulk-fix">
        <button
          type="button"
          disabled={busyId !== null}
          onClick={() => void fixAllVoices()}
        >
          {busyId === "__all__"
            ? "Fitting voices..."
            : "✓ Fix All Too Long Voices"}
        </button>
      </div>

      <DialoguePages key={String(showProblems)} rows={visible} label="Voice tuning pages">{(pageRows, offset) => (
        <div className="kkd-voice-list">
          {pageRows.map((row, index) => {
            const chosen = settingsFor(row);
            const state = statusFor(row);
            const windowSeconds = Math.max(0, row.end - row.start);
            const voiceSeconds = row.dub_seconds ?? 0;

            const validAudio =
              row.audio?.startsWith(
                `/media/${projectId}/voices/`
              ) ?? false;

            return (
              <article className="kkd-voice-card" key={row.id}>
                <div className="kkd-voice-card-top">
                  <strong>
                    {row.speaker || "Speaker 1"}
                    {" · "}Line {offset + index + 1}
                  </strong>

                  <span
                    className={
                      state === "Ready to review"
                        ? "kkd-voice-ready"
                        : "kkd-voice-warning"
                    }
                  >
                    {state}
                  </span>
                </div>

                <p className="kkd-voice-original">
                  {row.original}
                </p>

                <p className="kkd-voice-khmer">
                  {row.translated ||
                    "No Khmer translation available"}
                </p>


                {/* Manual Khmer dialogue editor */}
                <div className="kkd-line-edit-toggle">
                  <button
                    type="button"
                    onClick={() =>
                      setEditingId(
                        editingId === row.id ? null : row.id
                      )
                    }
                  >
                    ✎ Edit Khmer & Timing
                  </button>
                </div>

                {editingId === row.id && (
                  <div className="kkd-line-edit-panel">
                    <label>
                      Edit Khmer translation
                      <textarea
                        rows={3}
                        value={editValue(row).text}
                        onChange={(event) =>
                          updateEdit(
                            row,
                            "text",
                            event.target.value
                          )
                        }
                      />
                    </label>

                    <div className="kkd-line-edit-times">
                      <label>
                        Start (locked)
                        <input
                          type="number"
                          value={row.start}
                          readOnly
                        />
                      </label>

                      <label>
                        End (seconds)
                        <input
                          type="number"
                          min={row.start + 0.1}
                          step="0.01"
                          value={editValue(row).end}
                          onChange={(event) =>
                            updateEdit(
                              row,
                              "end",
                              event.target.value
                            )
                          }
                        />
                      </label>
                    </div>

                    <p>
                      Keep the start time matched to the
                      original Chinese dialogue. Extending
                      the end is allowed only before the
                      next dialogue or movie end.
                    </p>

                    <button
                      type="button"
                      className="kkd-line-save"
                      disabled={busyId !== null}
                      onClick={() => saveLineEdit(row)}
                    >
                      {busyId === row.id
                        ? "Saving..."
                        : "Save Khmer & Timing"}
                    </button>
                  </div>
                )}

                <div className="kkd-voice-metrics">
                  <span>Start: {row.start.toFixed(2)}s</span>
                  <span>End: {row.end.toFixed(2)}s</span>
                  <span>Window: {windowSeconds.toFixed(2)}s</span>
                  <span>Voice: {voiceSeconds.toFixed(2)}s</span>
                </div>

                <div className="kkd-voice-controls">
                  <label>
                    Character voice
                    <select
                      value={chosen.voice}
                      disabled={busyId !== null}
                      onChange={(event) =>
                        change(row, "voice", event.target.value)
                      }
                    >
                      {VOICES.map((voice) => (
                        <option
                          key={voice.value}
                          value={voice.value}
                        >
                          {voice.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label>
                    Speaking speed: {chosen.rate > 0 ? "+" : ""}
                    {chosen.rate}%
                    <input
                      type="range"
                      min={-20}
                      max={20}
                      step={5}
                      value={chosen.rate}
                      disabled={busyId !== null}
                      onChange={(event) =>
                        change(
                          row,
                          "rate",
                          Number(event.target.value)
                        )
                      }
                    />
                  </label>

                  <button
                    onClick={() => regenerate(row)}
                    disabled={
                      busyId !== null ||
                      !row.translated?.trim()
                    }
                  >
                    <RefreshCw size={15} />
                    {busyId === row.id
                      ? "Generating..."
                      : "Regenerate This Line"}
                  </button>




                  {Boolean(row.audio) &&
                    (row.dub_seconds ?? 0) > row.end - row.start + 0.04 && (
                      <button
                        type="button"
                        className="kkd-voice-auto-fit"
                        disabled={busyId !== null}
                        onClick={() => autoFit(row)}
                      >
                        Auto Fit Voice
                      </button>
                    )}
                </div>

                {validAudio && (
                  <div className="kkd-voice-audio">
                    <Headphones size={16} />
                    <audio
                      key={row.audio}
                      controls
                      preload="none"
                      src={`${API}${row.audio}`}
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>

      )}</DialoguePages>

      {message && (
        <p className="kkd-voice-message">{message}</p>
      )}

      <p className="kkd-voice-note">
        Save changes in Subtitle Editor before generating.
        Generate all bulk voices first, then fine-tune
        individual lines. The bulk generator may overwrite
        your per-line speed or voice selections.
      </p>
    </section>
  );
}
