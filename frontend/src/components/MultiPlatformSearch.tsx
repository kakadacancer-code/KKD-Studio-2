import { useRef, useState } from "react";

const API = import.meta.env.DEV ? "http://127.0.0.1:8000" : "";

const MULTI_PANEL =
  "mx-0 my-[30px] rounded-[18px] border border-[rgba(139,92,246,0.3)] p-6 text-text shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.1)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(139,92,246,0.16),transparent_65%),radial-gradient(460px_240px_at_0%_100%,rgba(34,211,238,0.1),transparent_65%),rgba(13,22,40,0.78)] max-[600px]:p-4";

const MULTI_SEARCH_BUTTON =
  "relative isolate cursor-pointer overflow-hidden rounded-[10px] border border-[rgba(210,224,255,0.4)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] px-5 py-3 font-bold text-white shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07] enabled:hover:shadow-[0_12px_30px_rgba(99,102,241,0.45),0_0_24px_rgba(34,211,238,0.3)]";

const MULTI_TAB =
  "cursor-pointer rounded-[20px] border border-[#3d4967] bg-[rgba(25,38,61,0.66)] px-[13px] py-[9px] text-xs text-muted transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring hover:-translate-y-px hover:border-[rgba(167,139,250,0.55)] hover:text-white";

const MULTI_TAB_ACTIVE =
  "cursor-pointer rounded-[20px] border border-[rgba(165,243,252,0.5)] bg-[linear-gradient(120deg,rgba(139,92,246,0.65),rgba(14,165,233,0.42))] bg-[length:220%_220%] px-[13px] py-[9px] text-xs text-white shadow-[0_0_18px_rgba(124,92,255,0.28)] animate-[kkd-gradient-pan_7s_ease_infinite] transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring hover:-translate-y-px";

const MULTI_CARD =
  "group flex min-w-0 flex-col rounded-[13px] border border-line bg-[rgba(25,38,61,0.66)] p-[18px] transition-[transform,border-color,box-shadow] duration-[240ms] ease-spring hover:-translate-y-1 hover:border-[rgba(139,92,246,0.5)] hover:shadow-[0_16px_34px_rgba(2,6,18,0.42),0_0_24px_rgba(124,92,255,0.16)]";

const MULTI_NOTICE =
  "mt-[17px] rounded-[10px] border border-[rgba(251,191,36,0.32)] bg-[linear-gradient(105deg,rgba(251,191,36,0.16),rgba(251,113,133,0.1))] p-[15px] text-[13px] text-[#fde68a]";

const MULTI_ACTION_BUTTON =
  "cursor-pointer rounded-lg border border-[#59678a] bg-[#283650] px-3 py-[9px] text-xs text-white transition-[transform,background,border-color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(125,211,252,0.55)] enabled:hover:bg-[linear-gradient(120deg,rgba(139,92,246,0.32),rgba(34,211,238,0.22))] enabled:hover:shadow-[0_8px_18px_rgba(2,6,18,0.3)]";

