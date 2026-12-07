"""Speaker grouping, with a stand-in for the voice model."""

from datetime import datetime

import numpy as np
import pytest

from limitful.protocol import FlashPage
from limitful.store import Store
from limitful.transcribe import Utterance

from wire import flash_page, opus_frame

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)
WHO = [0, 1, 0, 2, 1, 0, 2, 1, 0, 1, 2, 0]  # who says each 2-second line
RATE = 16000


class Words:
    name = "fake"

    def __init__(self, count):
        self.count = count

    def transcribe(self, audio_path):
        said = [Utterance(i * 2000, i * 2000 + 1900, f"line {i}") for i in range(self.count)]
        return said + [Utterance(self.count * 2000, self.count * 2000 + 500, "mm")]


def fake_audio(path):
    """Samples whose value says who is speaking at that moment."""
    audio = np.zeros(40 * RATE, dtype=np.float32)
    for i, who in enumerate(WHO):
        audio[i * 2 * RATE : (i + 1) * 2 * RATE] = who
    return audio


class Voices:
    """Every voice shares a large common part (the microphone) plus its own."""

    def embed(self, clip):
        who = int(clip[0])
        rng = np.random.default_rng(len(clip) + who)
        voice = np.full(16, 5.0)
        voice[who] += 1.5
        return (voice + rng.normal(0, 0.05, 16)).astype(np.float32)


def make_store(tmp_path, lines=len(WHO)):
    store = Store(tmp_path)
    for index in range(30):
        store.add_page(FlashPage(index=index, session=1, seq=0,
                                 data=flash_page(T0 + index * 1000, [opus_frame(i) for i in range(50)])))
    store.commit()
    store.export_audio()
    store.transcribe_pending(Words(lines))
    return store


def groups(store):
    rows = store.db.execute("SELECT text, speaker_id FROM utterances ORDER BY start_ms").fetchall()
    return [speaker for _text, speaker in rows]


def test_lines_are_grouped_by_voice(tmp_path):
    store = make_store(tmp_path)
    assert store.label_speakers(Voices(), fake_audio) == 12
    got = groups(store)
    assert got[-1] is None  # the half-second "mm" is too short to judge
    first_seen = {}
    for who, speaker in zip(WHO, got):
        assert first_seen.setdefault(who, speaker) == speaker
    assert len(set(first_seen.values())) == 3
    assert [(name, lines) for _id, name, lines in store.speakers()] == [
        ("Speaker 1", 5), ("Speaker 2", 4), ("Speaker 3", 3)]
    text = (tmp_path / "transcripts" / "2026-11-13.md").read_text()
    assert "- **09:00:00** Speaker 1: line 0" in text
    assert "- **09:00:24** mm" in text
    assert store.label_speakers(Voices(), fake_audio) == 0  # nothing new
    store.close()


def test_too_few_lines_are_left_unlabelled(tmp_path):
    store = make_store(tmp_path, lines=9)
    assert store.label_speakers(Voices(), fake_audio) == 0
    assert set(groups(store)) == {None} and store.speakers() == []
    store.close()


def test_rename_and_merge(tmp_path):
    store = make_store(tmp_path)
    store.label_speakers(Voices(), fake_audio)
    assert store.rename_speaker(1, "  Andrei  ") == 1
    transcript = tmp_path / "transcripts" / "2026-11-13.md"
    assert "Andrei: line 0" in transcript.read_text()
    # Giving speaker 3 the same name (any capitalisation) merges it into speaker 1.
    assert store.rename_speaker(3, "andrei") == 1
    assert [(name, lines) for _id, name, lines in store.speakers()] == [("Andrei", 8), ("Speaker 2", 4)]
    assert "Speaker 3" not in transcript.read_text()
    # Only speakers somebody named are offered as suggestions.
    assert [(name, lines) for name, lines, _last in store.named_speakers()] == [("Andrei", 8)]
    with pytest.raises(ValueError):
        store.rename_speaker(1, "   ")
    with pytest.raises(ValueError):
        store.rename_speaker(99, "Nobody")
    store.close()


def test_reset_regroups_from_stored_fingerprints(tmp_path):
    store = make_store(tmp_path)
    store.label_speakers(Voices(), fake_audio)
    store.rename_speaker(1, "Andrei")
    assert store.reset_speakers() == 12
    assert sorted(lines for _id, _name, lines in store.speakers()) == [3, 4, 5]
    assert all(name.startswith("Speaker ") for _id, name, _lines in store.speakers())
    store.close()


