"""Handing reminders to another task system, without knowing anything about it.

Limitful holds no third-party client, credential or token. Whatever files the
task (an agent over MCP, a script over HTTP) reads the *outbox* of reminders
that are not yet in its system, creates them there, and says so with a link.
That link is the acknowledgement. Delivery is at least once, so a consumer
dedupes on "idempotency_key", which never changes and is never reused.
"""

from __future__ import annotations

import csv
import io
import json
import re
import sqlite3
from datetime import date, datetime, timezone

from .store import _TO_SEND, clean_system, star_context

MAX_ITEMS = 500
_MONTHS = ("january", "february", "march", "april", "may", "june", "july", "august", "september",
           "october", "november", "december")


def idempotency_key(reminder_id: int) -> str:
    return f"limitful:reminder:{reminder_id}"


def _local(ms: int | None) -> str:
    """A time as ISO 8601 with its offset, or empty."""
    return "" if ms is None else datetime.fromtimestamp(ms / 1000).astimezone().isoformat(timespec="seconds")


def due_date(text: str) -> str:
    """A calendar date the words state in full, as YYYY-MM-DD. "Friday" or "the 3rd" would be a guess."""
    found = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", text)
    parts = tuple(map(int, found.groups())) if found else None
    if parts is None:
        months = "|".join(_MONTHS)
        found = re.search(rf"\b({months}) (\d{{1,2}})(?:st|nd|rd|th)?,? (\d{{4}})\b", text, re.IGNORECASE)
        if found:
            parts = (int(found[3]), _MONTHS.index(found[1].lower()) + 1, int(found[2]))
    try:
        return date(*parts).isoformat() if parts else ""
    except ValueError:
        return ""


def named_in(text: str, names: list[str]) -> str:
    """The one person named in the words, of those the owner has named; empty if none or several."""
    found = [n for n in names if re.search(rf"(?<!\w){re.escape(n)}(?!\w)", text, re.IGNORECASE)]
    return found[0] if len(found) == 1 else ""


def candidates(db: sqlite3.Connection, system: str, since: int = 0, limit: int = 100) -> dict:
    """Reminders not yet in `system`, oldest to become a task first: {"system", "items", "cursor"}.

    `since` is a "cursor" from before: only what became a task after it. Without
    it, everything still waiting. Raises ValueError for a bad system name or a
    Lifelog not yet brought up to date (opened read-only).
    """
    system = clean_system(system)
    limit = max(1, min(limit, MAX_ITEMS))
    try:
        rows = db.execute(
            "SELECT r.id, r.seq, r.text, r.status, r.source, r.conversation_id, c.title, r.utterance_id, "
            "r.star_ts_ms, r.created_ms FROM reminders r LEFT JOIN conversations c ON c.id = r.conversation_id "
            f"WHERE {_TO_SEND.format(r='r')} AND r.seq > ? AND NOT EXISTS "
            "(SELECT 1 FROM reminder_links l WHERE l.reminder_id = r.id AND l.system = ?) "
            "ORDER BY r.seq LIMIT ?", (since, system, limit)).fetchall()
    except sqlite3.OperationalError as err:
        if "no such" not in str(err):
            raise
        raise ValueError("this Lifelog is from before tasks; open it with `limitful serve` once") from None
    names = _names(db)
    return {"system": system, "items": [_item(db, row, names) for row in rows],
            "cursor": rows[-1][1] if rows else since}


def _names(db: sqlite3.Connection) -> list[str]:
    """The people the owner has named."""
    return [n for (n,) in db.execute(
        "SELECT name FROM speakers WHERE name NOT LIKE 'Speaker %' AND name NOT IN ('Podcast', 'Someone else')")]


def candidate(db: sqlite3.Connection, reminder_id: int) -> dict | None:
    """One reminder as an outbox item, whatever its status or links."""
    row = db.execute(
        "SELECT r.id, r.seq, r.text, r.status, r.source, r.conversation_id, c.title, r.utterance_id, "
        "r.star_ts_ms, r.created_ms FROM reminders r LEFT JOIN conversations c ON c.id = r.conversation_id "
        "WHERE r.id = ?", (reminder_id,)).fetchone()
    return _item(db, row, _names(db)) if row else None


