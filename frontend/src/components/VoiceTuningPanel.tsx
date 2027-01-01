import DialoguePages from "./DialoguePages";
import { useState } from "react";
import { Headphones, RefreshCw, SlidersHorizontal } from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import {
  GENDER_OPTIONS,
  genderForRow,
  genderLabel,
  genderRowIds,
  trackGenderWrite,
  voiceForGender,
} from "./voiceGender";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const VOICE_PANEL =
  "mt-[18px] rounded-[18px] border border-[rgba(139,92,246,0.26)] p-5 text-text shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(34,211,238,0.1),transparent_65%),radial-gradient(460px_240px_at_0%_100%,rgba(139,92,246,0.12),transparent_65%),rgba(13,22,40,0.78)] max-[640px]:rounded-[15px] max-[640px]:p-3.5";

const VOICE_HEADING =
  "mx-0 mt-0 mb-1 flex w-fit items-center gap-2.5 bg-[linear-gradient(105deg,#fff,#c4b5fd_62%,#67e8f9)] bg-clip-text text-[17px] font-bold tracking-[-0.015em] text-transparent [&_svg]:box-content [&_svg]:rounded-[9px] [&_svg]:border [&_svg]:border-[rgba(167,139,250,0.42)] [&_svg]:bg-[linear-gradient(135deg,rgba(139,92,246,0.62),rgba(34,211,238,0.42))] [&_svg]:p-1.5 [&_svg]:text-white [&_svg]:shadow-[0_0_18px_rgba(124,92,255,0.28)]";

const VOICE_MUTED = "text-[13px] leading-[1.6] text-muted";

const VOICE_FILTER =
  "flex cursor-pointer items-center gap-2 rounded-[10px] border border-line bg-white/[0.035] px-[11px] py-2 text-xs text-[#c4d0e5] transition-[border-color,box-shadow,background] duration-200 hover:border-[rgba(125,211,252,0.45)] hover:bg-[rgba(139,92,246,0.1)] [&_input]:accent-[#22d3ee]";

const VOICE_CARD =
  "rounded-[14px] border border-line bg-[rgba(25,38,61,0.66)] p-4 transition-[transform,border-color,box-shadow] duration-[220ms] ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.38)] hover:shadow-[0_12px_28px_rgba(2,6,18,0.34),0_0_22px_rgba(124,92,255,0.12)]";

const VOICE_BADGE =
  "rounded-full border px-[9px] py-[5px] text-[11px] font-semibold";

const VOICE_READY =
  `${VOICE_BADGE} border-[rgba(52,211,153,0.28)] bg-[rgba(52,211,153,0.14)] text-[#86efac] shadow-[0_0_14px_rgba(52,211,153,0.18)]`;

const VOICE_WARNING =
  `${VOICE_BADGE} border-[rgba(251,191,36,0.28)] bg-[rgba(251,191,36,0.12)] text-[#fcd9a4] shadow-[0_0_14px_rgba(251,191,36,0.16)]`;

const VOICE_ACTION_BASE =
  "relative isolate flex cursor-pointer items-center gap-2 overflow-hidden rounded-[10px] border px-[13px] py-2.5 text-xs font-semibold text-white transition-[transform,box-shadow,filter] duration-200 ease-spring disabled:animate-none disabled:opacity-50 enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_12px_26px_rgba(99,102,241,0.4),0_0_20px_rgba(34,211,238,0.24)]";

const VOICE_ACTION =
  `${VOICE_ACTION_BASE} border-[rgba(210,224,255,0.4)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] shadow-[0_8px_20px_rgba(99,102,241,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite]`;

const VOICE_AUTO_FIT =
  `${VOICE_ACTION_BASE} border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] shadow-[0_8px_20px_rgba(45,212,191,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite]`;

const VOICE_BULK_BUTTON =
  "relative isolate cursor-pointer overflow-hidden rounded-[10px] border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] px-4 py-2.5 text-xs font-semibold text-white shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_5.6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5s_ease-in-out_infinite] before:content-[''] disabled:cursor-wait disabled:opacity-50 disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:saturate-[1.08] enabled:hover:shadow-[0_12px_30px_rgba(45,212,191,0.4),0_0_24px_rgba(56,189,248,0.26)]";

const VOICE_LINE_INPUT =
  "w-full rounded-[9px] border border-line-strong bg-[rgba(7,13,25,0.72)] px-3 py-[11px] text-text outline-none [font:inherit] focus:border-[rgba(124,92,255,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.14)]";

const VOICE_LABEL = "grid gap-[7px] text-xs text-[#b9c8e0]";

type TunedSegment = SubtitleSegment & {
  audio?: string | null;
  dub_seconds?: number | null;
  tts_rate?: number;
};

type Settings = {
  gender: string;
  rate: number;
};

