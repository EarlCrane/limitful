"""Reminders as tasks for another system: making them, the outbox, the export and the webhook."""

import csv
import hashlib
import hmac
import io
import json
import sqlite3
import threading
import urllib.error
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from limitful import config, tasks, webhook
from limitful.cli import main
from limitful.forget import forget
from limitful.store import Store

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)
SECRET = "a-long-enough-secret"
HOOK = "https://hooks.invalid/limitful"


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
    store.db.execute("INSERT INTO webhook_queue (event, key, reminder_id, created_ms) VALUES ('star.created', 'k', ?, 0)",
                     (rid,))
    forget(store, T0, T0 + 30_000)
    for table in ("reminders", "reminder_links", "webhook_queue"):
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


def hook(store, *events):
    webhook.save(store, HOOK, SECRET, list(events))


def test_the_webhook_is_off_until_set_and_signs_what_it_sends(store):
    store.add_reminder("Before")
    calls = []
    assert webhook.deliver(store, lambda *a: calls.append(a)) == 0 and calls == []
    hook(store, "reminder.accepted")
    rid = store.add_reminder("After")
    assert webhook.deliver(store, lambda *a: calls.append(a), now_ms=5_000_000_000_000) == 1
    ((url, body, headers),) = calls  # nothing from before it was turned on
    sent = json.loads(body)
    assert url == HOOK and sent["idempotency_key"] == sent["task"]["idempotency_key"] == f"limitful:reminder:{rid}"
    stamp = headers["X-Limitful-Timestamp"]
    assert headers["X-Limitful-Signature"] == "sha256=" + hmac.new(
        SECRET.encode(), stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    assert webhook.deliver(store, lambda *a: calls.append(a), now_ms=6_000_000_000_000) == 0  # once
    assert SECRET not in json.dumps(webhook.status(store))


def test_a_star_tells_the_webhook_once(store):
    hook(store, "star.created")
    say(store, 10, "buy paint")
    press(store, 10, seen=9_000_000_000_000)
    press(store, 40)  # from before the webhook was on
    store.add_star_reminders()
    calls = []
    webhook.deliver(store, lambda *a: calls.append(a), now_ms=9_100_000_000_000)
    assert [json.loads(c[1])["event"] for c in calls] == ["star.created"]


def test_both_events_for_one_star_carry_the_same_key_and_person(store):
    hook(store, "reminder.accepted", "star.created")
    say(store, 10, "Karen wants the paint", 1)
    press(store, 10, seen=9_000_000_000_000)
    store.add_star_reminders()
    calls = []
    webhook.deliver(store, lambda *a: calls.append(a), now_ms=9_100_000_000_000)
    sent = [json.loads(c[1]) for c in calls]
    assert sorted(s["event"] for s in sent) == ["reminder.accepted", "star.created"]
    assert {s["idempotency_key"] for s in sent} == {"limitful:reminder:1"}
    assert len({s["event_id"] for s in sent}) == 2 and sent[0]["task"]["person"] == "Karen"


def test_two_marks_over_the_same_words_make_one_task(store):
    say(store, 10, "buy paint")
    press(store, 9)
    press(store, 10)
    assert store.add_star_reminders() == 1
    (rid,) = store.db.execute("SELECT id FROM reminders").fetchone()
    store.set_reminder_status(rid, "dismissed")
    press(store, 8)  # its partner, arriving late
    assert store.add_star_reminders() == 0 and keys(store) == []


def test_a_failed_send_is_tried_again_later_and_then_given_up(store):
    hook(store, "reminder.accepted")
    store.add_reminder("Task")

    def down(*_a):
        raise OSError("connection refused")

    now = 5_000_000_000_000
    assert webhook.deliver(store, down, now_ms=now) == 0
    assert webhook.deliver(store, down, now_ms=now + 29_000) == 0
    assert store.db.execute("SELECT attempts, next_try_ms FROM webhook_queue").fetchone() == (1, now + 30_000)
    webhook.deliver(store, down, now_ms=now + 30_000)
    assert store.db.execute("SELECT next_try_ms FROM webhook_queue").fetchone()[0] == now + 90_000
    for n in range(20):
        webhook.deliver(store, down, now_ms=now + (n + 1) * 10**8)
    assert webhook.status(store)["failed"] == 1 and "refused" in webhook.status(store)["error"]


def test_only_the_typed_address_is_called(store):
    asked = []

    class Redirects(BaseHTTPRequestHandler):
        def do_POST(self):
            asked.append(self.path)
            self.send_response(302)
            self.send_header("Location", "/elsewhere")
            self.end_headers()

        do_GET = do_POST

        def log_message(self, *a):
            pass

    server = HTTPServer(("127.0.0.1", 0), Redirects)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with pytest.raises(urllib.error.HTTPError):
            webhook.post(f"http://127.0.0.1:{server.server_port}/hook", b"{}", {})
    finally:
        server.shutdown()
        server.server_close()
    assert asked == ["/hook"]


def test_webhook_settings_are_checked_and_turning_it_off_drops_what_waited(store):
    for url, secret, events in (("ftp://x.invalid", SECRET, ["star.created"]), (HOOK, "short", ["star.created"]),
                                (HOOK, SECRET, []), (HOOK, SECRET, ["other"]),
                                ("https://u:p@x.invalid", SECRET, ["star.created"])):
        with pytest.raises(ValueError):
            webhook.save(store, url, secret, events)
    hook(store, "reminder.accepted")
    store.add_reminder("Waiting")
    webhook.save(store, "", None, [])
    assert "webhook" not in config.load() and webhook.status(store)["waiting"] == 0