const MULTI_VIEW_LINK =
  "relative inline-block cursor-pointer overflow-hidden rounded-lg border border-[rgba(221,214,254,0.42)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] px-3 py-[9px] text-xs font-semibold text-white no-underline shadow-[0_8px_18px_rgba(99,102,241,0.28)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow] duration-[180ms] ease-spring hover:-translate-y-0.5 hover:text-white hover:shadow-[0_10px_24px_rgba(99,102,241,0.42)]";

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
    <section className={MULTI_PANEL}>
      <div className="flex items-center justify-between gap-3.5">
        <div>
          <span className="text-[11px] tracking-[2px] text-[#c4b5fd]">
            VIDEO DISCOVERY
          </span>
          <h2 className="mx-0 my-1.5 w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_60%,#67e8f9)] bg-clip-text text-[25px] font-bold text-transparent">Search Chinese Videos</h2>
          <p className="m-0 text-[13px] text-muted">
            Find videos by title across Chinese platforms.
          </p>
        </div>
        <span className="text-[11px] text-[#bcc4df]">
          Indexed web search
        </span>
      </div>

      <form
        className="mx-0 mt-[23px] mb-[17px] flex gap-2.5 max-[600px]:flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}
      >
        <input
          className="min-w-0 flex-1 rounded-[10px] border border-line-strong bg-[rgba(7,13,25,0.72)] p-[15px] text-white transition-[border-color,box-shadow] duration-200 focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.18),0_0_22px_rgba(34,211,238,0.12)] focus:outline-none"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search movie, anime, drama or video title..."
          aria-label="Search video title"
        />

        <button
          className={MULTI_SEARCH_BUTTON}
          type="submit"
          disabled={loading || query.trim().length < 2}
        >
          {loading ? "Searching..." : "Search Videos"}
        </button>
      </form>

      <div className="flex flex-wrap gap-[9px]">
        {PLATFORMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={
              platform === item.id ? MULTI_TAB_ACTIVE : MULTI_TAB
            }
            onClick={() => selectPlatform(item.id)}
            aria-pressed={platform === item.id}
          >
            {item.name}
          </button>
        ))}
      </div>

      {searched && (
        <div className="mt-[23px] flex flex-wrap items-center justify-between gap-3.5 text-[13px] text-[#bfcae4]">
          <span>
            {loading
              ? "Searching video titles..."
              : `${results.length} results for "${searched}"`}
          </span>

          <a
            className="text-[#d1bfff]"
            href={externalSearch.toString()}
            target="_blank"
            rel="noopener noreferrer"
          >
            Search on the web ↗
          </a>
        </div>
      )}

      {notice && (
        <p className={MULTI_NOTICE} role="status">
          {notice}
        </p>
      )}

      {Object.keys(errors).length > 0 && (
        <p className={MULTI_NOTICE}>
          Some platforms could not be searched right now:{" "}
          {Object.keys(errors).join(", ")}.
          You can try again or use external search.
        </p>
      )}

      {!loading && searched && results.length === 0 && (
        <div className="mt-[17px] rounded-[10px] border border-[rgba(139,92,246,0.3)] bg-[linear-gradient(105deg,rgba(139,92,246,0.14),rgba(34,211,238,0.08))] p-[15px] text-[13px] text-[#d8ccff]">
          No indexed results found. Try a Chinese title,
          a different platform, or external search.
        </div>
      )}

      {results.length > 0 && (
        <div className="mt-[18px] grid grid-cols-3 gap-[13px] max-[950px]:grid-cols-2 max-[600px]:grid-cols-1">
          {results.map((video) => {
            const source = PLATFORMS.find(
              (p) => p.id === video.platform
            );

            return (
              <article
                className={MULTI_CARD}
                key={`${video.platform}-${video.url}`}
              >
                
                <div className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-[11px] bg-[linear-gradient(135deg,#3a2b63,#12283c)]">
                  <div className="flex flex-col items-center gap-2 text-[#d6c9ff]">
                    <span className="text-[32px]">▶</span>
                    <small className="text-[11px] text-[#a7a9c8]">Preview unavailable</small>
                  </div>

                  {video.thumbnail && (
                    <img
                      className="absolute inset-0 block size-full object-cover"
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

                <div className="flex items-center justify-between gap-3.5">
                  <div className="grid size-[39px] place-items-center rounded-[10px] border border-[rgba(167,139,250,0.4)] bg-[linear-gradient(140deg,rgba(139,92,246,0.7),rgba(34,211,238,0.45))] text-white shadow-[0_0_18px_rgba(124,92,255,0.24)] transition-transform duration-[240ms] ease-spring group-hover:rotate-[-5deg] group-hover:scale-[1.06]">
                    ▶
                  </div>
                  <span className="text-[11px] text-[#b8c8e7]">
                    {source?.name ?? video.platform}
                  </span>
                </div>

                <h3 className="mx-0 mt-[17px] mb-2 text-[15px] leading-[1.6] [overflow-wrap:anywhere]">{video.title}</h3>

                <p className="flex-1 text-xs leading-[1.6] text-[#aebdd7]">
                  {video.description ||
                    "Open the original page to view this result."}
                </p>

                <div className="mt-[18px] flex flex-wrap items-center justify-between gap-3.5">
                  <a
                    className={MULTI_VIEW_LINK}
                    href={video.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View Video ↗
                  </a>

                  <button
                    className={MULTI_ACTION_BUTTON}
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

      <p className="mt-5 text-[13px] text-muted">
        Results come from indexed web pages and may include
        non-video pages. Download or import only media you
        own or have permission to use.
      </p>
    </section>
  );
}
