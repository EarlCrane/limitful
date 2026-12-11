"""Writing exported recordings out as the formats other transcript systems import.

The app's own audio is Ogg Opus. WAV is what nearly every transcription system
takes; MP3 keeps a folder of recordings small; Ogg is copied as it is, being
already the file the app wrote.
"""

from __future__ import annotations

import shutil
from pathlib import Path

_CODECS = {"wav": ("pcm_s16le", "wav"), "mp3": ("libmp3lame", "mp3")}


def write_recording(source: Path, target: Path, fmt: str) -> None:
    """Write one exported Ogg Opus recording to `target` as `fmt`."""
    if fmt == "ogg":
        shutil.copyfile(source, target)
        return
    import av

    codec, container = _CODECS[fmt]
    try:
        with av.open(str(source)) as src, av.open(str(target), "w", format=container) as out:
            stream = next(s for s in src.streams if s.type == "audio")
            encoder = out.add_stream(codec, rate=48000)
            encoder.layout = "mono"
            resampler = av.AudioResampler(format="s16", layout="mono", rate=48000)
            for frame in src.decode(stream):
                for piece in resampler.resample(frame):
                    for packet in encoder.encode(piece):
                        out.mux(packet)
            for piece in resampler.resample(None):
                for packet in encoder.encode(piece):
                    out.mux(packet)
            for packet in encoder.encode(None):
                out.mux(packet)
    except (av.error.FFmpegError, ValueError, IndexError) as err:
        target.unlink(missing_ok=True)
        raise ValueError(f"could not write the {fmt.upper()} file: {err}") from err