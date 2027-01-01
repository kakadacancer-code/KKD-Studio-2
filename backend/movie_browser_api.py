from project_activity import project_activity
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse

import requests
import yt_dlp
from ddgs import DDGS
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
MEDIA = ROOT / "data" / "media"
PROJECTS = ROOT / "data" / "projects"

router = APIRouter(prefix="/api/movie", tags=["Movie Browser"])

DOMAINS = {
    "youtube": "youtube.com",
    "bilibili": "bilibili.com",
    "douyin": "douyin.com",
    "kuaishou": "kuaishou.com",
    "xigua": "ixigua.com",
    "acfun": "acfun.cn",
    "weibo": "weibo.com",
}

jobs = {}
pool = ThreadPoolExecutor(max_workers=2)

DEFAULT_COOKIES = ROOT / "data" / "cookies.txt"


class _SilentYdlLogger:
    def debug(self, message):
        pass

    def info(self, message):
        pass

    def warning(self, message):
        pass

    def error(self, message):
        pass


SILENT_YDL_LOGGER = _SilentYdlLogger()

HIGH_QUALITY_FORMAT = (
    "bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/"
    "bv*[ext=mp4]+ba[ext=m4a]/"
    "b[ext=mp4]/"
    "bv*+ba/b"
)

# YouTube frequently asks the default web client to sign in even when the
# video is public.  The embedded/mobile clients still deliver public formats,
# so inspection and downloads fall back through them before giving up.
YOUTUBE_INSPECT_CLIENTS = (
    None,
    ["web_embedded"],
    ["mweb"],
    ["tv_samsung", "visionos", "ios", "android_vr"],
)

# Each retry uses a fresh extraction with a simpler format or
# alternate YouTube clients so one blocked format URL does not
# abort the whole import with HTTP 403.
DOWNLOAD_ATTEMPTS = (
    {
        "format": HIGH_QUALITY_FORMAT,
        "player_client": None,
    },
    {
        "format": HIGH_QUALITY_FORMAT,
        "player_client": ["web_embedded"],
    },
    {
        "format": HIGH_QUALITY_FORMAT,
        "player_client": ["mweb"],
    },
    {
        "format": "bv*+ba/b",
        "player_client": None,
    },
    {
        "format": (
            "bv*[height<=720][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/"
            "bv*[height<=720]+ba/b[height<=720]/bv*+ba/b"
        ),
        "player_client": ["ios", "android_vr", "tv_samsung", "visionos"],
    },
    {
        "format": "b[ext=mp4]/b",
        "player_client": ["tv_samsung", "visionos", "web_safari"],
    },
)


def ytdlp_runtime_options():
    options = {}

    if shutil.which("node"):
        options["js_runtimes"] = {"node": {}}
    elif shutil.which("deno"):
        options["js_runtimes"] = {"deno": {}}

    cookie_setting = os.environ.get("KKD_YTDLP_COOKIES")
    cookies = (
        Path(cookie_setting).expanduser()
        if cookie_setting
        else DEFAULT_COOKIES
    )

    if cookies.is_file():
        options["cookiefile"] = str(cookies)

    return options


def platform_for(url):
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()

    if (
        parsed.scheme != "https"
        or parsed.username
        or parsed.password
        or parsed.port is not None
    ):
        raise ValueError("Only supported HTTPS video URLs are allowed")

    if host == "youtu.be":
        return "youtube"

    for name, domain in DOMAINS.items():
        if host == domain or host.endswith("." + domain):
            return name

    raise ValueError("Unsupported video platform")


def normalized_url(value):
    value = str(value or "").strip()
    if value.startswith("//"):
        value = "https:" + value
    return value


def video_card(item, platform):
    url = normalized_url(
        item.get("webpage_url") or item.get("url") or ""
    )

    if not url.startswith("https://"):
        video_id = str(item.get("id") or "")

        if platform == "bilibili" and video_id.startswith("BV"):
            url = f"https://www.bilibili.com/video/{video_id}"

    if platform == "youtube":
        video_id = str(item.get("id") or "")

        if re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            url = (
                "https://www.youtube.com/watch?v="
                + video_id
            )

            if not item.get("thumbnail"):
                item = dict(item)
                item["thumbnail"] = (
                    "https://i.ytimg.com/vi/"
                    + video_id
                    + "/hqdefault.jpg"
                )

    try:
        platform_for(url)
    except (ValueError, TypeError):
        return None

    return {
        "platform": platform,
        "title": str(item.get("title") or "Untitled")[:220],
        "url": url,
        "thumbnail": item.get("thumbnail") or None,
        "duration": item.get("duration"),
        "episode_number": item.get("episode_number"),
    }


class SearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=100)
    platform: str = "all"


class InspectRequest(BaseModel):
    url: str
    page: int = Field(default=1, ge=1, le=100)


class ImportRequest(BaseModel):
    project_id: str
    url: str
    permission_confirmed: bool = False



def search_youtube(query):
    """Search YouTube and return selectable video results."""

    try:
        with yt_dlp.YoutubeDL({
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "extract_flat": True,
            "playlistend": 18,
            "socket_timeout": 20,
            "ignoreerrors": True,
            **ytdlp_runtime_options(),
        }) as ydl:
            info = ydl.extract_info(
                f"ytsearch18:{query}",
                download=False,
            )

        videos = []

        for item in (info or {}).get("entries", []):
            if not item:
                continue

            card = video_card(item, "youtube")

            if card:
                videos.append(card)

        if videos:
            return videos, None

    except Exception:
        pass

    # Fallback: indexed public YouTube pages.
    # Not every indexed page will be importable.
    return search_indexed("youtube", query)


def search_bilibili(query):
    try:
        with yt_dlp.YoutubeDL({
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,
            "playlistend": 18,
            "socket_timeout": 15,
            "ignoreerrors": True,
            **ytdlp_runtime_options(),
        }) as ydl:
            info = ydl.extract_info(
                f"bilisearch18:{query}",
                download=False,
            )

        result = []
        for item in (info or {}).get("entries", []):
            if not item:
                continue

            card = video_card(item, "bilibili")
            if card:
                result.append(card)

        if result:
            return result, None

    except Exception:
        pass

    return search_indexed("bilibili", query)


def search_indexed(platform, query):
    domain = DOMAINS[platform]

    try:
        found = DDGS(timeout=12).text(
            f"site:{domain} {query} 视频",
            max_results=15,
            region="cn-zh",
        ) or []

        results = []
        seen = set()

        for item in found:
            url = normalized_url(
                item.get("href") or item.get("url")
            )

            try:
                if platform_for(url) != platform:
                    continue
            except ValueError:
                continue

            if url in seen:
                continue

            seen.add(url)
            results.append({
                "platform": platform,
                "title": str(
                    item.get("title") or "Video result"
                )[:220],
                "url": url,
                "thumbnail": None,
                "duration": None,
                "episode_number": None,
            })

        return results, None

    except Exception as exc:
        return [], str(exc)[:180]


@router.post("/search")
def movie_search(body: SearchRequest):
    if body.platform != "all" and body.platform not in DOMAINS:
        raise HTTPException(400, "Unknown platform")

    names = (
        list(DOMAINS)
        if body.platform == "all"
        else [body.platform]
    )

    def run(name):
        if name == "youtube":
            return search_youtube(body.query)

        if name == "bilibili":
            return search_bilibili(body.query)

        return search_indexed(name, body.query)

    results = []
    errors = {}

    with ThreadPoolExecutor(max_workers=4) as executor:
        pending = {
            name: executor.submit(run, name)
            for name in names
        }

        for name in names:
            try:
                items, error = pending[name].result()
                results.extend(items)

                if error:
                    errors[name] = error
            except Exception as exc:
                errors[name] = str(exc)[:180]

    return {
        "results": results,
        "errors": errors,
        "count": len(results),
    }


def extract_page(url, page):
    try:
        platform = platform_for(url)
    except ValueError:
        platform = None

    attempts = YOUTUBE_INSPECT_CLIENTS if platform == "youtube" else (None,)
    last_error = None

    for clients in attempts:
        options = {
            "quiet": True,
            "no_warnings": True,
            "logger": SILENT_YDL_LOGGER,
            "skip_download": True,
            "extract_flat": "in_playlist",
            **ytdlp_runtime_options(),
            "playliststart": (page - 1) * 40 + 1,
            "playlistend": page * 40,
            "socket_timeout": 20,
            "noplaylist": False,
        }

        if platform == "youtube" and clients:
            options["extractor_args"] = {
                "youtube": {
                    "player_client": list(clients)
                }
            }

        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                info = ydl.extract_info(url, download=False)
            if info:
                return info
            last_error = last_error or ValueError("No metadata returned")
        except Exception as exc:
            last_error = exc

    if last_error:
        raise last_error

    raise ValueError("No metadata returned")


