import json
import math
import re
import subprocess
import uuid
from pathlib import Path
from urllib.parse import urlparse, unquote

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
MEDIA = BACKEND / "data" / "media"
PROJECTS = BACKEND / "data" / "projects"


def probe(path):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_format", "-show_streams",
            "-of", "json", str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout)


def media_path(pid, value):
    if not isinstance(value, str) or not value:
        raise ValueError("Missing media file reference")

    parsed = urlparse(value)
    pathname = unquote(parsed.path)

    if parsed.scheme and parsed.scheme not in ("http", "https"):
        raise ValueError("Unsupported media URL")

    if pathname.startswith("/media/"):
        path = MEDIA / pathname.removeprefix("/media/")
    elif not parsed.scheme and not pathname.startswith("/"):
        path = MEDIA / pid / pathname
    else:
        raise ValueError(
            "Expected a KKD /media/... file reference"
        )

    path = path.resolve()
    allowed = (MEDIA / pid).resolve()

    if not path.is_relative_to(allowed):
        raise ValueError("Media path outside project")

    if not path.is_file():
        raise FileNotFoundError(path)

    return path


def choose_project():
    files = sorted(
        PROJECTS.glob("*.json"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )

    # Find the most recently edited project with voices.
    for file in files:
        project = json.loads(
            file.read_text(encoding="utf-8")
        )
        if project.get("video") and any(
            row.get("audio")
            for row in project.get("segments", [])
        ):
            return project

    raise RuntimeError(
        "No project containing video and Khmer voices found"
    )


def tempo_filter(ratio):
    filters = []

    while ratio > 2:
        filters.append("atempo=2.0")
        ratio /= 2

    filters.append(f"atempo={ratio:.6f}")
    return ",".join(filters)


def main():
    project = choose_project()
    pid = str(project["id"])

    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise ValueError("Invalid project ID")

    source = media_path(pid, project["video"])
    info = probe(source)

    video_streams = [
        s for s in info.get("streams", [])
        if s.get("codec_type") == "video"
    ]

    audio_streams = [
        s for s in info.get("streams", [])
        if s.get("codec_type") == "audio"
    ]

    if not video_streams:
        raise RuntimeError("Original file has no video")

    actual = float(info["format"]["duration"])
    stored = float(project.get("duration") or actual)

    # Allow for small rounded-duration differences.
    if 0 <= stored - actual <= 0.30:
        target = stored
    else:
        target = actual

    print("\n=== KKD PRECISE EXPORT ===")
    print("Project:", project.get("name"), pid)
    print("Original source:", source)
    print("Actual video duration:", round(actual, 3))
    print("Export target:", round(target, 3))

    rows = sorted(
        [
            row
            for row in project.get("segments", [])
            if row.get("audio")
        ],
        key=lambda row: float(row["start"]),
    )

    if not rows:
        raise RuntimeError("No generated Khmer voices")

    inputs = ["-i", str(source)]
    filters = []
    names = []

    if audio_streams:
        background_index = 0
    else:
        background_index = 1

    # Original audio stays present, including effects.
    # It is quieter to leave room for Khmer speech.
    background = (
        f"[{background_index}:a:0]"
        f"volume=0.45,"
        f"apad,"
        f"atrim=duration={target:.6f},"
        f"asetpts=PTS-STARTPTS[bg]"
    )

    voice_data = []

    for index, row in enumerate(rows):
        voice_path = media_path(pid, row["audio"])

        start = float(row["start"])
        end = float(row["end"])

        if not (
            math.isfinite(start)
            and math.isfinite(end)
            and 0 <= start < target
            and end > start
        ):
            raise ValueError(
                f"Invalid dialogue timing: {row.get('id')}"
            )

        next_start = (
            float(rows[index + 1]["start"])
            if index + 1 < len(rows)
            else target
        )

        # Keep the voice inside its dialogue window
        # and avoid overlap with the next dialogue.
        available = (
            min(end, next_start, target)
            - start
            - 0.03
        )

        if available <= 0.10:
            raise ValueError(
                "Dialogue window too short at "
                + str(start)
            )

        voice_info = probe(voice_path)
        voice_duration = float(
            voice_info["format"]["duration"]
        )

        ratio = max(
            1.0,
            voice_duration / available,
        )

        if ratio > 3:
            raise ValueError(
                f"Voice at {start:.2f}s needs "
                f"{ratio:.2f}x speed. Shorten the "
                "Khmer translation instead."
            )

        if ratio > 1.5:
            print(
                f"WARNING: {start:.2f}s voice needs "
                f"{ratio:.2f}x speed"
            )

        voice_data.append(
            (voice_path, start, ratio)
        )

    # Add voice inputs after the source.
    for voice_path, _, _ in voice_data:
        inputs += ["-i", str(voice_path)]

    if not audio_streams:
        # Silent background only if original has no audio.
        inputs += [
            "-f", "lavfi",
            "-t", f"{target:.6f}",
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
        ]
        background_index = len(voice_data) + 1

        background = (
            f"[{background_index}:a:0]"
            f"atrim=duration={target:.6f},"
            f"asetpts=PTS-STARTPTS[bg]"
        )

    filters.append(background)
    names.append("[bg]")

    for index, (voice_path, start, ratio) in enumerate(
        voice_data, start=1
    ):
        delay = round(start * 1000)
        label = f"voice{index}"

        filters.append(
            f"[{index}:a:0]"
            f"aresample=48000,"
            f"asetpts=PTS-STARTPTS,"
            f"{tempo_filter(ratio)},"
            f"adelay={delay}:all=1,"
            f"volume=1.25[{label}]"
        )

        names.append(f"[{label}]")

        print(
            f"Voice {index}: starts at {start:.3f}s"
        )

    filters.append(
        "".join(names)
        + f"amix=inputs={len(names)}:"
        + "duration=longest:normalize=0,"
        + "alimiter=limit=0.95,"
        + f"atrim=duration={target:.6f}[mixed]"
    )

    output_dir = MEDIA / pid / "renders"
    output_dir.mkdir(parents=True, exist_ok=True)

    output = output_dir / (
        f"KKD_synced_full_{uuid.uuid4().hex[:8]}.mp4"
    )

    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        *inputs,
        "-filter_complex", ";".join(filters),
        "-map", "0:v:0",
        "-map", "[mixed]",
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "192k",
        "-t", f"{target:.6f}",
        "-movflags", "+faststart",
        str(output),
    ]

    result = subprocess.run(
        command,
        capture_output=True,
        text=True,
    )

    if result.returncode != 0:
        output.unlink(missing_ok=True)
        raise RuntimeError(
            "FFmpeg export failed:\n"
            + result.stderr[-1500:]
        )

    print("\nSUCCESS: Full synchronized MP4 created")
    print("File:", output)
    print(
        "Preview:",
        f"http://localhost:8000/media/{pid}/renders/{output.name}",
    )

    exported = probe(output)
    print(
        "Exported duration:",
        exported["format"].get("duration"),
        "seconds",
    )


if __name__ == "__main__":
    main()
