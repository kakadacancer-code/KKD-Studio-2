
import asyncio
import hashlib
import json
import logging
import re
import stat
import uuid
from collections import Counter, deque
from functools import lru_cache, partial
from itertools import islice

from pathlib import Path
from typing import NamedTuple
from weakref import WeakValueDictionary

from kkd_edge_tts_retry import MAX_VOICE_REQUESTS, RetryCommunicate, VoiceAudioUnavailable, voice_clip_duration

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from ai_voice_only_export import export_soundtrack
from project_activity import json_write_lock, write_json_file
from services.voice_gender import (
    GENDER_SOURCE_DETECTED,
    GENDER_SOURCE_MANUAL,
    GENDER_VOICES,
    SUPPORTED_VOICES,
    apply_detected_genders,
    is_generic_speaker,
    normalize_gender,
    segment_gender,
    set_speaker_gender,
    speaker_genders,
    speaker_label,
    speaker_name,
    sync_project_genders,
)
from services.voice_gender_detection import detect_segment_genders
from services.voice_metadata import voice_key, voice_settings


ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
MEDIA = DATA / "media"
PROJECTS = DATA / "projects"

router = APIRouter(
    prefix="/api/projects",
    tags=["AI Dubbing"],
)

VOICES = set(SUPPORTED_VOICES)


VOICE_WORKERS = MAX_VOICE_REQUESTS
VOICE_CHECKPOINT = 12
VOICE_FLUSH_SECONDS = 3
_project_voice_locks = WeakValueDictionary()


def voice_job_lock(pid):
    # Separate projects can synthesize simultaneously. A second batch for the same
    # project must select pending lines after the previous checkpoint has been saved.
    key = asyncio.get_running_loop(), pid
    return _project_voice_locks.setdefault(key, asyncio.Lock())


@lru_cache(maxsize=128)
def silent_probe_history(folder, video):
    # A retry can check different dialogue even if the same first two lines keep failing.
    return deque(maxlen=100)


class DubRequest(BaseModel):
    limit: int = Field(default=100, ge=1, le=100)
    video: str | None = None
    voices: dict[str, str] = Field(default_factory=dict)
    rate: int | None = Field(default=None, ge=-20, le=20)


class RenderRequest(BaseModel):
    include_original_audio: bool = False
    mode: str = "duck"


class GenderUpdate(BaseModel):
    gender: str
    speaker: str | None = None
    segment_id: str | None = None