def _item(db: sqlite3.Connection, row: tuple, names: list[str]) -> dict:
    rid, seq, text, status, source, cid, title, line_id, star_ts, _created = row
    line = db.execute("SELECT start_ms FROM utterances WHERE id = ?", (line_id,)).fetchone() if line_id else None
    at = star_ts if star_ts is not None else line[0] if line else None
    window = []
    if at is not None:
        context = star_context(db, at)
        ids = [u["id"] for u in context["lines"]]
        who = dict(db.execute(
            "SELECT u.id, COALESCE(s.name, 'Speaker ' || NULLIF(u.source_speaker, '')) FROM utterances u "
            f"LEFT JOIN speakers s ON s.id = u.speaker_id WHERE u.id IN ({','.join('?' * len(ids))})", ids))
        window = [f"{datetime.fromtimestamp(u['start'] / 1000):%H:%M:%S} "
                  + (f"{who[u['id']]}: " if who.get(u["id"]) else "") + u["text"] for u in context["lines"]]
        if star_ts is not None and context["line"] is not None:  # transcribing again renumbers lines
            line_id = context["line"]
            line = (context["at"],)
    return {
        "idempotency_key": idempotency_key(rid), "id": rid, "cursor": seq, "text": text, "status": status,
        "source": source or "conversation", "conversation_id": cid, "conversation_title": title or "",
        "line_id": line_id if line else None, "line_time": _local(line[0]) if line else "",
        "star_time": _local(star_ts), "context": window,
        "due": due_date(text), "person": named_in(text, names),
    }


# --- plain files ---------------------------------------------------------------------

FORMATS = ("json", "csv", "ics")
_COLUMNS = ("idempotency_key", "text", "status", "source", "due", "person", "conversation_id",
            "conversation_title", "line_id", "line_time", "star_time", "context")


def export(found: dict, created: dict[int, int], fmt: str) -> str:
    """An outbox page as a file's text. `created` is {reminder id: created_ms}."""
    if fmt == "json":
        return json.dumps(found, indent=2, ensure_ascii=False) + "\n"
    if fmt == "csv":
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(_COLUMNS)
        for item in found["items"]:
            writer.writerow([_cell("\n".join(item[c]) if c == "context" else item[c]) for c in _COLUMNS])
        return out.getvalue()
    if fmt == "ics":
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Limitful//Tasks//EN"]
        for item in found["items"]:
            stamp = datetime.fromtimestamp(created[item["id"]] / 1000, timezone.utc)
            about = [f"From: {item['conversation_title']}"] if item["conversation_title"] else []
            lines += ["BEGIN:VTODO", f"UID:{item['idempotency_key']}", f"DTSTAMP:{stamp:%Y%m%dT%H%M%SZ}",
                      f"SUMMARY:{_escape(item['text'])}"]
            if about or item["context"]:
                lines.append("DESCRIPTION:" + _escape("\n".join(about + item["context"])))
            if item["due"]:
                lines.append(f"DUE;VALUE=DATE:{item['due'].replace('-', '')}")
            lines += ["STATUS:NEEDS-ACTION", "END:VTODO"]
        lines.append("END:VCALENDAR")
        return "".join(_fold(line) + "\r\n" for line in lines)
    raise ValueError(f"format must be one of {', '.join(FORMATS)}")


def _cell(value: object) -> object:
    """Speech is not to run as a spreadsheet formula."""
    if value is None:
        return ""
    return f"'{value}" if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def _escape(text: str) -> str:
    return (text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
            .replace("\r", "").replace("\n", "\\n"))


def _fold(line: str) -> str:
    """Lines of an .ics file are at most 75 octets; the rest goes on, indented by one space."""
    out, size = [], 0
    for char in line:
        width = len(char.encode())
        if size + width > 75:
            out.append("\r\n ")
            size = 1
        out.append(char)
        size += width
    return "".join(out)
