"""Writing exported recordings out as the formats other transcript systems import.

The app's own audio is Ogg Opus. WAV is what nearly every transcription system
takes; MP3 keeps a folder of recordings small; Ogg is copied as it is, being
already the file the app wrote.
"""

from __future__ import annotations

import shutil
from collections.abc import Sequence
from pathlib import Path

_CODECS = {"wav": ("pcm_s16le", "wav"), "mp3": ("libmp3lame", "mp3")}

# A merged download is spoken word in one mono track. The encoder's default of
# 64 k sounded thin; 96 k is already past the quality of the Opus recorded.
_MP3_BIT_RATE = 96_000

# A "clean" merged export runs through these filters first. loudnorm even the level
# across the whole conversation — the pendant records at whatever it picked up, so
# one part can be quiet and the next loud — while holding peaks below clipping.
# -16 LUFS is the usual loudness target for spoken word.
_CLEAN_FILTERS = (("loudnorm", "I=-16:TP=-1.5:LRA=11"),)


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


def write_merged(sources: Sequence[Path], target: Path, fmt: str = "mp3", clean: bool = False) -> None:
    """Decode several Ogg Opus recordings and write them, back to back, as one file.

    One encoder runs over the whole list, so the sources are decoded straight into
    the output: nothing is written in between and no recording is held in memory.

    With ``clean``, the joined audio is levelled on its way through (see
    ``_CLEAN_FILTERS``) so no part of the result is quieter or louder than the rest.

    The silences the recordings were cut at are dropped, so the result runs shorter
    than the wall-clock span it came from. Pass the sources in the order they
    should play.
    """
    if not sources:
        raise ValueError("there is no audio to write")
    if fmt not in _CODECS:
        raise ValueError(f"several recordings cannot be merged into {fmt.upper()}")
    import av

    codec, container = _CODECS[fmt]
    try:
        with av.open(str(target), "w", format=container) as out:
            encoder = out.add_stream(codec, rate=48000)
            encoder.layout = "mono"
            if fmt == "mp3":
                encoder.bit_rate = _MP3_BIT_RATE
            resampler = av.AudioResampler(format="s16", layout="mono", rate=48000)
            graph = None  # the cleaning graph, built from the first frame's shape

            def emit(frame) -> None:
                for piece in resampler.resample(frame):
                    for packet in encoder.encode(piece):
                        out.mux(packet)

            def drain() -> None:
                # Pull whatever the filters have ready; EAGAIN means "none yet",
                # EOF means the joined audio has run out.
                while True:
                    try:
                        frame = graph.pull()
                    except (av.error.BlockingIOError, av.error.EOFError):
                        return
                    emit(frame)

            for source in sources:
                with av.open(str(source)) as src:
                    stream = next((s for s in src.streams if s.type == "audio"), None)
                    if stream is None:
                        raise ValueError(f"{source.name} holds no audio")
                    for frame in src.decode(stream):
                        if clean and graph is None:
                            graph = _clean_graph(frame)
                        if graph is None:
                            emit(frame)
                        else:
                            graph.push(frame)
                            drain()
            if graph is not None:
                graph.push(None)
                drain()
            # The resampler and the encoder both hold samples back; empty them.
            for piece in resampler.resample(None):
                for packet in encoder.encode(piece):
                    out.mux(packet)
            for packet in encoder.encode(None):
                out.mux(packet)
    except (av.error.FFmpegError, ValueError, IndexError) as err:
        target.unlink(missing_ok=True)
        raise ValueError(f"could not write the {fmt.upper()} file: {err}") from err


def _clean_graph(frame):
    """A filter graph that levels loudness, shaped by one already-decoded frame."""
    import av

    graph = av.filter.Graph()
    source = graph.add_abuffer(
        sample_rate=frame.rate, format=frame.format.name, layout=frame.layout.name)
    filters = [graph.add(name, args) for name, args in _CLEAN_FILTERS]
    sink = graph.add("abuffersink")
    graph.link_nodes(source, *filters, sink)
    graph.configure()
    return graph