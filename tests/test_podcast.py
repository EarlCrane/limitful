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