# --- imported conversations: per-conversation labels linked to people ------------

def imported_store(tmp_path):
    """Two imported conversations. In each, labels are different people; voice 0
    is label "1" in the first conversation and label "2" in the second."""
    store = make_store(tmp_path)  # 30 s of audio, lines 2 s apart, WHO says who speaks
    store.db.execute("DELETE FROM utterances")
    seg = store.db.execute("SELECT path, start_ms FROM segments").fetchone()
    plan = {"conv-a": {0: "1", 1: "2", 2: "3"}, "conv-b": {0: "2", 1: "1", 2: "3"}}
    for i, who in enumerate(WHO):
        for source, labels in plan.items():
            store.db.execute(
                "INSERT INTO utterances (segment, start_ms, end_ms, text, source, source_speaker) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (seg[0], seg[1] + i * 2000, seg[1] + i * 2000 + 1900, f"{source} {i}", source, labels[who]))
    # A short line: no fingerprint of its own, but it shares a label.
    store.db.execute(
        "INSERT INTO utterances (segment, start_ms, end_ms, text, source, source_speaker) "
        "VALUES (?, ?, ?, 'mm', 'conv-a', '1')", (seg[0], seg[1] + 100, seg[1] + 400))
    store.db.execute("UPDATE utterances SET speaker_group = source")  # as the importer does
    store.db.commit()
    return store


def people(store, source):
    return dict(store.db.execute(
        "SELECT DISTINCT source_speaker, speaker_id FROM utterances WHERE source = ?", (source,)))


def test_imported_speakers_are_linked_across_conversations(tmp_path):
    store = imported_store(tmp_path)
    assert store.label_speakers(Voices(), fake_audio) == 0  # nothing recorded from the pendant
    # ...and it must not fingerprint every imported line: that is the slow path.
    assert store.db.execute("SELECT COUNT(*) FROM utterances WHERE embedding IS NOT NULL").fetchone() == (0,)
    linked, conflicts = store.link_imported_speakers(Voices(), fake_audio)
    assert (linked, conflicts) == (6, 0)
    a, b = people(store, "conv-a"), people(store, "conv-b")
    assert len(set(a.values())) == 3 and None not in a.values()
    # The same voices carry different labels in the two conversations.
    assert (a["1"], a["2"], a["3"]) == (b["2"], b["1"], b["3"])
    # The short line follows its label.
    assert store.db.execute("SELECT speaker_id FROM utterances WHERE text = 'mm'").fetchone() == (a["1"],)
    assert len(store.speakers()) == 3
    assert store.link_imported_speakers(Voices(), fake_audio) == (0, 0)  # nothing left to do
    store.close()


def test_two_labels_in_one_conversation_never_share_a_person(tmp_path):
    store = imported_store(tmp_path)
    # In conv-b the import split voice 0 across two labels, "2" and "4".
    store.db.execute("UPDATE utterances SET source_speaker = '4' WHERE source = 'conv-b' "
                     "AND text IN ('conv-b 5', 'conv-b 8', 'conv-b 11')")
    store.db.commit()
    linked, conflicts = store.link_imported_speakers(Voices(), fake_audio)
    assert (linked, conflicts) == (7, 1)
    b = people(store, "conv-b")
    assert len(b) == 4 and len(set(b.values())) == 4  # kept apart, though they sound alike
    assert people(store, "conv-a")["1"] in (b["2"], b["4"])
    store.close()


def test_naming_a_speaker_in_one_conversation_only(tmp_path):
    store = imported_store(tmp_path)
    line = store.db.execute(
        "SELECT id FROM utterances WHERE source = 'conv-a' AND source_speaker = '2' LIMIT 1").fetchone()[0]
    # Works before any voices are linked, and covers the whole label in that conversation.
    joseph = store.assign_line_speaker(line, "Joseph")
    assert people(store, "conv-a") == {"1": None, "2": joseph, "3": None}
    assert people(store, "conv-b") == {"1": None, "2": None, "3": None}

    store.link_imported_speakers(Voices(), fake_audio)
    assert people(store, "conv-b")["1"] == joseph  # the same voice elsewhere now carries the name
    assert {name: lines for _id, name, lines in store.speakers()}["Joseph"] == 8

    # Reassigning to another name leaves no empty speaker behind.
    other = store.assign_line_speaker(line, "Karen")
    assert other != joseph and people(store, "conv-a")["2"] == other
    assert people(store, "conv-b")["1"] == joseph
    with pytest.raises(ValueError):
        store.assign_line_speaker(99999, "Nobody")
    with pytest.raises(ValueError):
        store.assign_line_speaker(line, "  ")
    store.close()


def test_unlinking_keeps_named_speakers(tmp_path):
    store = imported_store(tmp_path)
    store.link_imported_speakers(Voices(), fake_audio)
    a = people(store, "conv-a")
    store.rename_speaker(a["1"], "Andrei")
    assert store.unlink_imported_speakers() == 4  # two unnamed people, in two conversations each
    after_a, after_b = people(store, "conv-a"), people(store, "conv-b")
    assert after_a == {"1": a["1"], "2": None, "3": None}
    assert after_b["2"] == a["1"] and after_b["1"] is None
    assert [(name, lines) for _id, name, lines in store.speakers()] == [("Andrei", 11)]
    assert store.unlink_imported_speakers() == 0
    # A reset does not quietly link imported speakers again.
    assert store.reset_speakers() == 0
    assert set(people(store, "conv-a").values()) == {None}
    store.close()



# --- an enrolled voice: "is this line me?" -------------------------------------

def labels(store):
    rows = store.db.execute(
        "SELECT s.name, u.by_voice FROM utterances u LEFT JOIN speakers s ON s.id = u.speaker_id "
        "ORDER BY u.start_ms").fetchall()
    return [name for name, _by in rows]


@pytest.fixture
def small_enrolment(monkeypatch):
    # The fake day has one short line per voice turn; real enrolment needs ~30 s.
    import limitful.store as store_mod
    monkeypatch.setattr(store_mod, "ENROL_MIN_PIECES", 1)


def test_enrolling_needs_enough_speech(tmp_path):
    store = make_store(tmp_path)
    with pytest.raises(ValueError, match="need at least"):
        store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    with pytest.raises(ValueError):
        store.enrol_voice("Someone else", T0, T0 + 2000, Voices(), fake_audio)
    assert not store.has_voiceprint()
    store.close()


def test_enrolled_voice_labels_you_and_someone_else(tmp_path, small_enrolment):
    store = make_store(tmp_path)
    store.label_speakers(Voices(), fake_audio)  # fingerprints every line (and groups them, for now)
    assert store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio) == 1
    want = ["Earl" if who == 0 else "Someone else" for who in WHO] + [None]  # "mm" is too short
    assert labels(store) == want
    # The automatic "Speaker N" groups were replaced, not kept beside it.
    assert sorted(name for _id, name, _n in store.speakers()) == ["Earl", "Someone else"]
    assert [v["name"] for v in store.voiceprints()] == ["Earl"]
    text = (tmp_path / "transcripts" / "2026-11-13.md").read_text()
    assert "Earl: line 0" in text and "Someone else: line 1" in text
    store.close()


