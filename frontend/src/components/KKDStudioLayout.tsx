
import {
  useMemo,
  useRef,
  type RefObject,
  useState,
  type ReactNode,
} from "react";

import {
  Clapperboard,
  Home,
  Film,
  Settings,
  Captions,
  Scissors,
  ShieldCheck,
  X,
  Volume2,
  VolumeX,
  Sparkles,
  Play,
  Pause,
} from "lucide-react";

import { firstEndingAfter, indexSubtitles } from "./subtitleTiming";
import DubbingPanel, { type DubbedOutputs, type DubbingProjectProps, type SoundMix } from "./DubbingPanel";
import { NOTICE, PRIMARY_BUTTON } from "./tailwindClasses";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const NAV_BASE =
  "relative flex w-full items-center gap-[11px] overflow-hidden rounded-xl border px-3 py-[11px] text-left font-medium transition-[transform,background,color,border-color,box-shadow] duration-[180ms] ease-spring [&_svg]:shrink-0 [&_svg]:transition-colors [&_svg]:duration-[180ms] max-[1120px]:w-auto max-[1120px]:px-3.5 max-[1120px]:py-2.5";

const NAV_INACTIVE =
  `${NAV_BASE} border-transparent bg-transparent text-muted hover:translate-x-[3px] hover:border-[rgba(124,92,255,0.18)] hover:bg-[rgba(124,92,255,0.08)] hover:text-text hover:shadow-[0_6px_18px_rgba(2,6,18,0.25)] [&_svg]:text-[#8fa0c0]`;

const NAV_ACTIVE =
  `${NAV_BASE} border-[rgba(167,139,250,0.58)] bg-[linear-gradient(105deg,rgba(139,92,246,0.46),rgba(91,140,255,0.28)_50%,rgba(34,211,238,0.2))] bg-[length:220%_220%] text-white shadow-[inset_3px_0_0_#a78bfa,0_10px_24px_rgba(2,6,18,0.35),0_0_22px_rgba(124,92,255,0.24)] animate-[kkd-gradient-pan_7s_ease_infinite] hover:translate-x-[3px] after:ml-auto after:size-[7px] after:rounded-full after:bg-[#67e8f9] after:shadow-[0_0_12px_#22d3ee] after:animate-[kkd-pulse-dot_2.4s_ease_infinite] after:content-[''] [&_svg]:text-[#d6c9ff]`;

const TAB_BASE =
  "flex items-center gap-2 rounded-[10px] border px-3.5 py-[9px] text-xs font-medium transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring hover:-translate-y-px [&_svg]:transition-[scale] [&_svg]:duration-200 [&_svg]:ease-spring hover:[&_svg]:scale-[1.12] max-[640px]:px-[11px] max-[640px]:py-[9px]";

const TAB_CLASSES = {
  subtitle: {
    idle: `${TAB_BASE} border-transparent bg-transparent text-muted hover:bg-[rgba(255,255,255,0.04)] hover:text-text [&_svg]:text-[#ddd6fe]`,
    active: `${TAB_BASE} border-[rgba(167,139,250,0.62)] bg-[linear-gradient(120deg,rgba(139,92,246,0.45),rgba(91,140,255,0.28),rgba(34,211,238,0.22))] bg-[length:220%_220%] text-white shadow-[0_0_0_1px_rgba(167,139,250,0.62),0_8px_20px_rgba(139,92,246,0.35)] animate-[kkd-gradient-pan_6s_ease_infinite] [&_svg]:text-[#ddd6fe]`,
  },
  timeline: {
    idle: `${TAB_BASE} border-transparent bg-transparent text-muted hover:bg-[rgba(255,255,255,0.04)] hover:text-text [&_svg]:text-[#99f6e4]`,
    active: `${TAB_BASE} border-[rgba(94,234,212,0.6)] bg-[linear-gradient(120deg,rgba(45,212,191,0.4),rgba(56,189,248,0.26))] bg-[length:220%_220%] text-white shadow-[0_0_0_1px_rgba(94,234,212,0.6),0_8px_20px_rgba(45,212,191,0.32)] animate-[kkd-gradient-pan_6s_ease_infinite] [&_svg]:text-[#99f6e4]`,
  },
  copyright: {
    idle: `${TAB_BASE} border-transparent bg-transparent text-muted hover:bg-[rgba(255,255,255,0.04)] hover:text-text [&_svg]:text-[#fde68a]`,
    active: `${TAB_BASE} border-[rgba(253,230,138,0.6)] bg-[linear-gradient(120deg,rgba(251,191,36,0.38),rgba(251,113,133,0.28))] bg-[length:220%_220%] text-white shadow-[0_0_0_1px_rgba(253,230,138,0.6),0_8px_20px_rgba(251,191,36,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite] [&_svg]:text-[#fde68a]`,
  },
} as const;

