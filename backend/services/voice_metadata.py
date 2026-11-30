import hashlib


def voice_settings(row):
    return (
        str(row.get("translated") or "").strip(),
        row.get("voice") or "km-KH-PisethNeural",
        int(row.get("tts_rate") or 0),
    )


def voice_key(text, voice, rate):
    return hashlib.sha256(f"{text}|{voice}|{rate}".encode("utf-8")).hexdigest()


def clear_voice(row):
    for field in ("audio", "tts_key", "dub_seconds", "fit_speed"):
        row.pop(field, None)
