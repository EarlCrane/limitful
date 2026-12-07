"""Telling podcasts the wearer listened to apart from real conversations."""

from datetime import datetime

import pytest

from limitful import digest, podcast
from limitful.store import Store

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)
MIN = 60_000
NPR = ["Hey there, it's the NPR Politics podcast. I'm Tamara Keith.",
       "And I cover the White House.", "Support for this podcast comes from Capital One.",
       "Today on the show, immigration.", "This is NPR."]
CHAT = ["did you get the milk", "no I forgot, sorry", "okay I'll pick some up after work"]


def test_broadcast_phrases_make_a_podcast():
    assert podcast.guess(None, [], NPR) == "podcast"
    assert podcast.guess("Grocery list", [], CHAT) == "talk"


def test_a_title_naming_a_podcast_decides_it():
    assert podcast.guess("Planet Money on foreign aid", [], CHAT) == "podcast"
    assert podcast.guess("Traffic, then a Planet Money podcast about aid", [], CHAT) == "mixed"


def test_a_few_broadcast_lines_in_a_long_talk_make_it_mixed():
    assert podcast.guess(None, [], CHAT * 20 + NPR) == "mixed"


def test_talking_about_a_podcast_mentioned_once_is_not_one():
    assert podcast.guess("Weekend plans", [], CHAT * 10 + ["I heard it on a podcast"]) == "talk"


def test_the_summariser_kind_is_kept_only_when_it_is_known():
    base = {"title": "T", "summary": [], "reminders": []}
    assert digest.clean({**base, "kind": "Podcast"})["kind"] == "podcast"
    assert digest.clean({**base, "kind": "music"})["kind"] is None
    assert digest.clean(base)["kind"] is None
    assert "kind" in digest.SCHEMA["required"]


class Labeller:
    name = "canned"

    def __init__(self, kind):
        self.kind = kind

    def summarize(self, transcript):
        return {"title": "Show", "summary": ["One."], "reminders": [], "kind": self.kind}


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path)
    yield s
    s.close()


def say(store, minute, text):
    start = T0 + minute * MIN
    store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES ('x', ?, ?, ?)",
                     (start, start + 5000, text))
    store.db.commit()


def test_the_summariser_labels_new_conversations(store):
    for i, line in enumerate(NPR * 4):
        say(store, i * 0.1, line)
    store.build_conversations(now_ms=T0 + 60 * MIN)
    store.digest_pending(Labeller("podcast"))
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert (talk["kind"], talk["kind_by"]) == ("podcast", "ai")


def test_unlabelled_conversations_are_guessed_and_the_person_has_the_last_word(store):
    for i, line in enumerate(NPR * 4):
        say(store, i * 0.1, line)
    store.build_conversations(now_ms=T0 + 60 * MIN)
    store.digest_pending(Labeller(None))  # an older summary, written before kinds were asked for
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert (talk["kind"], talk["kind_by"]) == ("podcast", "guess")
    assert store.db.execute("SELECT kind FROM conversations").fetchone() == (None,)  # a guess is not saved
    assert store.kinds()["podcast"]["conversations"] == 1

    store.set_conversation_kind(talk["id"], "talk")
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert (talk["kind"], talk["kind_by"]) == ("talk", "you")
    assert store.kinds()["talk"]["by"] == {"you": 1}
    with pytest.raises(ValueError):
        store.set_conversation_kind(talk["id"], "music")
    with pytest.raises(ValueError):
        store.set_conversation_kind(999, "talk")


# --- podcast lines inside a conversation -------------------------------------------

def line(n, text, sec, **flags):
    return {"id": n, "start": T0 + sec * 1000, "end": T0 + sec * 1000 + 4000, "text": text, **flags}


def test_a_broadcast_phrase_suggests_the_stretch_without_the_wearer():
    said = [line(1, "Hey Siri, play the Planet Money podcast", 0, wearer=True),
            line(2, "Okay, playing Planet Money", 5),
            line(3, "This is NPR. Support for this podcast comes from Capital One.", 10),
            line(4, "Today we look at foreign aid", 40),
            line(5, "ugh this traffic", 90, wearer=True)]
    (got,) = podcast.suggest(said, wearer_known=True)
    assert (got["first"], got["last"], got["lines"]) == (2, 4, 3)
    assert "broadcast" in got["why"]


