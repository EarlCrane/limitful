"""Speaker turns: lines labelled by the turn they fall in, judged by that turn's voice."""

import numpy as np
import pytest

import limitful.turns as turns_mod
from limitful.turns import get_diarizer

from test_speakers import (RATE, T0, WHO, Voices, fake_audio, labels, make_store)


class LineTurns:
    """Diarizer that cuts the fake day at its two-second lines, one cluster per voice."""

    def diarize(self, samples):
        return [(i * 2.0, i * 2.0 + 2.0, who) for i, who in enumerate(WHO)]


class Broken:
    def diarize(self, samples):
        raise RuntimeError("the model cannot split this")


def enrolled_store(tmp_path, monkeypatch):
    import limitful.store as store_mod
    monkeypatch.setattr(store_mod, "ENROL_MIN_PIECES", 1)
    store = make_store(tmp_path)
    store._fingerprint_new_lines(Voices(), fake_audio)
    store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    store.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")
    store.db.commit()
    return store


def test_lines_are_labelled_by_their_turn(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    # The turn step on its own labels every line (then reset, to run the whole path).
    assert store._assign_by_turns(LineTurns(), Voices(), fake_audio) == len(WHO)
    store.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")
    store.db.commit()
    labelled = store.label_speakers(Voices(), fake_audio, diarizer=LineTurns())
    assert labelled == len(WHO)
    assert labels(store)[:len(WHO)] == ["Earl" if who == 0 else "Someone else" for who in WHO]
    store.close()


def test_a_failing_diarizer_falls_back_to_judging_each_line(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    assert store.label_speakers(Voices(), fake_audio, diarizer=Broken()) == len(WHO)
    assert labels(store)[:len(WHO)] == ["Earl" if who == 0 else "Someone else" for who in WHO]
    store.close()


def test_no_turns_leaves_lines_to_the_line_judgement(tmp_path, monkeypatch):
    class Nothing:
        def diarize(self, samples):
            return []

    store = enrolled_store(tmp_path, monkeypatch)
    assert store.label_speakers(Voices(), fake_audio, diarizer=Nothing()) == len(WHO)
    store.close()


def test_turn_clip_joins_one_clusters_speech_and_caps_its_length(tmp_path):
    from limitful.store import Store

    samples = np.arange(60 * RATE, dtype=np.float32)
    turns = [(0.0, 20.0, 0), (20.0, 40.0, 1), (40.0, 60.0, 0)]
    clip = Store._cluster_clip(samples, turns, 0)
    assert len(clip) == 30 * RATE  # capped at TURN_CLIP_MS
    assert clip[0] == 0 and clip[20 * RATE] == 40 * RATE  # the second turn of cluster 0 starts at 40 s
    assert Store._cluster_clip(samples, [(0.0, 0.5, 2)], 2) is None  # too little to judge


def test_missing_models_mean_no_diarizer_not_a_crash(monkeypatch):
    monkeypatch.setattr(turns_mod, "_shared", None)
    monkeypatch.setattr(turns_mod, "_unavailable", False)

    def cannot_load():
        raise OSError("no network")

    monkeypatch.setattr(turns_mod, "SherpaDiarizer", cannot_load)
    assert get_diarizer() is None
    assert get_diarizer() is None  # and it does not retry on every call
    monkeypatch.setattr(turns_mod, "_unavailable", False)