def test_new_lines_are_labelled_against_the_enrolled_voice(tmp_path, small_enrolment):
    store = make_store(tmp_path)
    store._fingerprint_new_lines(Voices(), fake_audio)
    store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    store.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")
    store.db.commit()
    assert store.label_speakers(Voices(), fake_audio) == len(WHO)
    assert labels(store)[:len(WHO)] == ["Earl" if who == 0 else "Someone else" for who in WHO]
    store.close()


def test_a_hand_label_survives_relabelling_and_counts_as_evidence(tmp_path, small_enrolment):
    store = make_store(tmp_path)
    store._fingerprint_new_lines(Voices(), fake_audio)
    store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    store.assign_line_speaker(ids[1], "Andrei")   # speaker 1, by hand
    store.assign_line_speaker(ids[2], "Earl")     # speaker 0, by hand
    store.relabel_by_voice()
    got = labels(store)
    assert got[1] == "Andrei" and got[2] == "Earl"
    # Everything was said on one day, so there is nothing fair to test against.
    [check] = store.voice_check()
    assert check["name"] == "Earl" and check["you"] == [] and check["others"] == []
    # Once the voice was learned on another day, the named lines are evidence.
    store.db.execute("UPDATE voice_samples SET day = '2026-11-12'")
    store.db.commit()
    [check] = store.voice_check()
    assert len(check["you"]) == 1 and check["you"][0] > 0.15
    assert len(check["others"]) == 1 and check["others"][0] < 0.0
    assert check["split"]["you"] == WHO.count(0) - 1  # one of them is now named by hand
    store.close()


