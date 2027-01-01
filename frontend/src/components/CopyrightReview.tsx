import { useEffect, useState } from "react";
import {
  ShieldCheck,
  Plus,
  Trash2,
  Save,
  RefreshCw,
  Download,
} from "lucide-react";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const RIGHTS_CARD =
  "mt-[18px] rounded-[15px] border border-[rgba(139,92,246,0.28)] p-[22px] shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(251,191,36,0.1),transparent_65%),radial-gradient(460px_240px_at_0%_100%,rgba(139,92,246,0.12),transparent_65%),rgba(13,22,40,0.78)]";

const RIGHTS_ROW = "flex flex-wrap items-center gap-3";
const RIGHTS_LABEL = "flex flex-col gap-[7px] text-xs text-[#bbc8e2]";
const RIGHTS_FIELD =
  "min-w-0 rounded-lg border border-line-strong bg-[rgba(7,13,25,0.72)] p-2.5 text-white focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)] focus:outline-none";
const RIGHTS_TEXTAREA = `${RIGHTS_FIELD} min-h-[85px] resize-y`;
const RIGHTS_WARNING =
  "my-3.5 rounded-[9px] border border-[rgba(251,191,36,0.32)] bg-[linear-gradient(105deg,rgba(251,191,36,0.16),rgba(251,113,133,0.1))] p-3 text-[13px] text-[#fcd9a4]";
const RIGHTS_INFO = "my-2.5 text-[13px] leading-[1.6] text-muted";

const rightsButton =
  "inline-flex cursor-pointer items-center gap-2 rounded-[9px] border px-[13px] py-2.5 text-xs text-white no-underline transition-[transform,box-shadow,filter,border-color] duration-200 ease-spring disabled:cursor-not-allowed disabled:opacity-45 disabled:animate-none enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_12px_28px_rgba(99,102,241,0.36),0_0_20px_rgba(34,211,238,0.2)]";

const RIGHTS_BUTTON_COOL =
  `${rightsButton} border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] font-bold shadow-[0_8px_20px_rgba(45,212,191,0.28)] animate-[kkd-gradient-pan_6s_ease_infinite]`;

const RIGHTS_BUTTON_PRIMARY =
  `${rightsButton} border-[rgba(210,224,255,0.4)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] font-bold shadow-[0_8px_20px_rgba(99,102,241,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite]`;

const RIGHTS_BUTTON_WARM =
  `${rightsButton} border-[rgba(255,232,190,0.48)] bg-[image:var(--grad-warm)] bg-[length:220%_220%] font-bold shadow-[0_8px_20px_rgba(251,113,133,0.3)] animate-[kkd-gradient-pan_5s_ease_infinite]`;

const RIGHTS_BUTTON_PLAIN =
  `${rightsButton} border-[#7763b4] bg-[linear-gradient(135deg,#7c5cff,#5b7cff)]`;

const RIGHTS_BUTTON_REMOVE =
  `${rightsButton} border-[rgba(251,113,133,0.45)] bg-[linear-gradient(135deg,rgba(244,63,94,0.35),rgba(159,18,57,0.4))] text-[#ffe4e6] shadow-none animate-none enabled:hover:border-[rgba(251,113,133,0.45)] enabled:hover:bg-[linear-gradient(135deg,#f43f5e,#be123c)] enabled:hover:shadow-[0_6px_18px_rgba(244,63,94,0.38)]`;

type Action = "review" | "mute" | "cut";

type Marker = {
  id: string;
  start: number;
  end: number;
  action: Action;
  reason: string;
};

type Review = {
  status: string;
  notes: string;
  markers: Marker[];
  source?: string | null;
};

type ReviewResponse = {
  source: string | null;
  duration: number;
  stale: boolean;
  review: Review;
};