def test_a_long_stretch_without_the_wearer_or_anyone_named_is_suggested():
    quiet = [line(n, "and the economy grew last quarter", n * 20) for n in range(1, 9)]  # 2 min 20 s
    (got,) = podcast.suggest(quiet, wearer_known=True)
    assert got["why"] == "a long stretch without your voice"
    sarah = [dict(x, named=True) if x["id"] == 3 else x for x in quiet]
    assert podcast.suggest(sarah, wearer_known=True) == []  # a real person was talking
    assert podcast.suggest(quiet, wearer_known=False) == []  # without a known voice, phrases are needed


def test_without_a_known_voice_two_phrases_bound_the_stretch():
    said = [line(1, "morning", 0), line(2, "This is NPR", 10), line(3, "the news", 30),
            line(4, "From NPR News in Washington", 60), line(5, "coffee?", 70)]
    (got,) = podcast.suggest(said, wearer_known=False)
    assert (got["first"], got["last"]) == (2, 4)


def test_labelled_or_refused_lines_are_not_suggested_again():
    said = [line(1, "This is NPR", 0, refused=True), line(2, "Support for NPR comes from you", 40, refused=True)]
    assert podcast.suggest(said, wearer_known=False) == []
    assert podcast.kind_from_lines(9, 10) == "podcast" and podcast.kind_from_lines(2, 10) == "mixed"
    assert podcast.kind_from_lines(0, 10) is None


class Recorder:
    name = "canned"

    def __init__(self):
        self.seen = []

    def summarize(self, transcript):
        self.seen.append(transcript)
        return {"title": f"Take {len(self.seen)}", "summary": ["One."],
                "reminders": [{"text": "Buy milk", "line": 1}], "kind": "mixed"}


def mixed_day(store):
    talk = ("we need to buy milk and bread and eggs for the weekend and also call the plumber "
            "about the leak under the sink before Friday")
    say(store, 0, talk)
    for i, text in enumerate(["This is NPR.", "Support for this podcast comes from Capital One.",
                              "This message comes from our sponsors, about the economy and prices this winter"]):
        say(store, 1 + i * 0.4, text)
    say(store, 2, "okay turning that off, " + talk)
    store.build_conversations(now_ms=T0 + 60 * MIN)
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    return ids


def test_marking_a_stretch_labels_it_and_keeps_it_out_of_summaries(store):
    ids = mixed_day(store)
    recorder = Recorder()
    store.digest_pending(recorder)
    assert "This is NPR" in recorder.seen[0]
    assert store.mark_podcast(ids[3], ids[1]) == 3  # either order
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert (talk["kind"], talk["kind_by"], talk["podcast_lines"]) == ("mixed", "lines", 3)
    assert talk["suggest"] == []  # nothing left to ask about
    text, _words, line_ids = store.conversation_text(talk["start"], talk["end"])
    assert "NPR" not in text and "Podcast" not in text and len(line_ids) == 2

    store.set_reminder_status(talk["reminders"][0]["id"], "accepted")
    store.resummarize(talk["id"], recorder)
    assert "NPR" not in recorder.seen[1]
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert talk["title"] == "Take 2"
    assert sorted(r["status"] for r in talk["reminders"]) == ["accepted", "suggested"]  # kept, and the new one
    assert all(p["name"] != "Podcast" for p in store.people())


def test_a_whole_podcast_is_still_summarised(store):
    for i, text in enumerate(NPR * 4):
        say(store, i * 0.1, text)
    store.build_conversations(now_ms=T0 + 60 * MIN)
    ids = [uid for (uid,) in store.db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    store.mark_podcast(ids[0], ids[-1])
    recorder = Recorder()
    store.digest_pending(recorder)
    assert "NPR" in recorder.seen[0]  # nothing else was said, so the summary is of the show


def test_saying_a_stretch_is_not_a_podcast_unlabels_it_and_stops_asking(store):
    ids = mixed_day(store)
    store.digest_pending(Recorder())
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert talk["suggest"] and talk["suggest"][0]["first"] == ids[1]
    store.mark_podcast(ids[1], ids[3])
    assert store.mark_podcast(ids[1], ids[3], is_podcast=False) == 3
    (talk,) = store.conversations(T0, T0 + 24 * 60 * MIN)
    assert (talk["podcast_lines"], talk["suggest"]) == (0, [])
    assert store.db.execute("SELECT COUNT(*) FROM speakers WHERE name = 'Podcast'").fetchone() == (0,)
    with pytest.raises(ValueError):
        store.mark_podcast(ids[0], 99999)
