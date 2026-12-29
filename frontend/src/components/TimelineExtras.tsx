import { useEffect, useState } from "react";
import type { RefObject } from "react";

import type { SubtitleSegment } from "./SubtitleEditor";
import type { TimelineClip } from "./TimelineEditor";

import "./TimelineExtras.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

type Project = {
  id: string;
  duration: number;
  video: string | null;
  segments?: SubtitleSegment[];
  edits?: TimelineClip[];
};

type Props = {
  project: Project;
  videoRef: RefObject<HTMLVideoElement | null>;
};

export default function TimelineExtras({
  project,
  videoRef,
}: Props) {
  const [peaks, setPeaks] = useState<number[]>([]);
  const [active, setActive] = useState<SubtitleSegment | null>(null);
  const [captioned, setCaptioned] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const segments = project.segments ?? [];

  const clips = project.edits?.length
    ? project.edits
    : project.duration > 0
      ? [{
          id: "original",
          start: 0,
          end: project.duration,
        }]
      : [];

  const total = clips.reduce(
    (sum, clip) => sum + clip.end - clip.start,
    0
  );

  useEffect(() => {
    let cancelled = false;

    setPeaks([]);

    if (!project.video) return;

    fetch(`${API}/api/projects/${project.id}/waveform`)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("Waveform unavailable");
        }
        return response.json();
      })
      .then((result) => {
        if (!cancelled) {
          setPeaks(result.peaks ?? []);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setMessage(String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [project.id, project.video]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const update = () => {
      const time = video.currentTime;

      const found = segments.find(
        (item) =>
          time >= item.start &&
          time < item.end
      );

      setActive(found ?? null);
    };

    video.addEventListener("timeupdate", update);
    video.addEventListener("seeked", update);

    update();

    return () => {
      video.removeEventListener("timeupdate", update);
      video.removeEventListener("seeked", update);
    };
  }, [videoRef, project.segments, project.video]);

  useEffect(() => {
    setCaptioned("");
    setMessage("");
  }, [project.id]);

  function getBars(clip: TimelineClip) {
    const length = clip.end - clip.start;

    const count = Math.max(
      10,
      Math.round(
        (length / Math.max(total, 0.01)) * 90
      )
    );

    return Array.from({ length: count }, (_, index) => {
      const sourceTime =
        clip.start +
        ((index + 0.5) / count) * length;

      const peakIndex = Math.min(
        peaks.length - 1,
        Math.floor(
          sourceTime /
          Math.max(project.duration, 0.01) *
          peaks.length
        )
      );

      return peaks[peakIndex] || 0;
    });
  }

  async function burn() {
    setBusy(true);
    setMessage("Rendering subtitles into the edited MP4...");

    try {
      const response = await fetch(
        `${API}/api/projects/${project.id}/burn-subtitles`,
        { method: "POST" }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.detail || "Subtitle rendering failed"
        );
      }

      setCaptioned(API + result.captioned);
      setMessage("Captioned video is ready.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!project.video) return null;

  return (
    <section className="timeline kkd-extras">
      <h3>Audio Waveform & Subtitle Preview</h3>

      <p className="hint">
        The waveform follows your saved clip order.
        Save timeline edits to update this view.
      </p>

      <div className="kkd-waveform">
        {clips.map((clip, index) => (
          <div
            className="kkd-waveform-clip"
            key={clip.id}
            style={{
              flex: Math.max(
                0.01,
                clip.end - clip.start
              ),
            }}
            title={`Clip ${index + 1}`}
          >
            <div className="kkd-waveform-bars">
              {getBars(clip).map((peak, bar) => (
                <span
                  key={bar}
                  style={{
                    height: `${Math.max(
                      4,
                      peak * 100
                    )}%`,
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="kkd-live-caption">
        <strong>Current dialogue</strong>

        {active ? (
          <>
            <p>{active.original}</p>
            <p className="kkd-khmer">
              {active.translated ||
                "No Khmer translation yet"}
            </p>
          </>
        ) : (
          <p>No dialogue at the current playback time.</p>
        )}
      </div>

      <div className="kkd-extras-actions">
        <a
          href={
            `${API}/api/projects/` +
            `${project.id}/edited-subtitles.srt`
          }
        >
          Download edited SRT
        </a>

        <button
          onClick={burn}
          disabled={busy || !segments.length}
        >
          Burn subtitles into edited MP4
        </button>
      </div>

      <p className="hint">
        Export the edited MP4 in the timeline editor
        first, then burn the subtitles.
      </p>

      {message && (
        <p className="kkd-extras-status">{message}</p>
      )}

      {captioned && (
        <div className="kkd-caption-result">
          <video controls src={captioned} />

          <a
            href={
              `${API}/api/projects/` +
              `${project.id}/download-captioned`
            }
          >
            Download captioned MP4
          </a>
        </div>
      )}
    </section>
  );
}