async function request(
  path: string,
  method = "GET",
  body?: unknown
) {
  const response = await fetch(API + path, {
    method,
    headers: body
      ? { "Content-Type": "application/json" }
      : undefined,
    body: body ? JSON.stringify(body) : undefined,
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

export default function CopyrightReview({
  projectId,
}: {
  projectId: string;
}) {
  const [info, setInfo] = useState<ReviewResponse | null>(null);
  const [review, setReview] = useState<Review>({
    status: "unknown",
    notes: "",
    markers: [],
  });

  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(5);
  const [action, setAction] = useState<Action>("review");
  const [reason, setReason] = useState("");

  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [exported, setExported] = useState("");

  async function refresh() {
    setBusy(true);

    try {
      const data: ReviewResponse = await request(
        `/api/projects/${projectId}/rights`
      );

      setInfo(data);
      setReview(data.review);
      setDirty(false);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, [projectId]);

  function update(partial: Partial<Review>) {
    setReview((previous) => ({
      ...previous,
      ...partial,
    }));
    setDirty(true);
    setExported("");
  }

  function addMarker() {
    if (
      !info?.source ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start + 0.14 ||
      end > info.duration + 0.02
    ) {
      setMessage(
        "Enter valid start and end times within the edited video."
      );
      return;
    }

    const overlapping = review.markers.some(
      (marker) =>
        start < marker.end &&
        end > marker.start
    );

    if (overlapping) {
      setMessage("Markers cannot overlap.");
      return;
    }

    if (review.markers.length >= 30) {
      setMessage("Maximum 30 markers.");
      return;
    }

    const id = (
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8)
    );

    update({
      markers: [
        ...review.markers,
        { id, start, end, action, reason },
      ].sort((a, b) => a.start - b.start),
    });

    setReason("");
    setMessage("Marker added. Save the review.");
  }

  function removeMarker(id: string) {
    update({
      markers: review.markers.filter(
        (marker) => marker.id !== id
      ),
    });
  }

  async function saveReview() {
    setBusy(true);

    try {
      const data: ReviewResponse = await request(
        `/api/projects/${projectId}/rights`,
        "PUT",
        {
          status: review.status,
          notes: review.notes,
          markers: review.markers,
        }
      );

      setInfo(data);
      setReview(data.review);
      setDirty(false);
      setExported("");
      setMessage("Review saved successfully.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportVideo() {
    setBusy(true);
    setMessage("Processing reviewed MP4...");

    try {
      const result = await request(
        `/api/projects/${projectId}/export-rights`,
        "POST"
      );

      setExported(API + result.video);
      setMessage("Reviewed MP4 exported.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={RIGHTS_CARD}>
      <div className={`${RIGHTS_ROW} justify-between`}>
        <div>
          <h3 className="m-0 flex w-fit items-center gap-[9px] bg-[linear-gradient(105deg,#fff,#fde68a_55%,#67e8f9)] bg-clip-text text-transparent">
            <ShieldCheck
              size={20}
              className="box-content rounded-[9px] border border-[rgba(253,230,138,0.45)] bg-[linear-gradient(135deg,rgba(251,191,36,0.55),rgba(251,113,133,0.4))] p-1.5 text-white shadow-[0_0_18px_rgba(251,191,36,0.25)]"
            />
            Copyright Review Center
          </h3>
          <p className="text-[13px] leading-[1.6] text-muted">
            Record permissions, flag scenes,
            mute audio or remove sections.
          </p>
        </div>

        <button className={RIGHTS_BUTTON_COOL} onClick={refresh} disabled={busy}>
          <RefreshCw size={16} />
          Refresh edited video
        </button>
      </div>

      {!info?.source ? (
        <p className={RIGHTS_WARNING}>
          Export Edited MP4 in the Timeline Editor first.
          Then click Refresh edited video.
        </p>
      ) : (
        <p className={RIGHTS_INFO}>
          Edited video length: {info.duration.toFixed(2)} seconds
        </p>
      )}

      {info?.stale && (
        <div className={RIGHTS_WARNING}>
          The edited video has changed since your last review.
          Old timestamps may no longer be correct.
          <button
            className={RIGHTS_BUTTON_PLAIN}
            onClick={() =>
              update({ markers: [] })
            }
          >
            Reset old markers
          </button>
        </div>
      )}

      <div className="mx-0 my-[22px] grid grid-cols-[minmax(180px,1fr)_2fr] gap-3.5 max-[700px]:grid-cols-1">
        <label className={RIGHTS_LABEL}>
          Source permission status
          <select
            className={RIGHTS_FIELD}
            value={review.status}
            onChange={(event) =>
              update({ status: event.target.value })
            }
          >
            <option value="unknown">Unknown / unverified</option>
            <option value="owned">I own the content</option>
            <option value="licensed">Licensed content</option>
            <option value="permission">Permission received</option>
            <option value="public_domain">Public domain (verify)</option>
          </select>
        </label>

        <label className={RIGHTS_LABEL}>
          Permission / license notes
          <textarea
            className={RIGHTS_TEXTAREA}
            value={review.notes}
            maxLength={2000}
            onChange={(event) =>
              update({ notes: event.target.value })
            }
            placeholder="Record the source, license or written permission here..."
          />
        </label>
      </div>

      <h4 className="my-[1.33em] text-base font-bold">Add a timeline marker</h4>

      <div className={RIGHTS_ROW}>
        <label className={`${RIGHTS_LABEL} flex-[1_1_125px] last-of-type:flex-[2_1_180px]`}>
          Start (seconds)
          <input
            className={RIGHTS_FIELD}
            type="number"
            min={0}
            step="0.1"
            value={start}
            onChange={(event) =>
              setStart(Number(event.target.value))
            }
          />
        </label>

        <label className={`${RIGHTS_LABEL} flex-[1_1_125px] last-of-type:flex-[2_1_180px]`}>
          End (seconds)
          <input
            className={RIGHTS_FIELD}
            type="number"
            min={0}
            step="0.1"
            value={end}
            onChange={(event) =>
              setEnd(Number(event.target.value))
            }
          />
        </label>

        <label className={`${RIGHTS_LABEL} flex-[1_1_125px] last-of-type:flex-[2_1_180px]`}>
          Action
          <select
            className={RIGHTS_FIELD}
            value={action}
            onChange={(event) =>
              setAction(event.target.value as Action)
            }
          >
            <option value="review">Flag only</option>
            <option value="mute">Mute soundtrack</option>
            <option value="cut">Cut video section</option>
          </select>
        </label>

        <label className={`${RIGHTS_LABEL} flex-[1_1_125px] last-of-type:flex-[2_1_180px]`}>
          Reason
          <input
            className={RIGHTS_FIELD}
            value={reason}
            maxLength={300}
            onChange={(event) =>
              setReason(event.target.value)
            }
            placeholder="Why review this section?"
          />
        </label>

        <button
          className={RIGHTS_BUTTON_PRIMARY}
          onClick={addMarker}
          disabled={busy || !info?.source || Boolean(info.stale)}
        >
          <Plus size={16} /> Add Marker
        </button>
      </div>

      <div className="mx-0 my-[22px] grid gap-[9px]">
        {review.markers.map((marker) => (
          <div
            className={`${RIGHTS_ROW} justify-between rounded-[9px] border border-line bg-[rgba(25,38,61,0.68)] p-3 transition-[transform,border-color,box-shadow] duration-200 ease-spring hover:-translate-y-px hover:border-[rgba(139,92,246,0.4)] hover:shadow-[0_8px_20px_rgba(2,6,18,0.3)]`}
            key={marker.id}
          >
            <div>
              <strong>
                {marker.start.toFixed(2)}s – {marker.end.toFixed(2)}s
              </strong>
              <p className="mt-1.5 mb-0 text-xs text-[#aebcda]">
                {marker.action.toUpperCase()}
                {marker.reason ? ` · ${marker.reason}` : ""}
              </p>
            </div>

            <button
              className={RIGHTS_BUTTON_REMOVE}
              title="Remove marker"
              onClick={() => removeMarker(marker.id)}
            >
              <Trash2 size={17} />
            </button>
          </div>
        ))}
      </div>

      <div className={RIGHTS_ROW}>
        <button
          className={RIGHTS_BUTTON_PRIMARY}
          onClick={saveReview}
          disabled={busy || !info?.source}
        >
          <Save size={16} /> Save Review
        </button>

        <button
          className={RIGHTS_BUTTON_WARM}
          onClick={exportVideo}
          disabled={
            busy || dirty ||
            !info?.source || Boolean(info.stale)
          }
        >
          <Download size={16} /> Export Reviewed MP4
        </button>
      </div>

      {dirty && (
        <p className={RIGHTS_WARNING}>
          Save your changes before exporting.
        </p>
      )}

      {message && <p className={RIGHTS_INFO}>{message}</p>}

      {exported && (
        <div className="mt-5 grid justify-items-start gap-3.5">
          <video className="w-full max-w-[650px]" controls src={exported} />
          <a
            className={RIGHTS_BUTTON_WARM}
            href={
              `${API}/api/projects/${projectId}/download-reviewed`
            }
          >
            Download Reviewed MP4
          </a>
        </div>
      )}

      <p className="text-[13px] leading-[1.6] text-muted">
        This tool does not establish copyright clearance.
        Review the actual usage rights before publishing.
        Cutting sections also changes the timing of
        subtitles and dubbed dialogue in the final export.
      </p>
    </section>
  );
}
