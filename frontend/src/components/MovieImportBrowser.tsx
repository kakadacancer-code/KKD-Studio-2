import { useEffect, useRef, useState } from "react";
import {
  Search,
  Film,
  ListVideo,
  Download,
  CheckCircle2,
  LoaderCircle,
} from "lucide-react";

import type { SubtitleSegment } from "./SubtitleEditor";
import "./MovieImportBrowser.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

type Video = {
  platform: string;
  title: string;
  url: string;
  thumbnail: string | null;
  duration: number | null;
  episode_number: number | null;
};

type Project = {
  id: string;
  name: string;
  video: string | null;
  duration: number;
  created_at: string;
  segments?: SubtitleSegment[];
};

type InspectResult = {
  title: string;
  episodes: Video[];
  is_series: boolean;
  page: number;
  has_more: boolean;
};

type ImportJob = {
  stage: string;
  percent: number | null;
  downloaded?: number;
  message: string;
  project?: Project | null;
};

type Props = {
  onImported: (project: Project) => void;
};

const PLATFORMS = [
  { id: "all", label: "All Platforms" },
  { id: "youtube", label: "YouTube" },
  { id: "bilibili", label: "Bilibili" },
  { id: "douyin", label: "Douyin" },
  { id: "kuaishou", label: "Kuaishou" },
  { id: "xigua", label: "Xigua Video" },
  { id: "acfun", label: "AcFun" },
  { id: "weibo", label: "Weibo" },
];

async function request(
  path: string,
  method = "GET",
  body?: unknown
) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: body
      ? { "Content-Type": "application/json" }
      : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  const result = await response.json();

  if (!response.ok) {
    throw new Error(
      typeof result.detail === "string"
        ? result.detail
        : "Request failed"
    );
  }

  return result;
}

