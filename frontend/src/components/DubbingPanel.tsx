import { useMemo, useState } from "react";
import {
  Mic2,
  Download,
  Volume2,
  VolumeX,
} from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import { generateKhmerVoices, voiceBatchMessage } from "./khmerVoiceClient";
import {
  GENDER_OPTIONS,
  genderForRow,
  genderLabel,
  speakerLabel,
  trackGenderWrite,
  waitForGenderWrites,
} from "./voiceGender";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const SELECT_CLASS =
  "w-full rounded-[10px] border border-line-strong bg-[rgba(7,12,22,0.62)] px-[11px] py-2.5 text-text outline-none transition-[border-color,box-shadow] duration-[180ms] focus:border-[rgba(124,92,255,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)]";

const DUB_BUTTON_BASE =
  "relative isolate inline-flex w-full items-center justify-center gap-2 overflow-hidden rounded-xl border px-3.5 py-[11px] text-[12.5px] font-bold tracking-[0.01em] text-white transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[42%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:scale-[1.015] enabled:hover:brightness-[1.08] enabled:hover:saturate-[1.14] enabled:active:translate-y-0 enabled:active:scale-[0.99]";

const DUB_GENERATE_BUTTON =
  `${DUB_BUTTON_BASE} border-[rgba(165,243,252,0.42)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_4.6s_ease_infinite,kkd-pulse-glow_3.8s_ease-in-out_infinite] before:animate-[kkd-sheen-loop_4.2s_ease-in-out_infinite] enabled:hover:shadow-[0_12px_30px_rgba(139,92,246,0.45),0_0_24px_rgba(34,211,238,0.3)]`;

const DUB_RENDER_BUTTON =
  `${DUB_BUTTON_BASE} border-[rgba(255,232,190,0.5)] bg-[image:var(--grad-warm)] bg-[length:220%_220%] shadow-[var(--glow-warm)] animate-[kkd-gradient-pan_4.8s_ease_infinite,kkd-pulse-glow-warm_4s_ease-in-out_infinite] before:animate-[kkd-sheen-loop_4.4s_ease-in-out_infinite] enabled:hover:shadow-[0_12px_30px_rgba(251,113,133,0.46),0_0_24px_rgba(251,191,36,0.34)]`;

const OFF_PILL =
  "rounded-full bg-[rgba(148,163,184,0.14)] px-[7px] py-0.5 text-[10px] font-bold tracking-[0.03em] not-italic text-muted";

const ON_PILL =
  "rounded-full bg-[linear-gradient(120deg,rgba(52,211,153,0.28),rgba(45,212,191,0.25))] px-[7px] py-0.5 text-[10px] font-bold tracking-[0.03em] text-[#bbf7d0] not-italic shadow-[0_0_12px_rgba(52,211,153,0.22)]";

export type SoundMix = "voice_only" | "replace" | "separate";
export type DubbedOutputs = Partial<Record<SoundMix, string>>;

export type DubbingProjectProps = {
  projectId: string;
  video?: string | null;
  onRendered: (path: string, outputs: DubbedOutputs) => void;
  segments: SubtitleSegment[];
  onUpdated: (segments: SubtitleSegment[]) => void;
};

type Props = DubbingProjectProps & {
  mix: SoundMix;
  outputs: DubbedOutputs;
  onMixChange: (mix: SoundMix) => void;
  hasSource: boolean;
};

type DubSegment = SubtitleSegment & {
  audio?: string | null;
  tts_key?: string | null;
};

