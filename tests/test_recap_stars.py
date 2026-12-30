"""Starred moments in the day's recap."""

import hashlib
import json
import sqlite3
from datetime import datetime

import pytest

from limitful.digest import DAY_SCHEMA, ClaudeSummarizer, OllamaSummarizer, clean_day
from limitful.mcp_server import _saved_recap
from limitful.store import Store

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)
DAY = "2026-11-13"
LATER = "2099-01-01"


class Recapper:
    name = "recapper"

    def __init__(self, *starred):
        self.starred = list(starred)
        self.days = []

    def recap(self, day):
        self.days.append(day)
        reply = {"headline": "A day", "points": ["A thread."]}
        if self.starred:
            reply["starred"] = self.starred
        return clean_day(reply)


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path)
    for minute in (0, 30):
        s.db.execute(
            "INSERT INTO conversations (start_ms, end_ms, status, title, summary) VALUES (?, ?, 'done', ?, '[]')",
            (T0 + minute * 60_000, T0 + minute * 60_000 + 60_000, f"Talk at {minute}"))
    s.db.commit()
    yield s
    s.close()


def say(store, at, text):
    """A line `at` seconds after T0. Returns its id."""
    lid = store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES ('x', ?, ?, ?)",
                           (T0 + at * 1000, T0 + at * 1000 + 3000, text)).lastrowid
    store.db.commit()
    return lid


def press(store, at_ms):
    store.db.execute("INSERT INTO stars (ts_ms, page_hash, count, kind, raw, created_ms) VALUES (?, x'00', 1, 1, '{}', 0)",
                     (T0 + at_ms,))
    store.db.commit()


def entry(time, gist="Gist.", kind="todo", line_id=0):
    return {"time": time, "line_id": line_id, "gist": gist, "kind": kind}


def test_the_material_marks_each_star_with_the_words_around_it(store):
    say(store, 90, "too early")
    first = say(store, 98, "buy the paint")
    say(store, 125, "too late")
    press(store, 100_000)
    text, _signature, _count = store.day_material(DAY)
    assert f"[STARRED 09:01:40] (line {first})\nbuy the paint" in text
    assert "too early" not in text and "too late" not in text
    assert text.index("Talk at 0") < text.index("[STARRED") < text.index("Talk at 30")


def test_the_reply_is_coerced_safely():
    assert "starred" not in DAY_SCHEMA["required"]
    for junk in (None, "x", 3, {}, [], [1, {"time": 1, "gist": "a"}, {"time": "t", "gist": " "}]):
        assert "starred" not in clean_day({"headline": "H", "points": [], "starred": junk})
    cleaned = clean_day({"headline": "H", "points": [], "starred": [
        {"time": " 09:00:01 ", "gist": " a\n gist ", "kind": "urgent", "line_id": True}]})
    assert cleaned["starred"] == [{"time": "09:00:01", "line_id": None, "gist": "a gist", "kind": "other"}]


def test_ollama_is_asked_for_starred_moments_and_its_reply_checked(monkeypatch):
    asked = []
    engine = OllamaSummarizer()
    monkeypatch.setattr(engine, "_ask", lambda system, content: asked.append(system) or {
        "headline": "H", "points": [], "starred": [entry("09:00:01"), "junk"]})
    assert [s["time"] for s in engine.recap("day")["starred"]] == ["09:00:01"]
    assert '"starred"' in asked[0] and "[STARRED" in asked[0]


def test_claude_is_asked_with_the_schema_and_its_reply_checked(monkeypatch):
    asked = []
    engine = ClaudeSummarizer.__new__(ClaudeSummarizer)  # no client, no credentials
    monkeypatch.setattr(engine, "_ask", lambda system, schema, content, task: asked.append(schema) or {
        "headline": "H", "points": [], "starred": [entry("09:00:01"), {"time": "x"}]})
    assert [s["time"] for s in engine.recap("day")["starred"]] == ["09:00:01"]
    assert asked[0]["properties"]["starred"]["items"]["required"] == ["time", "line_id", "gist", "kind"]


