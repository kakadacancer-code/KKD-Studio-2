import { useEffect, useState } from "react";
import type { RefObject } from "react";

import type { SubtitleSegment } from "./SubtitleEditor";
import type { TimelineClip } from "./TimelineEditor";
import { HINT } from "./tailwindClasses";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const EXTRAS_SHEEN =
  "relative isolate inline-flex cursor-pointer items-center gap-2 overflow-hidden rounded-[10px] px-[15px] py-2.5 text-[13px] font-bold text-white no-underline transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_14px_32px_rgba(99,102,241,0.36),0_0_24px_rgba(56,189,248,0.26)] disabled:animate-none disabled:before:hidden";

const EXTRAS_COOL_LINK =
  `${EXTRAS_SHEEN} border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_6s_ease_infinite] hover:-translate-y-0.5 hover:brightness-[1.07] hover:shadow-[0_14px_32px_rgba(99,102,241,0.36),0_0_24px_rgba(56,189,248,0.26)]`;

const EXTRAS_WARM_BUTTON =
  `${EXTRAS_SHEEN} border border-[rgba(255,232,190,0.5)] bg-[image:var(--grad-warm)] bg-[length:220%_220%] shadow-[var(--glow-warm)] animate-[kkd-gradient-pan_5s_ease_infinite] enabled:hover:border-[rgba(255,232,190,0.5)] hover:-translate-y-0.5 hover:brightness-[1.07] hover:shadow-[0_14px_32px_rgba(99,102,241,0.36),0_0_24px_rgba(56,189,248,0.26)]`;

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
    <section className="mt-[18px] rounded-2xl border border-line bg-panel p-5 shadow-[var(--shadow-sm)]">
      <h3 className="text-[17px] font-bold">Audio Waveform & Subtitle Preview</h3>

      <p className={HINT}>
        The waveform follows your saved clip order.
        Save timeline edits to update this view.
      </p>

      <div className="mx-0 my-5 flex min-h-[100px] gap-1 overflow-x-auto rounded-xl border border-[rgba(45,212,191,0.26)] bg-[radial-gradient(360px_180px_at_100%_0%,rgba(45,212,191,0.1),transparent_70%),rgba(7,13,25,0.78)] p-[10px_6px] shadow-[inset_0_0_28px_rgba(2,6,18,0.45),0_0_22px_rgba(45,212,191,0.08)]">
        {clips.map((clip, index) => (
          <div
            className="min-w-[32px] rounded-md border border-[rgba(94,234,212,0.4)] bg-[linear-gradient(160deg,rgba(20,80,82,0.85),rgba(16,48,64,0.8))] p-[9px_3px] transition-[transform,box-shadow] duration-[180ms] hover:-translate-y-px hover:shadow-[0_0_16px_rgba(45,212,191,0.28)]"
            key={clip.id}
            style={{
              flex: Math.max(
                0.01,
                clip.end - clip.start
              ),
            }}
            title={`Clip ${index + 1}`}
          >
            <div className="flex h-[70px] items-center gap-0.5">
              {getBars(clip).map((peak, bar) => (
                <span
                  className="min-w-px flex-1 rounded-[2px] bg-[linear-gradient(180deg,#5eead4,#38bdf8)] shadow-[0_0_6px_rgba(45,212,191,0.45)]"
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

      <div className="mx-0 my-[15px] rounded-[13px] border border-[rgba(139,92,246,0.24)] bg-[radial-gradient(280px_150px_at_100%_0%,rgba(139,92,246,0.12),transparent_70%),rgba(25,38,61,0.68)] p-[18px]">
        <strong>Current dialogue</strong>

        {active ? (
          <>
            <p className="leading-[1.6] text-[#d4dbea]">{active.original}</p>
            <p className="text-[17px] text-[#e0d4ff]">
              {active.translated ||
                "No Khmer translation yet"}
            </p>
          </>
        ) : (
          <p className="leading-[1.6] text-[#d4dbea]">No dialogue at the current playback time.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2.5">
        <a
          className={EXTRAS_COOL_LINK}
          href={
            `${API}/api/projects/` +
            `${project.id}/edited-subtitles.srt`
          }
        >
          Download edited SRT
        </a>

        <button
          className={EXTRAS_WARM_BUTTON}
          onClick={burn}
          disabled={busy || !segments.length}
        >
          Burn subtitles into edited MP4
        </button>
      </div>

      <p className={HINT}>
        Export the edited MP4 in the timeline editor
        first, then burn the subtitles.
      </p>

      {message && (
        <p className="mt-3 rounded-[9px] border border-[rgba(125,211,252,0.28)] bg-[linear-gradient(100deg,rgba(59,130,246,0.16),rgba(139,92,246,0.1))] px-3 py-[9px] text-[#c7d9f7]">{message}</p>
      )}

      {captioned && (
        <div className="mt-[18px] grid justify-items-start gap-3.5">
          <video className="w-full max-w-[680px]" controls src={captioned} />

          <a
            className={EXTRAS_WARM_BUTTON}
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
