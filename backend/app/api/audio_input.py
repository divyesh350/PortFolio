"""Bound transcription requests and check container signatures before provider use."""

from fastapi import HTTPException, UploadFile

MAX_AUDIO = 16 * 1024 * 1024


def valid_audio(data: bytes, mime: str) -> bool:
    kind = mime.partition(";")[0].strip().lower()
    if not 12 < len(data) <= MAX_AUDIO:
        return False
    return {
        "audio/webm": data.startswith(b"\x1aE\xdf\xa3"),
        "audio/ogg": data.startswith(b"OggS"),
        "audio/mp4": data[4:8] == b"ftyp",
        "audio/x-m4a": data[4:8] == b"ftyp",
        "audio/wav": data.startswith(b"RIFF") and data[8:12] == b"WAVE",
        "audio/x-wav": data.startswith(b"RIFF") and data[8:12] == b"WAVE",
        "audio/mpeg": data.startswith(b"ID3") or (data[0] == 255 and data[1] & 224 == 224),
        "audio/flac": data.startswith(b"fLaC"),
    }.get(kind, False)


async def read_audio(file: UploadFile) -> bytes:
    data = await file.read(MAX_AUDIO + 1)
    if len(data) > MAX_AUDIO:
        raise HTTPException(413, "Recording exceeds 16 MiB.")
    if not valid_audio(data, file.content_type or "audio/webm"):
        raise HTTPException(400, "Invalid or unsupported audio. Record again or type your request.")
    return data
