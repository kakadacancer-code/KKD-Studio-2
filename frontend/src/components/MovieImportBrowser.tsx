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

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const MOVIE_BROWSER =
  "box-border w-full rounded-[17px] border border-[rgba(139,92,246,0.3)] p-[26px] text-text shadow-[0_18px_44px_rgba(2,6,18,0.36),0_0_34px_rgba(124,92,255,0.1)] [background:radial-gradient(620px_300px_at_100%_0%,rgba(139,92,246,0.18),transparent_65%),radial-gradient(520px_280px_at_0%_100%,rgba(45,212,191,0.1),transparent_65%),rgba(13,22,40,0.8)] max-[680px]:p-4";

const MOVIE_PRIMARY_BUTTON =
  "relative isolate inline-flex cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-[9px] border border-[rgba(210,224,255,0.4)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] px-[18px] py-[13px] font-bold text-white shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_12px_30px_rgba(99,102,241,0.45),0_0_24px_rgba(34,211,238,0.3)]";

const MOVIE_COOL_BUTTON =
  "relative isolate inline-flex cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-[9px] border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] px-[18px] py-[13px] font-bold text-white shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_12px_30px_rgba(45,212,191,0.4),0_0_24px_rgba(56,189,248,0.26)]";

const MOVIE_PILL =
  "cursor-pointer rounded-[20px] border border-[#435272] bg-[#222d44] px-[13px] py-[9px] text-[#c0cee7] transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(167,139,250,0.55)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]";

const MOVIE_PILL_ACTIVE =
  "cursor-pointer rounded-[20px] border border-[rgba(165,243,252,0.5)] bg-[linear-gradient(120deg,rgba(139,92,246,0.7),rgba(14,165,233,0.45))] bg-[length:220%_220%] px-[13px] py-[9px] text-white shadow-[0_0_18px_rgba(124,92,255,0.3)] animate-[kkd-gradient-pan_7s_ease_infinite] transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px";

const MOVIE_EPISODE =
  "cursor-pointer overflow-hidden rounded-[13px] border border-line bg-[rgba(25,38,61,0.66)] px-0 pt-0 pb-3 text-left text-white transition-[transform,border-color,box-shadow,background] duration-[240ms] ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.45)] hover:shadow-[0_10px_24px_rgba(2,6,18,0.34)]";

const MOVIE_EPISODE_ACTIVE =
  "cursor-pointer overflow-hidden rounded-[13px] border-2 border-[#c4b5fd] bg-[linear-gradient(140deg,rgba(139,92,246,0.5),rgba(14,165,233,0.28)_60%,#342a50)] px-0 pt-0 pb-3 text-left text-white shadow-[0_0_22px_rgba(124,92,255,0.32)] transition-[transform,border-color,box-shadow,background] duration-[240ms] ease-spring";

const MOVIE_PANEL =
  "mt-5 rounded-xl border border-[rgba(94,234,212,0.4)] p-[19px] shadow-[0_12px_28px_rgba(2,6,18,0.28),0_0_24px_rgba(45,212,191,0.12)] [background:radial-gradient(360px_180px_at_100%_0%,rgba(45,212,191,0.14),transparent_70%),rgba(16,52,54,0.72)]";