export default function DubbingPanel({
  projectId,
  video,
  mix,
  outputs,
  onMixChange,
  hasSource,
  onRendered,
  segments,
  onUpdated,
}: Props) {
  const [rate, setRate] = useState<number>();

  const [originalMode, setOriginalMode] = useState<"replace" | "separate">("replace");
  const includeOriginalAudio = mix !== "voice_only";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const rendered = outputs[mix];

  function changeMix(next: SoundMix) {
    onMixChange(next);
    setMessage("");
    if (!outputs[next] && ready && !busy && !missingVoices) void render(next);
  }

  const speakers = useMemo(() => {
    const groups = new Map<string, { speaker: string; count: number; genders: Set<string> }>();
    for (const segment of segments) {
      const speaker = speakerLabel(segment.speaker);
      const group = groups.get(speaker) ?? { speaker, count: 0, genders: new Set<string>() };
      group.count += 1;
      group.genders.add(genderForRow(segment));
      groups.set(speaker, group);
    }
    return Array.from(groups.values()).map(group => ({
      ...group,
      genders: Array.from(group.genders),
    }));
  }, [segments]);

  const translated = segments.filter(
    (segment) => segment.translated?.trim()
  );

  const ready = (segments as DubSegment[]).filter(
    (segment) => Boolean(segment.audio)
  ).length;
  const missingVoices = translated.filter(
    (segment) => !segment.audio
  ).length;

  async function request(path: string, body: unknown, method = "POST") {
    const response = await fetch(API + path, {
      method,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const data = await response.json();

    if (!response.ok) {
      if (path.endsWith("/render-dubbed/v3") && response.status === 404 && data.detail === "Not Found") {
        throw new Error("Restart KKD Studio with npm run dev in the frontend folder to update the audio renderer, then retry the export.");
      }
      throw new Error(data.detail || "Request failed");
    }

    return data;
  }

  async function setSpeakerGender(speaker: string, gender: string) {
    setBusy(true);
    setMessage(`Setting ${speaker} to ${genderLabel(gender)}...`);

    try {
      const data = await trackGenderWrite(request(
        `/api/projects/${projectId}/gender`,
        { speaker, gender },
        "PUT",
      ));
      onUpdated(data.segments);
      const changed = Array.isArray(data.changed) ? data.changed.length : 0;
      setMessage(
        changed
          ? `${speaker}: ${genderLabel(gender)}. Updated ${changed} ${changed === 1 ? "line" : "lines"}; old clips with another voice were cleared.`
          : `${speaker}: ${genderLabel(gender)}.`
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  // GENERATE KHMER AI VOICES
  async function generate() {
    setBusy(true);
    setMessage("Generating Khmer AI voices...");

    try {
      const data = await generateKhmerVoices(projectId, { video, rate }, onUpdated, setMessage);

      setMessage(voiceBatchMessage(data));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  // RENDER DUBBED VIDEO
  async function render(selected: SoundMix) {
    const withOriginal = selected !== "voice_only";
    setBusy(true);

    setMessage(
      withOriginal
        ? "Rendering with original sound and Khmer AI voices..."
        : "Rendering Khmer AI voices only..."
    );

    try {
      await waitForGenderWrites();
      const data = await request(
        `/api/projects/${projectId}/render-dubbed/v3`,
        {
          mode: withOriginal ? selected : "replace",
          include_original_audio: withOriginal,
        }
      );

      onRendered(data.rendered, data.dubbed_outputs);

      setMessage(
        withOriginal
          ? "Video ready! Original sound and Khmer AI voices included."
          : "Video ready! Khmer AI voices only. Original soundtrack excluded."
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-3.5">
      <header className="flex items-start gap-[11px]">
        <span className="grid size-[38px] shrink-0 place-items-center rounded-xl border border-[rgba(221,214,254,0.45)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] text-white shadow-[0_8px_22px_rgba(99,102,241,0.35),0_0_20px_rgba(34,211,238,0.18)] animate-[kkd-gradient-pan_8s_ease_infinite]">
          <Mic2 size={18} />
        </span>
        <div>
          <h3 className="mt-0 mb-[3px] w-fit bg-[linear-gradient(105deg,#fff,#d8ccff_55%,#7dd3fc)] bg-clip-text text-[15px] font-bold tracking-[-0.01em] text-transparent">AI Khmer Dubbing</h3>
          <p className="m-0 text-[11.5px] leading-[1.55] text-muted">Translate dialogue, generate Khmer voices, then render your movie.</p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-2">
        <span className="flex flex-col gap-0.5 rounded-xl border border-[rgba(148,163,184,0.22)] bg-[linear-gradient(160deg,rgba(255,255,255,0.06),rgba(255,255,255,0.02))] px-3 py-2.5 transition-[transform,border-color,box-shadow] duration-200 ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.45)] hover:shadow-[0_8px_20px_rgba(2,6,18,0.3)]">
          <strong className="w-fit bg-[linear-gradient(105deg,#5eead4,#38bdf8)] bg-clip-text text-[17px] leading-[1.1] text-transparent">{translated.length}</strong>
          <small className="text-[10.5px] text-muted">of {segments.length} translated</small>
        </span>
        <span className="flex flex-col gap-0.5 rounded-xl border border-[rgba(148,163,184,0.22)] bg-[linear-gradient(160deg,rgba(255,255,255,0.06),rgba(255,255,255,0.02))] px-3 py-2.5 transition-[transform,border-color,box-shadow] duration-200 ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.45)] hover:shadow-[0_8px_20px_rgba(2,6,18,0.3)]">
          <strong className="w-fit bg-[linear-gradient(105deg,#c4b5fd,#f0abfc)] bg-clip-text text-[17px] leading-[1.1] text-transparent">{ready}</strong>
          <small className="text-[10.5px] text-muted">{ready === 1 ? "voice file ready" : "voice files ready"}</small>
        </span>
      </div>

      <div className="grid gap-3">
        <p className="m-0 rounded-[10px] border border-[rgba(139,92,246,0.28)] border-l-[3px] border-l-[#a78bfa] bg-[linear-gradient(100deg,rgba(139,92,246,0.18),rgba(34,211,238,0.08))] px-3 py-2.5 text-[11.5px] leading-[1.6] text-[#d3dcf0]">
          Female characters always use the Sreymom voice. Male characters always use
          the Piseth voice. Changing a character updates every line for that character.
        </p>

        {speakers.length > 0 && (
          <div className="grid gap-2.5">
            {speakers.map(({ speaker, count, genders }) => (
              <label className="grid gap-[7px] text-xs font-medium text-[#c6d2e7]" key={speaker}>
                <span className="flex items-center justify-between gap-2">
                  {speaker}
                  <small className="text-[10.5px] font-normal text-muted">{count} {count === 1 ? "line" : "lines"}</small>
                </span>

                <select
                  className={SELECT_CLASS}
                  aria-label={`Character gender for ${speaker}`}
                  value={genders.length === 1 ? genders[0] : ""}
                  disabled={busy}
                  onChange={(event) => void setSpeakerGender(speaker, event.target.value)}
                >
                  {genders.length !== 1 && (
                    <option value="" disabled>
                      Mixed — choose one voice for all {count} lines
                    </option>
                  )}
                  {GENDER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}

        <label className="grid gap-[7px] text-xs font-medium text-[#c6d2e7]">
          <span className="flex items-center justify-between gap-2">Speaking rate</span>
          <select
            className={SELECT_CLASS}
            value={rate ?? ""}
            disabled={busy}
            onChange={event => setRate(event.target.value === "" ? undefined : Number(event.target.value))}
          >
            <option value="">Use saved rates</option>
            {[-20, -15, -10, -5, 0, 5, 10, 15, 20].map(value =>
              <option key={value} value={value}>{value > 0 ? "+" : ""}{value}%</option>)}
          </select>
        </label>
      </div>

      <button
        className={DUB_GENERATE_BUTTON}
        disabled={busy || !translated.length}
        onClick={generate}
      >
        <Mic2 size={17} />
        Generate next 100 Khmer voices
      </button>

      <div className="mx-0 my-0.5 h-px bg-line" />

      <label className="flex cursor-pointer items-center gap-[11px] rounded-xl border border-line bg-[rgba(255,255,255,0.035)] p-3 transition-[transform,border-color,background,box-shadow] duration-200 ease-spring hover:-translate-y-px hover:border-[rgba(125,211,252,0.4)] hover:bg-[linear-gradient(115deg,rgba(124,92,255,0.14),rgba(34,211,238,0.07))] hover:shadow-[0_8px_22px_rgba(2,6,18,0.3),0_0_20px_rgba(124,92,255,0.12)]">
        <span className="grid size-9 shrink-0 place-items-center rounded-[10px] border border-[rgba(167,139,250,0.4)] bg-[linear-gradient(140deg,rgba(139,92,246,0.55),rgba(34,211,238,0.32))] text-white shadow-[0_0_16px_rgba(124,92,255,0.22)]">
          {includeOriginalAudio ? <Volume2 size={19} /> : <VolumeX size={19} />}
        </span>

        <span className="grid min-w-0 flex-1 gap-[3px]">
          <strong className="flex items-center gap-[7px] text-xs text-text">
            Original movie sound
            <em className={includeOriginalAudio ? ON_PILL : OFF_PILL}>{includeOriginalAudio ? "ON" : "OFF"}</em>
          </strong>
          <small className="text-[10.5px] leading-[1.5] text-muted">
            {includeOriginalAudio
              ? "Movie sound plays between dubbed lines. The AI voice replaces the character’s dialogue."
              : "Only Khmer AI voices play in the preview and export."}
          </small>
        </span>

        <input
          className="relative m-0 h-6 w-[42px] shrink-0 cursor-pointer appearance-none rounded-full border border-line-strong bg-[#22314b] p-0 transition-[background,border-color] duration-200 checked:border-[rgba(165,243,252,0.6)] checked:bg-[image:var(--grad-cool)] checked:bg-[length:220%_220%] checked:shadow-[0_0_14px_rgba(45,212,191,0.45)] checked:animate-[kkd-gradient-pan_5s_ease_infinite] disabled:opacity-45 after:absolute after:top-0.5 after:left-0.5 after:size-[18px] after:rounded-full after:bg-white after:shadow-[0_1px_3px_rgba(0,0,0,0.4)] after:transition-transform after:duration-200 after:ease-[cubic-bezier(0.3,1.4,0.5,1)] after:content-[''] checked:after:translate-x-[18px]"
          type="checkbox"
          role="switch"
          aria-label="Include original movie soundtrack"
          checked={includeOriginalAudio}
          disabled={!hasSource}
          onChange={(event) => changeMix(event.target.checked ? originalMode : "voice_only")}
        />
      </label>

      {includeOriginalAudio && (
        <label className="grid gap-[7px] text-xs font-medium text-[#c6d2e7]">
          <span className="flex items-center justify-between gap-2">Audio mixing mode</span>
          <select
            className={SELECT_CLASS}
            value={mix}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value as "replace" | "separate";
              setOriginalMode(next);
              changeMix(next);
            }}
          >
            <option value="replace">
              Mute movie sound during dubbed lines
            </option>

            <option value="separate">
              Keep separated music and effects (Demucs)
            </option>
          </select>
        </label>
      )}

      <button
        className={DUB_RENDER_BUTTON}
        disabled={busy || !ready || missingVoices > 0}
        onClick={() => void render(mix)}
      >
        {includeOriginalAudio ? (
          <Volume2 size={17} />
        ) : (
          <VolumeX size={17} />
        )}

        Render dubbed MP4
      </button>

      {missingVoices > 0 && (
        <p className="m-0 rounded-[10px] border border-[rgba(251,191,36,0.34)] bg-[linear-gradient(100deg,rgba(251,191,36,0.16),rgba(251,113,133,0.1))] px-3 py-2.5 text-[11.5px] leading-[1.55] text-[#fcd9a4]">
          {missingVoices} translated dialogue {missingVoices === 1 ? "line is" : "lines are"} missing a Khmer voice. Generate all voices before rendering.
        </p>
      )}

      {message && (
        <p className="m-0 rounded-[10px] border border-[rgba(96,165,250,0.38)] bg-[linear-gradient(100deg,rgba(59,130,246,0.2),rgba(34,211,238,0.1))] px-3 py-2.5 text-[11.5px] leading-[1.55] text-[#dbeafe] shadow-[0_6px_18px_rgba(2,6,18,0.22)] animate-[kkd-rise_0.28s_var(--ease-spring)] [overflow-wrap:anywhere]" role="status">{message}</p>
      )}

      {rendered && (
        <a className="relative isolate inline-flex items-center justify-center gap-2 overflow-hidden rounded-[10px] border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] px-3 py-2.5 text-xs font-medium text-white no-underline shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.4),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5s_ease-in-out_infinite] before:content-[''] hover:-translate-y-0.5 hover:border-[rgba(186,230,253,0.65)] hover:shadow-[0_12px_28px_rgba(45,212,191,0.4),0_0_24px_rgba(56,189,248,0.26)] hover:brightness-[1.06]" href={new URL(rendered, API).toString()} download>
          <Download size={16} /> Download this mix
        </a>
      )}
    </section>
  );
}
