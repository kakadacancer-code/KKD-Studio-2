import asyncio
import math
import socket
import threading
import time
import uuid
from email.utils import parsedate_to_datetime
from functools import lru_cache
from pathlib import Path
from weakref import WeakValueDictionary

import aiohttp
import av
import edge_tts

OriginalCommunicate = edge_tts.Communicate
MAX_VOICE_REQUESTS = 6
REQUEST_TIMEOUT = 30
MAX_COOLDOWN_WAIT = 60
DNS_RETRY_DELAY = 2
DNS_CONNECTOR_ERROR = getattr(aiohttp, "ClientConnectorDNSError", ())
_connection_limits = WeakValueDictionary()
_request_lock = threading.Lock()
_next_request = 0.0


class VoiceServiceCooldown(RuntimeError):
    def __init__(self, seconds):
        super().__init__(f"The voice service asked Studio to pause. Generate again in {math.ceil(seconds)} seconds.")


async def wait_for_request_slot():
    global _next_request
    while True:
        with _request_lock:
            now = time.monotonic()
            delay = _next_request - now
            if delay <= 0:
                _next_request = now + 1.0
                return
        if delay > MAX_COOLDOWN_WAIT:
            raise VoiceServiceCooldown(delay)
        await asyncio.sleep(delay)


def provider_backoff(error, delay):
    global _next_request
    if not isinstance(error, aiohttp.ClientResponseError) or error.status not in (429, 503):
        return delay
    value = (error.headers or {}).get("Retry-After")
    if value:
        try:
            requested = float(value)
        except ValueError:
            try:
                requested = parsedate_to_datetime(value).timestamp() - time.time()
            except (TypeError, ValueError, OverflowError):
                requested = 0
        if math.isfinite(requested):
            delay = max(delay, requested)
    with _request_lock:
        _next_request = max(_next_request, time.monotonic() + delay)
    return delay


class InvalidVoiceAudio(ValueError):
    pass


def voice_clip_duration(path):
    info = path.stat()
    if info.st_size < 256:
        raise InvalidVoiceAudio("Empty TTS output")
    return _decoded_duration(path, (info.st_ino, info.st_ctime_ns, info.st_size))


@lru_cache(maxsize=8192)
def _decoded_duration(path, version):
    duration = 0.0
    audible = False
    try:
        with av.open(str(path)) as source:
            if source.format.name != "mp3" or not source.streams.audio:
                raise InvalidVoiceAudio("Expected MP3 audio")
            stream = source.streams.audio[0]
            if stream.codec_context.codec.canonical_name != "mp3":
                raise InvalidVoiceAudio("Expected MP3 audio")
            for frame in source.decode(stream):
                if frame.is_corrupt or not frame.sample_rate:
                    raise InvalidVoiceAudio("Damaged TTS audio")
                duration += frame.samples / frame.sample_rate
                if not audible:
                    audible = bool(frame.to_ndarray().any())
    except av.error.FFmpegError as exc:
        raise InvalidVoiceAudio("Unreadable TTS audio") from exc
    if not audible:
        raise InvalidVoiceAudio("TTS audio contains only silence")
    return duration


class VoiceAudioUnavailable(RuntimeError):
    """The service could not deliver a complete voice clip for this cue."""

    def __init__(self, message, *, try_another_cue):
        super().__init__(message)
        self.try_another_cue = try_another_cue