type Props = {
  projectId: string;
  segments: SubtitleSegment[];
  onUpdated: (segments: SubtitleSegment[]) => void;
};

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
      gender: genderForRow(row),
      rate: row.tts_rate ?? 0,
    };
  }

  function settingsFor(row: TunedSegment): Settings {
    return drafts[row.id] ?? existing(row);
  }

  function affectedRows(row: TunedSegment) {
    const ids = new Set(genderRowIds(rows, row));
    return rows.filter(target => ids.has(target.id));
  }

  function clearDrafts(row: TunedSegment) {
    const ids = new Set(affectedRows(row).map(target => target.id));
    setDrafts((previous) => {
      const next = { ...previous };
      for (const id of ids) delete next[id];
      return next;
    });
  }

  function change(
    row: TunedSegment,
    field: keyof Settings,
    value: string | number
  ) {
    setDrafts((previous) => {
      const next = { ...previous };
      next[row.id] = {
        ...(previous[row.id] ?? existing(row)),
        [field]: value,
      } as Settings;
      return next;
    });
  }

  async function changeGender(row: TunedSegment, gender: string) {
    const targets = affectedRows(row);
    const targetIds = targets.map(target => target.id);
    const previousDrafts = { ...drafts };

    setDrafts(previous => {
      const next = { ...previous };
      for (const target of targets) {
        next[target.id] = {
          ...(previous[target.id] ?? existing(target)),
          gender,
        };
      }
      return next;
    });

    setBusyId(row.id);
    setMessage(`Saving ${genderLabel(gender)}...`);

    try {
      const result = await trackGenderWrite((async () => {
        const response = await fetch(
          `${API}/api/projects/${projectId}/gender`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ segment_id: row.id, gender }),
          }
        );
        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            typeof data.detail === "string"
              ? data.detail
              : "Could not save character voice"
          );
        }

        return data;
      })());

      if (!Array.isArray(result.segments)) {
        throw new Error("Studio returned an incomplete gender result.");
      }

      const savedSegments = result.segments as TunedSegment[];
      onUpdated(savedSegments);

      setDrafts(previous => {
        const next = { ...previous };
        for (const id of targetIds) {
          const draft = next[id];
          if (!draft) continue;
          const savedRow = savedSegments.find(item => item.id === id);
          const savedGender = savedRow ? genderForRow(savedRow) : gender;
          const savedRate = savedRow?.tts_rate ?? 0;
          if (draft.gender === savedGender && draft.rate === savedRate) {
            delete next[id];
          } else {
            next[id] = { ...draft, gender: savedGender };
          }
        }
        return next;
      });

      const changed = Array.isArray(result.changed) ? result.changed.length : 0;
      setMessage(
        changed
          ? `${genderLabel(gender)}. Updated ${changed} ${changed === 1 ? "line" : "lines"}; old clips with another voice were cleared. Regenerate the line(s) before rendering.`
          : `${genderLabel(gender)}.`
      );
    } catch (error) {
      setDrafts(previous => {
        const next = { ...previous };
        for (const id of targetIds) {
          if (id in previousDrafts) next[id] = previousDrafts[id];
          else delete next[id];
        }
        return next;
      });
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId(null);
    }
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
      selected.gender !== saved.gender ||
      row.voice !== voiceForGender(selected.gender) ||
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
          body: JSON.stringify({
            gender: selected.gender,
            voice: voiceForGender(selected.gender),
            rate: selected.rate,
          }),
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
        clearDrafts(row);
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


      clearDrafts(row);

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
    <section className={VOICE_PANEL}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className={VOICE_HEADING}>
            <SlidersHorizontal size={20} />
            Khmer Voice Tuning
          </h3>
          <p className={`m-0 ${VOICE_MUTED}`}>
            Choose each character's gender and speaking speed.
            Female lines always use Sreymom and male lines always use Piseth.
          </p>
        </div>

        <label className={VOICE_FILTER}>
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
        <p className={VOICE_MUTED}>
          Transcribe and translate a video first.
        </p>
      )}


      <div className="mx-0 my-[18px] flex justify-end">
        <button
          className={VOICE_BULK_BUTTON}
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
        <div className="mt-5 grid max-h-[720px] gap-3 overflow-y-auto pr-[3px]">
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
              <article className={VOICE_CARD} key={row.id}>
                <div className="flex flex-wrap items-center justify-between gap-3 [&_strong]:text-[13px]">
                  <strong>
                    {row.speaker || "Speaker 1"}
                    {" · "}Line {offset + index + 1}
                  </strong>

                  <span
                    className={
                      state === "Ready to review"
                        ? VOICE_READY
                        : VOICE_WARNING
                    }
                  >
                    {state}
                  </span>
                </div>

                <p className={`m-0 ${VOICE_MUTED}`}>
                  {row.original}
                </p>

                <p className="text-base leading-[1.8] text-[#e0d4ff]">
                  {row.translated ||
                    "No Khmer translation available"}
                </p>


                {/* Manual Khmer dialogue editor */}
                <div className="mx-0 my-3">
                  <button
                    className="cursor-pointer rounded-[10px] border border-line-strong bg-white/5 px-[13px] py-[9px] text-xs text-text transition-[background,border-color,transform,box-shadow] duration-[180ms] hover:-translate-y-px hover:border-[rgba(124,92,255,0.45)] hover:bg-[rgba(124,92,255,0.16)] hover:shadow-[0_8px_18px_rgba(124,92,255,0.22)]"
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
                  <div className="mx-0 my-3 rounded-[13px] border border-line-strong bg-[rgba(8,14,26,0.65)] p-4">
                    <label className="grid gap-2 text-[13px] text-[#c6d4ea]">
                      Edit Khmer translation
                      <textarea
                        className={`${VOICE_LINE_INPUT} resize-y text-base leading-[1.8]`}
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

                    <div className="mt-[15px] grid grid-cols-2 gap-3.5 max-[640px]:grid-cols-1">
                      <label className="grid gap-2 text-[13px] text-[#c6d4ea]">
                        Start (locked)
                        <input
                          className={VOICE_LINE_INPUT}
                          type="number"
                          value={row.start}
                          readOnly
                        />
                      </label>

                      <label className="grid gap-2 text-[13px] text-[#c6d4ea]">
                        End (seconds)
                        <input
                          className={VOICE_LINE_INPUT}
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

                    <p className="my-[1em] text-xs leading-[1.6] text-[#aebcd5]">
                      Keep the start time matched to the
                      original Chinese dialogue. Extending
                      the end is allowed only before the
                      next dialogue or movie end.
                    </p>

                    <button
                      type="button"
                      className="cursor-pointer rounded-[10px] border-0 bg-[image:var(--grad-primary)] bg-[length:220%_220%] px-4 py-[11px] font-semibold text-white shadow-[0_8px_20px_rgba(99,102,241,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite] disabled:animate-none disabled:opacity-50"
                      disabled={busyId !== null}
                      onClick={() => saveLineEdit(row)}
                    >
                      {busyId === row.id
                        ? "Saving..."
                        : "Save Khmer & Timing"}
                    </button>
                  </div>
                )}

                <div className="mx-0 my-3 flex flex-wrap gap-3 text-xs text-[#afbdd7]">
                  <span>Start: {row.start.toFixed(2)}s</span>
                  <span>End: {row.end.toFixed(2)}s</span>
                  <span>Window: {windowSeconds.toFixed(2)}s</span>
                  <span>Voice: {voiceSeconds.toFixed(2)}s</span>
                </div>

                <div className="flex flex-wrap items-end gap-3.5">
                  <label className={VOICE_LABEL}>
                    Character gender / AI voice
                    <select
                      className="rounded-[9px] border border-line-strong bg-[rgba(7,13,25,0.72)] px-[10px] py-[9px] text-text outline-none focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)]"
                      aria-label={`Character gender for ${row.speaker || "Speaker 1"}`}
                      value={chosen.gender}
                      disabled={busyId !== null}
                      onChange={(event) => {
                        const gender = event.target.value;
                        if (gender) void changeGender(row, gender);
                      }}
                    >
                      {GENDER_OPTIONS.map((option) => (
                        <option
                          key={option.value}
                          value={option.value}
                        >
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className={VOICE_LABEL}>
                    Speaking speed: {chosen.rate > 0 ? "+" : ""}
                    {chosen.rate}%
                    <input
                      className="w-[170px] accent-[#a78bfa] focus-visible:shadow-[0_0_0_3px_rgba(124,92,255,0.16)]"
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
                    className={VOICE_ACTION}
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
                        className={VOICE_AUTO_FIT}
                        disabled={busyId !== null}
                        onClick={() => autoFit(row)}
                      >
                        Auto Fit Voice
                      </button>
                    )}
                </div>

                {validAudio && (
                  <div className="mt-4 flex items-center gap-3 [&_audio]:w-full [&_audio]:max-w-[420px]">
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
        <p className="mt-4 rounded-[10px] border border-[rgba(125,211,252,0.32)] bg-[linear-gradient(100deg,rgba(59,130,246,0.18),rgba(139,92,246,0.12))] px-3 py-2.5 text-[#dbeafe] animate-[kkd-rise_0.28s_var(--ease-spring)]">{message}</p>
      )}

      <p className={`mt-5 ${VOICE_MUTED}`}>
        Save changes in Subtitle Editor before generating.
        Generate all bulk voices first, then fine-tune
        individual lines. Changing a named character's gender
        updates all of their lines and clears old clips generated
        with a different voice. The bulk generator may overwrite
        your per-line speed selections.
      </p>
    </section>
  );
}
