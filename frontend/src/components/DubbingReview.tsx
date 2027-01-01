import DialoguePages from "./DialoguePages";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  Headphones, Play, Save, AlertTriangle,
  CheckCircle2
} from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import { HINT } from "./tailwindClasses";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const REVIEW_CARD =
  "mt-[18px] rounded-[18px] border border-[rgba(139,92,246,0.26)] p-5 shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(139,92,246,0.12),transparent_65%),radial-gradient(460px_240px_at_0%_100%,rgba(34,211,238,0.08),transparent_65%),rgba(13,22,40,0.78)] max-[640px]:rounded-[15px] max-[640px]:p-3.5";

const REVIEW_SAVE =
  "relative isolate flex items-center justify-center gap-2 overflow-hidden rounded-[10px] border border-[rgba(210,224,255,0.42)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] px-[13px] py-[9px] text-xs font-bold text-white shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(186,230,253,0.65)] enabled:hover:shadow-[0_12px_30px_rgba(99,102,241,0.45),0_0_24px_rgba(34,211,238,0.3)] enabled:hover:brightness-[1.06]";

const REVIEW_SUMMARY_ITEM =
  "flex items-center gap-[7px] rounded-full border border-[rgba(148,163,184,0.24)] bg-[linear-gradient(120deg,rgba(255,255,255,0.07),rgba(255,255,255,0.025))] px-[11px] py-[7px] text-xs text-[#b9c8e0] transition-[transform,border-color,box-shadow] duration-[180ms] ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.45)] hover:shadow-[0_8px_18px_rgba(2,6,18,0.28)]";

const REVIEW_LINE =
  "rounded-[14px] border border-line bg-[rgba(25,38,61,0.66)] p-4 transition-[transform,border-color,box-shadow] duration-[220ms] ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.38)] hover:shadow-[0_12px_28px_rgba(2,6,18,0.34),0_0_22px_rgba(124,92,255,0.12)]";

const REVIEW_STATUS_READY =
  "rounded-full border border-[rgba(52,211,153,0.28)] bg-[rgba(52,211,153,0.14)] px-[9px] py-[5px] text-[11px] font-semibold text-[#86efac] shadow-[0_0_14px_rgba(52,211,153,0.18)]";

const REVIEW_STATUS_WARNING =
  "rounded-full border border-[rgba(251,191,36,0.28)] bg-[rgba(251,191,36,0.12)] px-[9px] py-[5px] text-[11px] font-semibold text-[#fcd9a4] shadow-[0_0_14px_rgba(251,191,36,0.16)]";

const REVIEW_TIME_INPUT =
  "w-[120px] rounded-lg border border-line-strong bg-[rgba(7,13,25,0.72)] px-2.5 py-[9px] text-text outline-none focus:border-[rgba(124,92,255,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.14)]";

const REVIEW_ACTION =
  "flex items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-white/5 px-[13px] py-[9px] text-xs font-medium text-text transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(125,211,252,0.55)] enabled:hover:bg-[linear-gradient(120deg,rgba(139,92,246,0.28),rgba(34,211,238,0.2))] enabled:hover:text-white enabled:hover:shadow-[0_8px_20px_rgba(2,6,18,0.3),0_0_18px_rgba(34,211,238,0.16)]";

type VoiceLine = SubtitleSegment & {
  audio?: string | null;
  dub_seconds?: number | null;
  tts_key?: string | null;
  tts_rate?: number;
};

type Inspection = {
  id: string;
  number: number;
  status: string;
  voice_seconds: number;
  window_seconds: number;
  speed_ratio: number;
  audio_ready: boolean;
};

type Props = {
  projectId: string;
  duration: number;
  segments: SubtitleSegment[];
  videoRef: RefObject<HTMLVideoElement | null>;
  onUpdated: (segments: SubtitleSegment[]) => void;
};