def test_every_star_has_exactly_one_entry_whatever_the_model_answered(store):
    line = say(store, 100, "call the plumber " + "and then " * 40)
    press(store, 100_000)
    press(store, 100_400)  # the same second
    press(store, 2000_000)  # nothing said here
    say(store, 3000, "the garden")
    press(store, 3000_000)
    engine = Recapper(entry("09:01:40", "Call the plumber."), entry("09:01:40", "Call again."),
                      entry("09:01:40", "A third for two stars."), entry("12:00:00", "Invented."))
    starred = store.recap_day(DAY, engine)["starred"]
    assert [s["time"] for s in starred] == ["09:01:40", "09:01:40", "09:33:20", "09:50:00"]
    assert [s["gist"] for s in starred[:2]] == ["Call the plumber.", "Call again."]
    assert [s["line_id"] for s in starred[:3]] == [line, line, None]
    assert (starred[2]["kind"], starred[2]["gist"]) == ("other", "No words were transcribed around this star.")
    assert (starred[3]["kind"], starred[3]["gist"]) == ("important", "the garden")
    assert "[STARRED 09:01:40 (2)]" in engine.days[0]


def test_an_omitted_star_keeps_its_words_trimmed(store):
    say(store, 96, "earlier talk " * 60)
    say(store, 100, "call the plumber " + "word " * 200)
    press(store, 100_000)
    (only,) = store.recap_day(DAY, Recapper())["starred"]
    assert only["gist"].startswith("call the plumber")  # what was starred is not cut away
    assert only["gist"].endswith("…") and len(only["gist"]) <= 601


def test_a_new_or_removed_star_makes_the_recap_due_again(store):
    say(store, 100, "call the plumber")
    engine = Recapper()
    assert store.recap_pending(engine, today=LATER) == 1
    press(store, 100_000)  # it arrived after the conversations were summarised
    assert store.day_recap(DAY)["stale"] and store.days_to_recap(today=LATER) == [DAY]
    assert store.recap_pending(engine, today=LATER) == 1
    assert store.days_to_recap(today=LATER) == [] and store.day_recap(DAY)["starred"]
    store.db.execute("DELETE FROM stars")
    assert store.days_to_recap(today=LATER) == [DAY]
    store.recap_pending(engine, today=LATER)
    assert "starred" not in store.day_recap(DAY)


def test_words_that_arrive_after_the_star_make_the_recap_due_again(store):
    press(store, 100_000)
    store.recap_day(DAY, Recapper())
    assert not store.day_recap(DAY)["stale"]
    say(store, 100, "call the plumber")
    assert store.day_recap(DAY)["stale"]


def test_a_day_without_stars_is_as_it_was(store):
    rows = store.db.execute("SELECT id, title, summary FROM conversations ORDER BY start_ms").fetchall()
    text, signature, count = store.day_material(DAY)
    assert signature == hashlib.sha256(json.dumps(rows).encode()).hexdigest()[:16]
    assert text == "09:00, 1 min: Talk at 0\n\n09:30, 1 min: Talk at 30" and count == 2
    # A star the model made up is not kept either.
    recap = store.recap_day(DAY, Recapper(entry("09:00:00")))
    assert set(recap) == {"headline", "points", "made", "stale"}
    assert "Starred" not in "\n".join(store._transcript_lines(DAY))


def test_a_recap_from_before_stars_still_reads(tmp_path):
    db = sqlite3.connect(tmp_path / "pendant.db")
    db.execute("CREATE TABLE day_recaps (day TEXT PRIMARY KEY, headline TEXT NOT NULL, points TEXT NOT NULL, "
               "engine TEXT NOT NULL, signature TEXT NOT NULL, made_ms INTEGER NOT NULL)")
    db.execute("INSERT INTO day_recaps VALUES (?, 'Old', '[\"Point.\"]', 'x', 'x', 0)", (DAY,))
    db.commit()
    assert _saved_recap(db, DAY) == (("Old", '["Point."]'), [])  # as read-only tools find it
    db.close()
    store = Store(tmp_path)  # adds the column
    recap = store.day_recap(DAY)
    assert (recap["headline"], recap["points"]) == ("Old", ["Point."]) and "starred" not in recap
    store.close()


def test_the_markdown_copy_lists_starred_moments(store):
    say(store, 100, "call the plumber")
    press(store, 100_000)
    store.recap_day(DAY, Recapper(entry("09:01:40", "Call the plumber.")))
    assert "- **09:01:40** Call the plumber." in store._transcript_lines(DAY)