const MOVIE_RESULT =
  "group min-w-0 overflow-hidden rounded-[13px] border border-line bg-[rgba(25,38,61,0.66)] transition-[transform,border-color,box-shadow] duration-[240ms] ease-spring hover:-translate-y-1 hover:border-[rgba(139,92,246,0.5)] hover:shadow-[0_16px_34px_rgba(2,6,18,0.42),0_0_24px_rgba(124,92,255,0.16)]";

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
    <div className="flex aspect-video w-full items-center justify-center overflow-hidden bg-[linear-gradient(140deg,#3a2b63,#14253a)] text-[#d6c9ff]">
      {video.thumbnail && !failed ? (
        <img
          className="size-full object-cover transition-transform duration-500 ease-spring group-hover:scale-[1.04]"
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
    let timer = 0;

    function stopPolling() {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
    }

    async function checkProgress() {
      try {
        const current = await request(
          `/api/movie/import/${jobId}`
        ) as ImportJob;

        if (cancelled) return;

        setJob(current);

        if (
          current.stage === "done" ||
          current.stage === "error"
        ) {
          stopPolling();
        }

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
          stopPolling();
          setNotice("Import status error: " + String(error));
        }
      }
    }

    void checkProgress();

    timer = window.setInterval(() => {
      void checkProgress();
    }, 2000);

    return () => {
      cancelled = true;
      stopPolling();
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
    <section className={MOVIE_BROWSER}>
      <div>
        <div>
          <span className="inline-block text-[11px] font-bold tracking-[2px] text-[#f5d0fe] [text-shadow:0_0_16px_rgba(232,121,249,0.55)]">KKD MOVIE LIBRARY</span>
          <h1 className="mx-0 mt-1.5 mb-2.5 w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_55%,#67e8f9)] bg-clip-text text-[30px] font-bold text-transparent">Find Movies & Episodes</h1>
          <p className="m-0 text-[13px] leading-[1.7] text-muted">
            Search by title, choose an available episode,
            then import it into KKD Studio.
          </p>
        </div>
      </div>

      <form
        className="mx-0 mt-6 mb-[15px] flex items-center gap-3 rounded-xl border border-line-strong bg-[rgba(7,13,25,0.72)] py-[7px] pr-2 pl-[15px] transition-[border-color,box-shadow] duration-200 focus-within:border-[rgba(125,211,252,0.6)] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.18),0_0_24px_rgba(34,211,238,0.12)] max-[680px]:flex-wrap"
        onSubmit={(event) => {
          event.preventDefault();
          void searchMovies();
        }}
      >
        <Search size={20} />

        <input
          className="min-w-0 flex-1 border-0 bg-transparent py-3 text-white outline-none"
          value={query}
          onChange={(event) =>
            setQuery(event.target.value)
          }
          placeholder="Search movie title or paste YouTube playlist URL..."
        />

        <button
          className={`${MOVIE_PRIMARY_BUTTON} max-[680px]:w-full`}
          disabled={loading}
          type="submit"
        >
          {loading ? "Searching..." : "Search Movies"}
        </button>
      </form>

      <div className="flex flex-wrap gap-2">
        {PLATFORMS.map((item) => (
          <button
            type="button"
            key={item.id}
            className={
              platform === item.id ? MOVIE_PILL_ACTIVE : MOVIE_PILL
            }
            onClick={() => setPlatform(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <p className="text-[13px] leading-[1.7] text-muted">
        Search YouTube videos and Bilibili series.
        YouTube playlists can show individual episodes. Other platforms may return indexed pages that need
        verification before importing.
      </p>

      {notice && (
        <div
          className="mx-0 my-[18px] rounded-[10px] border border-[rgba(192,132,252,0.34)] bg-[linear-gradient(105deg,rgba(139,92,246,0.24),rgba(217,70,239,0.16))] p-[15px] text-[13px] leading-[1.6] text-[#f0e4ff] animate-[kkd-rise_0.3s_var(--ease-spring)]"
          role="status"
        >
          {notice}
        </div>
      )}

      {series && (
        <section className="movie-episodes mt-[30px] border-t border-[#425071] pt-[22px]">
          <div>
            <div>
              <h2 className="mx-0 mb-2 text-[21px] font-bold">{series.title}</h2>
              <p className="m-0 text-[13px] text-muted">
                {series.is_series
                  ? "Choose an episode to import"
                  : "Single video or no episode list available"}
              </p>
            </div>
          </div>

          <div className="mx-0 my-[18px] grid grid-cols-4 gap-3 max-[1050px]:grid-cols-3 max-[680px]:grid-cols-1">
            {series.episodes.map((episode, index) => (
              <button
                type="button"
                key={`${episode.url}-${index}`}
                className={
                  selectedEpisode?.url === episode.url
                    ? MOVIE_EPISODE_ACTIVE
                    : MOVIE_EPISODE
                }
                onClick={() =>
                  setSelectedEpisode(episode)
                }
              >
                <Cover video={episode} />
                <span className="mx-[11px] mt-2.5 block text-[11px] text-[#ddd6fe]">
                  {episode.episode_number
                    ? `Episode ${episode.episode_number}`
                    : `Part ${(episodePage - 1) * 40 + index + 1}`}
                </span>
                <strong className="mx-[11px] mt-2.5 block text-xs leading-[1.5] [overflow-wrap:anywhere]">{episode.title}</strong>
                <small className="mx-[11px] mt-2.5 block text-xs text-muted">{lengthLabel(episode.duration)}</small>
              </button>
            ))}
          </div>

          {series.is_series && (
            <div className="mx-0 my-[15px] flex flex-wrap items-center justify-between gap-3">
              <button
                className={MOVIE_PILL}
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
                className={MOVIE_PILL}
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
            <div className={MOVIE_PANEL}>
              <h3 className="mx-0 mt-0 mb-3 flex items-center gap-2 font-bold">
                <CheckCircle2 size={19} />
                Selected Video
              </h3>

              <strong className="block [overflow-wrap:anywhere]">{selectedEpisode.title}</strong>
              <p className="m-0 text-[13px] text-[#b9d4d3]">
                {lengthLabel(selectedEpisode.duration)}
              </p>

              <label className="mx-0 my-5 flex items-start gap-[9px] text-[13px] leading-[1.6]">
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
                className={MOVIE_COOL_BUTTON}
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

      <div className="mt-6 grid grid-cols-3 gap-[15px] max-[1050px]:grid-cols-2 max-[680px]:grid-cols-1">
        {results.map((video, index) => (
          <article
            className={MOVIE_RESULT}
            key={`${video.url}-${index}`}
          >
            <Cover video={video} />

            <div className="p-[15px]">
              <span className="text-[11px] uppercase text-[#c4b5fd]">
                {video.platform}
              </span>

              <h3 className="mx-0 my-2.5 text-sm leading-[1.6] [overflow-wrap:anywhere]">{video.title}</h3>

              <p className="text-xs text-muted">{lengthLabel(video.duration)}</p>

              <button
                className={`${MOVIE_PRIMARY_BUTTON} mt-3.5 w-full`}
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
        <p className="mt-[18px] flex items-center gap-2 text-[#c7d9f7]">
          <LoaderCircle size={18} />
          Checking available episodes...
        </p>
      )}

      {job && (
        <section className={MOVIE_PANEL}>
          <h3 className="mx-0 mt-0 mb-3 font-bold">Movie Import Progress</h3>

          <p className="text-[13px] leading-[1.6] text-[#d4eee9]">{job.message}</p>

          <div className="mx-0 my-[15px] h-3 overflow-hidden rounded-[10px] bg-[rgba(7,20,26,0.9)] shadow-[inset_0_0_10px_rgba(2,6,18,0.5)]">
            <div
              className="h-full rounded-[inherit] bg-[image:var(--grad-cool)] bg-[length:220%_100%] shadow-[0_0_14px_rgba(45,212,191,0.45)] transition-[width] duration-200 animate-[kkd-gradient-pan_2.4s_linear_infinite]"
              style={{
                width: `${Math.max(
                  0,
                  Math.min(100, job.percent ?? 0)
                )}%`,
              }}
            />
          </div>

          <p className="text-[13px] leading-[1.6] text-[#d4eee9]">
            Stage: {job.stage}
            {job.percent !== null
              ? ` · ${job.percent.toFixed(1)}%`
              : ""}
          </p>

          {job.stage === "done" && (
            <p className="text-[13px] leading-[1.6] text-[#d4eee9]">
              Import completed. The new project
              is ready for Chinese transcription,
              Gemini translation and Khmer dubbing.
            </p>
          )}
        </section>
      )}

      <p className="mt-[25px] text-[13px] leading-[1.7] text-muted">
        No fixed 15-minute limit. Longer videos need more
        download time, disk space and processing resources.
        Some videos require login or are protected and cannot
        be imported through this tool.
      </p>
    </section>
  );
}

// KKD_YOUTUBE_FRONTEND_V1
