import DialoguePages from "./DialoguePages";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  Headphones, Play, Save, AlertTriangle,
  CheckCircle2
} from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import "./DubbingReview.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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
    <section className="kkd-review">
      <div className="kkd-review-heading">
        <div>
          <h3>
            <Headphones size={20} />
            Dubbing Synchronization Review
          </h3>
          <p>
            Listen to each translated voice and
            compare it with the movie dialogue window.
          </p>
        </div>

        <button
          onClick={saveTimings}
          disabled={!dirty || busy}
          className="kkd-review-save"
        >
          <Save size={16} />
          Save Timings
        </button>
      </div>

      <div className="kkd-review-summary">
        <span>
          <CheckCircle2 size={16} />
          {rows.length} dialogue lines
        </span>

        <span>
          <AlertTriangle size={16} />
          {problemCount} lines to review
        </span>
      </div>

      {dirty && (
        <p className="kkd-review-warning">
          Unsaved timing changes. Save before rendering.
        </p>
      )}

      <DialoguePages rows={rows} label="Dubbing review pages">{(pageRows, offset) => (
        <div className="kkd-review-list">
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
              <div className="kkd-review-line" key={row.id}>
                <div className="kkd-review-line-header">
                  <strong>
                    #{offset + index + 1} · {row.speaker}
                  </strong>

                  <span
                    className={
                      currentStatus === "Ready"
                        ? "kkd-review-status ready"
                        : "kkd-review-status warning"
                    }
                  >
                    {currentStatus}
                  </span>
                </div>

                <p className="kkd-review-original">
                  {row.original}
                </p>

                <p className="kkd-review-translation">
                  {row.translated ||
                    "Translate this dialogue first"}
                </p>

                <div className="kkd-review-timing">
                  <label>
                    Start (sec)
                    <input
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

                  <label>
                    End (sec)
                    <input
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

                  <div className="kkd-review-durations">
                    Window: {Math.max(0, windowLength).toFixed(2)}s
                    <span>
                      Khmer voice: {voiceLength.toFixed(2)}s
                    </span>
                  </div>
                </div>

                <div className="kkd-review-buttons">
                  <button
                    onClick={() => playVoice(row)}
                    disabled={!canPreview}
                  >
                    <Headphones size={15} />
                    Listen Voice
                  </button>

                  <button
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
        <p className="hint">
          Transcribe your Chinese video first to see
          dialogue lines here.
        </p>
      )}

      <audio
        ref={audioRef}
        controls
        className="kkd-review-audio"
      />

      {message && (
        <p className="kkd-review-message">{message}</p>
      )}

      <p className="hint">
        If a voice is too long, shorten its Khmer
        translation in Subtitle Editor and regenerate it.
        Scene Preview only lowers the original soundtrack
        in your browser; it does not perform vocal separation.
      </p>
    </section>
  );
}