@router.post("/inspect")
def inspect_movie(body: InspectRequest):
    try:
        platform = platform_for(body.url)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    try:
        info = extract_page(body.url, body.page)

        if not info:
            raise ValueError("No metadata returned")

        # Bilibili Bangumi videos can expose a season ID.
        # Inspect the season to display its episode list.
        season_id = info.get("season_id")

        if (
            platform == "bilibili"
            and season_id
            and not info.get("entries")
        ):
            season_url = (
                "https://www.bilibili.com/"
                f"bangumi/play/ss{season_id}"
            )
            try:
                season_info = extract_page(
                    season_url, body.page
                )
                if season_info and season_info.get("entries"):
                    info = season_info
            except Exception:
                pass

        entries = info.get("entries")

        if entries is None:
            entries = [info]

        episodes = []

        for entry in entries:
            if not entry:
                continue

            card = video_card(entry, platform)

            if card:
                episodes.append(card)

        if not episodes:
            raise ValueError(
                "No accessible video or episode URLs found"
            )

        total = info.get("playlist_count")
        has_more = (
            body.page * 40 < total
            if isinstance(total, int)
            else len(episodes) >= 40
        )

        return {
            "title": info.get("title") or "Video",
            "thumbnail": info.get("thumbnail"),
            "episodes": episodes,
            "is_series": info.get("entries") is not None,
            "page": body.page,
            "has_more": has_more,
            "platform": platform,
        }

    except Exception as exc:
        raise HTTPException(
            422,
            "Could not inspect this video. It may require "
            "login, be unavailable, or not be supported: "
            + str(exc)[:300],
        )


def update_job(job_id, **values):
    jobs[job_id].update(values)


def download_worker(job_id, pid, url):
    try:
        with project_activity(PROJECTS / f"{pid}.json"):
            download_project_video(job_id, pid, url)
    except Exception as exc:
        update_job(job_id, stage="error", message=str(exc)[:600])


