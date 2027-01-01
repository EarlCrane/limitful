"""Reminders as tasks for another system: making them, the outbox, the export and upgrades."""

import csv
import io
import json
import sqlite3
from datetime import datetime

import pytest

from limitful import tasks
from limitful.cli import main
from limitful.forget import forget
from limitful.store import Store

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path)
    s.db.execute("INSERT INTO speakers (id, name, voice_sum, lines) VALUES (1, 'Karen', x'00', 1)")
    s.db.execute("INSERT INTO conversations (id, start_ms, end_ms, status, title, summary) "
                 "VALUES (7, ?, ?, 'done', 'Report', '[]')", (T0, T0 + 60_000))
    s.db.commit()
    yield s
    s.close()


def say(store, at, text, speaker=None):
    lid = store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text, speaker_id) "
                           "VALUES ('x', ?, ?, ?, ?)", (T0 + at * 1000, T0 + at * 1000 + 3000, text, speaker)).lastrowid
    store.db.commit()
    return lid


def press(store, at, seen=0):
    store.db.execute("INSERT INTO stars (ts_ms, page_hash, count, kind, raw, created_ms) VALUES (?, x'00', 1, 1, '{}', ?)",
                     (T0 + at * 1000, seen))
    store.db.commit()


def keys(store, system="jira", **more):
    return [item["idempotency_key"] for item in tasks.candidates(store.db, system, **more)["items"]]


def suggested(store, text="Send the template"):
    """A reminder as the summariser makes one."""
    rid = store.db.execute("INSERT INTO reminders (conversation_id, text, created_ms) VALUES (7, ?, ?)",
                           (text, T0)).lastrowid
    store.db.commit()
    return rid


def test_a_reminder_can_be_added_and_bad_ones_are_refused(store):
    line = say(store, 0, "book the room")
    rid = store.add_reminder("  Book  the room ", utterance_id=line)
    row = store.db.execute("SELECT text, status, source, conversation_id FROM reminders WHERE id = ?", (rid,)).fetchone()
    assert row == ("Book the room", "accepted", "manual", 7)  # filed where it was said
    loose = store.add_reminder("Water the plants", source="agent")
    assert [r["from"] for r in store.reminders() if r["id"] == loose] == ["Added by an app"]
    for bad in ({"text": " "}, {"text": "x" * 501}, {"text": "x", "source": "model"}, {"text": "x", "status": "new"},
                {"text": "x", "conversation_id": 99}, {"text": "x", "utterance_id": 999},
                {"text": "x", "source": "star"}, {"text": "x", "star_ts_ms": T0},
                {"text": "x", "source": "star", "star_ts_ms": T0}):
        with pytest.raises(ValueError):
            store.add_reminder(**bad)


def test_accepting_adding_or_starring_puts_one_item_in_the_outbox(store):
    rid = suggested(store)
    assert keys(store) == []  # a suggestion is not a task yet
    store.set_reminder_status(rid, "accepted")
    added = store.add_reminder("Call the plumber", source="agent")
    say(store, 10, "remember to buy paint")
    press(store, 10)
    assert store.add_star_reminders() == 1 and store.add_star_reminders() == 0
    (star_id,) = store.db.execute("SELECT id FROM reminders WHERE source = 'star'").fetchone()
    assert keys(store) == [f"limitful:reminder:{i}" for i in (rid, added, star_id)]
    store.set_reminder_status(rid, "accepted")  # saying it again adds nothing
    assert len(keys(store)) == 3


def test_linking_takes_an_item_out_of_that_system_only_and_can_be_repeated(store):
    rid = store.add_reminder("Call the plumber")
    assert store.link_reminder(rid, "Jira", "PER-312", "https://x.invalid/browse/PER-312") is None
    assert store.link_reminder(rid, "jira", "PER-312") == "PER-312"
    assert store.reminder_links()[rid] == [{"system": "jira", "key": "PER-312", "url": "https://x.invalid/browse/PER-312"}]
    assert keys(store) == [] and keys(store, "google-tasks") == [f"limitful:reminder:{rid}"]
    assert store.link_reminder(rid, "jira", "PER-400") == "PER-312"
    for args in ((99, "jira", "A-1"), (rid, "two words", "A-1"), (rid, "jira", " "),
                 (rid, "jira", "A-1", "javascript:alert(1)"), (rid, "jira", "A-1", "https://me:pw@x.invalid")):
        with pytest.raises(ValueError):
            store.link_reminder(*args)


