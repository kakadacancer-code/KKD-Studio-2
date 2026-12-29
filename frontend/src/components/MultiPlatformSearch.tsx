import { useRef, useState } from "react";
import "./MultiPlatformSearch.css";

const API = import.meta.env.DEV ? "http://127.0.0.1:8000" : "";

const PLATFORMS = [
  { id: "all", name: "All Platforms", domain: "" },
  { id: "bilibili", name: "Bilibili", domain: "bilibili.com" },
  { id: "douyin", name: "Douyin", domain: "douyin.com" },
  { id: "kuaishou", name: "Kuaishou", domain: "kuaishou.com" },
  { id: "xigua", name: "Xigua Video", domain: "ixigua.com" },
  { id: "acfun", name: "AcFun", domain: "acfun.cn" },
  { id: "weibo", name: "Weibo", domain: "weibo.com" },
] as const;

type Platform = (typeof PLATFORMS)[number]["id"];

type VideoResult = {
  platform: Platform;
  title: string;
  description: string;
  url: string;
  thumbnail?: string | null;
};

type SearchResponse = {
  results: VideoResult[];
  count: number;
  errors: Record<string, string>;
};

export default function MultiPlatformSearch() {
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState<Platform>("all");
  const [searched, setSearched] = useState("");
  const [results, setResults] = useState<VideoResult[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");

  const requestNumber = useRef(0);

  async function search(
    title: string,
    selected: Platform = platform
  ) {
    const text = title.trim();

    if (text.length < 2) {
      setNotice("Enter at least two characters.");
      return;
    }

    const current = ++requestNumber.current;

    setLoading(true);
    setSearched(text);
    setNotice("");
    setResults([]);
    setErrors({});

    try {
      const params = new URLSearchParams({
        q: text,
        platform: selected,
        limit: "6",
      });

      const response = await fetch(
        `${API}/api/platforms/search?${params}`
      );

      const body = (await response.json()) as
        SearchResponse & { detail?: string };

      if (!response.ok) {
        throw new Error(
          body.detail || "Video search failed"
        );
      }

      if (current !== requestNumber.current) return;

      setResults(body.results ?? []);
      setErrors(body.errors ?? {});
    } catch (error) {
      if (current !== requestNumber.current) return;

      setNotice(
        error instanceof Error
          ? error.message
          : "Search could not be completed."
      );
    } finally {
      if (current === requestNumber.current) {
        setLoading(false);
      }
    }
  }

  function selectPlatform(next: Platform) {
    setPlatform(next);

    if (searched) {
      void search(searched, next);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Video link copied.");
    } catch {
      setNotice("Could not copy. Open the video instead.");
    }
  }

  const selectedInfo = PLATFORMS.find(
    (item) => item.id === platform
  )!;

  const externalSearch = new URL(
    "https://www.google.com/search"
  );

  externalSearch.searchParams.set(
    "q",
    `${selectedInfo.domain
      ? `site:${selectedInfo.domain} `
      : ""}${searched || query}`
  );

  return (
    <section className="kkd-multi-search">
      <div className="kkd-multi-header">
        <div>
          <span className="kkd-multi-eyebrow">
            VIDEO DISCOVERY
          </span>
          <h2>Search Chinese Videos</h2>
          <p>
            Find videos by title across Chinese platforms.
          </p>
        </div>
        <span className="kkd-multi-source">
          Indexed web search
        </span>
      </div>

      <form
        className="kkd-multi-form"
        onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}
      >
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search movie, anime, drama or video title..."
          aria-label="Search video title"
        />

        <button
          type="submit"
          disabled={loading || query.trim().length < 2}
        >
          {loading ? "Searching..." : "Search Videos"}
        </button>
      </form>

      <div className="kkd-multi-tabs">
        {PLATFORMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={
              platform === item.id ? "active" : ""
            }
            onClick={() => selectPlatform(item.id)}
            aria-pressed={platform === item.id}
          >
            {item.name}
          </button>
        ))}
      </div>

      {searched && (
        <div className="kkd-multi-summary">
          <span>
            {loading
              ? "Searching video titles..."
              : `${results.length} results for "${searched}"`}
          </span>

          <a
            href={externalSearch.toString()}
            target="_blank"
            rel="noopener noreferrer"
          >
            Search on the web ↗
          </a>
        </div>
      )}

      {notice && (
        <p className="kkd-multi-notice" role="status">
          {notice}
        </p>
      )}

      {Object.keys(errors).length > 0 && (
        <p className="kkd-multi-notice">
          Some platforms could not be searched right now:{" "}
          {Object.keys(errors).join(", ")}.
          You can try again or use external search.
        </p>
      )}

      {!loading && searched && results.length === 0 && (
        <div className="kkd-multi-empty">
          No indexed results found. Try a Chinese title,
          a different platform, or external search.
        </div>
      )}

      {results.length > 0 && (
        <div className="kkd-multi-grid">
          {results.map((video) => {
            const source = PLATFORMS.find(
              (p) => p.id === video.platform
            );

            return (
              <article
                className="kkd-multi-card"
                key={`${video.platform}-${video.url}`}
              >
                
                <div className="kkd-multi-cover">
                  <div className="kkd-multi-cover-fallback">
                    <span>▶</span>
                    <small>Preview unavailable</small>
                  </div>

                  {video.thumbnail && (
                    <img
                      src={video.thumbnail}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(event) => {
                        event.currentTarget.style.display =
                          "none";
                      }}
                    />
                  )}
                </div>

                <div className="kkd-multi-card-top">
                  <div className="kkd-multi-symbol">
                    ▶
                  </div>
                  <span>
                    {source?.name ?? video.platform}
                  </span>
                </div>

                <h3>{video.title}</h3>

                <p>
                  {video.description ||
                    "Open the original page to view this result."}
                </p>

                <div className="kkd-multi-actions">
                  <a
                    href={video.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View Video ↗
                  </a>

                  <button
                    type="button"
                    onClick={() => void copyLink(video.url)}
                  >
                    Copy Link
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <p className="kkd-multi-footer">
        Results come from indexed web pages and may include
        non-video pages. Download or import only media you
        own or have permission to use.
      </p>
    </section>
  );
}