class RetryCommunicate:
    """
    Compatible wrapper around Edge TTS.
    Uses a fresh connection for every retry.
    """

    def __init__(self, *args, on_retry=None, check_empty_probe=None, **kwargs):
        self.args = args
        self.kwargs = kwargs
        self.on_retry = on_retry
        self.check_empty_probe = check_empty_probe

    def stream(self):
        return OriginalCommunicate(
            *self.args, **self.kwargs
        ).stream()

    async def save(self, audio_fname, metadata_fname=None):
        destination = Path(audio_fname)
        destination.parent.mkdir(
            parents=True, exist_ok=True
        )

        delays = [5, 12, 25]
        # Allow long, multi-sentence inputs more time than an ordinary subtitle.
        text = self.kwargs.get("text", self.args[0] if self.args else "")
        timeout = REQUEST_TIMEOUT * max(1, math.ceil(len(text.encode("utf-8")) / 1024))

        previous_was_empty = False
        for attempt in range(4):
            temporary = destination.with_name(
                f".{destination.stem}_"
                f"{uuid.uuid4().hex[:8]}"
                f"{destination.suffix or '.mp3'}"
            )

            try:
                loop = asyncio.get_running_loop()
                slots = _connection_limits.setdefault(loop, asyncio.Semaphore(MAX_VOICE_REQUESTS))
                async with slots:
                    await wait_for_request_slot()
                    if attempt and self.on_retry is not None:
                        self.on_retry()
                    voice = OriginalCommunicate(*self.args, **self.kwargs)
                    async with asyncio.timeout(timeout):
                        await voice.save(str(temporary), metadata_fname)

                try:
                    duration = await asyncio.to_thread(voice_clip_duration, temporary)
                except FileNotFoundError as exc:
                    raise InvalidVoiceAudio("Empty TTS output") from exc
                temporary.replace(destination)
                return duration

            except Exception as error:
                if isinstance(error, aiohttp.ClientConnectorError) and (
                    isinstance(error, DNS_CONNECTOR_ERROR) or isinstance(error.os_error, socket.gaierror)
                ):
                    if attempt == 0 and error.os_error.errno == socket.EAI_AGAIN:
                        await asyncio.sleep(DNS_RETRY_DELAY)
                        continue
                    raise RuntimeError(
                        f"Studio could not look up {error.host} for Khmer voices. "
                        "Check your internet connection or DNS and click Generate again to resume."
                    ) from error

                retryable = (
                    isinstance(
                        error,
                        (
                            edge_tts.exceptions.NoAudioReceived,
                            edge_tts.exceptions.WebSocketError,
                            aiohttp.ClientConnectionError,
                            aiohttp.ClientPayloadError,
                            TimeoutError,
                            ConnectionError,
                            OSError,
                            InvalidVoiceAudio,
                        ),
                    )
                    or (isinstance(error, aiohttp.ClientResponseError)
                        and (error.status in (408, 429) or 500 <= error.status < 600))
                )

                if not retryable:
                    raise

                empty = isinstance(error, edge_tts.exceptions.NoAudioReceived)
                if empty and attempt < 3 and self.check_empty_probe and await self.check_empty_probe(previous_was_empty):
                    raise VoiceAudioUnavailable(f"Edge TTS returned no audio after {attempt + 1} attempts.",
                                                try_another_cue=True) from error
                previous_was_empty = empty
                delay = provider_backoff(error, delays[min(attempt, len(delays) - 1)])
                if delay > MAX_COOLDOWN_WAIT:
                    raise VoiceServiceCooldown(delay) from error
                if attempt == 3:
                    if isinstance(error, TimeoutError):
                        raise VoiceAudioUnavailable("The voice service timed out after 4 attempts.",
                                                    try_another_cue=True) from error
                    if empty:
                        raise VoiceAudioUnavailable("Edge TTS returned no audio after 4 attempts.",
                                                    try_another_cue=True) from error
                    if isinstance(error, InvalidVoiceAudio):
                        raise VoiceAudioUnavailable(f"Edge TTS returned unusable audio after 4 attempts ({error}).",
                                                    try_another_cue=False) from error
                    if isinstance(error, aiohttp.ClientResponseError) and error.status in (429, 503):
                        raise RuntimeError(
                            f"Edge TTS returned HTTP {error.status} after 4 attempts. "
                            f"Retry in {math.ceil(delay)} seconds."
                        ) from error
                    raise RuntimeError(
                        f"The voice service request failed after 4 attempts ({type(error).__name__}). "
                        "Generate again to resume."
                    ) from error

                print(
                    f"[KKD TTS] Attempt {attempt + 1}/4 "
                    f"failed: {type(error).__name__}. "
                    f"Retrying after {delay}s.",
                    flush=True,
                )
                await asyncio.sleep(delay)
            finally:
                temporary.unlink(missing_ok=True)
