import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  Play, Pause, Scissors, Save,
  Trash2, Undo2, Download, Grip,
} from "lucide-react";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const TIMELINE_CARD =
  "mt-[18px] rounded-[18px] border border-[rgba(139,92,246,0.26)] p-5 text-text shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(45,212,191,0.1),transparent_65%),radial-gradient(480px_260px_at_0%_100%,rgba(139,92,246,0.12),transparent_65%),rgba(13,22,40,0.78)] max-[640px]:rounded-[15px] max-[640px]:p-3.5";

const TIMELINE_TITLE =
  "mt-0 mb-1 w-fit bg-[linear-gradient(105deg,#fff,#99f6e4_55%,#a5b4fc)] bg-clip-text text-[17px] font-bold tracking-[-0.015em] text-transparent";

const TIMELINE_ACTION =
  "inline-flex cursor-pointer items-center gap-[7px] rounded-[10px] border border-line-strong bg-[rgba(255,255,255,0.045)] px-3 py-[9px] text-xs font-medium text-text transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring disabled:opacity-40 enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(94,234,212,0.55)] enabled:hover:bg-[linear-gradient(120deg,rgba(45,212,191,0.24),rgba(99,102,241,0.22))] enabled:hover:text-white enabled:hover:shadow-[0_8px_20px_rgba(2,6,18,0.3),0_0_18px_rgba(45,212,191,0.2)]";

const TIMELINE_EXPORT =
  "relative isolate inline-flex cursor-pointer items-center gap-[7px] overflow-hidden rounded-[10px] border border-[rgba(255,232,190,0.5)] bg-[image:var(--grad-warm)] bg-[length:220%_220%] px-3 py-[9px] text-xs font-bold text-white shadow-[var(--glow-warm)] animate-[kkd-gradient-pan_5s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.45),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] disabled:animate-none disabled:opacity-40 disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(255,236,200,0.7)] enabled:hover:shadow-[0_14px_34px_rgba(251,113,133,0.42),0_0_28px_rgba(251,191,36,0.3)] enabled:hover:brightness-[1.06]";

const TIMELINE_TRIM =
  "mt-[18px] flex flex-wrap items-end gap-3 rounded-[13px] border border-[rgba(139,92,246,0.24)] bg-[radial-gradient(320px_160px_at_100%_0%,rgba(45,212,191,0.08),transparent_70%),rgba(25,38,61,0.68)] p-4";

const TIMELINE_LABEL = "flex flex-col gap-1.5 text-xs text-[#b8c7df]";

const TIMELINE_INPUT =
  "w-[145px] rounded-[9px] border border-line-strong bg-[rgba(7,13,25,0.72)] px-2.5 py-[9px] text-text outline-none focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(34,211,238,0.14)]";

const TIMELINE_CLIP =
  "flex min-w-[45px] shrink basis-0 cursor-grab flex-col items-start justify-center gap-[5px] overflow-hidden rounded-[9px] border border-[rgba(147,179,232,0.55)] bg-[linear-gradient(145deg,#3f5d92,#2d4673)] p-[9px] text-left text-white transition-[transform,filter,box-shadow] duration-[180ms] ease-spring hover:-translate-y-px hover:brightness-[1.1] hover:shadow-[0_6px_16px_rgba(2,6,18,0.35)] [&_strong]:text-[11px] [&_strong]:whitespace-nowrap [&_small]:text-[11px] [&_small]:whitespace-nowrap";

const TIMELINE_CLIP_SELECTED =
  "flex min-w-[45px] shrink basis-0 cursor-grab flex-col items-start justify-center gap-[5px] overflow-hidden rounded-[9px] border border-[rgba(147,179,232,0.55)] bg-[linear-gradient(140deg,#7c5cff,#4c3b85_55%,#0e7490)] bg-[length:200%_200%] p-[9px] text-left text-white shadow-[0_0_22px_rgba(139,92,246,0.45)] outline-2 outline-[#c4b5fd] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,filter,box-shadow] duration-[180ms] ease-spring hover:-translate-y-px hover:brightness-[1.1] [&_strong]:text-[11px] [&_strong]:whitespace-nowrap [&_small]:text-[11px] [&_small]:whitespace-nowrap";

