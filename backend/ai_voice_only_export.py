import argparse
import json
import math
import subprocess
from fractions import Fraction
from itertools import chain
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

import av
import numpy as np
from services.stem_separation import separate_stems
from services.voice_gender import segment_gender, voice_for_gender
from services.voice_metadata import voice_key, voice_settings
from voice_fit_service import tempo_chain, tempo_factors

ROOT = Path(__file__).resolve().parent
MEDIA = ROOT / "data" / "media"
PROJECTS = ROOT / "data" / "projects"

RATE = 24000
PCM_FORMAT = ("-ar", str(RATE), "-ac", "1", "-f", "s16le")


def media_file(pid, value):
    """Resolve saved KKD media URLs to local files."""
    if not isinstance(value, str) or not value.strip():
        return None

    path = urlparse(value).path
    prefix = f"/media/{pid}/"

    candidates = []

    if path.startswith(prefix):
        candidates.append(MEDIA / pid / path[len(prefix):])

    candidates.extend([
        Path(value),
        ROOT / value.lstrip("/"),
        MEDIA / pid / Path(path).name,
        MEDIA / pid / path.lstrip("/"),
    ])

    base = (MEDIA / pid).resolve()

    for candidate in candidates:
        candidate = candidate.resolve()

        if (
            candidate.is_file()
            and candidate.is_relative_to(base)
        ):
            return candidate

    return None


def probe_video(path):
    output = subprocess.check_output(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration:stream=codec_type,codec_name",
            "-of", "json",
            str(path),
        ],
        text=True,
    )

    return json.loads(output)


def ffmpeg(*args, pcm=None):
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args],
        input=pcm, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace")[-1200:])
    return result.stdout


def decode_voice(path):
    # Use the same mono, signed 16-bit mix format without starting a process per cue.
    try:
        pcm = bytearray()
        with av.open(str(path), metadata_errors="ignore") as container:
            resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
            for frame in chain(container.decode(audio=0), (None,)):
                for output in resampler.resample(frame):
                    pcm.extend(output.to_ndarray())
        return np.frombuffer(pcm, dtype=np.int16)
    except (av.FFmpegError, IndexError, ValueError):
        # System FFmpeg can also handle formats outside the bundled decoder's support.
        pcm = ffmpeg("-i", str(path), "-map", "0:a:0", *PCM_FORMAT, "pipe:1")
        return np.frombuffer(pcm, dtype="<i2")


def speed_up_voice(samples, speed):
    if "atempo" not in av.filter.filters_available:
        pcm = ffmpeg(*PCM_FORMAT, "-i", "pipe:0", "-af", tempo_chain(speed),
                     *PCM_FORMAT, "pipe:1", pcm=samples.astype("<i2", copy=False).tobytes())
        return np.frombuffer(pcm, dtype="<i2")

    graph = av.filter.Graph()
    graph.threads = 1
    source = graph.add_abuffer(format="s16", layout="mono", sample_rate=RATE)
    # Match the 2048-sample PCM packets used by FFmpeg at 24 kHz, including the short last packet.
    packets = graph.add("asetnsamples", "n=2048:p=0")
    filters = [graph.add("atempo", f"{factor:.8f}") for factor in tempo_factors(speed)]
    graph.link_nodes(source, packets, *filters, graph.add("abuffersink"))
    graph.configure()

    frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="s16", layout="mono")
    frame.sample_rate = RATE
    frame.time_base = Fraction(1, RATE)
    frame.pts = 0
    graph.push(frame)
    graph.push(None)
    pcm = bytearray()
    while True:
        try:
            output = graph.pull()
        except av.error.EOFError:
            break
        pcm.extend(output.to_ndarray())
    return np.frombuffer(pcm, dtype=np.int16)


def fitted_voice(path, frames):
    samples = decode_voice(path)
    if not samples.size:
        raise ValueError("Voice file contains no samples")
    # TTS files commonly contain several hundred ms of padding at either end.
    # Keep a margin around quiet consonants and preserve pauses within a line.
    audible = np.flatnonzero((samples > 32) | (samples < -32))
    if audible.size:
        margin = RATE // 40
        samples = samples[max(0, audible[0] - margin):audible[-1] + margin + 1]
    if samples.size <= frames:
        return samples

    samples = speed_up_voice(samples, samples.size / frames)
    if not samples.size:
        raise ValueError("Voice window is too short. Adjust subtitle timing.")
    if samples.size > frames:
        # atempo works in blocks. Retain the last syllable when rounding to the slot.
        positions = np.linspace(0, samples.size - 1, frames)
        samples = np.interp(positions, np.arange(samples.size), samples).astype("<i2")
    return samples


