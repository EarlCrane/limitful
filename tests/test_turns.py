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
    store.enrol_voice("Sam", T0, T0 + 2000, Voices(), fake_audio)
    store.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")
    store.db.commit()
    return store


def test_lines_are_labelled_by_their_turn(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    # The turn step on its own labels every line (then reset, to run the whole path).
    labelled = store.label_speakers(Voices(), fake_audio, diarizer=LineTurns())
    assert labelled == len(WHO)
    assert labels(store)[:len(WHO)] == ["Sam" if who == 0 else "Someone else" for who in WHO]
    store.close()


def test_a_failing_diarizer_falls_back_to_judging_each_line(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    assert store.label_speakers(Voices(), fake_audio, diarizer=Broken()) == len(WHO)
    assert labels(store)[:len(WHO)] == ["Sam" if who == 0 else "Someone else" for who in WHO]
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

    def cannot_load():
        raise OSError("no network")

    monkeypatch.setattr(turns_mod, "SherpaDiarizer", cannot_load)
    assert get_diarizer() is None
    monkeypatch.setattr(turns_mod, "SherpaDiarizer", LineTurns)  # the network is back
    assert isinstance(get_diarizer(), LineTurns)


class Counting(LineTurns):
    calls = 0

    def diarize(self, samples):
        self.calls += 1
        return super().diarize(samples)


def test_a_recording_is_split_only_once(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    diarizer = Counting()
    store.label_speakers(Voices(), fake_audio, diarizer=diarizer)
    first = diarizer.calls
    store.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")  # as if too close to call
    store.label_speakers(Voices(), fake_audio, diarizer=diarizer)
    assert first and diarizer.calls == first
    store.close()


def test_lines_before_it_was_turned_on_are_left_alone(tmp_path, monkeypatch):
    store = enrolled_store(tmp_path, monkeypatch)
    diarizer = Counting()
    store.label_speakers(Voices(), fake_audio, diarizer=diarizer, turns_since_ms=T0 * 2)
    assert diarizer.calls == 0
    store.close()


def test_turn_voices_survive_relabelling(tmp_path, monkeypatch):
    class AllOne(LineTurns):  # one turn voice for every line, unlike the lines' own
        def diarize(self, samples):
            return [(i * 2.0, i * 2.0 + 2.0, 0) for i in range(len(WHO))]

    store = enrolled_store(tmp_path, monkeypatch)
    store.label_speakers(Voices(), fake_audio, diarizer=AllOne())
    before = labels(store)
    store.relabel_by_voice()
    assert labels(store) == before
    store.reset_speakers()
    assert labels(store) == before
    store.close()


def test_off_by_default_and_the_switch(tmp_path, monkeypatch):
    from limitful import config

    monkeypatch.setenv("LIMITFUL_CONFIG", str(tmp_path / "config.json"))
    monkeypatch.setattr(turns_mod, "get_diarizer", lambda: pytest.fail("built while off"))
    assert turns_mod.turn_options() == {}
    config.set_speaker_turns(True)
    since = config.speaker_turns_since()
    config.set_speaker_turns(True)  # saving again keeps the starting moment
    assert since and config.speaker_turns_since() == since
    config.set_speaker_turns(True, older=True)
    assert config.speaker_turns_since() == 0
    config.set_speaker_turns(False)
    assert config.speaker_turns_since() is None