export type TimelineClip = {
  id: string;
  start: number;
  end: number;
};

type Props = {
  projectId: string;
  duration: number;
  initialClips: TimelineClip[];
  initialEdited?: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  onSaved: (clips: TimelineClip[]) => void;
  onCutAndDub: (start: number, end: number) => void;
};

function newId() {
  return `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function timestamp(value: number) {
  const seconds = Math.floor(value);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

function parseTimecode(value: string) {
  const match = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d{1,3})?)$/.exec(value.trim());
  if (!match) return NaN;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function positionOf(clips: TimelineClip[], time: number) {
  let elapsed = 0;

  for (let index = 0; index < clips.length; index++) {
    const length = clips[index].end - clips[index].start;

    if (time < elapsed + length || index === clips.length - 1) {
      return {
        index,
        sourceTime: clips[index].start +
          Math.min(Math.max(time - elapsed, 0), length),
      };
    }

    elapsed += length;
  }

  return { index: 0, sourceTime: 0 };
}

export default function TimelineEditor({
  projectId,
  duration,
  initialClips,
  initialEdited,
  videoRef,
  onSaved,
  onCutAndDub,
}: Props) {
  const [clips, setClips] = useState<TimelineClip[]>(() =>
    initialClips.length
      ? initialClips
      : duration > 0
        ? [{ id: "original", start: 0, end: duration }]
        : []
  );

  const [selected, setSelected] = useState(
    initialClips[0]?.id ?? "original"
  );

  const [playhead, setPlayhead] = useState(0);
  const [history, setHistory] = useState<TimelineClip[][]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [useDubbed, setUseDubbed] = useState(false);
  const [cutStart, setCutStart] = useState("00:00:00");
  const [cutLength, setCutLength] = useState(() => {
    const lengthMs = Math.floor(Math.min(duration, 3600) * 1000);
    const fraction = lengthMs % 1000;
    return timestamp(lengthMs / 1000) + (fraction ? `.${String(fraction).padStart(3, "0")}` : "");
  });
  const [cutError, setCutError] = useState("");
  const [editedUrl, setEditedUrl] = useState(
    initialEdited ? API + initialEdited : ""
  );

  const activeIndex = useRef(0);

  const total = clips.reduce(
    (sum, clip) => sum + clip.end - clip.start,
    0
  );

  const selectedClip = clips.find((clip) => clip.id === selected);

  // Preview the edited order using the existing video element.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !clips.length) return;

    function onTimeUpdate() {
      if (!video) return;

      const index = Math.min(activeIndex.current, clips.length - 1);
      const clip = clips[index];

      const earlier = clips.slice(0, index).reduce(
        (sum, item) => sum + item.end - item.start, 0
      );

      if (
        !video.paused &&
        video.currentTime >= clip.end - 0.035
      ) {
        if (index + 1 < clips.length) {
          activeIndex.current = index + 1;
          video.currentTime = clips[index + 1].start;
          setPlayhead(earlier + clip.end - clip.start);
        } else {
          video.pause();
          setPlayhead(total);
        }

        return;
      }

      if (
        video.currentTime >= clip.start - 0.05 &&
        video.currentTime <= clip.end + 0.05
      ) {
        const relative = Math.max(
          0,
          Math.min(
            video.currentTime - clip.start,
            clip.end - clip.start
          )
        );

        setPlayhead(earlier + relative);
      }
    }

    video.addEventListener("timeupdate", onTimeUpdate);

    return () => {
      video.removeEventListener("timeupdate", onTimeUpdate);
    };
  }, [clips, videoRef, total]);

  function seek(time: number) {
    if (!clips.length) return;

    const next = Math.min(Math.max(time, 0), total);
    const result = positionOf(clips, next);

    activeIndex.current = result.index;
    setPlayhead(next);

    if (videoRef.current) {
      videoRef.current.currentTime = result.sourceTime;
    }
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video || !clips.length) return;

    if (!video.paused) {
      video.pause();
      return;
    }

    seek(playhead >= total - 0.03 ? 0 : playhead);

    video.play().catch(() => {
      setMessage("Browser could not start video playback.");
    });
  }

  function apply(next: TimelineClip[]) {
    videoRef.current?.pause();

    setHistory((previous) => [
      ...previous.slice(-19),
      clips.map((clip) => ({ ...clip })),
    ]);

    setClips(next);
    setDirty(true);
    setEditedUrl("");
    setMessage("Unsaved timeline changes");
    setPlayhead(0);
    activeIndex.current = 0;

    if (videoRef.current && next.length) {
      videoRef.current.currentTime = next[0].start;
    }

    if (!next.find((clip) => clip.id === selected)) {
      setSelected(next[0]?.id ?? "");
    }
  }

  function split() {
    let elapsed = 0;

    for (let index = 0; index < clips.length; index++) {
      const clip = clips[index];
      const length = clip.end - clip.start;
      const relative = playhead - elapsed;

      if (relative > 0.1 && relative < length - 0.1) {
        const middle = clip.start + relative;
        const left = { ...clip, end: middle };
        const right = {
          id: newId(),
          start: middle,
          end: clip.end,
        };

        const next = [...clips];
        next.splice(index, 1, left, right);
        apply(next);
        setSelected(right.id);
        return;
      }

      elapsed += length;
    }

    setMessage("Move the playhead inside a clip to split it.");
  }

  function keepRange(dub = false) {
    const start = parseTimecode(cutStart);
    const length = parseTimecode(cutLength);
    const end = Math.round((start + length) * 1000) / 1000;
    if (!Number.isFinite(start) || !Number.isFinite(length)) {
      setCutError("Enter hours, minutes, and seconds, for example 01:30:00.");
      return;
    }
    if (length < 0.1) {
      setCutError("Choose a clip length of at least 0.1 seconds.");
      return;
    }
    if (end > duration) {
      setCutError("This cut extends past the end of the source video.");
      return;
    }
    setCutError("");
    if (dub) onCutAndDub(start, end);
    else apply([{ id: newId(), start, end }]);
  }

  function trim(field: "start" | "end", value: number) {
    if (!selectedClip || !Number.isFinite(value)) return;

    const updated = {
      ...selectedClip,
      [field]: value,
    };

    if (
      updated.start < 0 ||
      updated.end > duration + 0.01 ||
      updated.end - updated.start < 0.1
    ) {
      setMessage("Keep at least 0.1 seconds of video.");
      return;
    }

    apply(clips.map((clip) =>
      clip.id === selected ? updated : clip
    ));
  }

  function removeSelected() {
    if (clips.length <= 1) {
      setMessage("Keep at least one clip in the timeline.");
      return;
    }

    apply(clips.filter((clip) => clip.id !== selected));
  }

  function reorder(fromId: string, toId: string) {
    if (fromId === toId) return;

    const next = [...clips];
    const from = next.findIndex((clip) => clip.id === fromId);
    const to = next.findIndex((clip) => clip.id === toId);

    if (from < 0 || to < 0) return;

    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    apply(next);
  }

  function undo() {
    if (!history.length) return;

    videoRef.current?.pause();
    const previous = history[history.length - 1];

    setClips(previous);
    setHistory((items) => items.slice(0, -1));
    setDirty(true);
    setPlayhead(0);
    activeIndex.current = 0;
    setSelected(previous[0].id);

    if (videoRef.current) {
      videoRef.current.currentTime = previous[0].start;
    }
  }

  async function request(
    path: string,
    method: string,
    body: unknown
  ) {
    const response = await fetch(API + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : "Request failed"
      );
    }

    return data;
  }

  async function persist() {
    const data = await request(
      `/api/projects/${projectId}/edits`,
      "PUT",
      { clips }
    );

    onSaved(data.clips);
    setDirty(false);
  }

  async function saveTimeline() {
    setBusy(true);

    try {
      await persist();
      setMessage("Timeline saved to your project.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportVideo() {
    setBusy(true);
    setMessage("Exporting video with FFmpeg...");

    try {
      await persist();

      const data = await request(
        `/api/projects/${projectId}/export-edits`,
        "POST",
        { use_dubbed: useDubbed }
      );

      setEditedUrl(API + data.edited);
      setMessage("Edited video exported successfully.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!clips.length) {
    return (
      <section className={TIMELINE_CARD}>
        <h3>Video Timeline</h3>
        <p>Import a video to start editing.</p>
      </section>
    );
  }

  return (
    <section className={TIMELINE_CARD}>
      <div className="flex flex-wrap items-center justify-between gap-[15px]">
        <div>
          <h3 className={TIMELINE_TITLE}>Video Timeline Editor</h3>
          <p className="m-0 text-xs text-muted">Split, trim, reorder, and export video clips.</p>
        </div>

        <div className="flex flex-wrap gap-[7px]">
          <button className={TIMELINE_ACTION} onClick={togglePlay} disabled={busy}>
            <Play size={15} /> / <Pause size={15} />
            Play
          </button>

          <button className={TIMELINE_ACTION} onClick={split} disabled={busy}>
            <Scissors size={16} /> Split
          </button>

          <button
            className={TIMELINE_ACTION}
            onClick={removeSelected}
            disabled={busy || clips.length === 1}
          >
            <Trash2 size={16} /> Delete
          </button>

          <button
            className={TIMELINE_ACTION}
            onClick={undo}
            disabled={busy || !history.length}
          >
            <Undo2 size={16} /> Undo
          </button>

          <button className={TIMELINE_ACTION} onClick={saveTimeline} disabled={busy}>
            <Save size={16} /> Save
          </button>
        </div>
      </div>

      <form className={TIMELINE_TRIM} onSubmit={(event) => {
        event.preventDefault();
        keepRange();
      }}>
        <strong className="w-full text-[13px]">Cut from source video · {timestamp(duration)}</strong>
        <label className={TIMELINE_LABEL}>
          Start time (hh:mm:ss)
          <input className={TIMELINE_INPUT} value={cutStart} onChange={(event) => {
            setCutStart(event.target.value);
            setCutError("");
          }} disabled={busy} />
        </label>
        <label className={TIMELINE_LABEL}>
          Clip length (hh:mm:ss)
          <input className={TIMELINE_INPUT} value={cutLength} onChange={(event) => {
            setCutLength(event.target.value);
            setCutError("");
          }} disabled={busy} />
        </label>
        <button className={TIMELINE_EXPORT} type="submit" disabled={busy}>
          <Scissors size={16} /> Keep only this range
        </button>
        <button className={TIMELINE_EXPORT} type="button" disabled={busy} onClick={() => keepRange(true)}>
          Cut and dub
        </button>
        <small className="basis-full text-[11.5px] leading-[1.55] text-muted">Cut and dub creates a clip project, transcribes its dialogue, translates it into Khmer, and generates voices.</small>
        {cutError && <p className="m-0 w-full text-[13px] text-[#ffc2b3]" role="alert">{cutError}</p>}
      </form>

      <div className="mx-0 mt-[22px] mb-[9px] flex justify-between text-xs text-[#a5b3ce]">
        <span>{timestamp(0)}</span>
        <span>Edited duration: {timestamp(total)}</span>
        <span>{timestamp(total)}</span>
      </div>

      <div className="overflow-x-auto pt-2 pb-3.5">
        <div
          className="relative flex h-[98px] min-w-[620px] gap-[3px] rounded-xl border border-[rgba(139,92,246,0.34)] bg-[linear-gradient(180deg,rgba(12,22,40,0.92),rgba(7,13,25,0.92))] p-[9px_4px] shadow-[inset_0_0_32px_rgba(2,6,18,0.55),0_0_24px_rgba(124,92,255,0.08)]"
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;

            const rect = event.currentTarget.getBoundingClientRect();
            seek((event.clientX - rect.left) / rect.width * total);
          }}
        >
          <div
            className="pointer-events-none absolute -top-2 -bottom-2 z-[3] w-0.5 bg-[#fbbf24] shadow-[0_0_10px_rgba(251,191,36,0.8),0_0_22px_rgba(251,191,36,0.35)] before:ml-[-4px] before:block before:size-2.5 before:rounded-full before:bg-[#fbbf24] before:shadow-[0_0_12px_rgba(251,191,36,0.9)] before:animate-[kkd-pulse-dot_1.8s_ease-in-out_infinite] before:content-['']"
            style={{ left: `${total ? playhead / total * 100 : 0}%` }}
          />

          {clips.map((clip, index) => (
            <button
              type="button"
              key={clip.id}
              draggable
              className={
                selected === clip.id
                  ? TIMELINE_CLIP_SELECTED
                  : TIMELINE_CLIP
              }
              style={{
                flexGrow: clip.end - clip.start,
              }}
              onClick={() => {
                setSelected(clip.id);

                const previousDuration = clips
                  .slice(0, index)
                  .reduce(
                    (sum, item) =>
                      sum + item.end - item.start,
                    0
                  );

                seek(previousDuration);
              }}
              onDragStart={(event) =>
                event.dataTransfer.setData("text/plain", clip.id)
              }
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                reorder(
                  event.dataTransfer.getData("text/plain"),
                  clip.id
                );
              }}
            >
              <Grip size={15} />
              <strong>Clip {index + 1}</strong>
              <small>
                {timestamp(clip.start)}–{timestamp(clip.end)}
              </small>
            </button>
          ))}
        </div>
      </div>

      <input
        className="mt-2 block w-full accent-[#a78bfa]"
        aria-label="Timeline playhead"
        type="range"
        min={0}
        max={Math.max(total, 0.01)}
        step={0.01}
        value={Math.min(playhead, total)}
        onChange={(event) => seek(Number(event.target.value))}
      />

      <p className="text-xs text-muted">
        Drag a clip onto another to reorder it. Use the slider to
        choose a playhead position, then press Split.
      </p>

      {selectedClip && (
        <div className={TIMELINE_TRIM}>
          <strong className="w-full text-[13px]">Selected clip trim</strong>

          <label className={TIMELINE_LABEL}>
            Source start (seconds)
            <input
              className={TIMELINE_INPUT}
              type="number"
              step={0.1}
              min={0}
              max={duration}
              value={Number(selectedClip.start.toFixed(2))}
              onChange={(event) =>
                trim("start", Number(event.target.value))
              }
            />
          </label>

          <label className={TIMELINE_LABEL}>
            Source end (seconds)
            <input
              className={TIMELINE_INPUT}
              type="number"
              step={0.1}
              min={0}
              max={duration}
              value={Number(selectedClip.end.toFixed(2))}
              onChange={(event) =>
                trim("end", Number(event.target.value))
              }
            />
          </label>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={useDubbed}
            onChange={(event) => setUseDubbed(event.target.checked)}
          />
          Use last dubbed video as export source
        </label>

        <button
          className={TIMELINE_EXPORT}
          onClick={exportVideo}
          disabled={busy}
        >
          <Download size={16} /> Export Edited MP4
        </button>
      </div>

      {dirty && (
        <p className="mt-3 rounded-[9px] border border-[rgba(251,191,36,0.3)] bg-[rgba(251,191,36,0.1)] px-3 py-[9px] text-[#fde68a]">You have unsaved timeline changes.</p>
      )}

      {message && <p className="mt-3 text-[13px] text-[#aebcd5]">{message}</p>}

      {editedUrl && (
        <div className="mt-[18px] grid justify-items-start gap-3 rounded-xl border border-[rgba(52,211,153,0.32)] bg-[linear-gradient(105deg,rgba(16,185,129,0.14),rgba(45,212,191,0.08))] p-4">
          <h4 className="m-0 font-bold">Export Preview</h4>

          <video
            controls
            src={editedUrl}
            style={{ width: "100%", maxWidth: 600 }}
          />

          <a
            className="rounded-[9px] bg-[image:var(--grad-cool)] bg-[length:220%_220%] px-[13px] py-[9px] font-semibold text-white no-underline shadow-[0_8px_20px_rgba(45,212,191,0.28)] animate-[kkd-gradient-pan_6s_ease_infinite]"
            href={`${API}/api/projects/${projectId}/download-edited`}
          >
            Download final MP4
          </a>
        </div>
      )}
    </section>
  );
}