def test_the_cursor_gives_only_what_became_a_task_since(store):
    old = suggested(store)
    newer = store.add_reminder("Newer")
    first = tasks.candidates(store.db, "jira")
    assert [i["id"] for i in first["items"]] == [newer]
    store.set_reminder_status(old, "accepted")  # an older reminder, kept late, is still new to send
    after = tasks.candidates(store.db, "jira", since=first["cursor"])
    assert [i["id"] for i in after["items"]] == [old]
    assert tasks.candidates(store.db, "jira", since=after["cursor"]) == {
        "system": "jira", "items": [], "cursor": after["cursor"]}
    assert len(keys(store)) == 2  # without a cursor, everything still waiting


def test_dismissed_and_finished_reminders_are_not_sent(store):
    say(store, 10, "buy paint")
    press(store, 10)
    store.add_star_reminders()
    (rid,) = store.db.execute("SELECT id FROM reminders").fetchone()
    for status in ("dismissed", "done"):
        store.set_reminder_status(rid, status)
        assert keys(store) == []


def test_ids_are_never_used_again(store):
    first = store.add_reminder("One")
    store.link_reminder(first, "jira", "A-1")
    store.db.execute("DELETE FROM reminders WHERE id = ?", (first,))
    assert store.add_reminder("Two") > first and store.reminder_links() == {}


def test_an_item_carries_the_words_around_it_and_only_what_was_said(store):
    say(store, 10, "Karen send the report by 2026-12-04", 1)
    press(store, 10)
    store.add_star_reminders()
    (item,) = tasks.candidates(store.db, "jira")["items"]
    assert item["conversation_id"] == 7 and item["conversation_title"] == "Report"
    assert item["source"] == "star" and item["star_time"].startswith("2026-11-13T09:00:10")
    assert item["line_time"].startswith("2026-11-13T09:00:10") and item["line_id"]
    assert item["context"] == ["09:00:10 Karen: Karen send the report by 2026-12-04"]
    assert (item["due"], item["person"]) == ("2026-12-04", "Karen")
    assert tasks.due_date("by Friday, the 3rd") == "" and tasks.due_date("2026-02-30") == ""
    assert tasks.due_date("on December 4th, 2026") == "2026-12-04"
    assert tasks.named_in("Karen and Joe", ["Karen", "Joe"]) == ""


def test_a_star_waits_for_its_words(store):
    now = 10_000_000_000
    press(store, 100, seen=now)
    assert store.add_star_reminders(now) == 0  # its audio may still be on the way
    store.db.execute("INSERT INTO segments (path, start_ms, duration_ms, first_page, last_page) "
                     "VALUES ('a.ogg', ?, 60000, 0, 0)", (T0 + 90_000,))
    assert store.add_star_reminders(now) == 0  # there, but not transcribed
    store.db.execute("INSERT INTO transcriptions VALUES ('a.ogg', 'x', 0)")
    assert store.add_star_reminders(now) == 1  # nothing was said
    assert store.reminders()[0]["text"] == "Starred moment at 09:01 on 2026-11-13"


def test_redoing_summaries_neither_loses_nor_repeats_a_starred_task(store):
    say(store, 10, "buy paint")
    press(store, 10)
    store.add_star_reminders()
    sent = suggested(store, "Already filed")
    store.link_reminder(sent, "jira", "A-1")
    suggested(store, "Only suggested")
    before = keys(store, "google-tasks")
    store.forget_digests()
    store.add_star_reminders()
    assert keys(store, "google-tasks") == before
    assert sorted(r["text"] for r in store.reminders()) == ["Already filed", "buy paint"]


def test_forgetting_a_stretch_takes_its_starred_task_with_it(store):
    say(store, 10, "a private matter")
    press(store, 10)
    store.add_star_reminders()
    (rid,) = store.db.execute("SELECT id FROM reminders").fetchone()
    store.link_reminder(rid, "jira", "A-1")
    forget(store, T0, T0 + 30_000)
    for table in ("reminders", "reminder_links"):
        assert store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_an_older_lifelog_keeps_its_ids_and_what_was_kept_waits(tmp_path):
    db = sqlite3.connect(tmp_path / "pendant.db")
    db.execute("CREATE TABLE reminders (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, text TEXT NOT NULL, "
               "status TEXT NOT NULL DEFAULT 'suggested', created_ms INTEGER NOT NULL)")
    db.executemany("INSERT INTO reminders VALUES (?, 1, ?, ?, 0)", [(3, "Kept", "accepted"), (9, "Maybe", "suggested")])
    db.commit()
    with pytest.raises(ValueError, match="limitful serve"):
        tasks.candidates(db, "jira")  # as a read-only tool finds it
    db.close()
    Store(tmp_path).close()
    store = Store(tmp_path)  # upgrading twice is harmless
    assert keys(store) == ["limitful:reminder:3"]
    assert [r for (r,) in store.db.execute("SELECT id FROM reminders ORDER BY id")] == [3, 9]
    store.set_reminder_status(9, "accepted")
    assert keys(store) == ["limitful:reminder:3", "limitful:reminder:9"]
    assert store.add_reminder("New") == 10
    store.close()