const CUE_BASE =
  "flex min-w-0 flex-col gap-[7px] whitespace-normal rounded-xl border p-3 text-left text-[#ccd7ea] transition-[transform,background,border-color,box-shadow] duration-200 ease-spring [overflow-wrap:anywhere]";

const CUE_IDLE =
  `${CUE_BASE} border-line bg-[rgba(25,38,61,0.72)] hover:-translate-y-0.5 hover:border-[rgba(125,211,252,0.55)] hover:bg-[rgba(31,48,77,0.9)] hover:shadow-[0_10px_24px_rgba(2,6,18,0.35)]`;

const CUE_SELECTED =
  `${CUE_BASE} border-[rgba(125,211,252,0.65)] bg-[linear-gradient(140deg,rgba(139,92,246,0.4),rgba(14,165,233,0.22)_55%,rgba(25,38,61,0.92))] shadow-[0_0_0_1px_rgba(125,211,252,0.22),0_12px_26px_rgba(2,6,18,0.38),0_0_22px_rgba(56,189,248,0.18)] hover:-translate-y-0.5`;

const STYLE_OPTION_BASE =
  "flex flex-col items-center gap-1.5 rounded-xl border px-1 py-[11px] text-[10px] transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring hover:-translate-y-0.5 hover:text-white hover:shadow-[0_8px_20px_rgba(2,6,18,0.3)] [&_span]:text-[17px] [&_span]:font-bold";

const STYLE_OPTION_IDLE =
  `${STYLE_OPTION_BASE} border-line bg-[rgba(255,255,255,0.035)] text-[#9fafc8] hover:border-[rgba(167,139,250,0.55)]`;

const STYLE_OPTION_ACTIVE =
  `${STYLE_OPTION_BASE} border-[rgba(125,211,252,0.65)] bg-[linear-gradient(140deg,rgba(139,92,246,0.5),rgba(14,165,233,0.3))] bg-[length:220%_220%] text-white shadow-[0_0_0_1px_rgba(125,211,252,0.2),0_8px_22px_rgba(99,102,241,0.3)] animate-[kkd-gradient-pan_6s_ease_infinite]`;

const PLAYER_BUTTON =
  "inline-flex items-center gap-[7px] rounded-[10px] border border-line bg-[rgba(255,255,255,0.05)] px-2.5 py-[7px] text-text transition-[transform,background,border-color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.16)] enabled:hover:shadow-[0_8px_20px_rgba(99,102,241,0.28)]";

const PLAY_BUTTON =
  "inline-flex items-center gap-[7px] rounded-[10px] border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] px-2.5 py-[7px] text-white shadow-[0_6px_18px_rgba(45,212,191,0.28)] transition-[transform,background,border-color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-none enabled:hover:bg-[rgba(124,92,255,0.16)] enabled:hover:shadow-[0_8px_20px_rgba(99,102,241,0.28)]";

type Segment = {
  start: number | string;
  end: number | string;
  original?: string;
  translated?: string;
  speaker?: string;
  audio?: string | null;
};

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  projectTitle?: string;
  videoUrl?: string;
  segments?: Segment[];
  dubbedOutputs: DubbedOutputs;
  dubbingProps: DubbingProjectProps;
  subtitleEditor?: ReactNode;
  timelineEditor?: ReactNode;
  copyrightReview?: ReactNode;
};

type View = "home" | "video" | "settings";
type Tab = "subtitle" | "timeline" | "copyright";
type SubtitleStyle = "modern" | "classic" | "neon";

function mediaUrl(url?: string) {
  if (!url) return "";

  if (/^https?:\/\//i.test(url)) {
    return url;
  }

  return API + (url.startsWith("/") ? "" : "/") + url;
}

function clock(seconds: number) {
  if (!Number.isFinite(seconds)) return "00:00";

  const value = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;

  return (
    String(minutes).padStart(2, "0") +
    ":" +
    String(remainder).padStart(2, "0")
  );
}

