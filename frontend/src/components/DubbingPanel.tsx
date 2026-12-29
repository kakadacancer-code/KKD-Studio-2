
import { useMemo, useState } from "react";
import {
  Mic2,
  Download,
  Volume2,
  VolumeX,
} from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import { generateKhmerVoices, voiceBatchMessage } from "./khmerVoiceClient";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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

const VOICES = [
  {
    label: "Piseth — Male",
    value: "km-KH-PisethNeural",
  },
  {
    label: "Sreymom — Female",
    value: "km-KH-SreymomNeural",
  },
];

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
  const [voices, setVoices] = useState<Record<string, string>>({});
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

  const speakers = useMemo(
    () =>
      Array.from(
        new Set(
          segments.map(
            (segment) => segment.speaker || "Speaker 1"
          )
        )
      ),
    [segments]
  );

  const translated = segments.filter(
    (segment) => segment.translated?.trim()
  );

  const ready = (segments as DubSegment[]).filter(
    (segment) => Boolean(segment.audio)
  ).length;
  const missingVoices = translated.filter(
    (segment) => !segment.audio
  ).length;

  async function request(path: string, body: unknown) {
    const response = await fetch(API + path, {
      method: "POST",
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

  // GENERATE KHMER AI VOICES
  async function generate() {
    setBusy(true);
    setMessage("Generating Khmer AI voices...");

    try {
      const selections = Object.fromEntries(Object.entries(voices).filter(([, voice]) => voice));
      const data = await generateKhmerVoices(projectId, { video, voices: selections, rate }, onUpdated, setMessage);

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
    <section
      className="timeline"
      style={{ marginBottom: 18 }}
    >
      <h3
        style={{
          display: "flex",
          gap: 10,
          alignItems: "center",
        }}
      >
        <Mic2 size={19} />
        AI Khmer Dubbing
      </h3>

      <p className="hint">
        Translate dialogue, generate Khmer AI voices,
        and choose whether to include the original
        movie soundtrack.
      </p>

      <p>
        Translated: {translated.length} / {segments.length}
        {" · "}
        Voice files: {ready}
      </p>

      <div style={{ display: "grid", gap: 12 }}>
        {/* SPEAKER SELECTION */}

        {speakers.map((speaker) => (
          <label key={speaker}>
            <span
              style={{
                display: "block",
                marginBottom: 6,
              }}
            >
              {speaker}
            </span>

            <select
              value={voices[speaker] || ""}
              disabled={busy}
              onChange={(event) =>
                setVoices((previous) => ({
                  ...previous,
                  [speaker]: event.target.value,
                }))
              }
              style={{
                background: "#202841",
                color: "white",
                padding: 11,
                borderRadius: 9,
                border: "1px solid #4b5670",
                width: "100%",
                maxWidth: 400,
              }}
            >
              <option value="">Use saved voice</option>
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
        ))}

        {/* SPEAKING RATE */}

        <label>
          Speaking rate
          <select value={rate ?? ""} disabled={busy}
            onChange={event => setRate(event.target.value === "" ? undefined : Number(event.target.value))}>
            <option value="">Use saved rates</option>
            {[-20, -15, -10, -5, 0, 5, 10, 15, 20].map(value =>
              <option key={value} value={value}>{value > 0 ? "+" : ""}{value}%</option>)}
          </select>
        </label>

        {/* GENERATE VOICES */}

        <button
          className="primary"
          disabled={busy || !translated.length}
          onClick={generate}
          style={{ width: "fit-content" }}
        >
          <Mic2 size={17} />
          Generate next 100 Khmer voices
        </button>

        <hr
          style={{
            width: "100%",
            borderColor: "#303950",
          }}
        />

        {/* ORIGINAL MOVIE SOUND SWITCH */}

        <label
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            padding: 16,
            borderRadius: 12,
            background: "#202841",
            border: "1px solid #4b5670",
            cursor: "pointer",
          }}
        >
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                color: "white",
                fontWeight: 600,
              }}
            >
              {includeOriginalAudio ? (
                <Volume2 size={20} />
              ) : (
                <VolumeX size={20} />
              )}

              Original Movie Sound:
              {includeOriginalAudio ? " ON" : " OFF"}
            </div>

            <p
              style={{
                color: "#aab6ce",
                fontSize: 13,
                marginTop: 8,
                marginBottom: 0,
              }}
            >
              {includeOriginalAudio
                ? "Movie sound plays between dubbed lines. The AI voice replaces the character’s dialogue."
                : "Only Khmer AI voices play in the preview and export."}
            </p>
          </div>

          <input
            type="checkbox"
            role="switch"
            aria-label="Include original movie soundtrack"
            checked={includeOriginalAudio}
            disabled={!hasSource}
            onChange={(event) => changeMix(event.target.checked ? originalMode : "voice_only")}
            style={{
              width: 22,
              height: 22,
              accentColor: "#8b5cf6",
              cursor: "pointer",
            }}
          />
        </label>

        {/* AUDIO MIXING MODE */}

        {includeOriginalAudio && (
          <label>
            Audio mixing mode

            <select
              value={mix}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value as "replace" | "separate";
                setOriginalMode(next);
                changeMix(next);
              }}
              style={{
                display: "block",
                padding: 10,
                marginTop: 8,
                background: "#202841",
                color: "white",
                borderRadius: 9,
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

        {/* RENDER BUTTON */}

        <button
          className="primary export-action"
          disabled={busy || !ready || missingVoices > 0}
          onClick={() => void render(mix)}
          style={{ width: "fit-content" }}
        >
          {includeOriginalAudio ? (
            <Volume2 size={17} />
          ) : (
            <VolumeX size={17} />
          )}

          Render dubbed MP4
        </button>

        {missingVoices > 0 && (
          <p className="hint">
            {missingVoices} translated dialogue {missingVoices === 1 ? "line is" : "lines are"} missing a Khmer voice. Generate all voices before rendering.
          </p>
        )}

        {/* STATUS MESSAGE */}

        {message && (
          <p className="hint">{message}</p>
        )}

        {/* VIDEO PREVIEW - UPDATED */}

        {rendered && (
          <a href={new URL(rendered, API).toString()} download>
            <Download size={16} /> Download this mix
          </a>
        )}
      </div>
    </section>
  );
}
