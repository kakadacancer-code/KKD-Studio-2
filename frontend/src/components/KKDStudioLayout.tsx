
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
import "./KKDStudioLayout.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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
    <div className="kkd-app">
      {/* TOP HEADER */}

      <header className="kkd-header">
        <div className="kkd-brand">
          <div className="kkd-brand-icon">
            <Play size={19} fill="currentColor" />
          </div>

          <div>
            <strong>KKD Studio</strong>
            <small>AI Video Translation & Khmer Dubbing</small>
          </div>
        </div>

        <div className="kkd-header-right">
          <span className="kkd-header-status">
            <span className="kkd-status-dot" />
            Studio Workspace
          </span>

          <span className="kkd-avatar">KKD</span>
        </div>
      </header>

      {/* LEFT NAVIGATION */}

      <aside className="kkd-sidebar">
        <div className="kkd-nav-title">WORKSPACE</div>

        <nav aria-label="Studio navigation">
          <button
            type="button"
            className={
              "kkd-nav-button " +
              (view === "home" ? "active" : "")
            }
            onClick={() => setView("home")}
          >
            <Home size={18} />
            Home
          </button>

          <button
            type="button"
            className={
              "kkd-nav-button " +
              (view === "video" ? "active" : "")
            }
            onClick={() => setView("video")}
          >
            <Film size={18} />
            Only Video
          </button>

          <button
            type="button"
            className={
              "kkd-nav-button " +
              (view === "settings" ? "active" : "")
            }
            onClick={() => {
              videoRef.current?.pause();
              setView("settings");
            }}
          >
            <Settings size={18} />
            Settings
          </button>
        </nav>

        <div className="kkd-sidebar-bottom">
          <div className="kkd-sidebar-feature">
            <Sparkles size={20} />
            <strong>AI Khmer Dubbing</strong>
            <span>
              Translate Chinese dialogue and create
              natural Khmer AI voice clips.
            </span>
          </div>

          <span className="kkd-sidebar-footer">
            KKD Studio · Video Workspace
          </span>
        </div>
      </aside>

      {/* CENTER CONTENT */}

      <main hidden={isSettings}
        className={
          "kkd-main " +
          (isVideoOnly ? "kkd-video-only" : "")
        }
      >
        <div className="kkd-heading">
          <div>
            <span className="kkd-eyebrow">
              VIDEO EDITOR
            </span>

            <h1>{projectTitle}</h1>

            <p>
              Translate, dub, edit, and export your movie.
            </p>
          </div>

          <span className="kkd-ai-label">
            <Sparkles size={15} />
            AI Powered
          </span>
        </div>

            {/* MOVIE PLAYER */}

            <div className="kkd-player">
              {source ? (
                <video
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
                <div className="kkd-no-video">
                  <div className="kkd-empty-icon">
                    <Clapperboard size={38} />
                  </div>

                  <h2>Your movie preview</h2>
                  <p>
                    Load a project video to display it here.
                  </p>
                </div>
              )}

              {source && activeSubtitle?.translated && (
                <div
                  className={
                    "kkd-subtitle-overlay " +
                    subtitleStyle
                  }
                >
                  {activeSubtitle.translated}
                </div>
              )}
            </div>

            {playbackError && <p className="notice" role="status">{playbackError}</p>}

            {/* CUSTOM PLAYER DETAILS */}

            <div className="kkd-player-toolbar">
              <div className="kkd-player-group">
                <button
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

              <div className="kkd-player-group">
                <span className="kkd-preview-label">
                  {output ? (mix === "voice_only" ? "AI voices only" : "Movie sound + AI voices") :
                    lockSourceSound && hasVoices ? "Render this mix for audio" : "Source preview"}
                </span>

                <button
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

                <div className="kkd-editor">
                  <div className="kkd-editor-tabs">
                    <button
                      type="button"
                      className={
                        tab === "subtitle"
                          ? "active"
                          : ""
                      }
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
                        className={
                          tab === "timeline"
                            ? "active"
                            : ""
                        }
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
                        className={
                          tab === "copyright"
                            ? "active"
                            : ""
                        }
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
                    <div className="kkd-editor-content">
                      <div className="kkd-timeline-top">
                        <span>
                          <Captions size={15} />
                          Subtitle Timeline
                        </span>

                        <span>
                          {ordered.length} subtitles
                        </span>
                      </div>

                      <div className="kkd-cue-list">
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
                                  className={
                                    "kkd-cue " +
                                    (active
                                      ? "selected"
                                      : "")
                                  }
                                  onClick={() => seek(start)}
                                >
                                  <span className="kkd-cue-time">
                                    {clock(start)}
                                  </span>

                                  <span className="kkd-cue-text">
                                    {segment.translated ||
                                      segment.original ||
                                      "No text"}
                                  </span>
                                </button>
                              );
                            }
                          )
                        ) : (
                          <p className="kkd-empty-note">
                            No subtitles available.
                          </p>
                        )}
                      </div>

                      {subtitleEditor && (
                        <div className="kkd-details">
                          {source && timelineEditor && !ordered.length && (
                            <button type="button" className="primary" onClick={() => setTab("timeline")}>
                              <Scissors size={16} /> Cut video before transcription
                            </button>
                          )}
                          <button className="primary" onClick={() => {
                            setSubtitleToolsLoaded(true);
                            subtitleDialog.current?.showModal();
                          }}>
                            <Captions size={16} /> Open subtitle editor
                          </button>
                          <dialog ref={subtitleDialog} className="subtitle-dialog" aria-labelledby="subtitle-dialog-title">
                            <header>
                              <h2 id="subtitle-dialog-title">Subtitle editor</h2>
                              <button className="primary" onClick={() => subtitleDialog.current?.close()}>
                                <X size={16} /> Close
                              </button>
                            </header>
                            <div className="kkd-embedded-tool">{subtitleToolsLoaded && subtitleEditor}</div>
                          </dialog>
                        </div>
                      )}
                    </div>
                  )}

                  {tab === "timeline" && timelineEditor && (
                    <div className="kkd-editor-content">
                      {timelineEditor}
                    </div>
                  )}

                  {tab === "copyright" &&
                    copyrightReview && (
                      <div className="kkd-editor-content">
                        {copyrightReview}
                      </div>
                    )}
                </div>
              </>
            )}
      </main>

      <aside hidden={isVideoOnly} className={isSettings ? "kkd-settings-page" : "kkd-right-panel"}>
        {isSettings ? (
          <div>
            <h2>AI Dubbing Settings</h2>
            <p>Change the voices and export sound settings for your movie.</p>
          </div>
        ) : (
          <>
            <div className="kkd-right-title">
              <Sparkles size={19} />
              <div>
                <strong>AI Tools</strong>
                <small>Khmer translation & dubbing</small>
              </div>
            </div>

            <div className="kkd-tools-section">
              <div className="kkd-section-heading">
                Subtitle Style
              </div>

              <div className="kkd-style-options">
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
                    className={
                      subtitleStyle === value
                        ? "active"
                        : ""
                    }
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
        <div className="kkd-tools-section kkd-dub-tools">
          <DubbingPanel {...dubbingProps} mix={mix} outputs={dubbedOutputs}
            hasSource={Boolean(videoUrl)} onMixChange={changeMix} />
        </div>
      </aside>
    </div>
  );
}