def load_project(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(404, "Project not found")

    project = json.loads(
        path.read_text(encoding="utf-8")
    )
    sync_project_genders(project)
    return project


def save_project(project):
    write_json_file(PROJECTS / f"{project['id']}.json", project)


def cached_voice_duration(path):
    try:
        return voice_clip_duration(path)
    except (FileNotFoundError, ValueError):
        return None


class VoiceLine(NamedTuple):
    index: int
    text: str
    voice: str
    rate: int
    key: str


class VoiceClip(NamedTuple):
    path: Path
    duration: float
    staged: Path | None = None


def voice_line(index, segment, voice, rate):
    text = str(segment.get("translated") or "").strip()
    if not text:
        raise ValueError("Translate the dialogue before generating speech.")
    if voice not in VOICES:
        raise ValueError("Unsupported Khmer voice")
    return VoiceLine(index, text, voice, rate, voice_key(text, voice, rate))


def find_clip(folder, segment_id, key):
    # Previous releases stored raw audio by subtitle ID and the same settings hash.
    old_name = hashlib.sha256(f"{segment_id}-{key}".encode()).hexdigest()[:24]
    for path in (folder / f"{key}.mp3", folder / f"{old_name}.mp3"):
        duration = cached_voice_duration(path)
        if duration is not None:
            return VoiceClip(path, duration)
    return None


async def download_clip(folder, line, on_retry=None, check_empty_probe=None):
    staged = folder / f".{uuid.uuid4().hex}.mp3"
    try:
        speech = RetryCommunicate(text=line.text, voice=line.voice, rate=f"{line.rate:+d}%",
                                  on_retry=on_retry, check_empty_probe=check_empty_probe)
        duration = await speech.save(str(staged))
        return VoiceClip(folder / f"{line.key}.mp3", duration, staged)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise


def attach_clips(project, lines, clips):
    """Attach ready clips to their original rows, keeping concurrent edits and fitted audio."""
    pid = project["id"]
    with json_write_lock(PROJECTS / f"{pid}.json"):
        current = load_project(pid)
        rows = current.get("segments", [])
        completed = 0
        error = None
        published = {}
        for line, clip in zip(lines, clips, strict=True):
            if isinstance(clip, BaseException):
                error = str(clip)
                break
            segment = project["segments"][line.index]
            row = rows[line.index] if line.index < len(rows) else None
            if (current.get("video") != project.get("video") or row is None or row.get("id") != segment["id"]
                    or speaker_label(row) != speaker_label(segment)
                    or segment_gender(current, row) != segment_gender(project, segment)):
                error = "The dialogue changed during voice generation. Retry with the saved settings."
                break
            expected_gender = segment_gender(current, row)
            if expected_gender and line.voice != GENDER_VOICES[expected_gender]:
                error = "The character gender changed during voice generation. Retry to use the correct voice."
                break
            if voice_settings(row) != voice_settings(segment) or row.get("audio") != segment.get("audio"):
                if row.get("tts_key") == line.key and voice_ready(pid, row, line.voice, line.rate):
                    completed += 1
                    continue
                error = "The dialogue changed during voice generation. Retry with the saved settings."
                break
            duration = clip.duration
            if clip.staged is not None:
                if line.key not in published:
                    existing = cached_voice_duration(clip.path)
                    if existing is None:
                        clip.staged.replace(clip.path)
                    published[line.key] = existing if existing is not None else duration
                duration = published[line.key]
            row.update(voice=line.voice, audio=f"/media/{pid}/voices/{clip.path.name}",
                       tts_key=line.key, tts_rate=line.rate, dub_seconds=duration)
            row.pop("fit_speed", None)
            completed += 1

        if completed:
            save_project(current)
        return current, completed, error


def cache_finished_downloads(project, lines, clips):
    """Keep validated raw audio for an interrupted job if its source and settings still match."""
    pid = project["id"]
    with json_write_lock(PROJECTS / f"{pid}.json"):
        current = load_project(pid)
        if current.get("video") != project.get("video"):
            return
        for line in lines:
            clip = clips.get(line.key)
            if clip is None or line.index >= len(current.get("segments", [])):
                continue
            row = current["segments"][line.index]
            old = project["segments"][line.index]
            if (row.get("id") != old.get("id") or speaker_label(row) != speaker_label(old)
                    or segment_gender(current, row) != segment_gender(project, old)
                    or voice_settings(row) != voice_settings(old) or row.get("audio") != old.get("audio")):
                continue
            if cached_voice_duration(clip.path) is None:
                clip.staged.replace(clip.path)
            del clips[line.key]


async def ready_voice_checkpoint(remaining, clips):
    # Coalesce fast downloads into one project write. A slow cue can only delay
    # the publication of other ready clips by one flush interval.
    unfinished = {i: clips[i] for i in remaining if isinstance(clips[i], asyncio.Task) and not clips[i].done()}
    waiting = {unfinished[i] for i in islice(remaining, VOICE_CHECKPOINT) if i in unfinished}
    if waiting:
        await asyncio.wait(waiting, timeout=VOICE_FLUSH_SECONDS)
    ready = [i for i in remaining if i not in unfinished or unfinished[i].done()]
    if ready:
        return ready
    done, _ = await asyncio.wait(set(unfinished.values()), return_when=asyncio.FIRST_COMPLETED)
    return [i for i in remaining if unfinished[i] in done]


async def generate_voice_lines(project, lines, on_progress=None, on_audio_ready=None, on_retry=None):
    folder = MEDIA / project["id"] / "voices"
    folder.mkdir(parents=True, exist_ok=True)
    slots = asyncio.Semaphore(VOICE_WORKERS)
    total = 0
    current = project

    async def cached(line):
        async with slots:
            return await asyncio.to_thread(find_clip, folder, project["segments"][line.index]["id"], line.key)

    downloads = {}
    probes = []
    first_failure = None
    empty_streak = 0
    missing_audio = {}
    retain_downloads = False
    # A cue waiting for its retry timer can yield a network slot to another cue.
    # The shared connection limit in RetryCommunicate still bounds actual requests.
    active_lines = asyncio.Semaphore(2 * VOICE_WORKERS)
    clips = await asyncio.gather(*(cached(line) for line in lines), return_exceptions=True)
    missing = Counter(line.key for line, clip in zip(lines, clips, strict=True) if clip is None)
    prepared = sum(isinstance(clip, VoiceClip) for clip in clips)
    if on_audio_ready:
        on_audio_ready(prepared)

    async def save_ready(completed_lines, ready):
        nonlocal current, total
        if not completed_lines:
            return None
        write = asyncio.create_task(asyncio.to_thread(attach_clips, project, completed_lines, ready))
        try:
            current, count, error = await asyncio.shield(write)
        except asyncio.CancelledError:
            await write
            raise
        except (OSError, ValueError) as exc:
            return str(exc)
        total += count
        if count and on_progress:
            on_progress(total, len(lines), current["segments"])
        return error

    loop = asyncio.get_running_loop()
    first_empty = loop.create_future()
    keep_retrying = loop.create_future()
    silent_keys = set()

    async def check_empty_pair(key, consecutive):
        if not first_empty.done():
            first_empty.set_result(None)
        if not consecutive:
            return False
        silent_keys.add(key)
        if len(silent_keys) == 2 and not keep_retrying.done():
            keep_retrying.set_result(False)
        # Wait outside the connection slot. A healthy peer lets this cue use its full budget.
        return not await asyncio.shield(keep_retrying)

    async def synthesize(position, line, probe):
        nonlocal first_failure, prepared, empty_streak, retain_downloads
        async with active_lines:
            if first_failure and position > first_failure[0]:
                return first_failure[1]
            try:
                check_empty = partial(check_empty_pair, line.key) if probe else None
                clip = await download_clip(folder, line, on_retry, check_empty)
                empty_streak = 0
                prepared += missing[line.key]
                if on_audio_ready:
                    on_audio_ready(prepared)
                return clip
            except Exception as exc:
                failure = exc
                if isinstance(exc, VoiceAudioUnavailable):
                    empty_streak += 1
                    if probes or empty_streak < 3:
                        return exc
                    failure = RuntimeError("The voice service repeatedly failed to deliver audio. Generate again to resume.")
                if isinstance(failure, RuntimeError):
                    retain_downloads = True
                if first_failure is None or position < first_failure[0]:
                    first_failure = (position, failure)
                return failure
            finally:
                if probe and not keep_retrying.done():
                    keep_retrying.set_result(True)

    def start_download(i, *, probe=False):
        line = lines[i]
        if clips[i] is None:
            if line.key not in downloads:
                downloads[line.key] = asyncio.create_task(synthesize(i, line, probe))
            clips[i] = downloads[line.key]
        return clips[i]

    cached_indices = [i for i, clip in enumerate(clips) if isinstance(clip, VoiceClip)]
    error = await save_ready([lines[i] for i in cached_indices], [clips[i] for i in cached_indices])
    if error:
        return current, total, error
    remaining = {i: None for i, clip in enumerate(clips) if not isinstance(clip, VoiceClip)}
    history = silent_probe_history(folder, project.get("video"))
    last_tried = {key: order for order, key in enumerate(history)}
    candidates = sorted((i for i in remaining if clips[i] is None), key=lambda i: last_tried.get(lines[i].key, -1))
    try:
        if candidates:
            first = candidates[0]
            second = next((i for i in candidates if lines[i].key != lines[first].key), None)
            # Use the quick outage probe only for cues that have not already
            # failed as probes. A user retry should get the normal four-attempt
            # budget for those still-missing clips instead of stopping at the
            # same two-empty-response threshold again.
            probe_new_cues = (
                second is not None
                and lines[first].key not in last_tried
                and lines[second].key not in last_tried
            )
            if probe_new_cues:
                probes.append(start_download(first, probe=True))
                # A silent first request should not hold up an otherwise healthy batch.
                # During an outage, try at most two distinct cues before stopping.
                await asyncio.wait([probes[0], first_empty], timeout=VOICE_FLUSH_SECONDS,
                                   return_when=asyncio.FIRST_COMPLETED)
                trial = probes[0].result() if probes[0].done() else None
                if trial is None or (isinstance(trial, VoiceAudioUnavailable) and trial.try_another_cue):
                    probes.append(start_download(second, probe=True))

        while remaining:
            eligible = remaining
            if probes:
                eligible = [i for i in remaining if clips[i] is not None]
            else:
                for i in remaining:
                    start_download(i)
            positions = await ready_voice_checkpoint(eligible, clips)
            service_error = None
            if first_failure is not None and isinstance(first_failure[1], RuntimeError):
                service_error = str(first_failure[1]) or "The voice service stopped before returning audio."
                finished = {}
                for key, task in downloads.items():
                    if not task.done():
                        task.cancel()
                    elif not task.cancelled():
                        clip = task.result()
                        if isinstance(clip, VoiceClip):
                            finished[key] = clip
                positions = [i for i in remaining if lines[i].key in finished]
                for i in positions:
                    clips[i] = finished[lines[i].key]
            elif first_failure is not None:
                # Finish earlier work before reporting a fatal provider error.
                positions = [i for i in remaining if i <= first_failure[0]]
                for i in positions:
                    start_download(i)
            completed_lines = []
            ready = []
            for i in positions:
                del remaining[i]
                clip = clips[i]
                if isinstance(clip, asyncio.Task):
                    clip = await clip
                if isinstance(clip, VoiceClip) and clip.staged and not clip.staged.exists():
                    clip = VoiceClip(clip.path, clip.duration)
                if isinstance(clip, VoiceAudioUnavailable):
                    missing_audio.setdefault(str(clip), []).append(lines[i].index + 1)
                    continue
                completed_lines.append(lines[i])
                ready.append(clip)
            error = await save_ready(completed_lines, ready)
            if error or service_error:
                return current, total, error or service_error
            if probes and first_failure is None:
                results = [task.result() for task in probes if task.done()]
                if any(isinstance(result, VoiceClip) for result in results):
                    probes.clear()
                elif len(results) == len(probes):
                    if len(probes) > 1 or not results[0].try_another_cue:
                        failed = {key: task.result() for key, task in downloads.items() if task in probes}
                        history.extend(failed)
                        for i in remaining:
                            if lines[i].key in failed:
                                missing_audio.setdefault(str(failed[lines[i].key]), []).append(lines[i].index + 1)
                        break
                    # Remaining duplicates can reuse the result of the only missing cue.
                    probes.clear()
    except asyncio.CancelledError:
        retain_downloads = True
        raise
    finally:
        for task in downloads.values():
            if not task.done():
                task.cancel()
        results = await asyncio.gather(*downloads.values(), return_exceptions=True)
        staged = {key: clip for key, clip in zip(downloads, results, strict=True)
                  if isinstance(clip, VoiceClip) and clip.staged and clip.staged.exists()}
        try:
            if retain_downloads and staged:
                await asyncio.to_thread(cache_finished_downloads, project, lines, staged.copy())
        except (HTTPException, OSError, ValueError) as exc:
            logging.getLogger("uvicorn.error").warning("Could not retain completed voice downloads for %s: %s",
                                                       project["id"], exc)
        finally:
            for clip in staged.values():
                clip.staged.unlink(missing_ok=True)
    if missing_audio:
        errors = []
        for reason, indices in missing_audio.items():
            numbers = ", ".join(map(str, sorted(indices)))
            label = "subtitle" if len(indices) == 1 else "subtitles"
            errors.append(f"{reason.rstrip('.')} for {label} {numbers}.")
        return current, total, " ".join([*errors, "Generate again to retry."])
    return current, total, None


async def create_voice(project, segment, voice, rate, *, index=None):
    segment_id = segment.get("id")
    updated = await ensure_detected_genders(project, only_id=segment_id)
    if updated is not project:
        project = updated
        segment = next(
            item for item in project["segments"]
            if str(item.get("id")) == str(segment_id)
        )
    gender = segment_gender(project, segment)
    if gender:
        # A line's character gender is authoritative over any stale client voice.
        voice = GENDER_VOICES[gender]
    if index is None:
        index = project["segments"].index(segment)
    line = voice_line(index, segment, voice, rate)
    async with voice_job_lock(project["id"]):
        current, _, error = await generate_voice_lines(project, [line])
    if error:
        raise ValueError(error)
    return current, current["segments"][index]


def movie_source(project):
    """Resolve the project's movie file for original voice gender detection."""
    video = project.get("video")
    pid = project.get("id")
    if not isinstance(video, str) or not video or not isinstance(pid, str):
        return None
    prefix = f"/media/{pid}/"
    if video.startswith(prefix):
        root = (MEDIA / pid).resolve()
        candidate = (root / video[len(prefix):]).resolve()
        if candidate.is_relative_to(root) and candidate.is_file():
            return candidate
        return None
    candidate = Path(video)
    if candidate.is_absolute() and candidate.is_file():
        return candidate
    return None


def gender_needs_detection(project, row):
    if not isinstance(row, dict):
        return False
    # The original movie voice actor is always authoritative; even a saved
    # manual/legacy gender is re-checked when the movie is available.
    source = str(row.get("gender_source") or "").strip().lower()
    if source in (GENDER_SOURCE_DETECTED, "default"):
        return False
    try:
        start = float(row["start"])
        end = float(row["end"])
    except (KeyError, TypeError, ValueError):
        return False
    return end > start and end - start >= 0.08


async def ensure_detected_genders(project, *, only_id=None):
    """Match lines without a gender to the original movie speaker's gender."""
    rows = project.get("segments")
    if not isinstance(rows, list):
        return project
    candidates = [
        row for row in rows
        if (only_id is None or str(row.get("id")) == str(only_id))
        and gender_needs_detection(project, row)
    ]
    if not candidates:
        return project
    source = movie_source(project)
    if source is None:
        return project
    detected = await asyncio.to_thread(detect_segment_genders, source, candidates)
    mapping = {
        str(row.get("id")): gender
        for row, gender in zip(candidates, detected)
        if gender
    }
    if not mapping:
        return project
    pid = project["id"]
    video = project.get("video")
    with json_write_lock(PROJECTS / f"{pid}.json"):
        current = load_project(pid)
        if current.get("video") != video:
            return current
        remaining = {
            str(row.get("id")): mapping[str(row.get("id"))]
            for row in current.get("segments", [])
            if str(row.get("id")) in mapping
            and (only_id is None or str(row.get("id")) == str(only_id))
            and gender_needs_detection(current, row)
        }
        if remaining and apply_detected_genders(current, remaining):
            save_project(current)
    return current


def requested_voice(project, segment, body):
    _, saved_voice, saved_rate = voice_settings(segment)
    gender = segment_gender(project, segment)
    if gender:
        # Character gender is authoritative. A stale client cannot assign the
        # opposite-gender voice to this line.
        voice = GENDER_VOICES[gender]
    else:
        voice = body.voices.get(speaker_label(segment), saved_voice)
    return voice, saved_rate if body.rate is None else body.rate


def voice_ready(pid, segment, voice, rate):
    text, saved_voice, saved_rate = voice_settings(segment)
    audio = segment.get("audio")
    if (not text or not audio or (voice, rate) != (saved_voice, saved_rate)
            or segment.get("tts_key") != voice_key(text, voice, rate)):
        return False
    try:
        info = (MEDIA / pid / "voices" / Path(audio).name).stat()
    except FileNotFoundError:
        return False
    return stat.S_ISREG(info.st_mode) and info.st_size >= 256


@router.post("/{pid}/dub-next")
@router.post("/{pid}/dub-next/v2")
async def generate_next_voices(pid: str, body: DubRequest):
    async with voice_job_lock(pid):
        return await generate_voice_batch(pid, body)


@router.put("/{pid}/gender")
def update_speaker_gender(pid: str, body: GenderUpdate):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")
    path = PROJECTS / f"{pid}.json"
    if not path.is_file():
        raise HTTPException(404, "Project not found")
    with json_write_lock(path):
        project = load_project(pid)
        try:
            changed = set_speaker_gender(
                project,
                body.gender,
                speaker=body.speaker,
                segment_id=body.segment_id,
            )
        except KeyError as error:
            raise HTTPException(404, str(error).strip("'")) from error
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        sync_project_genders(project)
        save_project(project)
    return {
        "gender": body.gender,
        "changed": changed,
        "speaker_genders": project.get("speaker_genders") or {},
        "segments": project.get("segments", []),
    }


async def generate_voice_batch(pid, body, on_progress=None, on_audio_ready=None, on_retry=None):
    project = load_project(pid)
    video = project.get("video")
    if "video" in body.model_fields_set and project.get("video") != body.video:
        raise HTTPException(409, "The source video changed. Reopen the project to generate voices.")
    project = await ensure_detected_genders(project)
    if project.get("video") != video:
        raise HTTPException(409, "The source video changed. Reopen the project to generate voices.")
    lines = []
    error = None
    for index, segment in enumerate(project.get("segments", [])):
        if not str(segment.get("translated") or "").strip():
            continue
        voice, rate = requested_voice(project, segment, body)
        if not voice_ready(pid, segment, voice, rate):
            try:
                lines.append(voice_line(index, segment, voice, rate))
            except ValueError as exc:
                error = str(exc)
                break
            if len(lines) == body.limit:
                break

    completed = 0
    if on_progress:
        on_progress(0, len(lines), None)
    if lines:
        _, completed, failure = await generate_voice_lines(project, lines, on_progress, on_audio_ready, on_retry)
        error = failure or error
        # An empty batch can spend its whole request waiting on Edge while the editor changes.
        project = load_project(pid)
    if project.get("video") != video:
        raise HTTPException(409, "The source video changed. Reopen the project to generate voices.")
    rows = project.get("segments", [])
    ready = sum(voice_ready(pid, row, *requested_voice(project, row, body)) for row in rows)
    remaining = sum(bool(str(row.get("translated") or "").strip()) for row in rows) - ready
    return {"segments": rows, "generated": completed, "ready": ready, "remaining": remaining,
            "video": project.get("video"), "error": error}


@router.post("/{pid}/dub-next/v3")
async def stream_next_voices(pid: str, body: DubRequest):
    async def events():
        queue = asyncio.Queue()
        started = asyncio.get_running_loop().time()
        progress = {"event": "progress", "saved": 0, "total": body.limit, "waiting": True}
        prepared = 0
        retries = 0
        last_snapshot = 0

        def service_retry():
            nonlocal retries
            retries += 1

        def audio_ready(count):
            nonlocal prepared
            prepared = count

        def report(saved, total, rows):
            nonlocal last_snapshot
            event = {"event": "progress", "saved": saved, "total": total, "waiting": False}
            # Counts update on every write. A movie can have thousands of rows,
            # so send the editor a full snapshot on the first save and each dozen after.
            if rows is not None and saved < total and (not last_snapshot or saved - last_snapshot >= VOICE_CHECKPOINT):
                event["segments"] = rows
                last_snapshot = saved
            queue.put_nowait(event)

        async def run():
            try:
                async with voice_job_lock(pid):
                    result = await generate_voice_batch(pid, body, on_progress=report,
                                                       on_audio_ready=audio_ready, on_retry=service_retry)
                logging.getLogger("uvicorn.error").info(
                    "Khmer voice batch %s: %d saved in %.1fs, %d service retries%s",
                    pid, result["generated"], asyncio.get_running_loop().time() - started, retries,
                    " (partial)" if result["error"] else "")
                queue.put_nowait({"event": "done", "result": result})
            except HTTPException as exc:
                queue.put_nowait({"event": "error", "detail": exc.detail})
            except Exception as exc:
                queue.put_nowait({"event": "error", "detail": str(exc)})

        job = asyncio.create_task(run())
        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=5)
                except TimeoutError:
                    event = progress
                if event["event"] == "progress":
                    # Only newly saved rows warrant refreshing the editor. Heartbeats
                    # carry the counts without repeatedly sending the whole movie.
                    progress = {key: value for key, value in event.items() if key != "segments"}
                packet = {**event, "seconds": round(asyncio.get_running_loop().time() - started), "retries": retries}
                if event["event"] == "progress":
                    packet["prepared"] = prepared
                yield json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n"
                if event["event"] != "progress":
                    break
        finally:
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)

    return StreamingResponse(events(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def render_audio(project, mode, include_original_audio=False):
    pid = project["id"]
    prefix = "KKD_dubbed" if include_original_audio else "KKD_AI_ONLY"
    filename = f"{prefix}_{uuid.uuid4().hex[:8]}.mp4"
    export_soundtrack(project, MEDIA / pid / "renders" / filename, include_original_audio, mode)
    return f"/media/{pid}/renders/{filename}"


def render_revision(project):
    keys = ("start", "end", "audio", "translated", "speaker", "gender", "voice", "tts_rate", "tts_key")
    rows = [[row.get(key) for key in keys] for row in project.get("segments", [])]
    return hashlib.sha256(json.dumps([project.get("video"), project.get("speaker_genders"), rows]).encode()).hexdigest()


@router.post("/{pid}/render-dubbed")
@router.post("/{pid}/render-dubbed/v2")
@router.post("/{pid}/render-dubbed/v3")
def render_dubbed(pid: str, body: RenderRequest):
    project = load_project(pid)
    revision = render_revision(project)
    missing_voices = [
        str(index + 1)
        for index, row in enumerate(project.get("segments", []))
        if str(row.get("translated") or "").strip() and not row.get("audio")
    ]
    if missing_voices:
        shown = ", ".join(missing_voices[:20])
        remaining = len(missing_voices) - 20
        if remaining > 0:
            shown += f", and {remaining} more"
        raise HTTPException(
            409,
            "Generate Khmer voices for every translated subtitle before rendering. "
            f"Missing voice clips: {shown}.",
        )
    mix = ("separate" if body.mode == "separate" else "replace") if body.include_original_audio else "voice_only"

    try:
        url = render_audio(project, body.mode, body.include_original_audio)
        with json_write_lock(PROJECTS / f"{pid}.json"):
            project = load_project(pid)
            if render_revision(project) != revision:
                (MEDIA / pid / "renders" / Path(url).name).unlink(missing_ok=True)
                raise HTTPException(409, "The video or dialogue changed during export. Render the updated project.")
            if project.get("dubbed_revision") != revision:
                project["dubbed_outputs"] = {}
            project["dubbed_revision"] = revision
            project["dubbed_outputs"][mix] = url
            project["rendered"] = url
            save_project(project)
        return {"rendered": url, "dubbed_outputs": project["dubbed_outputs"]}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(400, str(error))
