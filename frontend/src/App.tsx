
import { useEffect, useRef, useState } from "react";
import {
  Film,
  Upload,
  Plus,
  FolderOpen,
  Clapperboard,
  ArrowLeft,
  Sparkles,
  Search,
  Captions as CaptionsIcon,
  AudioLines,
  RefreshCw,
  Layers3,
  Play,
  ArrowUpRight,
  Trash2,
} from "lucide-react";

import KKDStudioLayout from "./components/KKDStudioLayout";

import SubtitleEditor, {
  type SubtitleSegment,
} from "./components/SubtitleEditor";

import type { DubbedOutputs } from "./components/DubbingPanel";
import type { TranslationChange } from "./components/localTranslationClient";

import TimelineEditor, {
  type TimelineClip,
} from "./components/TimelineEditor";

import TimelineExtras from "./components/TimelineExtras";
import PlatformGallery from "./components/PlatformGallery";
import DubbingReview from "./components/DubbingReview";
import CopyrightReview from "./components/CopyrightReview";
import { processClip } from "./components/processClip";
import VoiceTuningPanel from "./components/VoiceTuningPanel";
import {
  CONNECTION,
  DELETE_BUTTON,
  NOTICE,
  PRIMARY_BUTTON,
  WORKSPACE_MESSAGE,
} from "./components/tailwindClasses";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

type Project = {
  id: string;
  name: string;
  video: string | null;
  duration: number;
  created_at: string;
  edits?: TimelineClip[];
  edited?: string | null;
  rendered?: string | null;
  dubbed_outputs?: DubbedOutputs;
  source_range?: { project_id: string; start: number; end: number };
  segments?: SubtitleSegment[];
};

type ProjectCard = Pick<Project, "id" | "name" | "video" | "duration" | "created_at"> & { segment_count: number };

type Page = "projects" | "editor" | "platforms";

const NAV_BASE =
  "group relative flex w-full items-center gap-[11px] overflow-hidden rounded-xl border px-3 py-[11px] text-left text-sm font-medium transition-[background,color,border-color,transform,box-shadow] duration-[180ms] max-[900px]:w-auto max-[900px]:px-3 max-[900px]:py-[9px] max-[640px]:flex-1 max-[640px]:justify-center max-[640px]:gap-1.5 max-[640px]:whitespace-nowrap max-[640px]:px-2 max-[640px]:py-[9px] max-[640px]:text-xs";

const NAV_INACTIVE =
  `${NAV_BASE} border-transparent bg-transparent text-muted enabled:hover:translate-x-[3px] enabled:hover:border-[rgba(124,92,255,0.18)] enabled:hover:bg-[rgba(124,92,255,0.08)] enabled:hover:text-text enabled:hover:shadow-[0_6px_18px_rgba(2,6,18,0.25)]`;

const NAV_ACTIVE =
  `${NAV_BASE} border-[rgba(167,139,250,0.55)] bg-[linear-gradient(105deg,rgba(139,92,246,0.42),rgba(91,140,255,0.26)_50%,rgba(34,211,238,0.2))] bg-[length:220%_220%] text-white shadow-[inset_3px_0_0_#a78bfa,0_10px_24px_rgba(2,6,18,0.35),0_0_22px_rgba(124,92,255,0.22)] animate-[kkd-gradient-pan_7s_ease_infinite] after:ml-auto after:size-[7px] after:rounded-full after:bg-[#67e8f9] after:shadow-[0_0_12px_#22d3ee] after:animate-[kkd-pulse-dot_2.4s_ease_infinite] after:content-['']`;