function lengthLabel(seconds: number | null) {
  if (!seconds || seconds <= 0) return "Duration unknown";

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remaining = Math.floor(seconds % 60);

  if (hours) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}m ${remaining}s`;
}

function Cover({ video }: { video: Video }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="movie-cover">
      {video.thumbnail && !failed ? (
        <img
          src={video.thumbnail}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <Film size={38} />
      )}
    </div>
  );
}

export default function MovieImportBrowser({
  onImported,
}: Props) {
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState("all");
  const [results, setResults] = useState<Video[]>([]);
  const [loading, setLoading] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [notice, setNotice] = useState("");

  const [series, setSeries] = useState<InspectResult | null>(null);
  const [episodePage, setEpisodePage] = useState(1);
  const [selectedEpisode, setSelectedEpisode] = useState<Video | null>(
    null
  );

  const [permission, setPermission] = useState(false);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);

  const selectedSource = useRef("");
  const completedJob = useRef<string | null>(null);

  async function searchMovies() {
    const typed = query.trim();

    if (
      /^https:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(
        typed
      )
    ) {
      await inspect(typed, 1);
      return;
    }


    if (query.trim().length < 2) {
      setNotice("Enter at least two characters.");
      return;
    }

    setLoading(true);
    setResults([]);
    setSeries(null);
    setSelectedEpisode(null);
    setNotice("");

    try {
      const result = await request(
        "/api/movie/search",
        "POST",
        {
          query: query.trim(),
          platform,
        }
      );

      setResults(result.results ?? []);

      const unavailable = Object.keys(result.errors ?? {});

      if (unavailable.length) {
        setNotice(
          `Search was limited on: ${unavailable.join(", ")}. ` +
          "Some sites may block public searching."
        );
      } else if (!result.results?.length) {
        setNotice(
          "No videos found. Try the original Chinese movie title."
        );
      }
    } catch (error) {
      setNotice(String(error));
    } finally {
      setLoading(false);
    }
  }

  async function inspect(
    url: string,
    page: number = 1
  ) {
    setInspecting(true);
    setNotice("");
    setSeries(null);
    setSelectedEpisode(null);
    selectedSource.current = url;

    try {
      const result = await request(
        "/api/movie/inspect",
        "POST",
        { url, page }
      ) as InspectResult;

      setSeries(result);
      setEpisodePage(page);

      if (result.episodes.length === 1) {
        setSelectedEpisode(result.episodes[0]);
      }
    } catch (error) {
      setNotice(
        "Could not inspect this result: " + String(error)
      );
    } finally {
      setInspecting(false);
    }
  }

  async function startImport() {
    if (!selectedEpisode) return;

    if (!permission) {
      setNotice(
        "Confirm you own or have permission to import this video."
      );
      return;
    }

    if (jobId && job?.stage !== "done" && job?.stage !== "error") {
      setNotice("An import is already in progress.");
      return;
    }

    setStarting(true);
    setNotice("");
    setJob(null);

    try {
      // Always create a new project for each episode.
      // Existing projects are never overwritten.
      const project = await request(
        "/api/projects",
        "POST",
        {
          name: selectedEpisode.title.slice(0, 80),
        }
      );

      const started = await request(
        "/api/movie/import",
        "POST",
        {
          project_id: project.id,
          url: selectedEpisode.url,
          permission_confirmed: true,
        }
      );

      completedJob.current = null;
      setJobId(started.job_id);
      setJob({
        stage: "queued",
        percent: null,
        message: "Import queued...",
      });
    } catch (error) {
      setNotice("Import could not start: " + String(error));
    } finally {
      setStarting(false);
    }
  }

  useEffect(() => {
    if (!jobId) return;

    let cancelled = false;

    async function checkProgress() {
      try {
        const current = await request(
          `/api/movie/import/${jobId}`
        ) as ImportJob;

        if (cancelled) return;

        setJob(current);

        if (
          current.stage === "done" &&
          current.project &&
          completedJob.current !== jobId
        ) {
          completedJob.current = jobId;
          onImported(current.project);
        }
      } catch (error) {
        if (!cancelled) {
          setNotice("Import status error: " + String(error));
        }
      }
    }

    void checkProgress();

    const timer = window.setInterval(() => {
      void checkProgress();
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [jobId, onImported]);


  // KKD_EPISODE_IMPORT_VISIBILITY_V1
  useEffect(() => {
    if (series) {
      document
        .querySelector(".movie-episodes")
        ?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
    }
  }, [series]);

  return (
    <section className="movie-browser">
      <div className="movie-header">
        <div>
          <span className="movie-eyebrow">KKD MOVIE LIBRARY</span>
          <h1>Find Movies & Episodes</h1>
          <p>
            Search by title, choose an available episode,
            then import it into KKD Studio.
          </p>
        </div>
      </div>

      <form
        className="movie-search"
        onSubmit={(event) => {
          event.preventDefault();
          void searchMovies();
        }}
      >
        <Search size={20} />

        <input
          value={query}
          onChange={(event) =>
            setQuery(event.target.value)
          }
          placeholder="Search movie title or paste YouTube playlist URL..."
        />

        <button disabled={loading} type="submit">
          {loading ? "Searching..." : "Search Movies"}
        </button>
      </form>

      <div className="movie-platforms">
        {PLATFORMS.map((item) => (
          <button
            type="button"
            key={item.id}
            className={
              platform === item.id ? "selected" : ""
            }
            onClick={() => setPlatform(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <p className="movie-info">
        Search YouTube videos and Bilibili series.
        YouTube playlists can show individual episodes. Other platforms may return indexed pages that need
        verification before importing.
      </p>

      {notice && (
        <div className="movie-notice" role="status">
          {notice}
        </div>
      )}

      {series && (
        <section className="movie-episodes">
          <div className="movie-section-heading">
            <div>
              <h2>{series.title}</h2>
              <p>
                {series.is_series
                  ? "Choose an episode to import"
                  : "Single video or no episode list available"}
              </p>
            </div>
          </div>

          <div className="movie-episode-grid">
            {series.episodes.map((episode, index) => (
              <button
                type="button"
                key={`${episode.url}-${index}`}
                className={
                  selectedEpisode?.url === episode.url
                    ? "movie-episode active"
                    : "movie-episode"
                }
                onClick={() =>
                  setSelectedEpisode(episode)
                }
              >
                <Cover video={episode} />
                <span>
                  {episode.episode_number
                    ? `Episode ${episode.episode_number}`
                    : `Part ${(episodePage - 1) * 40 + index + 1}`}
                </span>
                <strong>{episode.title}</strong>
                <small>{lengthLabel(episode.duration)}</small>
              </button>
            ))}
          </div>

          {series.is_series && (
            <div className="movie-page-buttons">
              <button
                disabled={inspecting || episodePage === 1}
                onClick={() =>
                  void inspect(
                    selectedSource.current,
                    episodePage - 1
                  )
                }
              >
                Previous Episodes
              </button>

              <span>Page {episodePage}</span>

              <button
                disabled={
                  inspecting || !series.has_more
                }
                onClick={() =>
                  void inspect(
                    selectedSource.current,
                    episodePage + 1
                  )
                }
              >
                Next Episodes
              </button>
            </div>
          )}

          {selectedEpisode && (
            <div className="movie-import-panel">
              <h3>
                <CheckCircle2 size={19} />
                Selected Video
              </h3>

              <strong>{selectedEpisode.title}</strong>
              <p>
                {lengthLabel(selectedEpisode.duration)}
              </p>

              <label className="movie-permission">
                <input
                  type="checkbox"
                  checked={permission}
                  onChange={(event) =>
                    setPermission(event.target.checked)
                  }
                />
                I own or have permission to download,
                edit and translate this video.
              </label>

              <button
                className="movie-import-button"
                disabled={
                  !permission ||
                  starting ||
                  (Boolean(jobId) &&
                    job?.stage !== "done" &&
                    job?.stage !== "error")
                }
                onClick={() => void startImport()}
              >
                <Download size={18} />
                {starting
                  ? "Starting import..."
                  : "Import Episode to KKD"}
              </button>
            </div>
          )}
        </section>
      )}

      <div className="movie-results">
        {results.map((video, index) => (
          <article
            className="movie-result"
            key={`${video.url}-${index}`}
          >
            <Cover video={video} />

            <div className="movie-result-body">
              <span className="movie-platform-name">
                {video.platform}
              </span>

              <h3>{video.title}</h3>

              <p>{lengthLabel(video.duration)}</p>

              <button
                type="button"
                disabled={inspecting}
                onClick={() =>
                  void inspect(video.url)
                }
              >
                <ListVideo size={16} />
                Check & Choose Episode
              </button>
            </div>
          </article>
        ))}
      </div>

      {inspecting && (
        <p className="movie-loading">
          <LoaderCircle size={18} />
          Checking available episodes...
        </p>
      )}

      {job && (
        <section className="movie-progress">
          <h3>Movie Import Progress</h3>

          <p>{job.message}</p>

          <div className="movie-progress-track">
            <div
              style={{
                width: `${Math.max(
                  0,
                  Math.min(100, job.percent ?? 0)
                )}%`,
              }}
            />
          </div>

          <p>
            Stage: {job.stage}
            {job.percent !== null
              ? ` · ${job.percent.toFixed(1)}%`
              : ""}
          </p>

          {job.stage === "done" && (
            <p>
              Import completed. The new project
              is ready for Chinese transcription,
              Gemini translation and Khmer dubbing.
            </p>
          )}
        </section>
      )}

      <p className="movie-footnote">
        No fixed 15-minute limit. Longer videos need more
        download time, disk space and processing resources.
        Some videos require login or are protected and cannot
        be imported through this tool.
      </p>
    </section>
  );
}

// KKD_YOUTUBE_FRONTEND_V1
