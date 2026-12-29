import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  Play, Pause, Scissors, Save,
  Trash2, Undo2, Download, Grip,
} from "lucide-react";

import "./TimelineEditor.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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
      <section className="kkd-timeline">
        <h3>Video Timeline</h3>
        <p>Import a video to start editing.</p>
      </section>
    );
  }

  return (
    <section className="kkd-timeline">
      <div className="kkd-timeline-header">
        <div>
          <h3>Video Timeline Editor</h3>
          <p>Split, trim, reorder, and export video clips.</p>
        </div>

        <div className="kkd-timeline-actions">
          <button onClick={togglePlay} disabled={busy}>
            <Play size={15} /> / <Pause size={15} />
            Play
          </button>

          <button onClick={split} disabled={busy}>
            <Scissors size={16} /> Split
          </button>

          <button
            onClick={removeSelected}
            disabled={busy || clips.length === 1}
          >
            <Trash2 size={16} /> Delete
          </button>

          <button
            onClick={undo}
            disabled={busy || !history.length}
          >
            <Undo2 size={16} /> Undo
          </button>

          <button onClick={saveTimeline} disabled={busy}>
            <Save size={16} /> Save
          </button>
        </div>
      </div>

      <form className="kkd-trim-controls" onSubmit={(event) => {
        event.preventDefault();
        keepRange();
      }}>
        <strong>Cut from source video · {timestamp(duration)}</strong>
        <label>
          Start time (hh:mm:ss)
          <input value={cutStart} onChange={(event) => {
            setCutStart(event.target.value);
            setCutError("");
          }} disabled={busy} />
        </label>
        <label>
          Clip length (hh:mm:ss)
          <input value={cutLength} onChange={(event) => {
            setCutLength(event.target.value);
            setCutError("");
          }} disabled={busy} />
        </label>
        <button className="kkd-export-button" type="submit" disabled={busy}>
          <Scissors size={16} /> Keep only this range
        </button>
        <button className="kkd-export-button" type="button" disabled={busy} onClick={() => keepRange(true)}>
          Cut and dub
        </button>
        <small>Cut and dub creates a clip project, transcribes its dialogue, translates it into Khmer, and generates voices.</small>
        {cutError && <p className="kkd-cut-error" role="alert">{cutError}</p>}
      </form>

      <div className="kkd-timeline-ruler">
        <span>{timestamp(0)}</span>
        <span>Edited duration: {timestamp(total)}</span>
        <span>{timestamp(total)}</span>
      </div>

      <div className="kkd-timeline-scroll">
        <div
          className="kkd-timeline-track"
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;

            const rect = event.currentTarget.getBoundingClientRect();
            seek((event.clientX - rect.left) / rect.width * total);
          }}
        >
          <div
            className="kkd-playhead"
            style={{ left: `${total ? playhead / total * 100 : 0}%` }}
          />

          {clips.map((clip, index) => (
            <button
              type="button"
              key={clip.id}
              draggable
              className={
                selected === clip.id
                  ? "kkd-timeline-clip selected"
                  : "kkd-timeline-clip"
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
        className="kkd-timeline-seeker"
        aria-label="Timeline playhead"
        type="range"
        min={0}
        max={Math.max(total, 0.01)}
        step={0.01}
        value={Math.min(playhead, total)}
        onChange={(event) => seek(Number(event.target.value))}
      />

      <p className="kkd-timeline-hint">
        Drag a clip onto another to reorder it. Use the slider to
        choose a playhead position, then press Split.
      </p>

      {selectedClip && (
        <div className="kkd-trim-controls">
          <strong>Selected clip trim</strong>

          <label>
            Source start (seconds)
            <input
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

          <label>
            Source end (seconds)
            <input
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

      <div className="kkd-export-controls">
        <label>
          <input
            type="checkbox"
            checked={useDubbed}
            onChange={(event) => setUseDubbed(event.target.checked)}
          />
          Use last dubbed video as export source
        </label>

        <button
          className="kkd-export-button"
          onClick={exportVideo}
          disabled={busy}
        >
          <Download size={16} /> Export Edited MP4
        </button>
      </div>

      {dirty && (
        <p className="kkd-unsaved">You have unsaved timeline changes.</p>
      )}

      {message && <p className="kkd-status">{message}</p>}

      {editedUrl && (
        <div className="kkd-export-result">
          <h4>Export Preview</h4>

          <video
            controls
            src={editedUrl}
            style={{ width: "100%", maxWidth: 600 }}
          />

          <a href={`${API}/api/projects/${projectId}/download-edited`}>
            Download final MP4
          </a>
        </div>
      )}
    </section>
  );
}