def write_voice_track(project, duration, destination, *, require_voice_keys=False):
    pid = project["id"]
    clips = []
    for number, row in enumerate(project.get("segments", []), 1):
        if not row.get("audio"):
            continue  # Partial voice previews are supported.
        gender = segment_gender(project, row)
        if gender and row.get("voice") != voice_for_gender(gender):
            raise ValueError(f"Regenerate the voice for subtitle {number} with the matching character voice.")
        # Older voice-only projects can have untagged audio. Verify every tagged clip.
        if row.get("tts_key") or (require_voice_keys and row.get("original")):
            if row.get("tts_key") != voice_key(*voice_settings(row)):
                raise ValueError(f"Regenerate the voice for edited subtitle {number}.")
        path = media_file(pid, row["audio"])
        if path is None:
            raise ValueError(f"Voice file missing for subtitle {number}. Generate it again.")
        start, end = float(row["start"]), float(row["end"])
        if not (0 <= start < duration and math.isfinite(end) and end > start):
            raise ValueError(f"Invalid timing for subtitle {number}.")
        clips.append((round(start * RATE), round(end * RATE), number, path))

    if not clips:
        raise ValueError("Generate Khmer voices before rendering.")
    clips.sort(key=lambda item: item[0])
    frames = math.ceil(duration * RATE)
    # The new file is zero-filled. Disk-backed mixing keeps memory bounded on long movies.
    track = np.memmap(destination, dtype="<f4", mode="w+", shape=(frames,))
    windows = []
    for i, (start, end, number, path) in enumerate(clips):
        next_start = clips[i + 1][0] if i + 1 < len(clips) else frames
        # Use the gap before the next voice; retain intentional subtitle overlaps.
        available = min(frames, max(end, next_start)) - start
        if available < 1:
            raise ValueError(f"Subtitle {number} has no audio window.")
        try:
            samples = fitted_voice(path, available)
        except (RuntimeError, ValueError) as error:
            raise ValueError(f"Could not render voice for subtitle {number}: {error}") from error
        track[start:start + len(samples)] += samples.astype(np.float32) / 32768
        windows.append((start, min(frames, max(end, start + len(samples)))))
    track.flush()
    return windows


def write_source_gain(path, duration, windows):
    frames = math.ceil(duration * RATE)
    gain = np.memmap(path, dtype="<f4", mode="w+", shape=(frames,))
    gain[:] = 1
    # Keep the source silent across the full cue, including pauses within TTS.
    # Five-ms ramps outside the cue prevent clicks at the boundaries.
    for start, end in windows:
        left = max(0, start - RATE // 200)
        right = min(frames, end + RATE // 200)
        gain[left:start] = np.minimum(gain[left:start], np.linspace(1, 0, start - left))
        gain[start:end] = 0
        gain[end:right] = np.minimum(gain[end:right], np.linspace(0, 1, right - end))
    gain.flush()


def export_soundtrack(project, destination, include_original=False, mode="duck"):
    pid = project["id"]
    video = media_file(pid, project.get("video") or project.get("source_url"))
    if video is None:
        raise ValueError("Original video file not found.")
    info = probe_video(video)
    duration = float(info["format"]["duration"])
    if not (0 < duration <= 10800):
        raise ValueError("Dubbed renders require a video up to 3 hours long.")
    if mode not in ("duck", "replace", "separate"):
        raise ValueError("Invalid audio mixing mode.")

    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        work = Path(temp)
        voice = work / "voices.f32"
        windows = write_voice_track(project, duration, voice, require_voice_keys=include_original)
        inputs = ["-i", str(video), "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", str(voice)]
        output = ["-map", "0:v:0"]
        if include_original and any(s["codec_type"] == "audio" for s in info["streams"]):
            bed = "0:a:0"
            if mode == "separate":
                original = work / "original.wav"
                ffmpeg("-i", str(video), "-vn", "-ar", "44100", "-ac", "2", str(original))
                vocals, background = separate_stems(pid, video, original)
                inputs += ["-i", str(vocals), "-i", str(background)]
                bed = "2:a:0"

            gain = work / "source-gain.f32"
            write_source_gain(gain, duration, windows)
            gain_index = 4 if mode == "separate" else 2
            inputs += ["-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", str(gain)]
            graph = (f"[{bed}]aformat=channel_layouts=stereo[bed];"
                     f"[{gain_index}:a]pan=stereo|c0=c0|c1=c0[gain];"
                     "[bed][gain]amultiply[gated];")
            mix = "[gated][1:a]"
            count = 2
            if mode == "separate":
                mix += "[3:a]"
                count += 1
            graph += (f"{mix}amix=inputs={count}:normalize=0:duration=longest,"
                      "alimiter=limit=0.95:level=0:latency=1[audio]")
            inputs += ["-filter_complex", graph]
            output += ["-map", "[audio]"]
        else:
            output += ["-map", "1:a:0",
                       "-af", "alimiter=limit=0.95:level=0:latency=1"]

        codec = next(s["codec_name"] for s in info["streams"] if s["codec_type"] == "video")
        if codec in {"h264", "hevc", "av1", "vp9", "mpeg4", "mpeg2video", "mjpeg"}:
            output += ["-c:v", "copy"]
        else:
            output += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]
        staged = work / "render.mp4"
        ffmpeg(*inputs, *output, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
               "-t", str(duration), str(staged))
        staged.replace(destination)


def export_voice_only(pid):
    project = json.loads((PROJECTS / f"{pid}.json").read_text(encoding="utf-8"))
    destination = MEDIA / pid / "renders" / "KKD_AI_VOICE_ONLY.mp4"
    export_soundtrack(project, destination)
    print("Output:", destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("project_id")
    args = parser.parse_args()

    export_voice_only(args.project_id)