def test_forgetting_a_voice_unlabels_its_lines_only(tmp_path, small_enrolment):
    store = make_store(tmp_path)
    store._fingerprint_new_lines(Voices(), fake_audio)
    store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    store.assign_line_speaker(ids[1], "Andrei")
    store.forget_voice(store.voiceprints()[0]["id"])
    assert not store.has_voiceprint()
    got = labels(store)
    assert got[1] == "Andrei"
    assert set(got[:1] + got[2:]) == {None}
    assert [name for _id, name, _n in store.speakers()] == ["Andrei"]
    store.close()


def test_reset_and_merge_keep_an_enrolled_voice(tmp_path, small_enrolment):
    store = make_store(tmp_path)
    store._fingerprint_new_lines(Voices(), fake_audio)
    store.enrol_voice("Earl", T0, T0 + 2000, Voices(), fake_audio)
    store.reset_speakers()
    assert [v["name"] for v in store.voiceprints()] == ["Earl"]
    assert labels(store)[0] == "Earl"
    # Renaming the enrolled speaker into another name carries the voice along.
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    andrei = store.assign_line_speaker(ids[1], "Earl Crane")
    store.rename_speaker(store.voiceprints()[0]["id"], "Earl Crane")
    assert [v["name"] for v in store.voiceprints()] == ["Earl Crane"]
    assert store.voiceprints()[0]["id"] == andrei
    store.close()


def test_parse_when():
    from datetime import datetime as dt

    from limitful.cli import PendantError, parse_when

    now = dt(2026, 12, 7, 15, 0)
    assert parse_when("12:30", now) == int(dt(2026, 12, 7, 12, 30).timestamp() * 1000)
    assert parse_when("2026-12-06  09:05", now) == int(dt(2026, 12, 6, 9, 5).timestamp() * 1000)
    with pytest.raises(PendantError):
        parse_when("noon", now)


def test_long_lines_are_cut_and_a_failing_clip_is_skipped(tmp_path):
    store = make_store(tmp_path)
    store.db.execute("UPDATE utterances SET end_ms = start_ms + 600000 WHERE text = 'line 0'")  # a 10-minute line
    store.db.commit()
    seen = []

    class Picky(Voices):
        def embed(self, clip):
            seen.append(len(clip))
            if int(clip[0]) == 1:
                raise RuntimeError("the model refused this clip")
            return super().embed(clip)

    store._fingerprint_new_lines(Picky(), fake_audio)
    assert max(seen) <= 15 * RATE
    done = [e is not None for (e,) in store.db.execute("SELECT embedding FROM utterances ORDER BY start_ms")]
    assert done[:len(WHO)] == [who != 1 for who in WHO]
    store.close()


def test_voices_are_learned_from_lines_named_by_hand(tmp_path, monkeypatch):
    import limitful.store as store_mod
    monkeypatch.setattr(store_mod, "MIN_LEARN_LINES", 4)
    store = make_store(tmp_path)
    assert store.learn_named_voices(Voices(), fake_audio) == {}  # nobody named yet
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    for uid, who in zip(ids, WHO):
        if who in (0, 1):
            store.assign_line_speaker(uid, ["Earl", "Andrei"][who])
    store.assign_line_speaker(ids[WHO.index(2)], "Karen")  # one line: too few to learn from
    done = []
    learned = store.learn_named_voices(Voices(), fake_audio, lambda d, t: done.append((d, t)))
    assert learned == {"Earl": WHO.count(0), "Andrei": WHO.count(1)}
    assert done[-1] == (10, 10)  # every named line was fingerprinted, Karen's too
    assert {v["name"]: (v["lines"], v["days"]) for v in store.voiceprints()} == {
        "Earl": (WHO.count(0), 1), "Andrei": (WHO.count(1), 1)}
    # The rest of the day is then labelled by voice: speaker 2 is nobody known.
    store.label_speakers(Voices(), fake_audio)
    got = labels(store)
    want = [["Earl", "Andrei", "Someone else"][who] for who in WHO] + [None]
    want[WHO.index(2)] = "Karen"
    assert got == want
    # Lines labelled by voice are never learned from.
    assert store.learn_named_voices(Voices(), fake_audio) == learned
    store.close()