export default function DubbingReview({
  projectId,
  duration,
  segments,
  videoRef,
  onUpdated,
}: Props) {
  const [rows, setRows] = useState<VoiceLine[]>(segments);
  const [checks, setChecks] = useState<Inspection[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const audioRef = useRef<HTMLAudioElement>(null);
  const stopSceneRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setRows(segments);
    setDirty(false);
  }, [segments, projectId]);

  useEffect(() => {
    const controller = new AbortController();

    fetch(
      `${API}/api/projects/${projectId}/dubbing-review`,
      { signal: controller.signal }
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("Review unavailable");
        return response.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setChecks(data.items ?? []);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setMessage(String(error));
        }
      });

    return () => controller.abort();
  }, [projectId, segments]);

  useEffect(() => {
    return () => stopSceneRef.current?.();
  }, [projectId]);

  function stopScene() {
    stopSceneRef.current?.();
    audioRef.current?.pause();
  }

  function voiceUrl(row: VoiceLine) {
    const prefix = `/media/${projectId}/voices/`;

    if (!row.audio?.startsWith(prefix)) {
      return null;
    }

    return `${API}${row.audio}`;
  }

  function editTime(
    id: string,
    field: "start" | "end",
    value: number
  ) {
    setRows((current) =>
      current.map((row) =>
        row.id === id
          ? { ...row, [field]: value }
          : row
      )
    );

    setDirty(true);
  }

  async function saveTimings() {
    const invalid = rows.some(
      (row) =>
        !Number.isFinite(row.start) ||
        !Number.isFinite(row.end) ||
        row.start < 0 ||
        row.end > duration + 0.05 ||
        row.end <= row.start
    );

    if (invalid) {
      setMessage(
        "Invalid timing. Start must be before end, " +
        "and all times must be within the video."
      );
      return;
    }

    setBusy(true);

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/segments`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ segments: rows }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Unable to save subtitle timing"
        );
      }

      setDirty(false);
      onUpdated(data.segments);
      setMessage("Dialogue timings saved.");

    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function playVoice(row: VoiceLine) {
    stopScene();

    const audio = audioRef.current;
    const url = voiceUrl(row);

    if (!audio || !url) {
      setMessage("Generate the Khmer voice first.");
      return;
    }

    audio.src = url;
    audio.currentTime = 0;

    try {
      await audio.play();
      setMessage(
        `Listening to ${row.speaker}'s Khmer voice.`
      );
    } catch {
      setMessage("Unable to play this voice clip.");
    }
  }

  async function previewScene(row: VoiceLine) {
    stopScene();

    const video = videoRef.current;
    const audio = audioRef.current;
    const url = voiceUrl(row);

    if (!video || !audio || !url) {
      setMessage("Video or Khmer voice unavailable.");
      return;
    }

    const oldMuted = video.muted;
    const oldVolume = video.volume;
    let stopped = false;

    const stop = () => {
      if (stopped) return;
      stopped = true;

      video.pause();
      audio.pause();

      video.muted = oldMuted;
      video.volume = oldVolume;

      audio.removeEventListener("ended", stop);

      if (stopSceneRef.current === stop) {
        stopSceneRef.current = null;
      }
    };

    stopSceneRef.current = stop;

    try {
      video.pause();
      audio.pause();

      // Khmer AI voice only.
      // Never play the original Chinese audio.
      video.muted = true;

      // Use the complete generated Khmer audio file.
      audio.src = url;
      audio.load();
      audio.currentTime = 0;

      // Start from the original dialogue timestamp.
      video.currentTime = row.start;

      if (video.seeking) {
        await new Promise<void>((resolve) => {
          const done = () => {
            window.clearTimeout(timer);
            video.removeEventListener("seeked", done);
            resolve();
          };

          const timer = window.setTimeout(done, 2500);

          video.addEventListener("seeked", done, {
            once: true,
          });
        });
      }

      if (stopped) return;

      // End only after the complete Khmer voice finishes.
      audio.addEventListener("ended", stop, {
        once: true,
      });

      // Start both media players together.
      // Start the video first and wait until playback begins.
      // This prevents the voice from ending while video.play()
      // is still pending.
      await video.play();

      if (stopped) return;

      // Then play the full Khmer voice.
      await audio.play();

      if (stopped) return;

      if (!stopped) {
        setMessage(
          "Previewing complete Khmer AI voice. " +
          "Original Chinese audio muted."
        );
      }
    } catch (error) {
      // A previous preview may have been cancelled normally.
      if (stopped) return;

      stop();
      setMessage("Preview failed: " + String(error));
    }
  }

  const checksById = useMemo(() => new Map(checks.map(check => [check.id, check])), [checks]);
  const problemCount = rows.filter((row) => {
    const check = checksById.get(row.id);

    if (!check) return true;

    const length = row.end - row.start;

    return (
      check.status !== "Ready" ||
      (check.voice_seconds > 0 &&
        check.voice_seconds > length * 1.35)
    );
  }).length;

  return (
    <section className={REVIEW_CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="mt-0 mb-1 flex w-fit items-center gap-2.5 bg-[linear-gradient(105deg,#fff,#c4b5fd_62%,#67e8f9)] bg-clip-text text-[17px] font-bold tracking-[-0.015em] text-transparent">
            <Headphones
              size={20}
              className="box-content rounded-[9px] border border-[rgba(167,139,250,0.42)] bg-[linear-gradient(135deg,rgba(139,92,246,0.62),rgba(34,211,238,0.42))] p-1.5 text-white shadow-[0_0_18px_rgba(124,92,255,0.28)]"
            />
            Dubbing Synchronization Review
          </h3>
          <p className="m-0 text-[13px] text-muted">
            Listen to each translated voice and
            compare it with the movie dialogue window.
          </p>
        </div>

        <button
          onClick={saveTimings}
          disabled={!dirty || busy}
          className={REVIEW_SAVE}
        >
          <Save size={16} />
          Save Timings
        </button>
      </div>

      <div className="mx-0 my-[18px] flex flex-wrap gap-2.5">
        <span className={REVIEW_SUMMARY_ITEM}>
          <CheckCircle2 size={16} className="text-[#5eead4] [filter:drop-shadow(0_0_8px_rgba(45,212,191,0.55))]" />
          {rows.length} dialogue lines
        </span>

        <span className={REVIEW_SUMMARY_ITEM}>
          <AlertTriangle size={16} className="text-[#fcd34d] [filter:drop-shadow(0_0_8px_rgba(251,191,36,0.5))]" />
          {problemCount} lines to review
        </span>
      </div>

      {dirty && (
        <p className="m-0 mb-3.5 rounded-[10px] border border-[rgba(251,191,36,0.26)] bg-[rgba(251,191,36,0.1)] px-3 py-2.5 text-[13px] text-[#f4d19a] shadow-[0_0_18px_rgba(251,191,36,0.1)]">
          Unsaved timing changes. Save before rendering.
        </p>
      )}

      <DialoguePages rows={rows} label="Dubbing review pages">{(pageRows, offset) => (
        <div className="grid max-h-[650px] gap-3 overflow-y-auto pr-[3px]">
          {pageRows.map((row, index) => {
            const check = checksById.get(row.id);

            const windowLength = row.end - row.start;
            const voiceLength = check?.voice_seconds ?? 0;

            const overLimit =
              voiceLength > 0 &&
              voiceLength > windowLength * 1.35;

            const currentStatus = overLimit
              ? "Voice too long"
              : check?.status ?? "Not checked";

            const canPreview = Boolean(
              voiceUrl(row) && check?.audio_ready
            );

            return (
              <div className={REVIEW_LINE} key={row.id}>
                <div className="flex items-center justify-between gap-2.5">
                  <strong className="text-[13px]">
                    #{offset + index + 1} · {row.speaker}
                  </strong>

                  <span
                    className={
                      currentStatus === "Ready"
                        ? REVIEW_STATUS_READY
                        : REVIEW_STATUS_WARNING
                    }
                  >
                    {currentStatus}
                  </span>
                </div>

                <p className="text-[13px] text-muted">
                  {row.original}
                </p>

                <p className="text-[15px] leading-[1.7] text-[#e0d4ff]">
                  {row.translated ||
                    "Translate this dialogue first"}
                </p>

                <div className="flex flex-wrap items-end gap-3">
                  <label className="grid gap-1.5 text-xs text-[#b9c7df]">
                    Start (sec)
                    <input
                      className={REVIEW_TIME_INPUT}
                      type="number"
                      step="0.01"
                      value={row.start}
                      onChange={(event) =>
                        editTime(
                          row.id,
                          "start",
                          Number(event.target.value)
                        )
                      }
                    />
                  </label>

                  <label className="grid gap-1.5 text-xs text-[#b9c7df]">
                    End (sec)
                    <input
                      className={REVIEW_TIME_INPUT}
                      type="number"
                      step="0.01"
                      value={row.end}
                      onChange={(event) =>
                        editTime(
                          row.id,
                          "end",
                          Number(event.target.value)
                        )
                      }
                    />
                  </label>

                  <div className="grid gap-[5px] text-xs text-[#a9b8d5]">
                    Window: {Math.max(0, windowLength).toFixed(2)}s
                    <span>
                      Khmer voice: {voiceLength.toFixed(2)}s
                    </span>
                  </div>
                </div>

                <div className="mt-[15px] flex flex-wrap gap-2.5">
                  <button
                    className={REVIEW_ACTION}
                    onClick={() => playVoice(row)}
                    disabled={!canPreview}
                  >
                    <Headphones size={15} />
                    Listen Voice
                  </button>

                  <button
                    className={REVIEW_ACTION}
                    onClick={() => previewScene(row)}
                    disabled={!canPreview}
                  >
                    <Play size={15} />
                    Preview Scene
                  </button>
                </div>
              </div>
            );
          })}
        </div>

      )}</DialoguePages>

      {!rows.length && (
        <p className={HINT}>
          Transcribe your Chinese video first to see
          dialogue lines here.
        </p>
      )}

      <audio
        ref={audioRef}
        controls
        className="mt-5 w-full max-w-[500px]"
      />

      {message && (
        <p className="mt-3 rounded-[9px] border border-[rgba(251,191,36,0.28)] bg-[rgba(251,191,36,0.1)] px-3 py-2.5 text-[13px] text-[#fde68a]">{message}</p>
      )}

      <p className={HINT}>
        If a voice is too long, shorten its Khmer
        translation in Subtitle Editor and regenerate it.
        Scene Preview only lowers the original soundtrack
        in your browser; it does not perform vocal separation.
      </p>
    </section>
  );
}
