"""Speaker turns: where in a recording one voice stops and another starts.

The speaker fingerprints in `speakers.py` judge one transcript line at a time,
so a line where two people talk is given to one of them. This module splits a
recording into turns instead, with sherpa-onnx's diarization (a segmentation
model finds the stretches of speech, an embedding model groups them by voice).
The store then labels each turn by its voiceprint, the same way lines were
labelled before, and each line takes the turn it mostly overlaps.

Only the cutting is done here. Who a turn belongs to is decided in store.py,
from the enrolled voices, so this module needs no names.
"""

from __future__ import annotations

import hashlib
import sys
import tarfile
import urllib.request
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

from . import config
from .speakers import cache_dir, ensure_model

if TYPE_CHECKING:
    import numpy as np

# One turn: (start in seconds, end in seconds, cluster number). Turns that share a
# cluster number are judged to be the same voice.
Turn = tuple[float, float, int]

SEGMENTATION_ARCHIVE = "sherpa-onnx-pyannote-segmentation-3-0"
SEGMENTATION_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    f"speaker-segmentation-models/{SEGMENTATION_ARCHIVE}.tar.bz2"
)
SEGMENTATION_MEMBER = f"{SEGMENTATION_ARCHIVE}/model.int8.onnx"
SEGMENTATION_SHA256 = "d582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d"

# How far apart two voices must be before diarization treats them as different
# people (sherpa's own default). Not yet tuned on pendant audio.
CLUSTER_THRESHOLD = 0.5
# Speech shorter than this is too brief to say whose it is.
MIN_TURN_SECONDS = 0.3
# A cluster's voice is judged from at most this much of its speech.
TURN_CLIP_MS = 30_000
# A line takes a turn's voice only if they overlap for at least this long.
TURN_MIN_OVERLAP_S = 0.5


class Diarizer(Protocol):
    def diarize(self, samples: "np.ndarray") -> list[Turn]: ...


def ensure_segmentation() -> Path:
    """Download the segmentation model on first use and check it is the expected file."""
    path = cache_dir() / "sherpa-onnx-pyannote-segmentation-3-0.int8.onnx"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        archive = path.with_suffix(".tar.bz2.part")
        urllib.request.urlretrieve(SEGMENTATION_URL, archive)
        with tarfile.open(archive, "r:bz2") as tar:
            member = tar.extractfile(SEGMENTATION_MEMBER)
            if member is None:
                raise RuntimeError("the segmentation model archive has no model file")
            partial = path.with_suffix(".part")
            partial.write_bytes(member.read())
        archive.unlink(missing_ok=True)
        if hashlib.sha256(partial.read_bytes()).hexdigest() != SEGMENTATION_SHA256:
            partial.unlink()
            raise RuntimeError("the downloaded segmentation model did not match its checksum")
        partial.rename(path)
    return path


class SherpaDiarizer:
    """Speaker turns from sherpa-onnx, run locally on the CPU."""

    def __init__(self) -> None:
        import sherpa_onnx

        config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=str(ensure_segmentation())),
                num_threads=2,
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(ensure_model()), num_threads=2),
            clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=CLUSTER_THRESHOLD),
        )
        self._diarization = sherpa_onnx.OfflineSpeakerDiarization(config)

    def diarize(self, samples: "np.ndarray") -> list[Turn]:
        import numpy as np

        result = self._diarization.process(np.asarray(samples, dtype=np.float32))
        turns = [(seg.start, seg.end, int(seg.speaker)) for seg in result.sort_by_start_time()]
        return [t for t in turns if t[1] - t[0] >= MIN_TURN_SECONDS]


_shared: SherpaDiarizer | None = None


def get_diarizer() -> SherpaDiarizer | None:
    """One shared diarizer, or None if its models cannot be had (then lines are judged one by one)."""
    global _shared
    if _shared is None:
        try:
            _shared = SherpaDiarizer()
        except Exception as err:  # no network, a bad download, or sherpa cannot load: try again next time
            print(f"Speaker turns are unavailable: {err}", file=sys.stderr)
    return _shared


def turn_options() -> dict:
    """What `Store.label_speakers` takes for speaker turns: nothing while they are off.
    Read on every call, so a change in Settings takes effect without a restart."""
    since = config.speaker_turns_since()
    if since is None:
        return {}
    return {"diarizer": get_diarizer(), "turns_since_ms": since}


def overlap_seconds(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))