function navIconClass(active: boolean, inactiveColor: string) {
  return `shrink-0 transition-colors duration-[180ms] ${active ? "text-[#d6c9ff]" : inactiveColor}`;
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);

  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [current, setCurrent] = useState<Project | null>(null);

  const [page, setPage] = useState<Page>("projects");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("Connecting...");
  const [processingClip, setProcessingClip] = useState(false);
  const pauseClip = useRef(false);

  const [libraryState, setLibraryState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const projectDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectCard | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const visibleProjects = projects.filter(project => project.name.toLowerCase().includes(query.trim().toLowerCase()));

  // ==========================================
  // API
  // ==========================================

  async function api<T>(
    path: string,
    options: RequestInit = {}
  ): Promise<T> {
    const response = await fetch(API + path, options);

    if (options.method === "DELETE" && response.status === 405) {
      throw new Error("The server on port 8000 rejected Delete. From the KKD-Studio-2 folder, run python3 scripts/repair_backend.py in a terminal. Then refresh My Projects.");
    }

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : "Request failed"
      );
    }

    return data as T;
  }

  // ==========================================
  // LOAD PROJECTS
  // ==========================================

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };

    api<{ status: string }>("/api/health", options)
      .then(data => { if (!controller.signal.aborted) setStatus(data.status); })
      .catch(() => { if (!controller.signal.aborted) setStatus("Offline"); });

    api<ProjectCard[]>("/api/projects?summary=true", options)
      .then(data => {
        if (controller.signal.aborted) return;
        setProjects(local => {
          // Preserve projects created or updated while the library was loading.
          const changes = new Map(local.map(project => [project.id, project]));
          const loadedIds = new Set(data.map(project => project.id));
          return [
            ...local.filter(project => !loadedIds.has(project.id)),
            ...data.map(project => changes.get(project.id) ?? project),
          ];
        });
        setLibraryState("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setLibraryState("error"); });

    return () => controller.abort();
  }, [attempt]);

  function retryLibrary() {
    setLibraryState("loading");
    setStatus("Connecting...");
    setAttempt(value => value + 1);
  }

  function rememberProject(project: Project) {
    const { id, name, video, duration, created_at, segments } = project;
    const card: ProjectCard = { id, name, video, duration, created_at, segment_count: segments?.length ?? 0 };
    setProjects(previous => {
      if (previous.some(item => item.id === project.id)) {
        return previous.map(item => item.id === id ? card : item);
      }
      return [card, ...previous];
    });
  }

  // ==========================================
  // CREATE PROJECT
  // ==========================================

  async function createProject(name: string) {
    setBusy(true);
    setMessage("");

    try {
      const result = await api<Project>(
        "/api/projects",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name,
          }),
        }
      );

      setCurrent(result);
      setPage("editor");

      rememberProject(result);
      setMessage("Project created successfully.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  // ==========================================
  // UPLOAD VIDEO
  // ==========================================

  async function upload(file: File) {
    if (!current) {
      setMessage("Select a project first.");
      return;
    }

    setBusy(true);
    setMessage("Importing video...");

    try {
      const body = new FormData();
      body.append("file", file);

      const updated = await api<Project>(
        `/api/projects/${current.id}/upload`,
        {
          method: "POST",
          body,
        }
      );

      setCurrent(updated);

      rememberProject(updated);

      setMessage("Video imported successfully.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  // ==========================================
  // UPDATE SUBTITLES
  // ==========================================

  function updateProjectFields(fields: Pick<Project, "segments" | "edits" | "rendered" | "dubbed_outputs">) {
    if (!current) return;
    // A background job can finish after the user has opened another project.
    const id = current.id;
    setCurrent(open => open?.id === id && open.video === current.video ? {
      ...open,
      ...(fields.segments ? { dubbed_outputs: {} } : {}),
      ...fields,
    } : open);
    const count = fields.segments?.length;
    if (count !== undefined) {
      setProjects(list => list.map(project => project.id === id ? { ...project, segment_count: count } : project));
    }
  }

  function applyTranslations(changes: TranslationChange[]) {
    setCurrent(open => {
      if (!open?.segments || open.id !== current?.id || open.video !== current.video) return open;
      const segments = open.segments.slice();
      for (const change of changes) {
        const row = segments[change.index];
        if (!row || (row.id ?? null) !== change.id || row.original?.trim() !== change.original
          || row.translated?.trim()) continue;
        const updated = { ...row, translated: change.translated };
        delete updated.audio;
        delete updated.tts_key;
        delete updated.dub_seconds;
        delete updated.fit_speed;
        segments[change.index] = updated;
      }
      return { ...open, segments, dubbed_outputs: {} };
    });
  }

  async function runClipWorkflow(range?: { start: number; end: number }) {
    if (!current || busy) return;
    setBusy(true);
    setProcessingClip(true);
    pauseClip.current = false;
    videoRef.current?.pause();
    try {
      let clip = current;
      if (range) {
        setMessage("Cutting the source video into a new clip project…");
        clip = await api<Project>(`/api/projects/${current.id}/clip-project`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(range),
        });
        setCurrent(clip);
        rememberProject(clip);
      }
      const result = await processClip(clip.id, clip.segments ?? [], api, segments => {
        clip = { ...clip, segments };
        setCurrent(clip);
        rememberProject(clip);
      }, setMessage, () => pauseClip.current, clip.video);
      setMessage(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setProcessingClip(false);
      setBusy(false);
    }
  }

  // ==========================================
  // OPEN PROJECT
  // ==========================================

  async function deleteProject() {
    if (!deleteTarget || busy) return;
    setBusy(true);
    setDeleteError("");
    try {
      await api(`/api/projects/${deleteTarget.id}`, { method: "DELETE" });
      setProjects(list => list.filter(project => project.id !== deleteTarget.id));
      setCurrent(project => project?.id === deleteTarget.id ? null : project);
      setMessage(`Deleted “${deleteTarget.name}”.`);
      deleteDialog.current?.close();
      libraryHeading.current?.focus();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Couldn’t delete the project. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function openProject(id: string) {
    setBusy(true);
    setMessage("Opening project…");
    try {
      const project = await api<Project>(`/api/projects/${id}`);
      setCurrent(project);
      rememberProject(project);
      setPage("editor");
      setMessage("");
    } catch (error) {
      setMessage(`Couldn’t open the project. ${String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  // ==========================================
  // VIDEO EDITOR WITH NEW DASHBOARD
  // ==========================================

  const newProjectDialog = (
    <dialog
      className="m-auto w-[min(410px,calc(100%-32px))] rounded-[18px] border border-[rgba(139,92,246,0.45)] p-6 text-text [background:radial-gradient(360px_200px_at_100%_0%,rgba(34,211,238,0.16),transparent_70%),radial-gradient(320px_200px_at_0%_100%,rgba(139,92,246,0.22),transparent_70%),linear-gradient(180deg,#182642,#10192c)] shadow-[0_28px_90px_rgba(0,0,0,0.65),0_0_46px_rgba(124,92,255,0.16)] [&::backdrop]:bg-[rgba(4,8,17,0.76)] [&::backdrop]:backdrop-blur-[6px] [&[open]]:animate-[kkd-pop_0.24s_var(--ease-spring)]"
      ref={projectDialog}
      aria-labelledby="new-project-title"
    >
      <form
        className="grid gap-4"
        onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const name = String(new FormData(form).get("name") || "").trim();
          if (!name) return;
          projectDialog.current?.close();
          form.reset();
          void createProject(name);
        }}
      >
        <h2 id="new-project-title" className="m-0 text-[22px] font-bold tracking-[-0.02em]">New project</h2>
        <label className="grid gap-[7px] text-[13px] font-semibold text-text-soft">Project name
          <input
            className="rounded-[10px] border border-line-strong bg-[rgba(7,12,22,0.72)] px-3 py-[11px] text-text outline-none focus:border-[rgba(124,92,255,0.7)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)]"
            name="name"
            required
            pattern=".*\S.*"
            title="Enter a project name"
            autoFocus
            placeholder="Untitled movie"
          />
        </label>
        <div className="flex items-center justify-end gap-[9px]">
          <button
            className="rounded-[9px] border-0 bg-transparent px-3 py-2.5 text-[#d8d2e7] hover:bg-white/5"
            type="button"
            onClick={() => projectDialog.current?.close()}
          >
            Cancel
          </button>
          <button className={PRIMARY_BUTTON} type="submit"><Plus size={16} /> Create project</button>
        </div>
      </form>
    </dialog>
  );

  if (page === "editor" && current) {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-transparent max-[1120px]:h-auto max-[1120px]:min-h-dvh max-[1120px]:overflow-visible">
        {newProjectDialog}
        <div className="relative z-[70] flex min-h-[var(--workspace-bar-height)] flex-none items-center gap-2 overflow-x-auto border-b border-line bg-[linear-gradient(180deg,rgba(9,15,28,0.95),rgba(8,13,24,0.85))] px-[clamp(12px,2vw,22px)] py-[9px] shadow-[0_8px_26px_rgba(2,6,18,0.28)] backdrop-blur-[18px] [scrollbar-width:none] after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-0 after:h-0.5 after:bg-[linear-gradient(90deg,transparent,#8b5cf6,#22d3ee,#f472b6,transparent)] after:bg-[length:220%_100%] after:animate-[kkd-gradient-pan_7s_linear_infinite] after:content-[''] [&::-webkit-scrollbar]:hidden max-[640px]:px-2.5 max-[640px]:py-2">
          <button
            className="inline-flex flex-none items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-line bg-[rgba(255,255,255,0.04)] px-3 py-2 text-[13px] font-medium text-text-soft transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.15)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]"
            type="button"
            disabled={busy}
            onClick={() => setPage("projects")}
          >
            <ArrowLeft size={17} /> My Projects
          </button>
          <button
            className="inline-flex flex-none items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-line bg-[rgba(255,255,255,0.04)] px-3 py-2 text-[13px] font-medium text-text-soft transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.15)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]"
            type="button"
            disabled={busy}
            onClick={() => setPage("platforms")}
          >
            <Film size={17} /> Video Platforms
          </button>
          <button
            className="relative isolate inline-flex flex-none items-center gap-[7px] overflow-hidden whitespace-nowrap rounded-[10px] border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] px-3 py-2 text-[13px] font-medium text-white shadow-[var(--glow-cool)] transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring animate-[kkd-gradient-pan_6s_ease_infinite] before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.45),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5s_ease-in-out_infinite] before:content-[''] enabled:hover:-translate-y-0.5 enabled:hover:border-[rgba(186,230,253,0.65)] enabled:hover:shadow-[0_12px_30px_rgba(45,212,191,0.4),0_0_24px_rgba(56,189,248,0.28)]"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={17} /> Import Video
          </button>
          <input ref={fileInput} type="file" hidden accept=".mp4,.webm,.mkv,.mov"
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = "";
            }}
          />
          <button
            className="inline-flex flex-none items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-line bg-[rgba(255,255,255,0.04)] px-3 py-2 text-[13px] font-medium text-text-soft transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.15)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]"
            type="button"
            disabled={busy}
            onClick={() => projectDialog.current?.showModal()}
          >
            <Plus size={17} /> New Project
          </button>
          <span className={`${CONNECTION} ml-auto pl-2`} data-status={status}>Backend · {status}</span>
          {processingClip ? (
            <button
              className="inline-flex flex-none items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-line bg-[rgba(255,255,255,0.04)] px-3 py-2 text-[13px] font-medium text-text-soft transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.15)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]"
              type="button"
              onClick={() => {
                pauseClip.current = true;
                setMessage("Pausing after the current step finishes…");
              }}
            >
              Pause after current step
            </button>
          ) : current.source_range
            && (!current.segments?.length || current.segments.some(row => !row.audio)) && (
            <button
              className="inline-flex flex-none items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-line bg-[rgba(255,255,255,0.04)] px-3 py-2 text-[13px] font-medium text-text-soft transition-[transform,background,border-color,color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(124,92,255,0.42)] enabled:hover:bg-[rgba(124,92,255,0.15)] enabled:hover:text-white enabled:hover:shadow-[0_6px_16px_rgba(2,6,18,0.28)]"
              type="button"
              disabled={busy}
              onClick={() => void runClipWorkflow()}
            >
              Continue clip dubbing
            </button>
          )}
        </div>

        {/* NOTIFICATION */}

        {message && (
          <div className={`mx-[clamp(12px,2vw,22px)] mt-2.5 flex-none ${WORKSPACE_MESSAGE} max-[640px]:mx-2.5 max-[640px]:mt-2`} role="status">
            {message}
          </div>
        )}

        {/* NEW KKD STUDIO DESIGN */}

        <div id="kkd-live-editor" className="flex max-w-none min-h-0 w-full min-w-0 flex-auto max-[1120px]:block" inert={processingClip}>
          <KKDStudioLayout
            key={`${current.id}:${current.video}`}
            videoRef={videoRef}
            projectTitle={current.name}
            videoUrl={current.video ?? undefined}
            segments={current.segments ?? []}

            // RIGHT PANEL: KHMER AI DUBBING
            dubbedOutputs={current.dubbed_outputs ?? (
              current.rendered?.startsWith(`/media/${current.id}/renders/KKD_AI_ONLY_`)
                ? { voice_only: current.rendered } : {}
            )}
            dubbingProps={{
              projectId: current.id,
              video: current.video,
              onRendered: (rendered, dubbed_outputs) => updateProjectFields({ rendered, dubbed_outputs }),
              segments: current.segments ?? [],
              onUpdated: segments => updateProjectFields({ segments }),
            }}

            // SUBTITLES, DUBBING REVIEW & VOICES
            subtitleEditor={
              <div className="grid min-w-0 gap-[22px]">
                <SubtitleEditor
                  key={`subtitles-${current.id}-${current.video}`}
                  projectId={current.id}
                  video={current.video}
                  segments={current.segments ?? []}
                  onUpdated={segments => updateProjectFields({ segments })}
                  onTranslated={applyTranslations}
                />

                <DubbingReview
                  projectId={current.id}
                  duration={current.duration}
                  segments={current.segments ?? []}
                  videoRef={videoRef}
                  onUpdated={segments => updateProjectFields({ segments })}
                />

                <VoiceTuningPanel
                  key={`voice-tuning-${current.id}`}
                  projectId={current.id}
                  segments={current.segments ?? []}
                  onUpdated={segments => updateProjectFields({ segments })}
                />
              </div>
            }

            // VIDEO TIMELINE
            timelineEditor={
              <div className="grid min-w-0 gap-5">
                <TimelineEditor
                  key={`${current.id}:${current.video}`}
                  projectId={current.id}
                  duration={current.duration}
                  initialClips={current.edits ?? []}
                  initialEdited={current.edited}
                  videoRef={videoRef}
                  onSaved={edits => updateProjectFields({ edits })}
                  onCutAndDub={(start, end) => void runClipWorkflow({ start, end })}
                />

                <TimelineExtras
                  project={current}
                  videoRef={videoRef}
                />
              </div>
            }

            // COPYRIGHT REVIEW
            copyrightReview={
              <CopyrightReview
                projectId={current.id}
              />
            }
          />
        </div>
      </div>
    );
  }

  // ==========================================
  // PROJECTS AND PLATFORM PAGES
  // Keep existing navigation and functionality.
  // ==========================================

  return (
    <div className="grid min-h-screen grid-cols-[248px_minmax(0,1fr)] bg-transparent max-[1024px]:grid-cols-[220px_minmax(0,1fr)] max-[900px]:grid-cols-[minmax(0,1fr)] max-[900px]:grid-rows-[auto_1fr]">
      {newProjectDialog}
      <dialog
        className="m-auto w-[min(410px,calc(100%-32px))] rounded-[18px] border border-[rgba(139,92,246,0.45)] p-6 text-text [background:radial-gradient(360px_200px_at_100%_0%,rgba(34,211,238,0.16),transparent_70%),radial-gradient(320px_200px_at_0%_100%,rgba(139,92,246,0.22),transparent_70%),linear-gradient(180deg,#182642,#10192c)] shadow-[0_28px_90px_rgba(0,0,0,0.65),0_0_46px_rgba(124,92,255,0.16)] [&::backdrop]:bg-[rgba(4,8,17,0.76)] [&::backdrop]:backdrop-blur-[6px] [&[open]]:animate-[kkd-pop_0.24s_var(--ease-spring)]"
        ref={deleteDialog}
        aria-labelledby="delete-project-title"
        aria-describedby="delete-project-description"
        onClose={() => setDeleteTarget(null)}
        onCancel={event => { if (busy) event.preventDefault(); }}
      >
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void deleteProject(); }}>
          <h2 id="delete-project-title" className="m-0 text-[22px] font-bold tracking-[-0.02em]">Delete project?</h2>
          <p id="delete-project-description" className="text-[13px] leading-[1.65] text-text-soft [overflow-wrap:anywhere]">
            Permanently delete <strong>{deleteTarget?.name}</strong> and its studio media,
            including imported videos, generated voices, and exports? Existing backup files are kept.
          </p>
          {deleteError && <p role="alert" className="text-[#ffb4bf]">{deleteError}</p>}
          <div className="flex items-center justify-end gap-[9px]">
            <button
              className="rounded-[9px] border-0 bg-transparent px-3 py-2.5 text-[#d8d2e7] hover:bg-white/5"
              type="button"
              autoFocus
              disabled={busy}
              onClick={() => deleteDialog.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className={DELETE_BUTTON} disabled={busy}>
              <Trash2 size={16} /> {busy ? "Deleting…" : "Delete project"}
            </button>
          </div>
        </form>
      </dialog>
      <aside className="sticky top-0 z-40 flex h-dvh flex-col gap-0.5 self-start overflow-y-auto border-r border-line px-4 pt-[22px] pb-[18px] shadow-[inset_-1px_0_0_rgba(139,92,246,0.16)] backdrop-blur-[18px] [background:radial-gradient(280px_240px_at_0%_0%,rgba(139,92,246,0.24),transparent_65%),radial-gradient(240px_280px_at_100%_100%,rgba(34,211,238,0.13),transparent_62%),linear-gradient(180deg,rgba(16,25,44,0.97),rgba(8,13,26,0.99))] max-[900px]:static max-[900px]:h-auto max-[900px]:flex-row max-[900px]:flex-wrap max-[900px]:items-center max-[900px]:gap-1.5 max-[900px]:border-r-0 max-[900px]:border-b max-[900px]:border-b-line max-[900px]:px-3.5 max-[900px]:py-2.5 max-[640px]:gap-1 max-[640px]:px-2.5 max-[640px]:py-[9px]">
        <div className="group flex items-center gap-3 px-2 pt-1.5 pb-6 max-[900px]:pr-3.5 max-[900px]:pb-0 max-[900px]:pl-0 max-[640px]:flex-[1_1_100%] max-[640px]:px-1 max-[640px]:pt-0.5 max-[640px]:pb-1.5">
          <div className="grid size-11 shrink-0 place-items-center rounded-[14px] border border-[rgba(221,214,254,0.5)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] text-[25px] font-extrabold text-white shadow-[0_10px_28px_rgba(99,102,241,0.45),0_0_22px_rgba(34,211,238,0.25)] animate-[kkd-gradient-pan_8s_ease_infinite] transition-transform duration-[250ms] ease-spring group-hover:rotate-[-6deg] group-hover:scale-[1.06] max-[640px]:size-[38px] max-[640px]:rounded-xl">
            <Play fill="currentColor" size={20} />
          </div>

          <div>
            <strong className="block bg-[linear-gradient(100deg,#fff,#d8ccff_55%,#7dd3fc)] bg-clip-text text-[17px] font-bold tracking-[-0.02em] text-transparent max-[640px]:text-[15px]">KKD Studio</strong>
            <small className="mt-[3px] block text-[9px] font-semibold tracking-[1.4px] text-muted max-[900px]:hidden">CREATIVE WORKSPACE</small>
          </div>
        </div>

        <p className="m-2 px-0 text-[10px] font-bold tracking-[1.5px] text-[#7283a3] max-[900px]:hidden">
          WORKSPACE
        </p>

        <button
          disabled={busy}
          className={page === "projects" ? NAV_ACTIVE : NAV_INACTIVE}
          onClick={() => setPage("projects")}
        >
          <FolderOpen className={navIconClass(page === "projects", "text-[#8fa0c0]")} size={18} />
          My Projects
        </button>

        <button
          disabled={busy}
          className={page === "editor" ? NAV_ACTIVE : NAV_INACTIVE}
          onClick={() => setPage("editor")}
        >
          <Clapperboard className={navIconClass(page === "editor", "text-[#5eead4]")} size={18} />
          Video Editor
        </button>

        <button
          disabled={busy}
          className={page === "platforms" ? NAV_ACTIVE : NAV_INACTIVE}
          onClick={() => setPage("platforms")}
        >
          <Film className={navIconClass(page === "platforms", "text-[#fdba74]")} size={18} />
          Video Platforms
        </button>

        <div className="mt-auto border-t border-[rgba(139,92,246,0.24)] px-3 pt-4 pb-1 text-xs text-muted max-[900px]:m-0 max-[900px]:ml-auto max-[900px]:border-t-0 max-[900px]:p-0 max-[900px]:py-1.5 max-[640px]:mt-0.5 max-[640px]:flex-[1_1_100%] max-[640px]:px-1 max-[640px]:pt-[5px] max-[640px]:pb-0">
          <span className={CONNECTION} data-status={status}>Backend · {status}</span>
        </div>
      </aside>

      <main className="min-w-0">
        <header className="sticky top-0 z-50 flex min-h-[var(--header-height)] items-center justify-between gap-4 border-b border-line bg-[linear-gradient(180deg,rgba(10,16,30,0.94),rgba(8,13,24,0.78))] px-[clamp(20px,3vw,44px)] py-3.5 shadow-[0_10px_32px_rgba(2,6,18,0.32)] backdrop-blur-[18px] backdrop-saturate-[140%] after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-0 after:h-0.5 after:bg-[linear-gradient(90deg,transparent,#8b5cf6,#22d3ee,#f472b6,transparent)] after:bg-[length:220%_100%] after:animate-[kkd-gradient-pan_6s_linear_infinite] after:opacity-85 after:content-[''] max-[900px]:min-h-16 max-[900px]:flex-wrap max-[900px]:gap-3 max-[900px]:px-[18px] max-[900px]:py-3 max-[640px]:p-3">
          <div>
            <strong className="block bg-[linear-gradient(105deg,#fff,#c4b5fd_55%,#67e8f9)] bg-clip-text text-lg font-bold tracking-[-0.02em] text-transparent">
              {page === "projects" ? "Project library" : page === "platforms" ? "Video platforms" : "Video editor"}
            </strong>

            <small className="mt-0.5 block text-xs text-muted">
              AI video dubbing & editing studio
            </small>
          </div>

          <button
            className={`${PRIMARY_BUTTON} max-[640px]:px-[13px]! max-[640px]:py-[9px]!`}
            onClick={() => projectDialog.current?.showModal()}
            disabled={busy}
          >
            <Plus size={17} />
            New Project
          </button>
        </header>

        {message && (
          <div className={`mx-[clamp(20px,3vw,40px)] mt-4 ${NOTICE}`} role="status">
            {message}
          </div>
        )}

        {/* VIDEO PLATFORM IMPORTS */}

        {page === "platforms" && (
          <section className="mx-auto w-full max-w-[1720px] p-[clamp(20px,3vw,40px)] max-[1024px]:px-5 max-[1024px]:py-6 max-[900px]:px-4 max-[900px]:py-[18px] max-[640px]:px-3 max-[640px]:pt-3.5 max-[640px]:pb-6">
            <PlatformGallery
              projectId={current?.id ?? null}
              currentVideo={current?.video ?? null}
              onImported={(project) => {
                setCurrent(project);
                setPage("editor");
                setMessage(
                  "Video imported successfully."
                );

                rememberProject(project);
              }}
            />
          </section>
        )}

        {/* PROJECT DASHBOARD */}

        {page === "projects" && (
          <section className="mx-auto w-full max-w-[1720px] p-[clamp(20px,3vw,40px)] max-[1024px]:px-5 max-[1024px]:py-6 max-[900px]:px-4 max-[900px]:py-[18px] max-[640px]:px-3 max-[640px]:pt-3.5 max-[640px]:pb-6">
            <div className="relative isolate flex min-h-[188px] items-center justify-between gap-8 overflow-hidden rounded-[22px] border border-transparent p-[clamp(24px,3.2vw,46px)] shadow-[0_22px_54px_rgba(2,6,18,0.5),0_0_42px_rgba(124,92,255,0.14)] [background:radial-gradient(900px_320px_at_100%_0%,rgba(34,211,238,0.24),transparent_60%)_padding-box,radial-gradient(680px_300px_at_0%_100%,rgba(139,92,246,0.3),transparent_60%)_padding-box,linear-gradient(120deg,#16233d,#101a2c_55%,#0f1c31)_padding-box,linear-gradient(125deg,rgba(139,92,246,0.8),rgba(34,211,238,0.5)_45%,rgba(244,114,182,0.55))_border-box] before:pointer-events-none before:absolute before:-top-[170px] before:-right-[60px] before:z-[-1] before:size-[300px] before:rounded-full before:bg-[radial-gradient(circle,rgba(34,211,238,0.55),transparent_68%)] before:blur-[12px] before:animate-[kkd-float_9s_ease-in-out_infinite] before:content-[''] after:pointer-events-none after:absolute after:-bottom-[170px] after:-left-[80px] after:z-[-1] after:size-[260px] after:rounded-full after:bg-[radial-gradient(circle,rgba(244,114,182,0.45),transparent_68%)] after:blur-[12px] after:animate-[kkd-float_11s_ease-in-out_-4s_infinite] after:content-[''] max-[900px]:min-h-[150px] max-[900px]:p-6 max-[640px]:min-h-[138px] max-[640px]:rounded-[18px] max-[640px]:p-5">
              <div className="min-w-0">
                <h1 ref={libraryHeading} tabIndex={-1} className="m-0 w-fit bg-[linear-gradient(105deg,#fff_15%,#c4b5fd_55%,#67e8f9_90%)] bg-clip-text text-[clamp(30px,3.2vw,46px)] leading-[1.1] font-bold tracking-[-0.04em] text-transparent">Your projects</h1>
                <p className="mt-2.5 max-w-[42ch] text-[15px] leading-[1.6] text-muted max-[640px]:text-[13px]">Organize, translate, dub, and edit your movies in one place.</p>
              </div>
              <div className="relative grid flex-[0_1_290px] rotate-[-6deg] gap-[7px] rounded-[15px] border border-[rgba(196,181,253,0.4)] p-[17px] shadow-[7px_9px_0_#2a3550,8px_10px_0_rgba(139,92,246,0.35),0_22px_44px_rgba(2,6,18,0.5),0_0_36px_rgba(124,92,255,0.16)] [background:repeating-linear-gradient(90deg,rgba(255,255,255,0.05)_0_1px,transparent_1px_23px),rgba(15,24,43,0.88)] animate-[kkd-float_7s_ease-in-out_infinite] after:absolute after:top-[7px] after:bottom-[7px] after:left-[62%] after:border-l-2 after:border-[#fde68a] after:shadow-[0_0_10px_rgba(253,230,138,0.75)] after:animate-[kkd-pulse-line_2.6s_ease-in-out_infinite] after:content-[''] max-[900px]:hidden" aria-hidden="true">
                <div className="flex items-center gap-[5px] text-[#b39dff]">
                  <Film className="w-4" />
                  <i className="h-5 flex-1 rounded bg-current shadow-[0_0_12px_currentColor]" />
                  <i className="h-5 flex-[1.7] rounded bg-current opacity-75 shadow-[0_0_12px_currentColor]" />
                </div>
                <div className="flex items-center gap-[5px] pr-[12%] text-warning">
                  <CaptionsIcon className="w-4" />
                  <i className="h-5 flex-[2.2] rounded bg-current shadow-[0_0_12px_currentColor]" />
                  <i className="h-5 flex-1 rounded bg-current shadow-[0_0_12px_currentColor]" />
                </div>
                <div className="flex items-center gap-[5px] text-[#2dd4bf]">
                  <AudioLines className="w-4" />
                  <i className="h-5 flex-1 rounded shadow-[0_0_12px_currentColor] [background:repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_6px)]" />
                  <i className="h-5 flex-1 rounded shadow-[0_0_12px_currentColor] [background:repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_6px)]" />
                </div>
              </div>
            </div>

            {libraryState === "ready" && projects.length > 0 && (
              <div className="mt-[30px] mb-[18px] flex items-center justify-between gap-4 max-[640px]:mt-[22px] max-[640px]:flex-wrap">
                <h2 className="m-0 flex items-center gap-2.5 text-xl tracking-[-0.02em]">All projects <span className="rounded-full border border-[rgba(167,139,250,0.5)] bg-[linear-gradient(115deg,rgba(139,92,246,0.55),rgba(34,211,238,0.4))] px-[9px] py-0.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(124,92,255,0.24)]">{projects.length}</span></h2>
                <label className="flex items-center gap-2 rounded-[11px] border border-line-strong bg-[rgba(15,23,39,0.82)] px-[13px] py-[9px] text-muted transition-[border-color,box-shadow] duration-[180ms] focus-within:border-[rgba(125,211,252,0.6)] focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.2),0_0_22px_rgba(34,211,238,0.14)] max-[640px]:flex-1"><Search size={17} />
                  <input className="w-[200px] min-w-0 border-0 bg-transparent text-text outline-none placeholder:text-[#7f90ae] max-[640px]:w-full" aria-label="Search projects" type="search" placeholder="Search projects" value={query}
                    onChange={event => setQuery(event.target.value)} />
                </label>
              </div>
            )}

            <div className="m-0 grid grid-cols-[repeat(auto-fill,minmax(min(235px,100%),1fr))] gap-5 max-[640px]:gap-3.5">
              {visibleProjects.map((project) => (
                <article className="relative min-w-0" key={project.id}>
                  <button
                    className="group relative flex size-full flex-col items-stretch overflow-hidden rounded-2xl border border-line bg-[linear-gradient(180deg,var(--color-panel-2),var(--color-panel))] pt-0 pr-0 pb-4 pl-0 text-left text-text shadow-[var(--shadow-sm)] transition-[transform,border-color,box-shadow] duration-[260ms] ease-spring after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:h-[3px] after:bg-[image:var(--grad-primary)] after:bg-[length:220%_100%] after:opacity-0 after:transition-opacity after:duration-[250ms] after:animate-[kkd-gradient-pan_5s_ease_infinite] after:content-[''] enabled:hover:-translate-y-1.5 enabled:hover:scale-[1.012] enabled:hover:border-[rgba(139,92,246,0.7)] enabled:hover:shadow-[0_20px_46px_rgba(2,6,18,0.55),0_0_30px_rgba(124,92,255,0.22),0_0_18px_rgba(34,211,238,0.12)] enabled:hover:after:opacity-100"
                    disabled={busy}
                    onClick={() => void openProject(project.id)}
                  >
                    <div
                      className="relative isolate flex h-[118px] w-full items-end justify-between overflow-hidden p-3 px-[15px] text-[#c4b5fd] [background:linear-gradient(115deg,#171c2b,transparent_95%),#4c3a85] before:absolute before:-top-[80%] before:right-[-30%] before:-bottom-[55%] before:left-[25%] before:z-[-1] before:rounded-full before:bg-[repeating-radial-gradient(ellipse_at_center,transparent_0_7px,#c4b5fd_8px_9px,transparent_10px_15px)] before:opacity-35 before:rotate-[-32deg] before:transition-[transform,opacity] before:duration-[400ms] before:ease-spring before:content-[''] group-hover:before:rotate-[-26deg] group-hover:before:scale-[1.12] group-hover:before:opacity-50 data-[color=1]:text-[#99f6e4] data-[color=1]:[background:linear-gradient(115deg,#171c2b,transparent_95%),#1f5f63] data-[color=1]:before:bg-[repeating-radial-gradient(ellipse_at_center,transparent_0_7px,#99f6e4_8px_9px,transparent_10px_15px)] data-[color=2]:text-[#fed7aa] data-[color=2]:[background:linear-gradient(115deg,#171c2b,transparent_95%),#7c4a2d] data-[color=2]:before:bg-[repeating-radial-gradient(ellipse_at_center,transparent_0_7px,#fed7aa_8px_9px,transparent_10px_15px)] data-[color=3]:text-[#bfdbfe] data-[color=3]:[background:linear-gradient(115deg,#171c2b,transparent_95%),#345280] data-[color=3]:before:bg-[repeating-radial-gradient(ellipse_at_center,transparent_0_7px,#bfdbfe_8px_9px,transparent_10px_15px)]"
                      data-color={project.id.charCodeAt(project.id.length - 1) % 4}
                    >
                      <div className="grid size-[38px] place-items-center rounded-[11px] border border-current bg-[linear-gradient(145deg,rgba(255,255,255,0.18),rgba(9,14,26,0.78))] shadow-[0_4px_16px_rgba(2,6,18,0.35),0_0_16px_currentColor]">{project.video ? <Clapperboard /> : <Layers3 />}</div>
                      <span className="rounded-full border border-white/25 bg-[linear-gradient(120deg,rgba(139,92,246,0.78),rgba(14,165,233,0.68))] px-2 py-[3px] text-[11px] font-semibold text-white shadow-[0_4px_14px_rgba(2,6,18,0.35)] backdrop-blur-[6px]">{project.video ? "Video ready" : "Draft"}</span>
                    </div>

                    <h3 className="mx-4 mt-[15px] mb-[5px] text-base leading-[1.35] tracking-[-0.01em] [overflow-wrap:anywhere]">{project.name}</h3>

                    <p className="mx-4 flex items-center justify-between gap-2 text-xs text-muted">
                      {new Date(project.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                      {project.video && ` · ${project.duration.toFixed(1)}s`}
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </p>

                    {project.segment_count > 0 && (
                      <p className="mx-4 mt-1.5 flex items-center justify-between gap-2 text-xs text-[#b9a8ff]">
                        {project.segment_count}
                        {" "}subtitle segments
                      </p>
                    )}
                  </button>
                  <button type="button" className="absolute top-2.5 right-2.5 inline-flex items-center gap-[5px] rounded-full border border-[rgba(251,113,133,0.35)] bg-[rgba(15,23,39,0.82)] px-2.5 py-1.5 text-[11px] font-semibold text-[#ffe4e6] backdrop-blur-[8px] transition-[background,border-color,color,transform,box-shadow] duration-[180ms] enabled:hover:-translate-y-px enabled:hover:border-[rgba(255,228,230,0.4)] enabled:hover:bg-[rgba(190,24,93,0.85)] enabled:hover:text-white enabled:hover:shadow-[0_6px_18px_rgba(244,63,94,0.4)]" disabled={busy || libraryState !== "ready"}
                    aria-label={`Delete ${project.name}`}
                    onClick={() => {
                      setDeleteTarget(project);
                      setDeleteError("");
                      deleteDialog.current?.showModal();
                    }}>
                    <Trash2 size={15} /> Delete
                  </button>
                </article>
              ))}
            </div>

            {libraryState === "loading" && (
              <div className="mt-5 flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[rgba(139,92,246,0.38)] p-8 text-center text-text-soft [background:radial-gradient(420px_220px_at_50%_0%,rgba(139,92,246,0.16),transparent_70%),rgba(13,22,40,0.62)]" role="status">
                Loading projects…
              </div>
            )}
            {libraryState === "error" && (
              <div className="mt-5 flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[rgba(139,92,246,0.38)] p-8 text-center text-text-soft [background:radial-gradient(420px_220px_at_50%_0%,rgba(139,92,246,0.16),transparent_70%),rgba(13,22,40,0.62)]" role="status">
                <h2 className="m-0 text-xl font-bold tracking-[-0.02em] text-text">Couldn’t load your projects</h2>
                <p className="max-w-[44ch] text-muted">Check that the studio backend is running, then try again.</p>
                <button className={`${PRIMARY_BUTTON} mt-2`} onClick={retryLibrary}><RefreshCw size={16} /> Retry</button>
              </div>
            )}
            {libraryState === "ready" && projects.length > 0 && visibleProjects.length === 0 && (
              <div className="mt-5 flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[rgba(139,92,246,0.38)] p-8 text-center text-text-soft [background:radial-gradient(420px_220px_at_50%_0%,rgba(139,92,246,0.16),transparent_70%),rgba(13,22,40,0.62)]">
                <h2 className="m-0 text-xl font-bold tracking-[-0.02em] text-text">No matching projects</h2>
                <button className={PRIMARY_BUTTON} onClick={() => setQuery("")}>Clear search</button>
              </div>
            )}
            {libraryState === "ready" && projects.length === 0 && (
              <div className="mt-5 flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[rgba(139,92,246,0.38)] p-8 text-center text-text-soft [background:radial-gradient(420px_220px_at_50%_0%,rgba(139,92,246,0.16),transparent_70%),rgba(13,22,40,0.62)]">
                <Sparkles size={40} className="text-[#c4b5fd] [filter:drop-shadow(0_0_16px_rgba(139,92,246,0.65))] animate-[kkd-float_5s_ease-in-out_infinite]" />

                <h2 className="m-0 text-xl font-bold tracking-[-0.02em] text-text">No projects yet</h2>

                <p className="max-w-[44ch] text-muted">
                  Create your first KKD project
                  to get started.
                </p>

                <button
                  className={`${PRIMARY_BUTTON} mt-2`}
                  disabled={busy}
                  onClick={() => projectDialog.current?.showModal()}
                >
                  <Plus size={17} />
                  Create Project
                </button>
              </div>
            )}
          </section>
        )}

        {/* EDITOR WITHOUT A SELECTED PROJECT */}

        {page === "editor" && !current && (
          <section className="mx-auto w-full max-w-[1720px] p-[clamp(20px,3vw,40px)] max-[1024px]:px-5 max-[1024px]:py-6 max-[900px]:px-4 max-[900px]:py-[18px] max-[640px]:px-3 max-[640px]:pt-3.5 max-[640px]:pb-6">
            <div className="mt-5 flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[rgba(139,92,246,0.38)] p-8 text-center text-text-soft [background:radial-gradient(420px_220px_at_50%_0%,rgba(139,92,246,0.16),transparent_70%),rgba(13,22,40,0.62)]">
              <Clapperboard size={42} className="text-[#c4b5fd] [filter:drop-shadow(0_0_16px_rgba(139,92,246,0.65))] animate-[kkd-float_5s_ease-in-out_infinite]" />

              <h2 className="m-0 text-xl font-bold tracking-[-0.02em] text-text">Select a project first</h2>

              <p className="max-w-[44ch] text-muted">
                Open an existing project or create
                a new one.
              </p>

              <button
                className={`${PRIMARY_BUTTON} mt-2`}
                onClick={() => setPage("projects")}
              >
                My Projects
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
