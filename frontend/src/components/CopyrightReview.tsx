import { useEffect, useState } from "react";
import {
  ShieldCheck,
  Plus,
  Trash2,
  Save,
  RefreshCw,
  Download,
} from "lucide-react";

import "./CopyrightReview.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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
    <section className="kkd-rights">
      <div className="kkd-rights-header">
        <div>
          <h3>
            <ShieldCheck size={20} />
            Copyright Review Center
          </h3>
          <p>
            Record permissions, flag scenes,
            mute audio or remove sections.
          </p>
        </div>

        <button onClick={refresh} disabled={busy}>
          <RefreshCw size={16} />
          Refresh edited video
        </button>
      </div>

      {!info?.source ? (
        <p className="kkd-rights-warning">
          Export Edited MP4 in the Timeline Editor first.
          Then click Refresh edited video.
        </p>
      ) : (
        <p className="kkd-rights-info">
          Edited video length: {info.duration.toFixed(2)} seconds
        </p>
      )}

      {info?.stale && (
        <div className="kkd-rights-warning">
          The edited video has changed since your last review.
          Old timestamps may no longer be correct.
          <button
            onClick={() =>
              update({ markers: [] })
            }
          >
            Reset old markers
          </button>
        </div>
      )}

      <div className="kkd-rights-fields">
        <label>
          Source permission status
          <select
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

        <label className="kkd-rights-notes">
          Permission / license notes
          <textarea
            value={review.notes}
            maxLength={2000}
            onChange={(event) =>
              update({ notes: event.target.value })
            }
            placeholder="Record the source, license or written permission here..."
          />
        </label>
      </div>

      <h4>Add a timeline marker</h4>

      <div className="kkd-rights-marker-form">
        <label>
          Start (seconds)
          <input
            type="number"
            min={0}
            step="0.1"
            value={start}
            onChange={(event) =>
              setStart(Number(event.target.value))
            }
          />
        </label>

        <label>
          End (seconds)
          <input
            type="number"
            min={0}
            step="0.1"
            value={end}
            onChange={(event) =>
              setEnd(Number(event.target.value))
            }
          />
        </label>

        <label>
          Action
          <select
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

        <label>
          Reason
          <input
            value={reason}
            maxLength={300}
            onChange={(event) =>
              setReason(event.target.value)
            }
            placeholder="Why review this section?"
          />
        </label>

        <button
          onClick={addMarker}
          disabled={busy || !info?.source || Boolean(info.stale)}
        >
          <Plus size={16} /> Add Marker
        </button>
      </div>

      <div className="kkd-rights-list">
        {review.markers.map((marker) => (
          <div className="kkd-rights-marker" key={marker.id}>
            <div>
              <strong>
                {marker.start.toFixed(2)}s – {marker.end.toFixed(2)}s
              </strong>
              <p>
                {marker.action.toUpperCase()}
                {marker.reason ? ` · ${marker.reason}` : ""}
              </p>
            </div>

            <button
              title="Remove marker"
              onClick={() => removeMarker(marker.id)}
            >
              <Trash2 size={17} />
            </button>
          </div>
        ))}
      </div>

      <div className="kkd-rights-actions">
        <button
          onClick={saveReview}
          disabled={busy || !info?.source}
        >
          <Save size={16} /> Save Review
        </button>

        <button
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
        <p className="kkd-rights-warning">
          Save your changes before exporting.
        </p>
      )}

      {message && <p className="kkd-rights-info">{message}</p>}

      {exported && (
        <div className="kkd-rights-export">
          <video controls src={exported} />
          <a
            href={
              `${API}/api/projects/${projectId}/download-reviewed`
            }
          >
            Download Reviewed MP4
          </a>
        </div>
      )}

      <p className="kkd-rights-disclaimer">
        This tool does not establish copyright clearance.
        Review the actual usage rights before publishing.
        Cutting sections also changes the timing of
        subtitles and dubbed dialogue in the final export.
      </p>
    </section>
  );
}
