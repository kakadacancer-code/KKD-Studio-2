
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

import "./App.css";
import "./kkd-layout-fix.css";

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
    <dialog className="project-dialog" ref={projectDialog} aria-labelledby="new-project-title">
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const name = String(new FormData(form).get("name") || "").trim();
        if (!name) return;
        projectDialog.current?.close();
        form.reset();
        void createProject(name);
      }}>
        <h2 id="new-project-title">New project</h2>
        <label>Project name
          <input name="name" required pattern=".*\S.*" title="Enter a project name" autoFocus placeholder="Untitled movie" />
        </label>
        <div>
          <button type="button" onClick={() => projectDialog.current?.close()}>Cancel</button>
          <button className="primary" type="submit"><Plus size={16} /> Create project</button>
        </div>
      </form>
    </dialog>
  );

  if (page === "editor" && current) {
    return (
      <div className="workspace">
        {newProjectDialog}
        <div className="workspace-bar">
          <button type="button" disabled={busy} onClick={() => setPage("projects")}>
            <ArrowLeft size={17} /> My Projects
          </button>
          <button type="button" disabled={busy} onClick={() => setPage("platforms")}>
            <Film size={17} /> Video Platforms
          </button>
          <button className="import-action" disabled={busy} onClick={() => fileInput.current?.click()}>
            <Upload size={17} /> Import Video
          </button>
          <input ref={fileInput} type="file" hidden accept=".mp4,.webm,.mkv,.mov"
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = "";
            }}
          />
          <button type="button" disabled={busy} onClick={() => projectDialog.current?.showModal()}>
            <Plus size={17} /> New Project
          </button>
          <span className="connection" data-status={status}>Backend · {status}</span>
          {processingClip ? (
            <button type="button" onClick={() => {
              pauseClip.current = true;
              setMessage("Pausing after the current step finishes…");
            }}>Pause after current step</button>
          ) : current.source_range
            && (!current.segments?.length || current.segments.some(row => !row.audio)) && (
            <button type="button" disabled={busy} onClick={() => void runClipWorkflow()}>
              Continue clip dubbing
            </button>
          )}
        </div>

        {/* NOTIFICATION */}

        {message && (
          <div
            role="status"
            style={{
              margin: "12px 18px 0",
              padding: "12px 15px",
              background: "#1b2b47",
              color: "#d5dfff",
              borderRadius: 10,
              border: "1px solid #354568",
            }}
          >
            {message}
          </div>
        )}

        {/* NEW KKD STUDIO DESIGN */}

        <div id="kkd-live-editor" inert={processingClip}>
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
              <div
                style={{
                  display: "grid",
                  gap: 22,
                }}
              >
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
              <div
                style={{
                  display: "grid",
                  gap: 20,
                }}
              >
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
    <div className="layout">
      {newProjectDialog}
      <dialog className="project-dialog delete-dialog" ref={deleteDialog}
        aria-labelledby="delete-project-title" aria-describedby="delete-project-description"
        onClose={() => setDeleteTarget(null)}
        onCancel={event => { if (busy) event.preventDefault(); }}>
        <form onSubmit={event => { event.preventDefault(); void deleteProject(); }}>
          <h2 id="delete-project-title">Delete project?</h2>
          <p id="delete-project-description">
            Permanently delete <strong>{deleteTarget?.name}</strong> and its studio media,
            including imported videos, generated voices, and exports? Existing backup files are kept.
          </p>
          {deleteError && <p role="alert">{deleteError}</p>}
          <div>
            <button type="button" autoFocus disabled={busy} onClick={() => deleteDialog.current?.close()}>Cancel</button>
            <button type="submit" className="primary delete-confirm" disabled={busy}>
              <Trash2 size={16} /> {busy ? "Deleting…" : "Delete project"}
            </button>
          </div>
        </form>
      </dialog>
      <aside className="sidebar">
        <div className="brand">
          <div className="logo"><Play fill="currentColor" size={20} /></div>

          <div>
            <strong>KKD Studio</strong>
            <small>CREATIVE WORKSPACE</small>
          </div>
        </div>

        <p className="section-label">
          WORKSPACE
        </p>

        <button
          disabled={busy}
          className={
            page === "projects"
              ? "nav active"
              : "nav"
          }
          onClick={() => setPage("projects")}
        >
          <FolderOpen size={18} />
          My Projects
        </button>

        <button
          disabled={busy}
          className={
            page === "editor"
              ? "nav active"
              : "nav"
          }
          onClick={() => setPage("editor")}
        >
          <Clapperboard size={18} />
          Video Editor
        </button>

        <button
          disabled={busy}
          className={
            page === "platforms"
              ? "nav active"
              : "nav"
          }
          onClick={() => setPage("platforms")}
        >
          <Film size={18} />
          Video Platforms
        </button>

        <div className="sidebar-footer">
          <span className="connection" data-status={status}>Backend · {status}</span>
        </div>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <strong>
              {page === "projects" ? "Project library" : page === "platforms" ? "Video platforms" : "Video editor"}
            </strong>

            <small>
              AI video dubbing & editing studio
            </small>
          </div>

          <button
            className="primary"
            onClick={() => projectDialog.current?.showModal()}
            disabled={busy}
          >
            <Plus size={17} />
            New Project
          </button>
        </header>

        {message && (
          <div className="notice" role="status">
            {message}
          </div>
        )}

        {/* VIDEO PLATFORM IMPORTS */}

        {page === "platforms" && (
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
        )}

        {/* PROJECT DASHBOARD */}

        {page === "projects" && (
          <section className="content">
            <div className="page-heading">
              <div>
                <h1 ref={libraryHeading} tabIndex={-1}>Your projects</h1>
                <p>Organize, translate, dub, and edit your movies in one place.</p>
              </div>
              <div className="timeline-art" aria-hidden="true">
                <div className="art-track"><Film /><i /><i /></div>
                <div className="art-track"><CaptionsIcon /><i /><i /></div>
                <div className="art-track"><AudioLines /><i /><i /></div>
              </div>
            </div>

            {libraryState === "ready" && projects.length > 0 && (
              <div className="library-tools">
                <h2>All projects <span>{projects.length}</span></h2>
                <label className="project-search"><Search size={17} />
                  <input aria-label="Search projects" type="search" placeholder="Search projects" value={query}
                    onChange={event => setQuery(event.target.value)} />
                </label>
              </div>
            )}

            <div className="project-grid">
              {visibleProjects.map((project) => (
                <article className="project-card-frame" key={project.id}>
                  <button
                    className="project-card"
                    disabled={busy}
                    onClick={() => void openProject(project.id)}
                  >
                    <div className="project-art" data-color={project.id.charCodeAt(project.id.length - 1) % 4}>
                      <div className="cover-icon">{project.video ? <Clapperboard /> : <Layers3 />}</div>
                      <span className="cover-state">{project.video ? "Video ready" : "Draft"}</span>
                    </div>

                    <h3>{project.name}</h3>

                    <p>
                      {new Date(project.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                      {project.video && ` · ${project.duration.toFixed(1)}s`}
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </p>

                    {project.segment_count > 0 && (
                      <p>
                        {project.segment_count}
                        {" "}subtitle segments
                      </p>
                    )}
                  </button>
                  <button type="button" className="project-delete" disabled={busy || libraryState !== "ready"}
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

            {libraryState === "loading" && <div className="empty" role="status">Loading projects…</div>}
            {libraryState === "error" && <div className="empty" role="status">
              <h2>Couldn’t load your projects</h2>
              <p>Check that the studio backend is running, then try again.</p>
              <button className="primary" onClick={retryLibrary}><RefreshCw size={16} /> Retry</button>
            </div>}
            {libraryState === "ready" && projects.length > 0 && visibleProjects.length === 0 && <div className="empty">
              <h2>No matching projects</h2>
              <button className="primary" onClick={() => setQuery("")}>Clear search</button>
            </div>}
            {libraryState === "ready" && projects.length === 0 && (
              <div className="empty">
                <Sparkles size={40} />

                <h2>No projects yet</h2>

                <p>
                  Create your first KKD project
                  to get started.
                </p>

                <button
                  className="primary"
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
          <section className="content">
            <div className="empty">
              <Clapperboard size={42} />

              <h2>Select a project first</h2>

              <p>
                Open an existing project or create
                a new one.
              </p>

              <button
                className="primary"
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