def download_project_video(job_id, pid, url):
    media = MEDIA / pid
    media.mkdir(parents=True, exist_ok=True)

    try:
        with tempfile.TemporaryDirectory(
            prefix="kkd_import_",
            dir=media,
        ) as temporary:
            work = Path(temporary)

            def progress(data):
                if data.get("status") != "downloading":
                    return

                total = (
                    data.get("total_bytes")
                    or data.get("total_bytes_estimate")
                )
                received = data.get("downloaded_bytes") or 0

                percentage = (
                    round(received / total * 100, 1)
                    if total
                    else None
                )

                update_job(
                    job_id,
                    stage="downloading",
                    percent=percentage,
                    downloaded=received,
                    message="Downloading video...",
                )

                if shutil.disk_usage(work).free < 512 * 1024**2:
                    raise RuntimeError(
                        "Low disk space. Import stopped."
                    )

            platform = platform_for(url)
            source = None
            last_error = ""

            for attempt, strategy in enumerate(
                DOWNLOAD_ATTEMPTS,
                start=1,
            ):
                for stale in work.iterdir():
                    if stale.is_dir():
                        shutil.rmtree(stale, ignore_errors=True)
                    else:
                        stale.unlink(missing_ok=True)

                options = {
                    "format": strategy["format"],
                    "outtmpl": str(work / "%(id)s.%(ext)s"),
                    "merge_output_format": "mp4",
                    "noplaylist": True,
                    "quiet": True,
                    "no_warnings": True,
                    "socket_timeout": 30,
                    "retries": 4,
                    "fragment_retries": 4,
                    "extractor_retries": 2,
                    "progress_hooks": [progress],
                    **ytdlp_runtime_options(),
                }

                if platform == "youtube" and strategy.get("player_client"):
                    options["extractor_args"] = {
                        "youtube": {
                            "player_client": list(
                                strategy["player_client"]
                            )
                        }
                    }

                if attempt > 1:
                    update_job(
                        job_id,
                        stage="downloading",
                        percent=None,
                        message=(
                            "Download blocked by the platform. "
                            f"Retrying with fallback {attempt}/{len(DOWNLOAD_ATTEMPTS)}..."
                        ),
                    )

                try:
                    with yt_dlp.YoutubeDL(options) as ydl:
                        ydl.download([url])

                    candidates = [
                        p for p in work.iterdir()
                        if p.is_file()
                        and p.suffix.lower() in {
                            ".mp4", ".mkv", ".webm", ".mov"
                        }
                    ]

                    if candidates:
                        source = max(
                            candidates,
                            key=lambda item: item.stat().st_size,
                        )
                        break

                    last_error = (
                        "No usable video file was downloaded."
                    )
                except Exception as exc:
                    last_error = str(exc).strip()

                    if "Low disk space" in last_error:
                        raise RuntimeError(
                            "Low disk space. Import stopped."
                        )

            if source is None:
                hint = (
                    " If this keeps happening, save a YouTube "
                    "cookies.txt file to backend/data/cookies.txt."
                    if platform == "youtube"
                    else " The site may restrict downloads."
                )
                raise RuntimeError(
                    "Could not download this video: "
                    + (last_error[:360] or "unknown error")
                    + hint
                )

            update_job(
                job_id,
                stage="preparing",
                message="Preparing video for KKD...",
            )

            if source.suffix.lower() != ".mp4":
                converted = work / "converted.mp4"

                process = subprocess.run(
                    [
                        "ffmpeg", "-nostdin", "-y",
                        "-i", str(source),
                        "-map", "0:v:0",
                        "-map", "0:a:0?",
                        "-c:v", "copy",
                        "-c:a", "aac",
                        "-movflags", "+faststart",
                        str(converted),
                    ],
                    capture_output=True,
                    text=True,
                )

                if process.returncode:
                    raise RuntimeError(
                        "MP4 conversion failed: "
                        + process.stderr[-400:]
                    )

                source = converted

            update_job(
                job_id,
                stage="uploading",
                percent=100,
                message="Adding video to KKD project...",
            )

            # Reuse KKD's existing upload endpoint so that
            # it sets video metadata and timeline correctly.
            # Stream the multipart upload without loading
            # the whole movie into Python memory.
            from requests_toolbelt.multipart.encoder import MultipartEncoder

            with source.open("rb") as stream:
                encoder = MultipartEncoder(
                    fields={
                        "file": (
                            "imported_movie.mp4",
                            stream,
                            "video/mp4",
                        )
                    }
                )

                response = requests.post(
                    f"http://127.0.0.1:8000/"
                    f"api/projects/{pid}/upload",
                    data=encoder,
                    headers={
                        "Content-Type": encoder.content_type
                    },
                    timeout=(30, 7200),
                )

            if not response.ok:
                raise RuntimeError(
                    "KKD upload failed: "
                    + response.text[:450]
                )

            project = response.json()

            update_job(
                job_id,
                stage="done",
                percent=100,
                message="Import completed!",
                project=project,
            )

    except Exception as exc:
        update_job(
            job_id,
            stage="error",
            message=str(exc)[:600],
        )


@router.post("/import")
def start_import(body: ImportRequest):
    if not body.permission_confirmed:
        raise HTTPException(
            400, "Confirm your permission to import this media"
        )

    pid = body.project_id

    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    try:
        platform_for(body.url)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    project_file = PROJECTS / f"{pid}.json"

    if not project_file.is_file():
        raise HTTPException(404, "Project not found")

    project = json.loads(
        project_file.read_text(encoding="utf-8")
    )

    if project.get("video"):
        raise HTTPException(
            409, "Choose a new empty project for this import"
        )

    if shutil.disk_usage(MEDIA).free < 1024**3:
        raise HTTPException(
            507, "At least 1 GB of free disk space required"
        )

    job_id = uuid.uuid4().hex[:16]

    jobs[job_id] = {
        "stage": "queued",
        "percent": None,
        "message": "Waiting to start...",
        "project": None,
    }

    pool.submit(download_worker, job_id, pid, body.url)

    return {"job_id": job_id}


@router.get("/import/{job_id}")
def import_progress(job_id: str):
    job = jobs.get(job_id)

    if not job:
        raise HTTPException(
            404, "Import job not found or server restarted"
        )

    return job

# KKD_YOUTUBE_BROWSER_V1