def test_the_export_in_each_format_has_the_same_keys_every_time(store, tmp_path, capfdbinary):
    store.add_reminder("=HYPERLINK(1), buy; paint\\ on December 4, 2026 " + "é" * 100)
    store.close()

    def run(fmt):
        assert main(["tasks", "export", "--data-dir", str(tmp_path), "--system", "jira", "--format", fmt]) == 0
        return capfdbinary.readouterr().out.decode()

    found = json.loads(run("json"))
    assert [i["idempotency_key"] for i in found["items"]] == ["limitful:reminder:1"]
    assert json.loads(run("json")) == found
    (row,) = csv.DictReader(io.StringIO(run("csv"), newline=""))
    assert row["idempotency_key"] == "limitful:reminder:1" and row["text"].startswith("'=")
    ics = run("ics")
    assert ics == run("ics") and ics.startswith("BEGIN:VCALENDAR\r\n") and "BEGIN:VTODO\r\n" in ics
    assert "UID:limitful:reminder:1\r\n" in ics and "DUE;VALUE=DATE:20261204\r\n" in ics
    assert all(len(line.encode()) <= 75 for line in ics.split("\r\n"))
    assert "=HYPERLINK(1)\\, buy\\; paint\\\\" in ics.replace("\r\n ", "")


def test_two_marks_over_the_same_words_make_one_task(store):
    say(store, 10, "buy paint")
    press(store, 9)
    press(store, 10)
    assert store.add_star_reminders() == 1
    (rid,) = store.db.execute("SELECT id FROM reminders").fetchone()
    store.set_reminder_status(rid, "dismissed")
    press(store, 8)  # its partner, arriving late
    assert store.add_star_reminders() == 0 and keys(store) == []


# The schema the webhook added to a database, as it was created.
WEBHOOK_SCHEMA = """
CREATE TABLE webhook_queue (id INTEGER PRIMARY KEY, event TEXT NOT NULL, key TEXT NOT NULL, reminder_id INTEGER,
    star_ts_ms INTEGER, created_ms INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    next_try_ms INTEGER NOT NULL DEFAULT 0, sent_ms INTEGER, error TEXT, UNIQUE (event, key));
INSERT INTO counters VALUES ('webhook_accepted', 1), ('webhook_star_since', 1);
CREATE TRIGGER reminders_hook_new AFTER INSERT ON reminders
WHEN NEW.status = 'accepted' AND (SELECT value FROM counters WHERE name = 'webhook_accepted') = 1
BEGIN
    INSERT OR IGNORE INTO webhook_queue (event, key, reminder_id, created_ms)
    VALUES ('reminder.accepted', 'limitful:reminder:' || NEW.id, NEW.id, 0);
END;
CREATE TRIGGER reminders_hook_kept AFTER UPDATE OF status ON reminders
WHEN NEW.status = 'accepted' AND OLD.status != 'accepted'
     AND (SELECT value FROM counters WHERE name = 'webhook_accepted') = 1
BEGIN
    INSERT OR IGNORE INTO webhook_queue (event, key, reminder_id, created_ms)
    VALUES ('reminder.accepted', 'limitful:reminder:' || NEW.id, NEW.id, 0);
END;
DROP TRIGGER reminders_gone;
CREATE TRIGGER reminders_gone AFTER DELETE ON reminders
BEGIN
    DELETE FROM reminder_links WHERE reminder_id = OLD.id;
    DELETE FROM webhook_queue WHERE reminder_id = OLD.id;
END;
"""


def test_upgrading_drops_what_the_webhook_left_in_a_database(tmp_path):
    old = Store(tmp_path)
    old.db.executescript(WEBHOOK_SCHEMA)
    first = old.add_reminder("Queued")
    old.link_reminder(first, "jira", "A-1")
    assert old.db.execute("SELECT COUNT(*) FROM webhook_queue").fetchone() == (1,)
    old.close()

    Store(tmp_path).close()
    store = Store(tmp_path)  # upgrading twice is harmless
    assert store.db.execute("SELECT name FROM sqlite_master WHERE sql LIKE '%webhook%'").fetchall() == []
    assert [n for (n,) in store.db.execute("SELECT name FROM counters")] == ["task_seq"]
    assert keys(store, "google-tasks") == [f"limitful:reminder:{first}"] and keys(store) == []
    second = store.add_reminder("After", status="suggested")  # every trigger still runs
    store.set_reminder_status(second, "accepted")
    assert keys(store) == [f"limitful:reminder:{second}"]
    store.db.execute("DELETE FROM reminders WHERE id = ?", (first,))
    assert store.reminder_links() == {}
    store.close()