export default function KKDStudioLayout({
  videoRef,
  projectTitle = "My Movie Project",
  videoUrl,
  segments = [],
  dubbedOutputs,
  dubbingProps,
  subtitleEditor,
  timelineEditor,
  copyrightReview,
}: Props) {


  const [subtitleToolsLoaded, setSubtitleToolsLoaded] = useState(false);
  const subtitleDialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<View>("home");
  const [tab, setTab] = useState<Tab>("subtitle");
  const [playing, setPlaying] = useState(false);
  const [playbackError, setPlaybackError] = useState("");
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const [mix, setMix] = useState<SoundMix>("voice_only");
  const [playerMuted, setPlayerMuted] = useState(false);
  const pendingSeek = useRef<number | null>(null);

  const [subtitleStyle, setSubtitleStyle] =
    useState<SubtitleStyle>("modern");

  const output = dubbedOutputs[mix];
  const hasVoices = useMemo(() => segments.some(row => row.audio), [segments]);
  const lockSourceSound = !output && (mix === "voice_only" || hasVoices);
  const source = mediaUrl(output || videoUrl);
  const muted = playerMuted || lockSourceSound;

  function changeMix(next: SoundMix) {
    const video = videoRef.current;
    if (video) {
      const position = pendingSeek.current ?? video.currentTime;
      document.querySelectorAll<HTMLMediaElement>(".workspace video, .workspace audio")
        .forEach(player => player.pause());
      video.muted = true;
      if (video.volume === 0) video.volume = 1;
      pendingSeek.current = position;
      if (mediaUrl(dubbedOutputs[next] || videoUrl) === source && !hasVoices) {
        pendingSeek.current = null;
        video.muted = next === "voice_only";
        if (!video.muted) void video.play().catch(() => setPlaybackError("Press Play to hear the movie."));
      }
    }
    setPlayerMuted(false);
    setMix(next);
  }

  const { ordered, ends } = useMemo(() => indexSubtitles(segments), [segments]);
  const candidate = ordered[firstEndingAfter(ends, time, false)];
  const activeSubtitle = candidate && Number(candidate.start) <= time ? candidate : undefined;
  const nearbyIndex = Math.min(firstEndingAfter(ends, time, true), Math.max(0, ordered.length - 1));
  const nearbySegments = ordered.slice(Math.max(0, nearbyIndex - 3), nearbyIndex + 9);

  function seek(value: number) {
    if (!videoRef.current) return;

    videoRef.current.currentTime = value;
    setTime(value);
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      void video.play().catch((error: Error) => {
        if (error.name !== "AbortError") setPlaybackError("Unable to play this video. Try importing it again.");
      });
    } else {
      video.pause();
    }
  }

  const isVideoOnly = view === "video";
  const isSettings = view === "settings";

  return (
    <div className="workspace grid h-full min-h-0 w-full min-w-0 grid-cols-[212px_minmax(0,1fr)_344px] grid-rows-[68px_minmax(0,1fr)] overflow-hidden text-sm text-text [background:radial-gradient(900px_440px_at_88%_-8%,rgba(139,92,246,0.22),transparent_62%),radial-gradient(760px_380px_at_6%_108%,rgba(34,211,238,0.13),transparent_60%),radial-gradient(620px_340px_at_46%_118%,rgba(244,114,182,0.09),transparent_64%),var(--color-bg)] max-[1450px]:grid-cols-[180px_minmax(0,1fr)_304px] max-[1120px]:block max-[1120px]:h-auto max-[1120px]:min-h-dvh max-[1120px]:overflow-visible">
      {/* TOP HEADER */}

      <header className="relative z-30 col-span-full flex h-[68px] w-full min-w-0 items-center justify-between gap-5 border-b border-line bg-[linear-gradient(180deg,rgba(10,16,30,0.94),rgba(8,13,24,0.8))] px-[clamp(16px,2vw,24px)] shadow-[0_10px_30px_rgba(2,6,18,0.32)] backdrop-blur-[16px] backdrop-saturate-[140%] after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-0 after:h-0.5 after:bg-[linear-gradient(90deg,transparent,#8b5cf6,#22d3ee,#f472b6,transparent)] after:bg-[length:220%_100%] after:animate-[kkd-gradient-pan_6s_linear_infinite] after:opacity-80 after:content-[''] max-[1120px]:sticky max-[1120px]:top-0 max-[1120px]:z-[60] max-[1120px]:h-auto max-[1120px]:min-h-[62px] max-[1120px]:px-4 max-[1120px]:py-2.5 max-[640px]:min-h-[60px] max-[640px]:gap-3 max-[640px]:px-[13px] max-[640px]:py-2.5">
        <div className="group flex min-w-0 items-center gap-3">
          <div className="grid size-[38px] shrink-0 place-items-center rounded-xl border border-[rgba(221,214,254,0.5)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] text-white shadow-[0_8px_24px_rgba(99,102,241,0.45),0_0_20px_rgba(34,211,238,0.22)] animate-[kkd-gradient-pan_8s_ease_infinite] transition-transform duration-[250ms] ease-spring group-hover:rotate-[-6deg] group-hover:scale-[1.06]">
            <Play size={19} fill="currentColor" />
          </div>

          <div>
            <strong className="block bg-[linear-gradient(100deg,#fff,#d8ccff_55%,#7dd3fc)] bg-clip-text text-lg font-bold tracking-[-0.02em] text-transparent max-[640px]:text-base">KKD Studio</strong>
            <small className="mt-px block text-[10px] text-muted max-[640px]:max-w-[190px] max-[640px]:overflow-hidden max-[640px]:text-ellipsis max-[640px]:whitespace-nowrap">AI Video Translation & Khmer Dubbing</small>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-3">
          <span className="flex items-center gap-2 rounded-full border border-[rgba(52,211,153,0.35)] bg-[linear-gradient(120deg,rgba(16,185,129,0.16),rgba(34,211,238,0.1))] px-[11px] py-1.5 text-xs text-[#d1fae5] shadow-[0_0_18px_rgba(52,211,153,0.14)] max-[640px]:hidden">
            <span className="size-[7px] rounded-full bg-success shadow-[0_0_10px_rgba(52,211,153,0.55)] animate-[kkd-pulse-dot_2.2s_ease-in-out_infinite]" />
            Studio Workspace
          </span>

          <span className="grid size-9 place-items-center rounded-full border border-white/28 bg-[image:var(--grad-primary)] bg-[length:220%_220%] text-[11px] font-bold text-white shadow-[0_0_18px_rgba(139,92,246,0.35)] animate-[kkd-gradient-pan_9s_ease_infinite]">KKD</span>
        </div>
      </header>

      {/* LEFT NAVIGATION */}

      <aside className="col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col overflow-y-auto border-r border-line px-3 py-[18px] shadow-[inset_-1px_0_0_rgba(139,92,246,0.14)] [background:radial-gradient(260px_240px_at_0%_0%,rgba(139,92,246,0.18),transparent_65%),linear-gradient(180deg,rgba(13,21,38,0.97),rgba(8,13,25,0.99))] max-[1120px]:flex-row max-[1120px]:flex-wrap max-[1120px]:items-center max-[1120px]:gap-2 max-[1120px]:overflow-visible max-[1120px]:border-r-0 max-[1120px]:border-b max-[1120px]:border-b-line max-[1120px]:px-3.5 max-[1120px]:py-2.5">
        <div className="mb-3 px-3 text-[10px] font-bold tracking-[1.5px] text-[#7384a4] max-[1120px]:hidden">WORKSPACE</div>

        <nav className="grid gap-1.5 max-[1120px]:flex max-[1120px]:flex-wrap max-[1120px]:gap-2" aria-label="Studio navigation">
          <button
            type="button"
            className={view === "home" ? NAV_ACTIVE : NAV_INACTIVE}
            onClick={() => setView("home")}
          >
            <Home size={18} />
            Home
          </button>

          <button
            type="button"
            className={view === "video" ? NAV_ACTIVE : NAV_INACTIVE}
            onClick={() => setView("video")}
          >
            <Film size={18} />
            Only Video
          </button>

          <button
            type="button"
            className={view === "settings" ? NAV_ACTIVE : NAV_INACTIVE}
            onClick={() => {
              videoRef.current?.pause();
              setView("settings");
            }}
          >
            <Settings size={18} />
            Settings
          </button>
        </nav>

        <div className="mt-auto pt-[18px] max-[1120px]:hidden">
          <div className="relative grid gap-2 overflow-hidden rounded-[14px] border border-[rgba(167,139,250,0.48)] bg-[linear-gradient(140deg,rgba(139,92,246,0.38),rgba(14,165,233,0.2)_48%,rgba(45,212,191,0.18))] bg-[length:220%_220%] px-3.5 py-4 shadow-[0_12px_30px_rgba(2,6,18,0.35),inset_0_1px_0_rgba(255,255,255,0.08)] animate-[kkd-gradient-pan_9s_ease_infinite] transition-[transform,box-shadow] duration-[250ms] ease-spring hover:-translate-y-0.5 hover:shadow-[0_16px_36px_rgba(2,6,18,0.45),0_0_26px_rgba(124,92,255,0.22)] [&_svg]:text-[#fef08a] [&_svg]:[filter:drop-shadow(0_0_8px_rgba(253,224,71,0.6))] [&_svg]:animate-[kkd-sparkle_3.4s_ease-in-out_infinite]">
            <Sparkles size={20} />
            <strong className="text-xs text-white">AI Khmer Dubbing</strong>
            <span className="text-[11px] leading-[1.6] text-[#a6b4cf]">
              Translate Chinese dialogue and create
              natural Khmer AI voice clips.
            </span>
          </div>

          <span className="block px-2 pt-4 text-[11px] leading-[1.6] text-[#a6b4cf]">
            KKD Studio · Video Workspace
          </span>
        </div>
      </aside>

      {/* CENTER CONTENT */}

      <main
        hidden={isSettings}
        className={`col-start-2 row-start-2 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto p-[clamp(16px,1.8vw,24px)] [scrollbar-gutter:stable] max-[1450px]:p-[17px] max-[1120px]:w-full max-[1120px]:overflow-visible max-[1120px]:p-[18px] max-[640px]:p-3 ${isVideoOnly ? "[grid-column:2/-1] max-[1120px]:[grid-column:auto]" : ""}`}
      >
        <div className="mb-[18px] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <span className="text-[10px] font-bold tracking-[1.5px] text-[#7384a4]">
              VIDEO EDITOR
            </span>

            <h1 className="mt-1.5 mb-1 max-w-full w-fit bg-[linear-gradient(105deg,#fff_15%,#c4b5fd_58%,#67e8f9_95%)] bg-clip-text text-[clamp(19px,1.8vw,25px)] font-bold tracking-[-0.025em] text-transparent [overflow-wrap:anywhere] max-[640px]:text-[19px]">{projectTitle}</h1>

            <p className="m-0 text-[13px] text-muted">
              Translate, dub, edit, and export your movie.
            </p>
          </div>

          <span className="relative flex shrink-0 items-center gap-[7px] overflow-hidden rounded-full border border-[rgba(165,243,252,0.42)] bg-[linear-gradient(115deg,rgba(139,92,246,0.62),rgba(14,165,233,0.46)_55%,rgba(45,212,191,0.46))] bg-[length:220%_220%] px-3 py-2 text-[11px] font-semibold text-white shadow-[0_0_22px_rgba(99,102,241,0.32),inset_0_1px_0_rgba(255,255,255,0.16)] animate-[kkd-gradient-pan_6s_ease_infinite] before:pointer-events-none before:absolute before:-top-[40%] before:-bottom-[40%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.5),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_4.8s_ease-in-out_infinite] before:content-[''] max-[640px]:hidden [&_svg]:text-[#fef08a] [&_svg]:[filter:drop-shadow(0_0_6px_rgba(253,224,71,0.75))] [&_svg]:animate-[kkd-sparkle_2.8s_ease-in-out_infinite]">
            <Sparkles size={15} />
            AI Powered
          </span>
        </div>

            {/* MOVIE PLAYER */}

            <div className={`relative aspect-video w-full min-w-0 overflow-hidden rounded-[18px] border border-[rgba(167,139,250,0.28)] bg-[#02050b] shadow-[0_24px_54px_rgba(2,6,18,0.55),0_0_0_1px_rgba(139,92,246,0.16),0_0_40px_rgba(124,92,255,0.16)] max-[640px]:rounded-[13px] ${isVideoOnly ? "mx-auto max-w-[1200px]" : ""}`}>
              {source ? (
                <video
                  className="block h-full w-full object-contain bg-black"
                  ref={videoRef}
                  onLoadStart={() => {
                    setTime(0);
                    setDuration(0);
                    setPlaying(false);
                    setPlaybackError("");
                  }}
                  onError={() => setPlaybackError("Unable to load the preview. Check the video file and backend connection.")}
                  src={source}
                  controls
                  playsInline
                  muted={muted}
                  onTimeUpdate={(event) =>
                    setTime(event.currentTarget.currentTime)
                  }
                  onLoadedMetadata={event => {
                    const video = event.currentTarget;
                    const resume = pendingSeek.current;
                    if (resume !== null) {
                      video.currentTime = Math.min(resume, video.duration);
                      if (!lockSourceSound) {
                        pendingSeek.current = null;
                        video.muted = playerMuted;
                        void video.play().catch(() => setPlaybackError("Press Play to hear the selected mix."));
                      }
                    }
                    setPlaying(!video.paused);
                    setTime(video.currentTime);
                    setDuration(video.duration);
                  }}
                  onVolumeChange={event => {
                    const video = event.currentTarget;
                    if (lockSourceSound) video.muted = true;
                    else if (pendingSeek.current === null) setPlayerMuted(video.muted);
                  }}
                  onPlay={(event) => {
                    setPlaybackError("");
                    setPlaying(true);

                    document
                      .querySelectorAll<
                        HTMLMediaElement
                      >("video, audio")
                      .forEach((media) => {
                        if (
                          media !== event.currentTarget
                        ) {
                          media.pause();
                        }
                      });
                  }}
                  onPause={() => setPlaying(false)}
                />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[radial-gradient(circle_at_32%_30%,rgba(139,92,246,0.42),transparent_52%),radial-gradient(circle_at_72%_68%,rgba(34,211,238,0.26),transparent_52%),linear-gradient(145deg,#18243c,#070b14)] bg-[length:160%_160%,160%_160%,100%_100%] p-6 text-center animate-[kkd-bg-drift_16s_ease-in-out_infinite_alternate]">
                  <div className="mb-4 grid size-[82px] place-items-center rounded-[22px] border border-[rgba(165,243,252,0.4)] bg-[linear-gradient(145deg,rgba(139,92,246,0.6),rgba(14,165,233,0.4))] text-white shadow-[0_12px_30px_rgba(2,6,18,0.45),0_0_32px_rgba(124,92,255,0.35)] animate-[kkd-float_5.5s_ease-in-out_infinite]">
                    <Clapperboard size={38} />
                  </div>

                  <h2 className="mt-0 mb-1.5 w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_60%,#67e8f9)] bg-clip-text text-xl font-bold tracking-[-0.02em] text-transparent">Your movie preview</h2>
                  <p className="text-[13px] text-muted">
                    Load a project video to display it here.
                  </p>
                </div>
              )}

              {source && activeSubtitle?.translated && (
                <div
                  className={`pointer-events-none absolute right-[7%] bottom-[16%] left-[7%] px-2 text-center text-[clamp(15px,2vw,25px)] leading-[1.5] font-bold [text-shadow:0_2px_5px_#000,0_3px_10px_#000] ${
                    subtitleStyle === "classic"
                      ? "text-[#ffe9b4] [font-family:Georgia,serif]"
                      : subtitleStyle === "neon"
                        ? "text-[#83f0ff] [text-shadow:0_0_10px_#00c4ff,0_3px_8px_#000]"
                        : "text-white"
                  }`}
                >
                  {activeSubtitle.translated}
                </div>
              )}
            </div>

            {playbackError && <p className={`mx-[clamp(20px,3vw,40px)] mt-4 ${NOTICE}`} role="status">{playbackError}</p>}

            {/* CUSTOM PLAYER DETAILS */}

            <div className="flex items-center justify-between gap-3 border-b border-line px-0.5 pt-3 pb-4 max-[640px]:flex-wrap">
              <div className="flex items-center gap-2.5 text-xs text-[#bac8df]">
                <button
                  className={PLAY_BUTTON}
                  type="button"
                  aria-label={
                    playing ? "Pause" : "Play"
                  }
                  onClick={togglePlayback}
                  disabled={!source}
                >
                  {playing ? (
                    <Pause size={17} />
                  ) : (
                    <Play size={17} />
                  )}
                </button>

                <span>
                  {clock(time)} / {clock(duration)}
                </span>
              </div>

              <div className="flex items-center gap-2.5 text-xs text-[#bac8df]">
                <span className="text-[#8c9dbb]">
                  {output ? (mix === "voice_only" ? "AI voices only" : "Movie sound + AI voices") :
                    lockSourceSound && hasVoices ? "Render this mix for audio" : "Source preview"}
                </span>

                <button
                  className={PLAYER_BUTTON}
                  type="button"
                  onClick={() =>
                    setPlayerMuted((previous) => !previous)
                  }
                  disabled={lockSourceSound}
                  title={
                    muted ? "Unmute preview" : "Mute preview"
                  }
                >
                  {muted ? (
                    <VolumeX size={18} />
                  ) : (
                    <Volume2 size={18} />
                  )}
                  <span>
                    {muted ? "Muted" : "Sound on"}
                  </span>
                </button>
              </div>
            </div>

            {!isVideoOnly && !isSettings && (
              <>
                {/* EDITOR TABS */}

                <div className="mt-[18px] overflow-hidden rounded-[18px] border border-[rgba(139,92,246,0.28)] bg-[rgba(13,22,40,0.78)] shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.08)]">
                  <div className="flex gap-1.5 border-b border-line bg-[linear-gradient(180deg,rgba(20,31,54,0.65),rgba(15,24,42,0.35))] px-3 py-2.5 max-[640px]:flex-wrap">
                    <button
                      type="button"
                      className={tab === "subtitle" ? TAB_CLASSES.subtitle.active : TAB_CLASSES.subtitle.idle}
                      data-tool="subtitle"
                      aria-pressed={tab === "subtitle"}
                      onClick={() => setTab("subtitle")}
                    >
                      <Captions size={16} />
                      Subtitles
                    </button>

                    {timelineEditor && (
                      <button
                        type="button"
                        className={tab === "timeline" ? TAB_CLASSES.timeline.active : TAB_CLASSES.timeline.idle}
                        data-tool="timeline"
                        aria-pressed={tab === "timeline"}
                        onClick={() => setTab("timeline")}
                      >
                        <Scissors size={16} />
                        Timeline
                      </button>
                    )}

                    {copyrightReview && (
                      <button
                        type="button"
                        className={tab === "copyright" ? TAB_CLASSES.copyright.active : TAB_CLASSES.copyright.idle}
                        data-tool="copyright"
                        aria-pressed={tab === "copyright"}
                        onClick={() => setTab("copyright")}
                      >
                        <ShieldCheck size={16} />
                        Copyright
                      </button>
                    )}
                  </div>

                  {/* SUBTITLE TIMELINE */}

                  {tab === "subtitle" && (
                    <div className="min-w-0 p-[18px] max-[640px]:p-3">
                      <div className="mb-[13px] flex items-center justify-between gap-3 text-[11px] text-[#a9b8d2]">
                        <span className="flex items-center gap-[7px]">
                          <Captions size={15} />
                          Subtitle Timeline
                        </span>

                        <span>
                          {ordered.length} subtitles
                        </span>
                      </div>

                      <div className="grid max-h-[240px] grid-cols-3 gap-2.5 overflow-y-auto pr-1 max-[1450px]:grid-cols-2 max-[1120px]:grid-cols-3 max-[640px]:grid-cols-1">
                        {nearbySegments.length ? (
                          nearbySegments.map(
                            (segment, index) => {
                              const start = Number(
                                segment.start
                              );

                              const active =
                                start <= time &&
                                Number(segment.end) > time;

                              return (
                                <button
                                  key={
                                    `${start}-${index}`
                                  }
                                  type="button"
                                  className={active ? CUE_SELECTED : CUE_IDLE}
                                  onClick={() => seek(start)}
                                >
                                  <span className="text-[11px] font-bold tracking-[0.02em] text-[#7dd3fc] [text-shadow:0_0_10px_rgba(34,211,238,0.4)]">
                                    {clock(start)}
                                  </span>

                                  <span className="text-xs leading-[1.5] [overflow-wrap:anywhere]">
                                    {segment.translated ||
                                      segment.original ||
                                      "No text"}
                                  </span>
                                </button>
                              );
                            }
                          )
                        ) : (
                          <p className="text-muted">
                            No subtitles available.
                          </p>
                        )}
                      </div>

                      {subtitleEditor && (
                        <div className="mt-[15px] flex flex-wrap gap-2 border-t border-line pt-[13px]">
                          {source && timelineEditor && !ordered.length && (
                            <button type="button" className={PRIMARY_BUTTON} onClick={() => setTab("timeline")}>
                              <Scissors size={16} /> Cut video before transcription
                            </button>
                          )}
                          <button className={PRIMARY_BUTTON} onClick={() => {
                            setSubtitleToolsLoaded(true);
                            subtitleDialog.current?.showModal();
                          }}>
                            <Captions size={16} /> Open subtitle editor
                          </button>
                          <dialog
                            ref={subtitleDialog}
                            className="m-auto h-[calc(100%-32px)] max-h-none w-[calc(100%-32px)] max-w-[1600px] overflow-y-auto rounded-[18px] border border-[rgba(139,92,246,0.4)] p-0 text-text shadow-[0_28px_90px_rgba(0,0,0,0.72),0_0_46px_rgba(124,92,255,0.16)] [background:radial-gradient(720px_320px_at_100%_0%,rgba(139,92,246,0.2),transparent_65%),radial-gradient(620px_320px_at_0%_100%,rgba(34,211,238,0.12),transparent_65%),#0d1526] [&::backdrop]:bg-[rgba(3,7,14,0.78)] [&::backdrop]:backdrop-blur-[5px] [&[open]]:animate-[kkd-pop_0.24s_var(--ease-spring)] [&_table]:w-full"
                            aria-labelledby="subtitle-dialog-title"
                          >
                            <header className="sticky top-0 z-[2] flex items-center justify-between gap-3 border-b border-line bg-[linear-gradient(180deg,rgba(18,29,52,0.96),rgba(12,20,37,0.9))] px-[18px] py-3 backdrop-blur-[12px] after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-0 after:h-0.5 after:bg-[linear-gradient(90deg,transparent,#8b5cf6,#22d3ee,#f472b6,transparent)] after:bg-[length:220%_100%] after:animate-[kkd-gradient-pan_6s_linear_infinite] after:content-['']">
                              <h2 id="subtitle-dialog-title" className="m-0 w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_60%,#67e8f9)] bg-clip-text text-lg font-bold tracking-[-0.02em] text-transparent">Subtitle editor</h2>
                              <button className={PRIMARY_BUTTON} onClick={() => subtitleDialog.current?.close()}>
                                <X size={16} /> Close
                              </button>
                            </header>
                            <div className="mt-0 min-w-0 px-[clamp(10px,2vw,26px)] pb-5">{subtitleToolsLoaded && subtitleEditor}</div>
                          </dialog>
                        </div>
                      )}
                    </div>
                  )}

                  {tab === "timeline" && timelineEditor && (
                    <div className="min-w-0 p-[18px] max-[640px]:p-3">
                      {timelineEditor}
                    </div>
                  )}

                  {tab === "copyright" &&
                    copyrightReview && (
                      <div className="min-w-0 p-[18px] max-[640px]:p-3">
                        {copyrightReview}
                      </div>
                    )}
                </div>
              </>
            )}
      </main>

      <aside
        hidden={isVideoOnly}
        className={
          isSettings
            ? "col-start-2 col-end-[-1] m-5 mx-auto max-h-[calc(100%-40px)] w-[min(880px,100%)] self-start overflow-y-auto rounded-[18px] border border-[rgba(139,92,246,0.32)] p-[26px] shadow-[0_20px_48px_rgba(2,6,18,0.42),0_0_36px_rgba(124,92,255,0.1)] [background:radial-gradient(500px_260px_at_100%_0%,rgba(34,211,238,0.12),transparent_65%),linear-gradient(180deg,rgba(17,28,48,0.96),rgba(11,18,32,0.98))] max-[1120px]:m-0 max-[1120px]:my-3.5 max-[1120px]:max-h-none max-[1120px]:w-full max-[1120px]:overflow-visible max-[900px]:[grid-column:1/-1]"
            : "col-start-3 row-start-2 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto border-l border-line p-[18px] px-4 text-sm [background:radial-gradient(340px_260px_at_100%_0%,rgba(139,92,246,0.14),transparent_65%),linear-gradient(180deg,rgba(12,20,36,0.94),rgba(8,14,27,0.98))] [overflow-wrap:anywhere] max-[1120px]:max-h-none max-[1120px]:overflow-visible max-[1120px]:border-l-0 max-[1120px]:border-t max-[1120px]:border-t-line max-[1120px]:p-5"
        }
      >
        {isSettings ? (
          <div>
            <h2 className="mt-0 mb-2 text-[1.5em] font-bold tracking-[-0.02em]">AI Dubbing Settings</h2>
            <p className="m-0">Change the voices and export sound settings for your movie.</p>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-[11px] border-b border-line px-[3px] pb-4">
              <Sparkles size={19} className="rounded-[10px] border border-[rgba(167,139,250,0.38)] bg-[linear-gradient(135deg,rgba(139,92,246,0.55),rgba(34,211,238,0.35))] p-[7px] text-[#f5f3ff] shadow-[0_0_18px_rgba(124,92,255,0.28)]" />
              <div>
                <strong className="block w-fit bg-[linear-gradient(105deg,#fff,#c4b5fd_70%,#67e8f9)] bg-clip-text text-[15px] font-bold tracking-[-0.01em] text-transparent">AI Tools</strong>
                <small className="mt-0.5 block text-[11px] text-muted">Khmer translation & dubbing</small>
              </div>
            </div>

            <div className="border-b border-line py-[18px]">
              <div className="mb-3 text-xs font-bold">
                Subtitle Style
              </div>

              <div className="grid grid-cols-3 gap-2 max-[1120px]:max-w-[400px]">
                {(
                  [
                    ["modern", "Modern"],
                    ["classic", "Classic"],
                    ["neon", "Neon"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    aria-pressed={subtitleStyle === value}
                    type="button"
                    className={subtitleStyle === value ? STYLE_OPTION_ACTIVE : STYLE_OPTION_IDLE}
                    onClick={() =>
                      setSubtitleStyle(value)
                    }
                  >
                    <span>Aa</span>
                    {label}
                  </button>
                ))}
              </div>
            </div>

          </>
        )}
        <div className="border-b border-line py-[18px] max-[1120px]:max-w-[650px]">
          <DubbingPanel {...dubbingProps} mix={mix} outputs={dubbedOutputs}
            hasSource={Boolean(videoUrl)} onMixChange={changeMix} />
        </div>
      </aside>
    </div>
  );
}
