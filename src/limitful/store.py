"""Local storage: raw flash pages in SQLite, audio exported as Ogg Opus files.

Raw page bytes are the source of truth. Audio files are derived from them, so a
bug in audio extraction can be fixed and the export re-run without the pendant.

Pages are identified by a hash of their content, not by their index: the
pendant restarts its page and session counters from zero when it is reset
(entering pairing mode does this), so an index can be reused for new audio.
"""

from __future__ import annotations

import bisect
import hashlib
import json
import re
import sqlite3
import time
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Callable
from urllib.parse import urlsplit

if TYPE_CHECKING:
    import numpy as np
    from .turns import Diarizer

from . import podcast
from .digest import DigestDeclined, Summarizer
from .events import Event
from .events import best as best_event
from .events import describe as describe_event
from .events import hints as event_hints
from .ogg import packet_samples, write_ogg_opus
from .protocol import MIN_VALID_TIMESTAMP_MS, FlashPage, Mark, extract_marks, extract_opus_frames
from .speakers import (ENROL_MIN_PIECES, ENROL_PIECE_MS, MATCH_THRESHOLD, MAX_FINGERPRINT_MS, MIN_FINGERPRINTS,
                       MIN_SPEAKER_MS,
                       SAMPLE_RATE, SOMEONE_ELSE, VOICE_MATCH, VOICE_OTHER, Embedder,
                       LEARN_LINES_PER_PERSON, MIN_LEARN_LINES)
from .transcribe import Transcriber
from .turns import TURN_CLIP_MS, TURN_MIN_OVERLAP_S, overlap_seconds

# A jump this large between consecutive pages starts a new audio file.
SEGMENT_GAP_MS = 3000

_SCHEMA = """
CREATE TABLE IF NOT EXISTS pages (
    id           INTEGER PRIMARY KEY,   -- arrival order = recording order
    hash         BLOB    NOT NULL UNIQUE,
    session      INTEGER NOT NULL,
    idx          INTEGER NOT NULL,
    timestamp_ms INTEGER NOT NULL,      -- pendant clock; not valid until it is set
    uptime_ms    INTEGER NOT NULL,      -- time since the pendant booted
    received_ms  INTEGER NOT NULL,
    raw          BLOB    NOT NULL,
    exported     INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS segments (
    path        TEXT PRIMARY KEY,
    start_ms    INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    first_page  INTEGER NOT NULL,
    last_page   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transcriptions (
    segment        TEXT PRIMARY KEY,    -- segments.path
    engine         TEXT NOT NULL,
    transcribed_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS utterances (
    id       INTEGER PRIMARY KEY,
    segment  TEXT    NOT NULL,          -- segments.path
    start_ms INTEGER NOT NULL,          -- wall-clock time
    end_ms   INTEGER NOT NULL,
    text     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS utterances_start ON utterances (start_ms);
CREATE TABLE IF NOT EXISTS speakers (
    id        INTEGER PRIMARY KEY,
    name      TEXT    NOT NULL,
    voice_sum BLOB    NOT NULL,         -- no longer read; kept so older databases still open
    lines     INTEGER NOT NULL          -- likewise
);
CREATE TABLE IF NOT EXISTS voice_samples (
    speaker_id INTEGER NOT NULL,        -- speakers.id of an enrolled voice
    embedding  BLOB    NOT NULL,        -- one piece of enrolment speech, float32
    made_ms    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS imports (
    key TEXT PRIMARY KEY               -- one row per imported file, so imports can be re-run
);
CREATE TABLE IF NOT EXISTS conversations (
    id       INTEGER PRIMARY KEY,
    start_ms INTEGER NOT NULL,
    end_ms   INTEGER NOT NULL,
    status   TEXT    NOT NULL,          -- pending, done, short (too little said), skipped
    title    TEXT,
    summary  TEXT,                      -- JSON list of sentences
    engine   TEXT
);
CREATE INDEX IF NOT EXISTS conversations_start ON conversations (start_ms);
CREATE TABLE IF NOT EXISTS sections (
    id              INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL,
    start_ms        INTEGER NOT NULL,   -- the first line under this heading
    level           INTEGER NOT NULL,   -- 2 for a section, 3 for a subsection
    title           TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS sections_conversation ON sections (conversation_id);
CREATE TABLE IF NOT EXISTS pauses (  -- stretches that are not kept: see _not_wanted
    id       INTEGER PRIMARY KEY,
    start_ms INTEGER NOT NULL,
    end_ms   INTEGER
);
CREATE TABLE IF NOT EXISTS chats (
    id         INTEGER PRIMARY KEY,
    title      TEXT    NOT NULL,        -- the first question, shortened
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
    id         INTEGER PRIMARY KEY,
    chat_id    INTEGER NOT NULL,
    role       TEXT    NOT NULL,        -- user or assistant
    content    TEXT    NOT NULL,
    lines      TEXT,                    -- JSON: where each cited line is, for an answer
    created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages (chat_id);
CREATE TABLE IF NOT EXISTS day_recaps (
    day       TEXT PRIMARY KEY,            -- local date, YYYY-MM-DD
    headline  TEXT NOT NULL,
    points    TEXT NOT NULL,               -- JSON list
    engine    TEXT NOT NULL,
    signature TEXT NOT NULL,               -- of the conversations and stars it was written from
    made_ms   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS added (
    path   TEXT PRIMARY KEY,           -- segments.path of a recording made elsewhere
    name   TEXT NOT NULL,              -- its file name, or the title it had in Voice Memos
    source TEXT NOT NULL,              -- file or voicememos
    key    TEXT NOT NULL               -- imports.key: what stops it being added twice
);
CREATE TABLE IF NOT EXISTS reminders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,  -- never reused: it names the task outside
    conversation_id INTEGER,                            -- NULL when it belongs to none (yet)
    text            TEXT    NOT NULL,
    status          TEXT    NOT NULL DEFAULT 'suggested',  -- suggested, accepted, done, dismissed
    created_ms      INTEGER NOT NULL,
    utterance_id    INTEGER,
    source          TEXT,                   -- manual, star or agent; NULL if a model or an import found it
    star_ts_ms      INTEGER,                -- the starred moment it was made from
    seq             INTEGER                 -- when it last became a task to send; see _TASK_SCHEMA
);
CREATE TABLE IF NOT EXISTS reminder_links (
    reminder_id INTEGER NOT NULL,
    system      TEXT    NOT NULL,           -- jira, google-tasks...
    key         TEXT    NOT NULL,           -- what that system calls it, such as PER-312
    url         TEXT    NOT NULL,
    created_ms  INTEGER NOT NULL,
    UNIQUE (reminder_id, system)
);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT OR IGNORE INTO counters VALUES ('task_seq', 0), ('webhook_accepted', 0), ('webhook_star_since', 0);
CREATE TABLE IF NOT EXISTS webhook_queue (     -- ids only: what is sent is read when it is sent
    id          INTEGER PRIMARY KEY,
    event       TEXT    NOT NULL,           -- reminder.accepted or star.created
    key         TEXT    NOT NULL,
    reminder_id INTEGER,
    star_ts_ms  INTEGER,
    created_ms  INTEGER NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    next_try_ms INTEGER NOT NULL DEFAULT 0,
    sent_ms     INTEGER,
    error       TEXT,
    UNIQUE (event, key)
);
CREATE TABLE IF NOT EXISTS events (
    id       INTEGER PRIMARY KEY,      -- a copy of the calendar, replaced at every refresh
    start_ms INTEGER NOT NULL,
    end_ms   INTEGER NOT NULL,
    title    TEXT    NOT NULL,
    location TEXT    NOT NULL,
    people   TEXT    NOT NULL           -- JSON list of the names invited
);
CREATE INDEX IF NOT EXISTS events_start ON events (start_ms);
CREATE TABLE IF NOT EXISTS stars (
    id         INTEGER PRIMARY KEY,   -- moments marked with the pendant's button
    ts_ms      INTEGER NOT NULL UNIQUE,
    page_hash  BLOB    NOT NULL,      -- pages.hash of the page it came in
    count      INTEGER NOT NULL,      -- the pendant's counter (a guess, see protocol.py)
    kind       INTEGER NOT NULL,      -- likewise
    raw        TEXT    NOT NULL,      -- JSON: every field of the mark, as received
    created_ms INTEGER NOT NULL
);
"""

# A silence this long ends a conversation.
CONVERSATION_GAP_MS = 5 * 60 * 1000
# Conversations with fewer words than this are not worth summarising.
MIN_DIGEST_WORDS = 25
# A day needs this many summarised conversations before a recap says anything new.
MIN_RECAP_CONVERSATIONS = 2
REMINDER_STATUSES = ("suggested", "accepted", "done", "dismissed")
REMINDER_SOURCES = ("manual", "star", "agent")
MAX_REMINDER_TEXT = 500
# A star's words are waited for this long, at most, before it becomes a reminder without them.
STAR_WAIT_MS = 60 * 60 * 1000
STAR_BACKLOG_WAIT_MS = 24 * 60 * 60 * 1000  # while audio around it is still to be transcribed

# Whether a reminder is a task to hand on: kept, or made by the owner or their agent and not yet dealt with.
_TO_SEND = ("({r}.status = 'accepted' OR ({r}.status = 'suggested' AND COALESCE({r}.source, '') IN ('star', 'agent')))")

# Triggers, so that every path that writes a reminder is covered. `seq` is the outbox's cursor.
_TASK_SCHEMA = f"""
CREATE UNIQUE INDEX IF NOT EXISTS reminders_star ON reminders (star_ts_ms);
CREATE TRIGGER IF NOT EXISTS reminders_new_task AFTER INSERT ON reminders WHEN {_TO_SEND.format(r="NEW")}
BEGIN
    UPDATE counters SET value = value + 1 WHERE name = 'task_seq';
    UPDATE reminders SET seq = (SELECT value FROM counters WHERE name = 'task_seq') WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS reminders_now_task AFTER UPDATE OF status ON reminders
WHEN {_TO_SEND.format(r="NEW")} AND NOT {_TO_SEND.format(r="OLD")}
BEGIN
    UPDATE counters SET value = value + 1 WHERE name = 'task_seq';
    UPDATE reminders SET seq = (SELECT value FROM counters WHERE name = 'task_seq') WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS reminders_hook_new AFTER INSERT ON reminders
WHEN NEW.status = 'accepted' AND (SELECT value FROM counters WHERE name = 'webhook_accepted') = 1
BEGIN
    INSERT OR IGNORE INTO webhook_queue (event, key, reminder_id, created_ms)
    VALUES ('reminder.accepted', 'limitful:reminder:' || NEW.id, NEW.id, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;
CREATE TRIGGER IF NOT EXISTS reminders_hook_kept AFTER UPDATE OF status ON reminders
WHEN NEW.status = 'accepted' AND OLD.status != 'accepted'
     AND (SELECT value FROM counters WHERE name = 'webhook_accepted') = 1
BEGIN
    INSERT OR IGNORE INTO webhook_queue (event, key, reminder_id, created_ms)
    VALUES ('reminder.accepted', 'limitful:reminder:' || NEW.id, NEW.id, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
END;
CREATE TRIGGER IF NOT EXISTS reminders_gone AFTER DELETE ON reminders
BEGIN
    DELETE FROM reminder_links WHERE reminder_id = OLD.id;
    DELETE FROM webhook_queue WHERE reminder_id = OLD.id;
END;
"""

# Columns added after the first release; applied to existing databases on open.
_MIGRATIONS = [
    ("day_recaps", "starred", "TEXT"),         # JSON list of the starred moments; NULL if there were none
    ("utterances", "embedding", "BLOB"),       # voice fingerprint, float32
    ("utterances", "speaker_id", "INTEGER"),
    ("utterances", "source", "TEXT"),          # imported conversation this line came from
    ("utterances", "source_speaker", "TEXT"),  # that import's own label for who spoke
    ("reminders", "utterance_id", "INTEGER"),  # the line a reminder came from, when known
    ("utterances", "orig_start_ms", "INTEGER"),  # an imported line's own timestamp, once re-timed
    ("segments", "retimed", "INTEGER"),          # 1 once its imported lines have been re-timed
    ("conversations", "source", "TEXT"),         # the import it came from, once known
    ("sections", "orig_start_ms", "INTEGER"),    # a heading's own position, once re-timed
    # Which lines share a set of per-conversation speaker numbers: an imported
    # conversation, or one request to a hosted transcription service.
    ("utterances", "speaker_group", "TEXT"),
    # A conversation's notes, once written: JSON [{"text", "line": utterance id or null}].
    ("conversations", "notes", "TEXT"),
    ("events", "source", "TEXT"),  # which calendar it came from: link or google
    # 1 when a line's speaker came from comparing it with an enrolled voice, so
    # those labels can be redone; a label given by hand is never touched.
    ("utterances", "by_voice", "INTEGER"),
    # talk, podcast or mixed (some of each); NULL until labelled. kind_by says who
    # labelled it: the summariser ("ai") or the person ("you").
    ("conversations", "kind", "TEXT"),
    ("conversations", "kind_by", "TEXT"),
    # 1 when the person said a suggested podcast stretch holding this line was not one.
    ("utterances", "not_podcast", "INTEGER"),
    # A voice sample learned from a line named by hand (NULL: a piece of an
    # enrolment recording), and the day it was said, so a check never compares
    # a line with a voice learned on the same day.
    ("voice_samples", "utterance_id", "INTEGER"),
    ("voice_samples", "day", "TEXT"),
    # Speaker turns (see turns.py): the voice of the turn a line falls in, kept so
    # labels can be redone without the audio, and 1 once the line has been looked at.
    ("utterances", "turn_embedding", "BLOB"),
    ("utterances", "turn_tried", "INTEGER"),
]

# A hosted service's speaker numbers only hold within one request, so recordings
# are sent a conversation at a time. This caps how much goes in one request.
SESSION_MAX_MS = 3 * 60 * 60 * 1000

# Imported timestamps are rounded to the second and run about a second late.
# Re-timing looks for each line's words in a local transcript of the same audio.
RETIME_MIN_WORDS = 4       # shorter lines cannot be located reliably on their own
RETIME_MATCH = 0.75        # how alike the words must be to count as found
RETIME_WINDOW_S = 10.0     # how far from its timestamp a line may really be
RETIME_TYPICAL_LATE_S = 1.0  # imported timestamps run about this late (measured)


def _plain_words(text: str) -> list[str]:
    return "".join(ch.lower() if ch.isalnum() or ch == "'" else " " for ch in text).split()


def locate_lines(lines: list[tuple[float, str]], words: list[tuple[float, str]]) -> list[float | None]:
    """Where each line (its claimed second, its text) really starts, given the
    words heard in the recording and when. None where it could not be found."""
    import bisect
    import difflib

    heard = [(at, plain[0]) for at, word in words for plain in [_plain_words(word)] if plain]
    times = [at for at, _ in heard]
    found: list[float | None] = []
    for claimed, text in lines:
        want = _plain_words(text)
        candidates: list[tuple[float, float]] = []  # (how alike, when)
        if len(want) >= RETIME_MIN_WORDS:
            lo = bisect.bisect_left(times, claimed - RETIME_WINDOW_S)
            hi = bisect.bisect_right(times, claimed + RETIME_WINDOW_S)
            for i in range(lo, hi):
                got = [w for _, w in heard[i : i + len(want)]]
                candidates.append(
                    (difflib.SequenceMatcher(None, want, got, autojunk=False).ratio(), heard[i][0]))
        top = max((score for score, _at in candidates), default=0.0)
        if top < RETIME_MATCH:
            found.append(None)
            continue
        # Several places can match about equally (a repeated phrase, or the same
        # words one position along). Take the one nearest where the line is
        # expected: taking the first skews every correction early.
        expected = claimed - RETIME_TYPICAL_LATE_S
        close = [at for score, at in candidates if score >= top - 0.05]
        found.append(min(close, key=lambda at: abs(at - expected)))
    return found

_COMMON_WORDS = frozenset("""
a about after again all also an and any are as ask at be been before but buy by call can check
could did do does don for from get go going got had has have he her here him his how i if in
into is it its just know let like look make me more my need no not now of on one or our out
over said say see she should so some take tell than that the their them then there these they
thing things think this to too try up us very want was we well were what when where which
who why will with would yeah you your
""".split())


def _stems(text: str) -> set[str]:
    """Content words of a phrase, cut to a rough stem so "spraying" meets "spray"."""
    words = "".join(ch.lower() if ch.isalnum() else " " for ch in text).split()
    return {w[:5] for w in words if len(w) >= 3 and w not in _COMMON_WORDS}


def best_matching_line(phrase: str, lines: list[tuple[int, str]]) -> int | None:
    """The id of the line a reminder most plausibly came from, or None if unclear.

    Words that are rare in the conversation count for more. A match needs two
    shared content words, or one that appears in a single line only.
    """
    import math

    wanted = _stems(phrase)
    if not wanted or not lines:
        return None
    stems = [(line_id, _stems(text)) for line_id, text in lines]
    seen: dict[str, int] = {}
    for _id, found in stems:
        for stem in found:
            seen[stem] = seen.get(stem, 0) + 1
    best, best_score = None, 0.0
    for line_id, found in stems:
        shared = wanted & found
        if not shared:
            continue
        if len(shared) < 2 and not any(seen[stem] == 1 and len(stem) >= 5 for stem in shared):
            continue
        score = sum(math.log(1 + len(lines) / seen[stem]) for stem in shared)
        if score > best_score:
            best, best_score = line_id, score
    return best

# Too short to hold a word; Whisper only produces noise on these.
MIN_TRANSCRIBE_MS = 500


@dataclass(frozen=True)
class Segment:
    path: Path
    start_ms: int
    duration_ms: int


def _resolve_times(rows: list[tuple]) -> list[int]:
    """Wall-clock start time for each row of (timestamp_ms, uptime_ms, received_ms).

    Pages recorded before the clock was set only carry time-since-boot. Recover
    their wall time from the nearest page of the same boot that has both.
    """
    def valid(i: int) -> bool:
        return rows[i][0] >= MIN_VALID_TIMESTAMP_MS

    times = []
    for i, (ts, uptime, received) in enumerate(rows):
        if valid(i):
            times.append(ts)
            continue
        resolved = None
        for j in range(i + 1, len(rows)):  # later page, same boot: uptime keeps rising
            if rows[j][1] < uptime:
                break
            if valid(j):
                resolved = rows[j][0] - rows[j][1] + uptime
                break
        if resolved is None:  # nothing later in this boot: look at earlier pages of it
            for j in range(i - 1, -1, -1):
                if rows[j][1] > uptime:
                    break
                if valid(j):
                    resolved = rows[j][0] - rows[j][1] + uptime
                    break
        times.append(received if resolved is None else resolved)
    return times


# The window of speech that goes with a star: this long before and after it, then on
# while the talking carries on, but never past STAR_LIMIT_MS.
STAR_BEFORE_MS = 5_000
# The kinds of mark shown as stars: a press, and one not yet identified (see protocol.py).
STAR_KINDS = (1, 2)
STAR_AFTER_MS = 20_000
STAR_LIMIT_MS = 60_000
STAR_GAP_MS = 6_000
# A line starting this close to the star is the one it was pressed on.
STAR_SAME_MOMENT_MS = 1_000
# Lines are looked up by when they start; none is taken to run longer than this.
_LONGEST_LINE_MS = 120_000


def stars_between(db: sqlite3.Connection, start_ms: int, end_ms: int, limit: int | None = None) -> list[dict]:
    """Stars from start_ms up to (not including) end_ms, oldest first; with `limit`, the newest
    that many. None in a Lifelog from before stars (opened read-only, it has no table)."""
    try:
        rows = db.execute(
            "SELECT id, ts_ms, count, kind, raw FROM stars WHERE ts_ms >= ? AND ts_ms < ? "
            "ORDER BY ts_ms DESC LIMIT ?", (start_ms, end_ms, -1 if limit is None else limit)).fetchall()
    except sqlite3.OperationalError as err:
        if "no such table" not in str(err):
            raise
        return []
    return [{"id": sid, "ts": ts, "count": count, "kind": kind, "raw": json.loads(raw)}
            for sid, ts, count, kind, raw in reversed(rows)]


def star_context(db: sqlite3.Connection, ts_ms: int, before_ms: int = STAR_BEFORE_MS,
                 after_ms: int = STAR_AFTER_MS, extend_ms: int = STAR_LIMIT_MS) -> dict:
    """What was being said around a star. Worked out when asked, never stored: the words may
    arrive long after the star, and transcribing again replaces the lines.

    "lines" are the utterances from before_ms before to after_ms after, and on past that while
    speech continues with gaps under STAR_GAP_MS, no line starting more than extend_ms after.
    "line" is the id of the line the star belongs on: the one at or just after it, else the last
    one before it, or None when there are no lines.
    "conversation" is its id, or None. All empty when there are no lines yet.
    """
    rows = db.execute(
        "SELECT id, start_ms, end_ms, text FROM utterances "
        "WHERE start_ms >= ? AND start_ms <= ? AND end_ms >= ? ORDER BY start_ms, id",
        (ts_ms - before_ms - _LONGEST_LINE_MS, ts_ms + extend_ms, ts_ms - before_ms)).fetchall()
    lines: list[dict] = []
    reach = None
    for uid, start_ms, end_ms, text in rows:
        if start_ms > ts_ms + after_ms and (reach is None or start_ms - reach >= STAR_GAP_MS):
            break
        lines.append({"id": uid, "start": start_ms, "end": end_ms, "text": text})
        reach = end_ms if reach is None else max(reach, end_ms)

    near = [u for u in lines if abs(u["start"] - ts_ms) <= STAR_SAME_MOMENT_MS]
    containing = [u for u in lines if u["start"] <= ts_ms < u["end"]]
    later = [u for u in lines if u["start"] >= ts_ms]
    if near:
        anchor = min(near, key=lambda u: abs(u["start"] - ts_ms))
    else:
        anchor = containing[-1] if containing else later[0] if later else lines[-1] if lines else None

    # The anchor line's conversation first: a star can fall just before a conversation starts.
    conversation = None
    for at in ([anchor["start"]] if anchor else []) + [ts_ms] + [u["start"] for u in lines]:
        found = db.execute(
            "SELECT id FROM conversations WHERE start_ms <= ? AND end_ms >= ? ORDER BY start_ms DESC LIMIT 1",
            (at, at)).fetchone()
        if found:
            conversation = found[0]
            break
    return {"conversation": conversation, "line": anchor["id"] if anchor else None,
            "at": anchor["start"] if anchor else ts_ms, "lines": lines}


def starred(db: sqlite3.Connection, start_ms: int, end_ms: int, limit: int | None = None) -> list[dict]:
    """The stars in a range, newest first, each with its context and its conversation's title."""
    out = []
    for star in reversed(stars_between(db, start_ms, end_ms, limit)):
        context = star_context(db, star["ts"])
        title = None
        if context["conversation"] is not None:
            (title,) = db.execute("SELECT title FROM conversations WHERE id = ?",
                                  (context["conversation"],)).fetchone()
        out.append({**star, **context, "title": title})
    return out


# How much of a starred moment's words stand in for a gist the model did not write.
_STAR_GIST_CHARS = 600


def reconcile_stars(written: list[dict], stars: list[dict]) -> list[dict]:
    """One recap entry for each star, in time order, whatever the model answered.

    An entry of the model's is kept when it names a star nobody has claimed yet, by
    its time and, to tell two in one second apart, its line. Entries for stars that
    do not exist are dropped, and a star with no entry gets its own words instead.
    The time and line always come from the store, never from the model.
    """
    claimed: dict[int, dict] = {}
    for entry in written:
        free = [i for i, star in enumerate(stars) if i not in claimed
                and entry["time"] in (star["label"], star["time"])]
        if free:
            best = max(free, key=lambda i: (entry["time"] == stars[i]["label"],
                                            entry["line_id"] == stars[i]["line_id"]))
            claimed[best] = entry
    out = []
    for i, star in enumerate(stars):
        if i in claimed:
            gist, kind = claimed[i]["gist"], claimed[i]["kind"]
        elif star["words"]:
            gist, kind = star["words"], "important"  # a star says it mattered
            if len(gist) > _STAR_GIST_CHARS:  # too long: start where the button was pressed
                gist = star["pressed"]
            if len(gist) > _STAR_GIST_CHARS:
                gist = gist[:_STAR_GIST_CHARS].rstrip() + "…"
        else:
            gist, kind = "No words were transcribed around this star.", "other"
        out.append({"time": star["time"], "line_id": star["line_id"], "gist": gist, "kind": kind})
    return out


def starred_conversations(db: sqlite3.Connection, start_ms: int, end_ms: int) -> dict[int, list[int]]:
    """{conversation id: when its stars were} for stars in or just around a range. A star
    belongs to the conversation of the line it is on, which can start a little after it."""
    out: dict[int, list[int]] = {}
    for star in starred(db, start_ms - STAR_LIMIT_MS, end_ms + STAR_LIMIT_MS):
        if star["conversation"] is not None:
            out.setdefault(star["conversation"], []).insert(0, star["ts"])
    return out


def clean_system(system: str) -> str:
    """An outside system's name as it is kept: "Jira" and "jira" are one."""
    name = system.strip().lower() if isinstance(system, str) else ""
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,31}", name):
        raise ValueError('name the system in letters, digits and dashes, such as "jira" or "google-tasks"')
    return name


class Store:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        # Transcription runs in a worker thread; callers never use one store from
        # two threads at once, so sharing its connection is safe. Other stores may
        # have the same file open (the web server opens one per request).
        self.db = sqlite3.connect(self.data_dir / "pendant.db", check_same_thread=False)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")  # commit() must mean "on disk"
        self.db.executescript(_SCHEMA)
        added = set()
        for table, column, kind in _MIGRATIONS:
            have = {row[1] for row in self.db.execute(f"PRAGMA table_info({table})")}
            if column not in have:
                self.db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
                added.add((table, column))
        self.db.commit()
        self._upgrade_reminders()
        self.discarded_pages = 0  # pages refused this session because that stretch was deleted
        # An older version could be left paused, and nothing here can resume it any more.
        if self.db.execute("SELECT 1 FROM pauses WHERE end_ms IS NULL").fetchone():
            self.db.execute("UPDATE pauses SET end_ms = ? WHERE end_ms IS NULL", (int(time.time() * 1000),))
            self.db.commit()
        if ("utterances", "speaker_group") in added:
            # Imported lines were grouped by their import before this column existed.
            self.db.execute("UPDATE utterances SET speaker_group = source WHERE source IS NOT NULL")
            self.db.commit()
        if ("reminders", "utterance_id") in added:
            self.link_reminders_to_lines()  # reminders saved before lines were tracked

    def _upgrade_reminders(self) -> None:
        """Rebuild a reminders table from before tasks: ids must never be reused, and a
        reminder need not belong to a conversation. Ids are kept."""
        def old() -> bool:
            (sql,) = self.db.execute("SELECT sql FROM sqlite_master WHERE name = 'reminders'").fetchone()
            return "AUTOINCREMENT" not in sql

        if old():
            self.db.execute("BEGIN IMMEDIATE")
            try:
                if old():  # another Store may have done it while this one waited
                    (sql,) = self.db.execute(
                        "SELECT sql FROM sqlite_master WHERE name = 'reminders'").fetchone()
                    self.db.execute("ALTER TABLE reminders RENAME TO reminders_before")
                    new = _SCHEMA[_SCHEMA.index("CREATE TABLE IF NOT EXISTS reminders ("):]
                    self.db.execute(new[:new.index("\n);") + 3])
                    self.db.execute(
                        "INSERT INTO reminders (id, conversation_id, text, status, created_ms, utterance_id) "
                        "SELECT id, conversation_id, text, status, created_ms, utterance_id FROM reminders_before")
                    self.db.execute("DROP TABLE reminders_before")
                    # What was already kept is waiting to be sent.
                    self.db.execute("UPDATE reminders SET seq = id WHERE status = 'accepted'")
                    self.db.execute("UPDATE counters SET value = (SELECT COALESCE(MAX(id), 0) FROM reminders) "
                                    "WHERE name = 'task_seq'")
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise
        self.db.executescript(_TASK_SCHEMA)

    def close(self) -> None:
        self.db.close()

    # --- stretches not to keep --------------------------------------------------------
    # What was deleted on purpose stays deleted: the same audio, handed over again, is refused.
    # (`pauses` is named for the pause this computer once had. Opening the store closes one left open.)

    def pause(self, now_ms: int | None = None) -> int:
        """Legacy in-process API; phone recording controls do not use this."""
        row = self.db.execute("SELECT start_ms FROM pauses WHERE end_ms IS NULL ORDER BY id LIMIT 1").fetchone()
        if row:
            return row[0]
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        self.db.execute("INSERT INTO pauses (start_ms) VALUES (?)", (now_ms,))
        self.db.commit()
        return now_ms

    def resume(self, now_ms: int | None = None) -> None:
        """Close a stretch opened by the legacy in-process API."""
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        self.db.execute("UPDATE pauses SET end_ms = ? WHERE end_ms IS NULL", (now_ms,))
        self.db.commit()

    def _not_wanted(self, ms: int) -> bool:
        return self.db.execute(
            "SELECT 1 FROM pauses WHERE start_ms <= ? AND (end_ms IS NULL OR end_ms >= ?) LIMIT 1",
            (ms, ms)).fetchone() is not None

    def add_page(self, page: FlashPage) -> bool:
        """Queue a page for the next commit. Returns False if already stored,
        or if that stretch was deleted."""
        if page.timestamp_ms >= MIN_VALID_TIMESTAMP_MS and self._not_wanted(page.timestamp_ms):
            self.discarded_pages += 1
            return False
        digest = hashlib.sha256(page.data).digest()
        cur = self.db.execute(
            "INSERT OR IGNORE INTO pages "
            "(hash, session, idx, timestamp_ms, uptime_ms, received_ms, raw) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                digest,
                page.session,
                page.index,
                page.timestamp_ms,
                page.uptime_ms,
                int(time.time() * 1000),
                page.data,
            ),
        )
        if cur.rowcount <= 0:
            return False
        # A mark with no time of its own, on a page from before the clock was set,
        # waits for export_audio to work out when that page was.
        page_ms = page.timestamp_ms if page.timestamp_ms >= MIN_VALID_TIMESTAMP_MS else None
        for mark in extract_marks(page.data):
            self._add_star(mark, digest, page_ms)
        return True

    # --- stars ---------------------------------------------------------------------

    def _star_time(self, mark: Mark, page_ms: int | None) -> int | None:
        """When a mark happened, or None if it cannot be told yet or is not to be kept."""
        if mark.kind not in STAR_KINDS:
            return None
        ts = mark.ts_ms if mark.has_own_time else page_ms
        if ts is None or self._not_wanted(ts) or (page_ms is not None and self._not_wanted(page_ms)):
            return None
        return ts

    def _add_star(self, mark: Mark, page_hash: bytes, page_ms: int | None) -> None:
        ts = self._star_time(mark, page_ms)
        if ts is not None:
            self.db.execute(
                "INSERT OR IGNORE INTO stars (ts_ms, page_hash, count, kind, raw, created_ms) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (ts, page_hash, mark.count, mark.kind, json.dumps(mark.raw), int(time.time() * 1000)))

    def _page_time(self, page_id: int, row: tuple) -> int:
        """_resolve_times for one stored page, reading only as far as it needs to."""
        if row[0] >= MIN_VALID_TIMESTAMP_MS:
            return row[0]
        uptime = row[1]
        for later, order, same_boot in ((">", "ASC", lambda other: other >= uptime),
                                        ("<", "DESC", lambda other: other <= uptime)):
            for ts, other, _received in self.db.execute(
                    f"SELECT timestamp_ms, uptime_ms, received_ms FROM pages WHERE id {later} ? ORDER BY id {order}",
                    (page_id,)):
                if not same_boot(other):
                    break
                if ts >= MIN_VALID_TIMESTAMP_MS:
                    return ts - other + uptime
        return row[2]

    def rescan_stars(self, on_progress: Callable[[int, int], None] | None = None) -> int:
        """Rebuild the stars from the stored pages, the source of truth. Returns how many there are.

        Pages are read one at a time. Syncing may carry on meanwhile: the table is only
        replaced at the end, in one short transaction that first reads any newer pages.
        """
        self.db.commit()
        found: list[tuple[bytes, Mark, int | None]] = []
        total = self.page_count()
        seen = done = 0

        def scan() -> None:
            nonlocal seen, done
            for page_id, digest, ts, uptime, received, exported, raw in self.db.execute(
                    "SELECT id, hash, timestamp_ms, uptime_ms, received_ms, exported, raw "
                    "FROM pages WHERE id > ? ORDER BY id", (seen,)):
                seen = page_id
                done += 1
                marks = extract_marks(raw)
                if marks:
                    # An unset-clock page not yet exported has not had its time worked out.
                    page_ms = (self._page_time(page_id, (ts, uptime, received))
                               if exported or ts >= MIN_VALID_TIMESTAMP_MS else None)
                    found.extend((digest, mark, page_ms) for mark in marks)
                if on_progress and done % 20_000 == 0:
                    on_progress(done, total)

        scan()
        self.db.execute("BEGIN IMMEDIATE")
        try:
            scan()
            created = dict(self.db.execute("SELECT ts_ms, created_ms FROM stars"))
            self.db.execute("DELETE FROM stars")
            for digest, mark, page_ms in found:
                self._add_star(mark, digest, page_ms)
            self.db.executemany("UPDATE stars SET created_ms = ? WHERE ts_ms = ?",
                                [(made, ts) for ts, made in created.items()])
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        self.add_star_reminders()
        return self.db.execute("SELECT COUNT(*) FROM stars").fetchone()[0]

    def stars(self, start_ms: int, end_ms: int, limit: int | None = None) -> list[dict]:
        return stars_between(self.db, start_ms, end_ms, limit)

    def star_context(self, ts_ms: int, before_ms: int = STAR_BEFORE_MS, after_ms: int = STAR_AFTER_MS,
                     extend_ms: int = STAR_LIMIT_MS) -> dict:
        return star_context(self.db, ts_ms, before_ms, after_ms, extend_ms)

    def commit(self) -> None:
        self.db.commit()

    def page_count(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM pages").fetchone()[0]

    def export_audio(self) -> list[Segment]:
        """Write not-yet-exported pages as Ogg Opus files, split at gaps."""
        rows = self.db.execute(
            "SELECT id, idx, timestamp_ms, uptime_ms, received_ms, raw FROM pages "
            "WHERE exported = 0 ORDER BY id"
        ).fetchall()
        times = _resolve_times([(r[2], r[3], r[4]) for r in rows])

        segments: list[Segment] = []
        current: dict | None = None

        def finish() -> None:
            nonlocal current
            if current is None:
                return
            seg = current
            current = None
            start = datetime.fromtimestamp(seg["start_ms"] / 1000)
            rel = Path("audio") / start.strftime("%Y-%m-%d") / (
                f"{start.strftime('%H-%M-%S')}_{seg['first_page']}.ogg"
            )
            path = self.data_dir / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "wb") as f:
                duration_ms = write_ogg_opus(f, seg["frames"])
            self.db.execute(
                "INSERT OR REPLACE INTO segments (path, start_ms, duration_ms, first_page, last_page) "
                "VALUES (?, ?, ?, ?, ?)",
                (str(rel), seg["start_ms"], duration_ms, seg["first_page"], seg["last_page"]),
            )
            segments.append(Segment(path, seg["start_ms"], duration_ms))

        for (page_id, idx, _ts, _uptime, _received, raw), ts in zip(rows, times):
            if _ts < MIN_VALID_TIMESTAMP_MS and self._not_wanted(ts):
                # Recorded before the pendant's clock was set, so this could only be
                # checked now that its time is worked out. Not kept, like the rest.
                finish()
                self.db.execute("DELETE FROM stars WHERE page_hash = (SELECT hash FROM pages WHERE id = ?)",
                                (page_id,))
                self.db.execute("DELETE FROM pages WHERE id = ?", (page_id,))
                self.discarded_pages += 1
                continue
            if _ts < MIN_VALID_TIMESTAMP_MS:  # its marks may have been waiting for this time
                for mark in extract_marks(raw):
                    self._add_star(mark, hashlib.sha256(raw).digest(), ts)
            frames = extract_opus_frames(raw)
            if not frames:
                continue  # diagnostic page, or audio we could not parse; raw is kept
            if current is not None:
                expected = current["start_ms"] + current["samples"] // 48
                contiguous = (
                    idx == current["last_idx"] + 1
                    and abs(ts - expected) <= SEGMENT_GAP_MS
                )
                if not contiguous:
                    finish()
            if current is None:
                current = {"first_page": page_id, "start_ms": ts, "frames": [], "samples": 0}
            current["frames"].extend(frames)
            current["samples"] += sum(packet_samples(f) for f in frames)
            current["last_idx"] = idx
            current["last_page"] = page_id
        finish()

        self.db.execute("UPDATE pages SET exported = 1 WHERE exported = 0")
        self.db.commit()
        self.add_star_reminders()
        return segments

    def exported_segments(self, since_ms: int | None = None,
                          until_ms: int | None = None) -> list[tuple[str, int, int]]:
        """(path, start_ms, duration_ms) of every recording file, oldest first,
        optionally only those beginning within [since_ms, until_ms)."""
        sql = "SELECT path, start_ms, duration_ms FROM segments"
        args: list = []
        if since_ms is not None:
            sql += " WHERE start_ms >= ?"
            args.append(since_ms)
        if until_ms is not None:
            sql += " AND start_ms < ?" if since_ms is not None else " WHERE start_ms < ?"
            args.append(until_ms)
        return self.db.execute(sql + " ORDER BY start_ms", args).fetchall()

    def forget_transcriptions(self) -> None:
        """Mark recordings from the pendant as not transcribed, so the next run redoes them.

        Imported recordings keep the transcript they came with.
        """
        self.db.execute("DELETE FROM transcriptions WHERE engine != 'limitless'")
        self.db.commit()

    def pending_transcription(self) -> list[tuple[str, int, int]]:
        """(path, start_ms, duration_ms) of audio files not yet transcribed."""
        return self.db.execute(
            "SELECT path, start_ms, duration_ms FROM segments "
            "WHERE path NOT IN (SELECT segment FROM transcriptions) ORDER BY start_ms"
        ).fetchall()

    def transcribe_pending(
        self,
        transcriber: Transcriber,
        on_progress: Callable[[int, int], None] | None = None,
        on_audio: Callable[[int, int], None] | None = None,
        on_indexing: Callable[[int, int], None] | None = None,
    ) -> tuple[int, list[Path]]:
        """Transcribe new audio files. Returns (utterances added, transcript files written).

        `on_progress(n, of)` counts recordings; `on_audio(ms, of_ms)` follows the work
        through the audio itself, for a transcriber that can say; `on_indexing(n, of)`
        counts lines added to search by meaning afterwards.
        """
        if hasattr(transcriber, "transcribe_session"):
            # A hosted service with speaker labels works a conversation at a time.
            return self.transcribe_sessions(transcriber, on_progress, on_indexing=on_indexing)
        pending = self.pending_transcription()
        added = 0
        days: set[str] = set()
        all_ms = sum(duration for _path, _start, duration in pending) or 1
        heard_ms = 0
        follows = on_audio is not None and getattr(transcriber, "reports_progress", False)
        for n, (path, start_ms, duration_ms) in enumerate(pending, 1):
            utterances = []
            extra = {}
            if getattr(transcriber, "takes_hints", False):
                extra["hints"] = self.hints_between(start_ms, start_ms + duration_ms) or None
            if getattr(transcriber, "takes_length", False):  # a server is given time in proportion
                extra["duration_ms"] = duration_ms
            if duration_ms >= MIN_TRANSCRIBE_MS and follows:
                utterances = transcriber.transcribe(
                    self.data_dir / path,
                    on_heard=lambda s, base=heard_ms, length=duration_ms:
                        on_audio(base + min(int(s * 1000), length), all_ms), **extra)
            elif duration_ms >= MIN_TRANSCRIBE_MS:
                utterances = transcriber.transcribe(self.data_dir / path, **extra)
            heard_ms += duration_ms
            if on_audio:
                on_audio(heard_ms, all_ms)
            # Replace rather than append, so an interrupted run cannot duplicate text.
            self.db.execute("DELETE FROM utterances WHERE segment = ?", (path,))
            self.db.executemany(
                "INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES (?, ?, ?, ?)",
                [(path, start_ms + u.start_ms, start_ms + u.end_ms, u.text) for u in utterances],
            )
            self.db.execute(
                "INSERT OR REPLACE INTO transcriptions VALUES (?, ?, ?)",
                (path, transcriber.name, int(time.time() * 1000)),
            )
            self.db.commit()
            added += len(utterances)
            # Rewrite the day even with no lines: a redo can leave it with fewer.
            days.add(datetime.fromtimestamp(start_ms / 1000).strftime("%Y-%m-%d"))
            if on_progress:
                on_progress(n, len(pending))
        if added:
            from . import search

            search.update_if_built(self, on_indexing)  # keeps search by meaning complete, if it is in use
        self.add_star_reminders()
        return added, [self.write_transcript(day) for day in sorted(days)]

    # --- hosted transcription, a conversation at a time -----------------------------

    def pending_sessions(self, now_ms: int | None = None) -> list[list[tuple[str, int, int]]]:
        """Untranscribed pendant recordings grouped into conversations.

        The pendant stops recording during silence, so a conversation is many
        short recordings. A silence of CONVERSATION_GAP_MS ends a group. The
        newest group is held back until it has been quiet that long: sending
        half a conversation would give its two halves unrelated speaker numbers.
        """
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        pending = self.db.execute(
            "SELECT path, start_ms, duration_ms FROM segments WHERE first_page >= 0 "
            "AND path NOT IN (SELECT segment FROM transcriptions) ORDER BY start_ms").fetchall()
        sessions: list[list[tuple[str, int, int]]] = []
        for item in pending:
            _path, start, _duration = item
            last = sessions[-1] if sessions else None
            if (last and start - (last[-1][1] + last[-1][2]) <= CONVERSATION_GAP_MS
                    and start + _duration - last[0][1] <= SESSION_MAX_MS):
                last.append(item)
            else:
                sessions.append([item])
        if sessions:
            _path, start, duration = sessions[-1][-1]
            if now_ms - (start + duration) <= CONVERSATION_GAP_MS:
                sessions.pop()  # may still be going on
        # A recording added from a file is whole already: one session each.
        sessions += [[item] for item in self.db.execute(
            "SELECT path, start_ms, duration_ms FROM segments WHERE first_page < 0 "
            "AND path NOT IN (SELECT segment FROM transcriptions) ORDER BY start_ms").fetchall()]
        return sessions

    def session_audio(self, session: list[tuple[str, int, int]]) -> tuple[bytes, list[tuple[str, int, float, float]]]:
        """One Ogg Opus stream of a session's recordings end to end.

        Also returns, for each recording: (path, the clock time it starts at in ms,
        where it starts in the joined audio in seconds, how long it is in seconds).
        The stream is rebuilt from the stored pages, so nothing is re-encoded.
        A recording added from a file is sent as the file it is.
        """
        import io

        if len(session) == 1 and self.db.execute(
                "SELECT first_page FROM segments WHERE path = ?", (session[0][0],)).fetchone()[0] < 0:
            path, start_ms, duration_ms = session[0]
            return (self.data_dir / path).read_bytes(), [(path, start_ms, 0.0, duration_ms / 1000)]
        packets: list[bytes] = []
        pieces: list[tuple[str, int, float, float]] = []
        at = 0.0
        for path, start_ms, _duration in session:
            first, last = self.db.execute(
                "SELECT first_page, last_page FROM segments WHERE path = ?", (path,)).fetchone()
            frames = [frame for (raw,) in self.db.execute(
                "SELECT raw FROM pages WHERE id BETWEEN ? AND ? ORDER BY id", (first, last))
                for frame in extract_opus_frames(raw)]
            length = sum(packet_samples(frame) for frame in frames) / 48000
            pieces.append((path, start_ms, at, length))
            at += length
            packets += frames
        out = io.BytesIO()
        write_ogg_opus(out, packets)
        return out.getvalue(), pieces

    def transcribe_sessions(
        self,
        service,
        on_progress: Callable[[int, int], None] | None = None,
        now_ms: int | None = None,
        on_indexing: Callable[[int, int], None] | None = None,
    ) -> tuple[int, list[Path]]:
        """Send each waiting conversation to a hosted service and store its lines.

        Every line keeps the service's speaker number, which holds within that
        conversation only, exactly like an imported conversation's speakers.
        """
        import bisect

        sessions = self.pending_sessions(now_ms)
        added = 0
        days: set[str] = set()
        for n, session in enumerate(sessions, 1):
            audio, pieces = self.session_audio(session)
            total_s = pieces[-1][2] + pieces[-1][3]
            extra = {}
            if getattr(service, "takes_hints", False):
                last = session[-1]
                extra["hints"] = self.hints_between(session[0][1], last[1] + last[2]) or None
            # Too short to hold speech: not worth a request.
            lines = service.transcribe_session(audio, **extra) if total_s >= MIN_TRANSCRIBE_MS / 1000 else []
            group = f"{service.name.split(':')[0]}:{session[0][1]}"
            starts = [piece[2] for piece in pieces]
            rows = []
            for line in lines:
                # Which recording was playing at that moment of the joined audio.
                path, wall_ms, base, length = pieces[max(0, bisect.bisect_right(starts, line.start_s) - 1)]
                offset = min(max(0.0, line.start_s - base), length)
                start_ms = wall_ms + round(offset * 1000)
                label = "" if line.speaker is None else str(line.speaker + 1)
                rows.append((path, start_ms, start_ms + max(1, round((line.end_s - line.start_s) * 1000)),
                             line.text, group, label))
            for path, start_ms, _duration in session:
                # Replace rather than append, so an interrupted run cannot duplicate text.
                self.db.execute("DELETE FROM utterances WHERE segment = ?", (path,))
                self.db.execute("INSERT OR REPLACE INTO transcriptions VALUES (?, ?, ?)",
                                (path, service.name, int(time.time() * 1000)))
                days.add(datetime.fromtimestamp(start_ms / 1000).strftime("%Y-%m-%d"))
            self.db.executemany(
                "INSERT INTO utterances (segment, start_ms, end_ms, text, speaker_group, source_speaker) "
                "VALUES (?, ?, ?, ?, ?, ?)", rows)
            self.db.commit()
            added += len(rows)
            if on_progress:
                on_progress(n, len(sessions))
        if added:
            from . import search

            search.update_if_built(self, on_indexing)  # keeps search by meaning complete, if it is in use
        self.add_star_reminders()
        return added, [self.write_transcript(day) for day in sorted(days)]

    def write_transcript(self, day: str, out: Path | None = None) -> Path:
        """Rewrite the Markdown transcript for one local-time day (YYYY-MM-DD).

        With `out`, the file lands in that directory instead of the day's usual
        <data dir>/transcripts — which is how `export --format md` writes copies.
        The Markdown carries the day's recap (when there is one), each
        conversation's summary, and every line said, so a session reads on its own.
        """
        directory = Path(out) if out else self.data_dir / "transcripts"
        path = directory / f"{day}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(self._transcript_lines(day)) + "\n")
        return path

    def _transcript_lines(self, day: str) -> list[str]:
        start = datetime.strptime(day, "%Y-%m-%d")
        start_ms = int(start.timestamp() * 1000)
        end_ms = int(start.replace(hour=23, minute=59, second=59).timestamp() * 1000) + 1000
        rows = self.db.execute(
            "SELECT u.start_ms, u.text, COALESCE(s.name, 'Speaker ' || NULLIF(u.source_speaker, '')) "
            "FROM utterances u LEFT JOIN speakers s ON s.id = u.speaker_id "
            "WHERE u.start_ms >= ? AND u.start_ms < ? ORDER BY u.start_ms, u.id",
            (start_ms, end_ms),
        ).fetchall()
        digests = self.db.execute(
            "SELECT start_ms, end_ms, title, summary FROM conversations "
            "WHERE status = 'done' AND end_ms >= ? AND start_ms < ? ORDER BY start_ms",
            (start_ms, end_ms),
        ).fetchall()
        lines = [f"# {day}", ""]
        recap = self.day_recap(day)
        if recap:
            lines += [f"## Recap — {recap['headline']}", ""]
            if recap.get("starred"):
                lines += ["**Starred moments**", ""]
                lines += [f"- **{star['time']}** {star['gist']}" for star in recap["starred"]]
                lines.append("")
            lines += [f"> {point}" for point in recap["points"]]
            lines.append("")
        for ts, text, speaker in rows:
            clock = datetime.fromtimestamp(ts / 1000).strftime("%H:%M:%S")
            while digests and digests[0][0] <= ts:
                d_start, d_end, title, summary = digests.pop(0)
                if ts > d_end:
                    continue
                lines += ["", f"## {clock[:5]} {title}", ""]
                lines += [f"> {point}" for point in json.loads(summary or "[]")]
                lines.append("")
            who = f"{speaker}: " if speaker else ""
            lines.append(f"- **{clock}** {who}{text}")
        return lines

    # --- speakers ---------------------------------------------------------------

    def _rewrite_days(self, where: str, params: tuple) -> list[Path]:
        days = {
            datetime.fromtimestamp(ms / 1000).strftime("%Y-%m-%d")
            for (ms,) in self.db.execute(f"SELECT start_ms FROM utterances WHERE {where}", params)
        }
        return [self.write_transcript(day) for day in sorted(days)]

    def rewrite_all_transcripts(self) -> list[Path]:
        return self._rewrite_days("1 = 1", ())

    def transcript_days(self, since_ms: int | None = None, until_ms: int | None = None) -> list[str]:
        """The local-time days with something said in them, oldest first, optionally
        limited to those starting within [since_ms, until_ms). Used by the Markdown
        export to know which days to write."""
        where, params = [], []
        if since_ms is not None:
            where.append("start_ms >= ?")
            params.append(since_ms)
        if until_ms is not None:
            where.append("start_ms < ?")
            params.append(until_ms)
        clause = ("WHERE " + " AND ".join(where)) if where else ""
        days = {datetime.fromtimestamp(ms / 1000).strftime("%Y-%m-%d")
                for (ms,) in self.db.execute(f"SELECT start_ms FROM utterances {clause}", params)}
        return sorted(days)

    def label_speakers(self, embedder: Embedder, load_audio: Callable[[Path], "np.ndarray"],
                       on_progress: Callable[[int, int], None] | None = None,
                       diarizer: "Diarizer | None" = None, turns_since_ms: int = 0) -> int:
        """Fingerprint new lines and label them. Returns lines labelled.

        With an enrolled voice, each line is compared with it (you, someone else,
        or left unlabelled when unsure). With a `diarizer` too, lines said since
        `turns_since_ms` are judged by the speaker turn they fall in, which judges
        a voice from a stretch of its own speech rather than from one line.
        Without an enrolled voice, lines are grouped by voice.
        """
        self._fingerprint_new_lines(embedder, load_audio, on_progress)
        if self.has_voiceprint():
            if diarizer is not None:
                self._fingerprint_turns(diarizer, embedder, load_audio, turns_since_ms)
            return self._assign_by_voiceprint()
        return self._assign_speakers()

    def _fingerprint_turns(self, diarizer: "Diarizer", embedder: Embedder,
                           load_audio: Callable[[Path], "np.ndarray"], since_ms: int) -> None:
        """Give each line not yet looked at the fingerprint of the turn it falls in.

        Each recording is split into turns by `diarizer`. Turns sharing a cluster
        are one voice: their speech is joined (up to TURN_CLIP_MS) and
        fingerprinted. A line takes the fingerprint of the turn it overlaps most,
        when that overlap is long enough. Every line looked at is marked, so a
        recording is split only once.
        """
        import numpy as np

        todo = ("u.turn_tried IS NULL AND u.source IS NULL AND u.speaker_group IS NULL "
                "AND u.start_ms >= ?")
        segments = [row[0] for row in self.db.execute(
            f"SELECT DISTINCT u.segment FROM utterances u WHERE {todo} ORDER BY u.segment", (since_ms,))]
        for segment in segments:
            lines = self.db.execute(
                "SELECT u.id, u.start_ms - s.start_ms, u.end_ms - s.start_ms FROM utterances u "
                f"JOIN segments s ON s.path = u.segment WHERE u.segment = ? AND {todo}",
                (segment, since_ms)).fetchall()
            if not lines:
                continue
            voices: dict[int, bytes] = {}  # cluster -> fingerprint of its speech
            turns: list = []
            try:
                samples = load_audio(self.data_dir / segment)
                turns = diarizer.diarize(samples)
                for cluster in {c for _, _, c in turns}:
                    clip = self._cluster_clip(samples, turns, cluster)
                    if clip is not None:
                        voices[cluster] = np.asarray(embedder.embed(clip), dtype=np.float32).tobytes()
            except Exception:  # one recording the model cannot take must not stop the rest
                pass
            for uid, start_ms, end_ms in lines:
                best_cluster, best_overlap = None, TURN_MIN_OVERLAP_S
                for turn_start, turn_end, cluster in turns:
                    overlap = overlap_seconds(start_ms / 1000, end_ms / 1000, turn_start, turn_end)
                    if overlap > best_overlap:
                        best_cluster, best_overlap = cluster, overlap
                voice = voices.get(best_cluster) if best_cluster is not None else None
                self.db.execute("UPDATE utterances SET turn_embedding = ?, turn_tried = 1 WHERE id = ?",
                                (voice, uid))
                if voice is not None:  # an earlier label from the line alone is judged again
                    self.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL "
                                    "WHERE id = ? AND by_voice = 1", (uid,))
            self.db.commit()

    @staticmethod
    def _cluster_clip(samples: "np.ndarray", turns: list, cluster: int) -> "np.ndarray | None":
        """One cluster's speech, its turns joined in order and cut to TURN_CLIP_MS, or None if too little."""
        import numpy as np

        pieces, total = [], 0
        for turn_start, turn_end, c in sorted(turns):
            if c != cluster:
                continue
            first = int(turn_start * SAMPLE_RATE)
            last = min(int(turn_end * SAMPLE_RATE), first + (TURN_CLIP_MS * SAMPLE_RATE // 1000 - total))
            if last > first:
                pieces.append(samples[first:last])
                total += last - first
            if total >= TURN_CLIP_MS * SAMPLE_RATE // 1000:
                break
        if not pieces or total < MIN_SPEAKER_MS * SAMPLE_RATE // 1000:
            return None
        return np.concatenate(pieces)

    def _fingerprint_new_lines(self, embedder: Embedder, load_audio: Callable[[Path], "np.ndarray"],
                               on_progress: Callable[[int, int], None] | None = None) -> None:
        import numpy as np

        todo = self.db.execute(
            "SELECT u.id, u.segment, u.start_ms - s.start_ms, u.end_ms - u.start_ms "
            "FROM utterances u JOIN segments s ON s.path = u.segment "
            "WHERE u.embedding IS NULL AND u.source IS NULL AND u.speaker_group IS NULL "
            "AND u.end_ms - u.start_ms >= ? "
            "ORDER BY u.segment",
            (MIN_SPEAKER_MS,),
        ).fetchall()
        loaded: tuple[str, "np.ndarray"] | None = None
        for n, (uid, segment, offset_ms, duration_ms) in enumerate(todo, 1):
            if loaded is None or loaded[0] != segment:
                loaded = (segment, load_audio(self.data_dir / segment))
            first = max(0, offset_ms) * SAMPLE_RATE // 1000
            clip = loaded[1][first : first + min(duration_ms, MAX_FINGERPRINT_MS) * SAMPLE_RATE // 1000]
            if len(clip) >= MIN_SPEAKER_MS * SAMPLE_RATE // 1000:  # else the file is shorter than claimed
                try:
                    voice = np.asarray(embedder.embed(clip), dtype=np.float32)
                except Exception:  # one clip the model cannot take must not stop the rest
                    continue
                self.db.execute("UPDATE utterances SET embedding = ? WHERE id = ?", (voice.tobytes(), uid))
                self.db.commit()  # keep write locks short: the Lifelog may be saving too
            if on_progress:
                on_progress(n, len(todo))

    # --- enrolled voices -----------------------------------------------------------

    def has_voiceprint(self) -> bool:
        return self.db.execute("SELECT 1 FROM voice_samples LIMIT 1").fetchone() is not None

    def voiceprints(self) -> list[dict]:
        """Every known voice: speaker id, name, samples (named lines, and pieces of an
        enrolment recording), on how many days, and when last learned."""
        return [{"id": sid, "name": name, "pieces": pieces, "lines": lines, "recorded": pieces - lines,
                 "days": days, "made": made}
                for sid, name, pieces, lines, days, made in self.db.execute(
                    "SELECT v.speaker_id, s.name, COUNT(*), COUNT(v.utterance_id), COUNT(DISTINCT v.day), "
                    "MAX(v.made_ms) FROM voice_samples v "
                    "JOIN speakers s ON s.id = v.speaker_id GROUP BY v.speaker_id ORDER BY COUNT(*) DESC, s.name")]

    def enrol_voice(self, name: str, start_ms: int, end_ms: int, embedder: Embedder,
                    load_audio: Callable[[Path], "np.ndarray"]) -> int:
        """Learn one person's voice from pendant lines between two times, when only
        they were speaking. Replaces any earlier recording enrolled for that name. Every
        pendant line labelled by voice is then labelled again. Returns pieces used.
        """
        import numpy as np

        name = self._clean_name(name)
        if name.casefold() == SOMEONE_ELSE.casefold():
            raise ValueError(f'"{SOMEONE_ELSE}" is kept for voices that are not enrolled')
        lines = self.db.execute(
            "SELECT u.segment, u.start_ms - s.start_ms, u.end_ms - u.start_ms "
            "FROM utterances u JOIN segments s ON s.path = u.segment "
            "WHERE u.source IS NULL AND u.speaker_group IS NULL AND u.start_ms >= ? AND u.end_ms <= ? "
            "AND u.end_ms - u.start_ms >= ? ORDER BY u.segment, u.start_ms",
            (start_ms, end_ms, MIN_SPEAKER_MS)).fetchall()
        piece = ENROL_PIECE_MS * SAMPLE_RATE // 1000
        shortest = MIN_SPEAKER_MS * SAMPLE_RATE // 1000
        voices = []
        loaded: tuple[str, "np.ndarray"] | None = None
        for segment, offset_ms, duration_ms in lines:
            if loaded is None or loaded[0] != segment:
                loaded = (segment, load_audio(self.data_dir / segment))
            first = max(0, offset_ms) * SAMPLE_RATE // 1000
            clip = loaded[1][first : first + duration_ms * SAMPLE_RATE // 1000]
            for at in range(0, len(clip), piece):
                part = clip[at : at + piece]
                if len(part) >= shortest:
                    voices.append(np.asarray(embedder.embed(part), dtype=np.float32))
        if len(voices) < ENROL_MIN_PIECES:
            raise ValueError(
                f"found {len(voices)} usable piece(s) of speech between those times; "
                f"need at least {ENROL_MIN_PIECES} (about {ENROL_MIN_PIECES * ENROL_PIECE_MS // 1000} seconds "
                "of talking, transcribed)")
        found = self.db.execute("SELECT id FROM speakers WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
        speaker_id = found[0] if found else self._new_speaker(name)
        made = int(time.time() * 1000)
        day = datetime.fromtimestamp(start_ms / 1000).strftime("%Y-%m-%d")
        self.db.execute("DELETE FROM voice_samples WHERE speaker_id = ? AND utterance_id IS NULL", (speaker_id,))
        self.db.executemany("INSERT INTO voice_samples (speaker_id, embedding, made_ms, day) VALUES (?, ?, ?, ?)",
                            [(speaker_id, v.tobytes(), made, day) for v in voices])
        self.db.commit()
        self.relabel_by_voice()
        return len(voices)

    # Lines named by hand: a real name, not "Speaker N" or "Someone else", and not
    # given by voice matching (which would only agree with itself).
    # Podcast lines are many voices under one label, so never a voice to learn.
    _HAND_NAMED = ("u.speaker_id IS NOT NULL AND u.by_voice IS NULL AND p.name NOT GLOB 'Speaker [0-9]*' "
                   f"AND p.name != ? AND {podcast.NOT_PODCAST_SQL}")

    def learn_named_voices(self, embedder: Embedder, load_audio: Callable[[Path], "np.ndarray"],
                           on_progress: Callable[[int, int], None] | None = None) -> dict[str, int]:
        """Learn every named person's voice from lines named by hand, then label the
        pendant's lines again. Returns {name: lines learned from} for each person
        with enough lines; people with fewer are left out until they have more.
        """
        import numpy as np

        people = self.db.execute(
            "SELECT DISTINCT u.speaker_id FROM utterances u JOIN speakers p ON p.id = u.speaker_id "
            f"WHERE {self._HAND_NAMED}", (SOMEONE_ELSE,)).fetchall()
        todo = []
        for (sid,) in people:
            (have,) = self.db.execute(
                "SELECT COUNT(*) FROM utterances u JOIN speakers p ON p.id = u.speaker_id "
                f"WHERE u.speaker_id = ? AND u.embedding IS NOT NULL AND {self._HAND_NAMED}",
                (sid, SOMEONE_ELSE)).fetchone()
            todo += self.db.execute(
                "SELECT u.id, u.segment, u.start_ms - s.start_ms, u.end_ms - u.start_ms "
                "FROM utterances u JOIN segments s ON s.path = u.segment JOIN speakers p ON p.id = u.speaker_id "
                f"WHERE u.speaker_id = ? AND u.embedding IS NULL AND u.end_ms - u.start_ms >= ? AND {self._HAND_NAMED} "
                "ORDER BY random() LIMIT ?",
                (sid, MIN_SPEAKER_MS, SOMEONE_ELSE, max(0, LEARN_LINES_PER_PERSON - have))).fetchall()
        todo.sort(key=lambda row: row[1])  # one decode per audio file
        loaded: tuple[str, "np.ndarray"] | None = None
        for n, (uid, segment, offset_ms, duration_ms) in enumerate(todo, 1):
            if on_progress:
                on_progress(n - 1, len(todo))
            if loaded is None or loaded[0] != segment:
                path = self.data_dir / segment
                # Audio that is gone (deleted, or never kept) is skipped.
                loaded = (segment, load_audio(path) if path.exists() else np.zeros(0, dtype=np.float32))
            first = max(0, offset_ms) * SAMPLE_RATE // 1000
            clip = loaded[1][first : first + min(duration_ms, MAX_FINGERPRINT_MS) * SAMPLE_RATE // 1000]
            if len(clip) < MIN_SPEAKER_MS * SAMPLE_RATE // 1000:
                continue
            try:
                voice = np.asarray(embedder.embed(clip), dtype=np.float32)
            except Exception:  # one clip the model cannot take must not stop the rest
                continue
            self.db.execute("UPDATE utterances SET embedding = ? WHERE id = ?", (voice.tobytes(), uid))
            self.db.commit()
        if on_progress and todo:
            on_progress(len(todo), len(todo))
        # Each person's fingerprinted named lines become their voice samples.
        self.db.execute("DELETE FROM voice_samples WHERE utterance_id IS NOT NULL")
        made = int(time.time() * 1000)
        learned: dict[str, int] = {}
        for (sid,) in people:
            rows = self.db.execute(
                "SELECT u.id, u.embedding, u.start_ms, p.name FROM utterances u JOIN speakers p ON p.id = u.speaker_id "
                f"WHERE u.speaker_id = ? AND u.embedding IS NOT NULL AND {self._HAND_NAMED} "
                "ORDER BY random() LIMIT ?", (sid, SOMEONE_ELSE, LEARN_LINES_PER_PERSON)).fetchall()
            if len(rows) < MIN_LEARN_LINES:
                continue
            self.db.executemany(
                "INSERT INTO voice_samples (speaker_id, embedding, made_ms, utterance_id, day) VALUES (?, ?, ?, ?, ?)",
                [(sid, blob, made, uid, datetime.fromtimestamp(start / 1000).strftime("%Y-%m-%d"))
                 for uid, blob, start, _name in rows])
            learned[rows[0][3]] = len(rows)
        self.db.commit()
        self.relabel_by_voice()
        return learned

    def forget_voice(self, speaker_id: int) -> None:
        """Stop recognising an enrolled voice. Lines it labelled go back to unlabelled."""
        self.db.execute("DELETE FROM voice_samples WHERE speaker_id = ?", (speaker_id,))
        self.db.commit()
        self.relabel_by_voice()

    def relabel_by_voice(self) -> int:
        """Redo every label that came from voice matching, and replace the automatic
        "Speaker N" groups on pendant lines. Names given by hand stay."""
        auto = "SELECT id FROM speakers WHERE name GLOB 'Speaker [0-9]*'"
        self.db.execute(
            "UPDATE utterances SET speaker_id = NULL, by_voice = NULL WHERE by_voice = 1 "
            f"OR (source IS NULL AND speaker_group IS NULL AND speaker_id IN ({auto}))")
        self._drop_unused_speakers()
        self.db.commit()
        labelled = self._assign_by_voiceprint() if self.has_voiceprint() else 0
        self.rewrite_all_transcripts()
        return labelled

    def _drop_unused_speakers(self, keep: int | None = None) -> None:
        """Delete speakers with no lines, other than enrolled voices (and `keep`)."""
        self.db.execute(
            "DELETE FROM speakers WHERE id != ? "
            "AND id NOT IN (SELECT speaker_id FROM utterances WHERE speaker_id IS NOT NULL) "
            "AND id NOT IN (SELECT speaker_id FROM voice_samples)", (-1 if keep is None else keep,))

    def _voice_profiles(self):
        """(average fingerprint of all lines, {speaker id: centred unit profile}), or None."""
        import numpy as np

        book = self._voice_book()
        if book is None:
            return None
        mean = book[0]
        profiles: dict[int, list] = {}
        for sid, blob in self.db.execute("SELECT speaker_id, embedding FROM voice_samples"):
            profiles.setdefault(sid, []).append(np.frombuffer(blob, dtype=np.float32).astype(np.float64))
        out = {}
        for sid, voices in profiles.items():
            if len(voices) < min(MIN_LEARN_LINES, ENROL_MIN_PIECES):
                continue
            v = sum(voices) / len(voices) - mean
            out[sid] = v / (np.linalg.norm(v) or 1.0)
        return mean, out

    @staticmethod
    def _centred(voice, mean):
        import numpy as np

        v = voice - mean
        return v / (np.linalg.norm(v) or 1.0)

    def _assign_by_voiceprint(self) -> int:
        """Label unlabelled pendant lines by comparing them with the enrolled voices."""
        import numpy as np

        ready = self._voice_profiles()
        if ready is None:
            return 0
        mean, profiles = ready
        pending = self.db.execute(
            "SELECT id, turn_embedding, embedding FROM utterances "
            "WHERE (embedding IS NOT NULL OR turn_embedding IS NOT NULL) "
            "AND speaker_id IS NULL AND source IS NULL AND speaker_group IS NULL ORDER BY start_ms, id"
        ).fetchall()
        other: int | None = None
        changed = []
        for uid, *blobs in pending:
            # The turn's voice first; the line's own if there is none or it is too close to call.
            for blob in blobs:
                if blob is None:
                    continue
                line = self._centred(np.frombuffer(blob, dtype=np.float32).astype(np.float64), mean)
                best, score = max(((sid, float(line @ p)) for sid, p in profiles.items()), key=lambda x: x[1])
                if score >= VOICE_MATCH or score <= VOICE_OTHER:
                    break
            if score >= VOICE_MATCH:
                target = best
            elif score <= VOICE_OTHER:
                if other is None:
                    found = self.db.execute("SELECT id FROM speakers WHERE name = ?", (SOMEONE_ELSE,)).fetchone()
                    other = found[0] if found else self._new_speaker(SOMEONE_ELSE)
                target = other
            else:
                continue  # too close to call: left unlabelled
            self.db.execute("UPDATE utterances SET speaker_id = ?, by_voice = 1 WHERE id = ?", (target, uid))
            changed.append(uid)
        self.db.commit()
        for at in range(0, len(changed), 20000):  # SQLite takes at most 32,766 values in one query
            some = changed[at:at + 20000]
            self._rewrite_days(f"id IN ({','.join('?' * len(some))})", tuple(some))
        return len(changed)

    def voice_check(self) -> list[dict]:
        """How well each known voice is told apart, measured fairly.

        Every line named by hand (and every enrolment piece) is scored against
        each known voice as learned from the other days only, so a line is never
        compared with itself or with its own room. "you" holds the scores of that
        person's own lines, "others" those of everyone else's. "split" says how
        the pendant's lines are labelled now.
        """
        import numpy as np

        ready = self._voice_profiles()
        if ready is None:
            return []
        mean, profiles = ready
        samples: dict[int, list] = {}
        for sid, blob, day, uid in self.db.execute(
                "SELECT speaker_id, embedding, day, utterance_id FROM voice_samples"):
            samples.setdefault(sid, []).append((day or "", uid, np.frombuffer(blob, dtype=np.float32).astype(np.float64)))
        evidence = [(sid, datetime.fromtimestamp(start / 1000).strftime("%Y-%m-%d"),
                     np.frombuffer(blob, dtype=np.float32).astype(np.float64))
                    for sid, blob, start in self.db.execute(
                        "SELECT u.speaker_id, u.embedding, u.start_ms FROM utterances u "
                        "JOIN speakers p ON p.id = u.speaker_id "
                        f"WHERE u.embedding IS NOT NULL AND {self._HAND_NAMED}", (SOMEONE_ELSE,))]
        # Enrolment pieces are evidence too (named lines already are, once each).
        evidence += [(sid, day, v) for sid, pieces in samples.items() for day, uid, v in pieces if uid is None]
        counts = dict(self.db.execute(
            "SELECT speaker_id, COUNT(*) FROM utterances WHERE by_voice = 1 GROUP BY speaker_id").fetchall())
        (unsure,) = self.db.execute(
            "SELECT COUNT(*) FROM utterances WHERE embedding IS NOT NULL AND speaker_id IS NULL "
            "AND source IS NULL AND speaker_group IS NULL").fetchone()
        other = self.db.execute("SELECT id FROM speakers WHERE name = ?", (SOMEONE_ELSE,)).fetchone()
        out = []
        for sid in profiles:
            by_day: dict[str, list] = {}
            for day, _uid, v in samples.get(sid, []):
                by_day.setdefault(day, []).append(v)
            total = sum((sum(vs) for vs in by_day.values()), np.zeros_like(mean))
            size = sum(len(vs) for vs in by_day.values())
            you, others = [], []
            for who, day, v in evidence:
                held = by_day.get(day, [])
                if size - len(held) < 1:
                    continue  # everything known about this voice is from that day
                rest = (total - sum(held, np.zeros_like(mean))) / (size - len(held)) - mean
                score = float(self._centred(v, mean) @ (rest / (np.linalg.norm(rest) or 1.0)))
                (you if who == sid else others).append(score)
            (name,) = self.db.execute("SELECT name FROM speakers WHERE id = ?", (sid,)).fetchone()
            out.append({
                "id": sid, "name": name, "you": you, "others": others,
                "split": {"you": counts.get(sid, 0),
                          "someone_else": counts.get(other[0], 0) if other else 0,
                          "unsure": unsure},
            })
        return out

    def _voice_book(self):
        """(average fingerprint, {speaker id: [sum of fingerprints, count]}), or None.

        Speaker centroids are worked out from the lines assigned to each speaker,
        so merging or reassigning lines never leaves a stale centroid behind.
        """
        import numpy as np

        # Podcast lines are many voices under one label: never a voice to match against.
        rows = self.db.execute(
            "SELECT u.speaker_id, u.embedding FROM utterances u LEFT JOIN speakers p ON p.id = u.speaker_id "
            f"WHERE u.embedding IS NOT NULL AND {podcast.NOT_PODCAST_SQL}").fetchall()
        if len(rows) < MIN_FINGERPRINTS:
            return None
        total = None
        sums: dict[int, list] = {}
        for speaker_id, blob in rows:
            voice = np.frombuffer(blob, dtype=np.float32).astype(np.float64)
            total = voice if total is None else total + voice
            if speaker_id is not None:
                entry = sums.setdefault(speaker_id, [np.zeros_like(voice), 0])
                entry[0] = entry[0] + voice
                entry[1] += 1
        # The average fingerprint is mostly the microphone and the room, not
        # anyone's voice. Subtracting it is what makes voices separable.
        return total / len(rows), sums

    @staticmethod
    def _match(voice, book, exclude=()) -> int | None:
        """The known speaker this fingerprint belongs to, if any is close enough."""
        import numpy as np

        mean, sums = book

        def unit(v):
            norm = np.linalg.norm(v)
            return v / norm if norm else v

        centred = unit(voice - mean)
        best, best_score = None, MATCH_THRESHOLD
        for speaker_id, (voice_sum, count) in sums.items():
            if speaker_id in exclude or not count:
                continue
            score = float(centred @ unit(voice_sum / count - mean))
            if score >= best_score:
                best, best_score = speaker_id, score
        return best

    def _new_speaker(self, name: str | None = None) -> int:
        cur = self.db.execute("INSERT INTO speakers (name, voice_sum, lines) VALUES ('', x'', 0)")
        speaker_id = cur.lastrowid
        self.db.execute("UPDATE speakers SET name = ? WHERE id = ?",
                        (name or f"Speaker {speaker_id}", speaker_id))
        return speaker_id

    def _assign_speakers(self) -> int:
        """Group fingerprinted lines recorded from the pendant into speakers."""
        import numpy as np

        book = self._voice_book()
        if book is None:
            return 0
        pending = self.db.execute(
            "SELECT id, embedding FROM utterances WHERE embedding IS NOT NULL "
            "AND speaker_id IS NULL AND source IS NULL AND speaker_group IS NULL ORDER BY start_ms, id"
        ).fetchall()
        for uid, blob in pending:
            voice = np.frombuffer(blob, dtype=np.float32).astype(np.float64)
            speaker_id = self._match(voice, book)
            if speaker_id is None:
                speaker_id = self._new_speaker()
            entry = book[1].setdefault(speaker_id, [np.zeros_like(voice), 0])
            entry[0] = entry[0] + voice
            entry[1] += 1
            self.db.execute("UPDATE utterances SET speaker_id = ? WHERE id = ?", (speaker_id, uid))
        self.db.commit()
        ids = [uid for uid, _ in pending]
        for at in range(0, len(ids), 20000):  # SQLite takes at most 32,766 values in one query
            some = ids[at:at + 20000]
            self._rewrite_days(f"id IN ({','.join('?' * len(some))})", tuple(some))
        return len(pending)

    # Imported conversations already say which lines share a speaker, so a few
    # long lines per speaker are enough to recognise the voice.
    _PICKS_PER_SPEAKER = 5
    _PICK_MAX_MS = 15000

    def link_imported_speakers(
        self,
        embedder: Embedder,
        load_audio: Callable[[Path], "np.ndarray"],
        on_progress: Callable[[int, int], None] | None = None,
    ) -> tuple[int, int]:
        """Link the per-conversation speakers of imported conversations to people.

        Returns (speakers linked, conversations where the closest voice was already
        taken by another speaker of the same conversation).
        """
        import numpy as np

        # Every imported speaker without a fingerprint yet, including ones the user
        # has already named: a named voice is what the others get matched against.
        groups = self.db.execute(
            "SELECT source, source_speaker FROM utterances "
            "WHERE source IS NOT NULL AND source_speaker != '' "
            "GROUP BY source, source_speaker HAVING SUM(embedding IS NOT NULL) = 0").fetchall()
        picks = []
        for source, label in groups:
            picks += self.db.execute(
                "SELECT u.id, u.segment, u.start_ms - s.start_ms, u.end_ms - u.start_ms "
                "FROM utterances u JOIN segments s ON s.path = u.segment "
                "WHERE u.source = ? AND u.source_speaker = ? AND u.end_ms - u.start_ms >= ? "
                "AND u.embedding IS NULL ORDER BY u.end_ms - u.start_ms DESC LIMIT ?",
                (source, label, MIN_SPEAKER_MS, self._PICKS_PER_SPEAKER)).fetchall()
        picks.sort(key=lambda row: row[1])  # one decode per audio file
        loaded: tuple[str, "np.ndarray"] | None = None
        for n, (uid, segment, offset_ms, duration_ms) in enumerate(picks, 1):
            if loaded is None or loaded[0] != segment:
                loaded = (segment, load_audio(self.data_dir / segment))
            first = max(0, offset_ms) * SAMPLE_RATE // 1000
            clip = loaded[1][first : first + min(duration_ms, self._PICK_MAX_MS) * SAMPLE_RATE // 1000]
            if len(clip) >= MIN_SPEAKER_MS * SAMPLE_RATE // 1000:
                voice = np.asarray(embedder.embed(clip), dtype=np.float32)
                self.db.execute("UPDATE utterances SET embedding = ? WHERE id = ?", (voice.tobytes(), uid))
                self.db.commit()  # keep write locks short: the Lifelog may be saving too
            if on_progress:
                on_progress(n, len(picks))
        return self._link_imported()

    def _link_imported(self) -> tuple[int, int]:
        import numpy as np

        book = self._voice_book()
        if book is None:
            return 0, 0
        taken: dict[str, set[int]] = {}
        for source, speaker_id in self.db.execute(
                "SELECT DISTINCT source, speaker_id FROM utterances "
                "WHERE source IS NOT NULL AND speaker_id IS NOT NULL"):
            taken.setdefault(source, set()).add(speaker_id)
        # Speakers who said the most first: their fingerprints are the most reliable.
        groups = self.db.execute(
            "SELECT source, source_speaker FROM utterances "
            "WHERE source IS NOT NULL AND source_speaker != '' AND speaker_id IS NULL "
            "GROUP BY source, source_speaker ORDER BY SUM(end_ms - start_ms) DESC").fetchall()
        linked = conflicts = 0
        for source, label in groups:
            voices = [np.frombuffer(blob, dtype=np.float32).astype(np.float64)
                      for (blob,) in self.db.execute(
                          "SELECT embedding FROM utterances WHERE source = ? AND source_speaker = ? "
                          "AND embedding IS NOT NULL", (source, label))]
            if not voices:
                continue  # no audio, or nothing long enough to judge
            voice = sum(voices) / len(voices)
            used = taken.setdefault(source, set())
            # Two speakers of one conversation are different people, whatever the voices say.
            speaker_id = self._match(voice, book, exclude=used)
            if used and self._match(voice, book) in used:
                conflicts += 1
            if speaker_id is None:
                speaker_id = self._new_speaker()
            entry = book[1].setdefault(speaker_id, [np.zeros_like(voice), 0])
            entry[0] = entry[0] + sum(voices)
            entry[1] += len(voices)
            used.add(speaker_id)
            self.db.execute(
                "UPDATE utterances SET speaker_id = ? WHERE source = ? AND source_speaker = ?",
                (speaker_id, source, label))
            linked += 1
        self.db.commit()
        if linked:
            self.rewrite_all_transcripts()
        return linked, conflicts

    def unlink_imported_speakers(self) -> int:
        """Undo automatic linking: imported speakers that were never given a real
        name go back to their per-conversation labels. Named ones are kept.

        Returns how many per-conversation speakers were unlinked.
        """
        auto = "SELECT id FROM speakers WHERE name = 'Speaker ' || id"
        (count,) = self.db.execute(
            "SELECT COUNT(*) FROM (SELECT 1 FROM utterances WHERE source IS NOT NULL "
            f"AND speaker_id IN ({auto}) GROUP BY source, source_speaker)").fetchone()
        self.db.execute(
            f"UPDATE utterances SET speaker_id = NULL WHERE source IS NOT NULL AND speaker_id IN ({auto})")
        self._drop_unused_speakers()
        self.db.commit()
        if count:
            self.rewrite_all_transcripts()
        return count

    def speakers(self) -> list[tuple[int, str, int]]:
        """(id, name, lines) for every speaker, most lines first."""
        return self.db.execute(
            "SELECT s.id, s.name, COUNT(u.id) FROM speakers s "
            "LEFT JOIN utterances u ON u.speaker_id = s.id "
            "GROUP BY s.id ORDER BY COUNT(u.id) DESC, s.id").fetchall()

    def _named_lines(self, speaker_id: int | None = None) -> list[tuple[int, str, int, int, int | None]]:
        """(speaker id, name, start, end, conversation id or None) for every line of a named
        person, oldest first. A line belongs to the titled conversation whose span holds it."""
        from bisect import bisect_right

        talks = self.db.execute(
            "SELECT start_ms, end_ms, id FROM conversations WHERE status = 'done' ORDER BY start_ms").fetchall()
        starts = [talk[0] for talk in talks]
        only, who = ("AND s.id = ? ", (speaker_id,)) if speaker_id is not None else ("", ())
        out = []
        for sid, name, start, end in self.db.execute(
                "SELECT s.id, s.name, u.start_ms, u.end_ms FROM utterances u JOIN speakers s ON s.id = u.speaker_id "
                "WHERE s.name NOT GLOB 'Speaker [0-9]*' AND s.name NOT LIKE 'podcast' " + only +
                "ORDER BY u.start_ms", who):
            at = bisect_right(starts, start) - 1
            talk = talks[at][2] if at >= 0 and start <= talks[at][1] else None
            out.append((sid, name, start, end, talk))
        return out

    def people(self) -> list[dict]:
        """Every person somebody named, most recently heard first: how much they said, in how
        many conversations and on how many days, and when they were first and last heard.

        Only lines carrying the name count. A name given in one recording does not carry to
        that voice elsewhere, so these are floors, not totals.
        """
        found: dict[int, dict] = {}
        for sid, name, start, end, talk in self._named_lines():
            p = found.setdefault(sid, {"id": sid, "name": name, "lines": 0, "ms": 0, "first": start, "last": start,
                                       "talks": set(), "days": set()})
            p["lines"] += 1
            p["ms"] += max(0, end - start)
            p["last"] = max(p["last"], start)
            if talk is not None:
                p["talks"].add(talk)
            p["days"].add(datetime.fromtimestamp(start / 1000).strftime("%Y-%m-%d"))
        return [
            {"id": p["id"], "name": p["name"], "lines": p["lines"], "ms": p["ms"], "first": p["first"],
             "last": p["last"], "conversations": len(p["talks"]), "days": len(p["days"])}
            for p in sorted(found.values(), key=lambda p: (-p["last"], p["name"]))]

    def person(self, speaker_id: int) -> dict:
        """One named person: the conversations they were heard in, newest first, with how long
        they spoke in each."""
        row = self.db.execute("SELECT name FROM speakers WHERE id = ?", (speaker_id,)).fetchone()
        if row is None:
            raise ValueError(f"there is no speaker {speaker_id}")
        spoke: dict[int, list[int]] = {}
        for _sid, _name, start, end, talk in self._named_lines(speaker_id):
            if talk is not None:
                entry = spoke.setdefault(talk, [0, 0])
                entry[0] += max(0, end - start)
                entry[1] += 1
        talks = []
        for cid, (ms, lines) in spoke.items():
            start, end, title = self.db.execute(
                "SELECT start_ms, end_ms, title FROM conversations WHERE id = ?", (cid,)).fetchone()
            talks.append({"id": cid, "title": title, "start": start, "end": end, "ms": ms, "lines": lines,
                          "day": datetime.fromtimestamp(start / 1000).strftime("%Y-%m-%d")})
        return {"id": speaker_id, "name": row[0], "conversations": sorted(talks, key=lambda t: -t["start"])}

    def named_speakers(self) -> list[tuple[str, int, int | None]]:
        """(name, lines, when last heard) for every speaker somebody named, most recently heard first.

        Speakers still carrying a number ("Speaker 2") are left out.
        """
        return self.db.execute(
            "SELECT s.name, COUNT(u.id), MAX(u.start_ms) FROM speakers s "
            "LEFT JOIN utterances u ON u.speaker_id = s.id "
            "WHERE s.name NOT GLOB 'Speaker [0-9]*' "
            "GROUP BY s.id ORDER BY MAX(u.start_ms) DESC, s.name").fetchall()

    @staticmethod
    def _clean_name(name: str) -> str:
        name = " ".join(name.split())
        if not name:
            raise ValueError("a speaker needs a name")
        return name

    def rename_speaker(self, speaker_id: int, name: str) -> int:
        """Name a speaker everywhere. Giving it another speaker's name merges the two.

        Returns the id that now holds those lines.
        """
        name = self._clean_name(name)
        if self.db.execute("SELECT 1 FROM speakers WHERE id = ?", (speaker_id,)).fetchone() is None:
            raise ValueError(f"there is no speaker {speaker_id}")
        other = self.db.execute(
            "SELECT id FROM speakers WHERE id != ? AND name = ? COLLATE NOCASE",
            (speaker_id, name)).fetchone()
        keep = speaker_id
        if other is None:
            self.db.execute("UPDATE speakers SET name = ? WHERE id = ?", (name, speaker_id))
        else:
            keep = other[0]
            self.db.execute("UPDATE utterances SET speaker_id = ? WHERE speaker_id = ?", (keep, speaker_id))
            if self.db.execute("SELECT 1 FROM voice_samples WHERE speaker_id = ?", (keep,)).fetchone() is None:
                self.db.execute("UPDATE voice_samples SET speaker_id = ? WHERE speaker_id = ?", (keep, speaker_id))
            else:  # both were enrolled: keep the voice of the one being merged into
                self.db.execute("DELETE FROM voice_samples WHERE speaker_id = ?", (speaker_id,))
            self.db.execute("DELETE FROM speakers WHERE id = ?", (speaker_id,))
        self.db.commit()
        self._rewrite_days("speaker_id = ?", (keep,))
        return keep

    def rename_conversation(self, conversation_id: int, title: str) -> str:
        """Give a conversation the title the user typed. Returns the title as kept.

        Summarising only titles conversations it has not seen, so this is never overwritten.
        """
        title = " ".join(title.split())
        if not title:
            raise ValueError("a conversation needs a title")
        found = self.db.execute(
            "SELECT start_ms, end_ms FROM conversations WHERE id = ? AND status = 'done'",
            (conversation_id,)).fetchone()
        if found is None:
            raise ValueError(f"there is no conversation {conversation_id}")
        self.db.execute("UPDATE conversations SET title = ? WHERE id = ?", (title, conversation_id))
        self.db.commit()
        self._rewrite_days("start_ms >= ? AND start_ms <= ?", found)  # the title heads its lines in the transcript
        return title

    def assign_line_speaker(self, utterance_id: int, name: str) -> int:
        """Say who spoke a line, here only.

        Where the conversation has numbered speakers (an imported one, or one
        transcribed by a hosted service) this covers every line of that speaker
        in that conversation; otherwise just the one line. The name is matched
        to an existing speaker or creates a new one.
        """
        name = self._clean_name(name)
        row = self.db.execute(
            "SELECT speaker_group, source_speaker FROM utterances WHERE id = ?", (utterance_id,)).fetchone()
        if row is None:
            raise ValueError(f"there is no line {utterance_id}")
        found = self.db.execute(
            "SELECT id FROM speakers WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
        target = found[0] if found else self._new_speaker(name)
        if row[0] and row[1]:
            where, params = "speaker_group = ? AND source_speaker = ?", (row[0], row[1])
        else:
            where, params = "id = ?", (utterance_id,)
        self.db.execute(f"UPDATE utterances SET speaker_id = ?, by_voice = NULL WHERE {where}", (target, *params))
        # Drop speakers this left with no lines.
        self._drop_unused_speakers(keep=target)
        self.db.commit()
        self._rewrite_days(where, params)
        return target

    def reset_speakers(self) -> int:
        """Forget all speakers and names, and group every stored fingerprint again."""
        self.db.execute("UPDATE utterances SET speaker_id = NULL, by_voice = NULL")
        self.db.execute("DELETE FROM speakers WHERE id NOT IN (SELECT speaker_id FROM voice_samples)")
        self.db.commit()
        labelled = self._assign_by_voiceprint() if self.has_voiceprint() else self._assign_speakers()
        self.rewrite_all_transcripts()
        return labelled

    # --- conversations, summaries and reminders ------------------------------------

    def build_conversations(self, now_ms: int | None = None) -> int:
        """Group lines newer than the last conversation into conversations.

        A conversation ends at a silence of CONVERSATION_GAP_MS. The most recent
        one is left alone until that much time has passed, in case it continues.
        """
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        (after,) = self.db.execute("SELECT COALESCE(MAX(end_ms), 0) FROM conversations").fetchone()
        rows = self.db.execute(
            "SELECT start_ms, end_ms FROM utterances WHERE start_ms > ? ORDER BY start_ms, id",
            (after,),
        ).fetchall()
        groups: list[list[int]] = []
        for start, end in rows:
            if groups and start - groups[-1][1] <= CONVERSATION_GAP_MS:
                groups[-1][1] = max(groups[-1][1], end)
            else:
                groups.append([start, end])
        if groups and now_ms - groups[-1][1] <= CONVERSATION_GAP_MS:
            groups.pop()  # may still be going on
        # A recording added from a file can be older than everything above: last
        # week's Voice Memo. Its lines become conversations too, wherever they fall.
        late: list[list[int]] = []
        for start, end in self.db.execute(
                "SELECT u.start_ms, u.end_ms FROM utterances u WHERE u.start_ms <= ? "
                "AND u.segment IN (SELECT path FROM segments WHERE first_page < 0 AND path LIKE 'audio/%/added_%') "
                "AND NOT EXISTS (SELECT 1 FROM conversations c WHERE u.start_ms BETWEEN c.start_ms AND c.end_ms) "
                "ORDER BY u.start_ms, u.id", (after,)):
            if late and start - late[-1][1] <= CONVERSATION_GAP_MS:
                late[-1][1] = max(late[-1][1], end)
            else:
                late.append([start, end])
        groups += late
        self.db.executemany(
            "INSERT INTO conversations (start_ms, end_ms, status) VALUES (?, ?, 'pending')", groups)
        self._place_reminders()
        self.db.commit()
        return len(groups)

    def conversation_text(self, start_ms: int, end_ms: int) -> tuple[str, int, list[int]]:
        """The transcript handed to the summariser, how many words were said, and
        the id of each numbered line.

        Lines labelled Podcast are left out, so a summary is about what the people
        there said, unless that leaves too little: then it is a podcast, and the
        summary says what it was about."""
        rows = self.db.execute(
            "SELECT u.id, u.start_ms, u.text, COALESCE(s.name, 'Speaker ' || NULLIF(u.source_speaker, '')) "
            "FROM utterances u LEFT JOIN speakers s ON s.id = u.speaker_id "
            "WHERE u.start_ms >= ? AND u.start_ms <= ? ORDER BY u.start_ms, u.id",
            (start_ms, end_ms),
        ).fetchall()
        people = [row for row in rows if not podcast.is_podcast_name(row[3])]
        if len(people) < len(rows) and sum(len(row[2].split()) for row in people) >= MIN_DIGEST_WORDS:
            rows = people
        transcript = "\n".join(
            f"{n}. [{datetime.fromtimestamp(ts / 1000).strftime('%H:%M')}] {name or 'Unknown'}: {text}"
            for n, (_id, ts, text, name) in enumerate(rows, 1)
        )
        return transcript, sum(len(row[2].split()) for row in rows), [row[0] for row in rows]

    def write_notes(
        self,
        summarizer: Summarizer,
        lo_ms: int,
        hi_ms: int,
        redo: bool = False,
        on_progress: Callable[[int, int], None] | None = None,
    ) -> int:
        """Write notes for the conversations that began in [lo_ms, hi_ms) and have none.

        Returns how many were written. Titles and summaries are left alone. What
        is still to be done becomes suggested reminders, but only for a
        conversation that has none, so nothing is suggested twice. A DigestError
        stops the run; notes already written are kept.
        """
        rows = self.db.execute(
            "SELECT id, start_ms, end_ms FROM conversations WHERE status = 'done' "
            "AND start_ms >= ? AND start_ms < ?" + ("" if redo else " AND notes IS NULL") + " ORDER BY start_ms",
            (lo_ms, hi_ms)).fetchall()
        done = 0
        for n, (cid, start_ms, end_ms) in enumerate(rows, 1):
            text, words, line_ids = self.conversation_text(start_ms, end_ms)
            found: dict = {"notes": [], "todos": []}
            if words >= MIN_DIGEST_WORDS:
                try:
                    found = summarizer.notes(self.event_note(start_ms, end_ms) + text)
                except DigestDeclined:
                    pass
            for item in [*found["notes"], *found["todos"]]:
                # The model cites a line number; keep the line's own id.
                cited = item["line"]
                item["line"] = line_ids[cited - 1] if cited and 1 <= cited <= len(line_ids) else None
            self.db.execute("UPDATE conversations SET notes = ? WHERE id = ?", (json.dumps(found["notes"]), cid))
            if not self.db.execute("SELECT 1 FROM reminders WHERE conversation_id = ? AND source IS NULL",
                                   (cid,)).fetchone():
                for todo in found["todos"]:
                    self.db.execute(
                        "INSERT INTO reminders (conversation_id, text, created_ms, utterance_id) VALUES (?, ?, ?, ?)",
                        (cid, todo["text"], start_ms, todo["line"]))
            self.db.commit()
            done += 1
            if on_progress:
                on_progress(n, len(rows))
        return done

    def link_reminders_to_lines(self) -> int:
        """Find the line each unlinked reminder came from, by its wording."""
        linked = 0
        rows = self.db.execute(
            "SELECT r.id, r.text, c.start_ms, c.end_ms FROM reminders r "
            "JOIN conversations c ON c.id = r.conversation_id WHERE r.utterance_id IS NULL").fetchall()
        for reminder_id, text, start_ms, end_ms in rows:
            lines = self.db.execute(
                "SELECT id, text FROM utterances WHERE start_ms >= ? AND start_ms <= ? "
                "ORDER BY start_ms, id", (start_ms, end_ms)).fetchall()
            line_id = best_matching_line(text, lines)
            if line_id is not None:
                self.db.execute("UPDATE reminders SET utterance_id = ? WHERE id = ?", (line_id, reminder_id))
                linked += 1
        self.db.commit()
        return linked

    def digest_pending(
        self,
        summarizer: Summarizer,
        on_progress: Callable[[int, int], None] | None = None,
    ) -> int:
        """Title, summarise and extract reminders for new conversations.

        Returns how many were summarised. A DigestError from the engine stops the
        run and leaves the rest pending for next time.
        """
        self.build_conversations()
        pending = self.db.execute(
            "SELECT id, start_ms, end_ms FROM conversations WHERE status = 'pending' ORDER BY start_ms"
        ).fetchall()
        done = 0
        for n, (cid, start_ms, end_ms) in enumerate(pending, 1):
            text, words, line_ids = self.conversation_text(start_ms, end_ms)
            if words < MIN_DIGEST_WORDS:
                self.db.execute("UPDATE conversations SET status = 'short' WHERE id = ?", (cid,))
            else:
                try:
                    result = summarizer.summarize(self.event_note(start_ms, end_ms) + text)
                except DigestDeclined:
                    self.db.execute("UPDATE conversations SET status = 'skipped' WHERE id = ?", (cid,))
                else:
                    self._save_digest(cid, start_ms, result, line_ids, summarizer.name)
                    done += 1
            self.db.commit()
            self._rewrite_days("start_ms >= ? AND start_ms <= ?", (start_ms, end_ms))
            if on_progress:
                on_progress(n, len(pending))
        if hasattr(summarizer, "recap"):
            self.recap_pending(summarizer)  # days that have just been completed
        return done

    def _save_digest(self, cid: int, start_ms: int, result: dict, line_ids: list[int], engine: str) -> None:
        """Store a summariser's title, summary, kind and reminders for a conversation.
        A kind the person gave is kept."""
        self.db.execute(
            "UPDATE conversations SET status = 'done', title = ?, summary = ?, engine = ?, "
            "kind = CASE WHEN kind_by = 'you' THEN kind ELSE ? END, "
            "kind_by = CASE WHEN kind_by = 'you' THEN kind_by ELSE ? END WHERE id = ?",
            (result["title"], json.dumps(result["summary"]), engine,
             result.get("kind"), "ai" if result.get("kind") else None, cid))
        for reminder in result["reminders"]:
            # The model cites a line number; fall back to matching the wording.
            if isinstance(reminder, str):
                reminder = {"text": reminder, "line": None}
            cited = reminder.get("line")
            line_id = line_ids[cited - 1] if cited and 1 <= cited <= len(line_ids) else None
            self.db.execute(
                "INSERT INTO reminders (conversation_id, text, created_ms, utterance_id) "
                "VALUES (?, ?, ?, ?)", (cid, reminder["text"], start_ms, line_id))
        self.link_reminders_to_lines()

    def resummarize(self, conversation_id: int, summarizer: Summarizer) -> dict:
        """Write one conversation's title, summary and reminders again, e.g. after
        lines in it were labelled Podcast. Reminders already kept or done stay;
        suggested ones are replaced. Its notes are dropped, to be written again."""
        found = self.db.execute(
            "SELECT start_ms, end_ms FROM conversations WHERE id = ? AND status = 'done'",
            (conversation_id,)).fetchone()
        if found is None:
            raise ValueError("no such conversation")
        start_ms, end_ms = found
        text, _words, line_ids = self.conversation_text(start_ms, end_ms)
        result = summarizer.summarize(text)  # DigestError / DigestDeclined go to the caller
        self.db.execute("DELETE FROM reminders WHERE conversation_id = ? AND status = 'suggested' "
                        "AND source IS NULL AND id NOT IN (SELECT reminder_id FROM reminder_links)",
                        (conversation_id,))
        self.db.execute("UPDATE conversations SET notes = NULL WHERE id = ?", (conversation_id,))
        self._save_digest(conversation_id, start_ms, result, line_ids, summarizer.name)
        self.db.commit()
        self._rewrite_days("start_ms >= ? AND start_ms <= ?", (start_ms, end_ms))
        return {"title": result["title"], "summary": result["summary"]}

    # --- podcast lines -------------------------------------------------------------------

    def _podcast_speaker(self) -> int:
        found = self.db.execute("SELECT id FROM speakers WHERE name = ? COLLATE NOCASE",
                                (podcast.SPEAKER,)).fetchone()
        return found[0] if found else self._new_speaker(podcast.SPEAKER)

    def mark_podcast(self, first_id: int, last_id: int, is_podcast: bool = True) -> int:
        """Label every line from `first_id` to `last_id` (inclusive, in time order) as
        Podcast, or, with is_podcast False, say they are not: lines labelled Podcast
        go back to unlabelled and the stretch is not suggested again. Returns how many
        lines changed."""
        ends = self.db.execute(
            "SELECT start_ms, id FROM utterances WHERE id IN (?, ?)", (first_id, last_id)).fetchall()
        if len(ends) != (1 if first_id == last_id else 2):
            raise ValueError("no such line")
        (lo, lo_id), (hi, hi_id) = sorted(ends)[0], sorted(ends)[-1]
        if hi - lo > SESSION_MAX_MS:
            raise ValueError("that stretch is too long; mark at most three hours at a time")
        where = "(start_ms > ? OR (start_ms = ? AND id >= ?)) AND (start_ms < ? OR (start_ms = ? AND id <= ?))"
        params = (lo, lo, lo_id, hi, hi, hi_id)
        if is_podcast:
            target = self._podcast_speaker()
            changed = self.db.execute(
                f"UPDATE utterances SET speaker_id = ?, by_voice = NULL, not_podcast = NULL WHERE {where}",
                (target, *params)).rowcount
        else:
            pod = f"speaker_id IN (SELECT id FROM speakers WHERE name LIKE '{podcast.SPEAKER}')"
            changed = self.db.execute(
                f"UPDATE utterances SET speaker_id = NULL, by_voice = NULL WHERE {where} AND {pod}",
                params).rowcount
            self.db.execute(f"UPDATE utterances SET not_podcast = 1 WHERE {where}", params)
            self._drop_unused_speakers()
        self.db.commit()
        self._rewrite_days(where, params)
        return changed

    def _wearers(self) -> set[int]:
        """The wearer: whoever enrolled a recording of their own voice, else the known
        voice with the most lines named by hand (the wearer is in nearly every
        conversation, so is named most). Other known voices are not the wearer."""
        enrolled = {sid for (sid,) in self.db.execute(
            "SELECT DISTINCT speaker_id FROM voice_samples WHERE utterance_id IS NULL")}
        if enrolled:
            return enrolled
        top = self.db.execute(
            "SELECT speaker_id FROM utterances WHERE by_voice IS NULL AND speaker_id IN "
            "(SELECT speaker_id FROM voice_samples) GROUP BY speaker_id ORDER BY COUNT(*) DESC LIMIT 1").fetchone()
        return {top[0]} if top else set()

    def _conversation_lines(self, start_ms: int, end_ms: int, wearers: set[int]) -> list[dict]:
        return [
            {"id": uid, "start": start, "end": end, "text": text,
             "podcast": podcast.is_podcast_name(name), "refused": bool(refused),
             "wearer": sid in wearers,
             "named": bool(name) and sid not in wearers and name != SOMEONE_ELSE
             and not podcast.is_podcast_name(name) and not name.startswith("Speaker ")}
            for uid, start, end, text, sid, name, refused in self.db.execute(
                "SELECT u.id, u.start_ms, u.end_ms, u.text, u.speaker_id, p.name, u.not_podcast "
                "FROM utterances u LEFT JOIN speakers p ON p.id = u.speaker_id "
                "WHERE u.start_ms >= ? AND u.start_ms <= ? ORDER BY u.start_ms, u.id", (start_ms, end_ms))]

    # --- the day's recap ---------------------------------------------------------------

    def day_material(self, day: str) -> tuple[str, str, int]:
        """What a recap of `day` (local, YYYY-MM-DD) is written from.

        Returns the text handed to the model, a signature that changes when the
        day's conversations or stars do, and how many conversations there are.
        """
        return self._recap_input(day)[:3]

    def _recap_input(self, day: str) -> tuple[str, str, int, list[dict]]:
        """day_material, and the day's stars it was made from."""
        start = datetime.strptime(day, "%Y-%m-%d")
        lo, hi = int(start.timestamp() * 1000), int((start + timedelta(days=1)).timestamp() * 1000)
        rows = self.db.execute(
            "SELECT id, start_ms, end_ms, title, summary FROM conversations "
            "WHERE status = 'done' AND start_ms >= ? AND start_ms < ? ORDER BY start_ms", (lo, hi)).fetchall()
        parts = []  # (when, text), so that stars fall between the conversations in time order
        for _cid, start_ms, end_ms, title, summary in rows:
            at = datetime.fromtimestamp(start_ms / 1000).strftime("%H:%M")
            minutes = max(1, round((end_ms - start_ms) / 60000))
            points = json.loads(summary) if summary else []
            parts.append((start_ms, "\n".join([f"{at}, {minutes} min: {title}",
                                               *(f"- {point}" for point in points)])))
        stars = self._day_stars(lo, hi)
        parts += [(star["ts"], star["material"]) for star in stars]
        signed = [(r[0], r[3], r[4]) for r in rows]
        if stars:  # left out otherwise, so a day without stars keeps the signature it had
            signed = [signed, [(star["ts"], star["line_id"], star["words"]) for star in stars]]
        signature = hashlib.sha256(json.dumps(signed).encode()).hexdigest()[:16]
        text = "\n\n".join(text for _at, text in sorted(parts, key=lambda part: part[0]))
        return text, signature, len(rows), stars

    def _day_stars(self, lo: int, hi: int) -> list[dict]:
        """Each star from lo up to hi, with the words around it, as a recap needs them."""
        out, seen = [], Counter()
        for star in self.stars(lo, hi):
            context = self.star_context(star["ts"])
            clock = datetime.fromtimestamp(star["ts"] / 1000).strftime("%H:%M:%S")
            seen[clock] += 1
            label = clock if seen[clock] == 1 else f"{clock} ({seen[clock]})"
            ids = [line["id"] for line in context["lines"]]
            names = dict(self.db.execute(
                "SELECT u.id, COALESCE(s.name, 'Speaker ' || NULLIF(u.source_speaker, '')) "
                "FROM utterances u LEFT JOIN speakers s ON s.id = u.speaker_id "
                f"WHERE u.id IN ({','.join('?' * len(ids))})", ids))
            said = [f"{names[u['id']]}: {u['text']}" if names.get(u["id"]) else u["text"]
                    for u in context["lines"]]
            anchor = ids.index(context["line"]) if context["line"] else 0
            marker = f"[STARRED {label}]" + (f" (line {context['line']})" if context["line"] else "")
            out.append({"ts": star["ts"], "time": clock, "label": label, "line_id": context["line"],
                        "words": " ".join(" ".join(u["text"] for u in context["lines"]).split()),
                        "pressed": " ".join(" ".join(u["text"] for u in context["lines"][anchor:]).split()),
                        "material": "\n".join([marker, *(said or ["(nothing transcribed yet)"])])})
        return out

    def day_recap(self, day: str) -> dict | None:
        """The saved recap of a day, marked stale if the day has changed since."""
        row = self.db.execute(
            "SELECT headline, points, signature, made_ms, starred FROM day_recaps WHERE day = ?",
            (day,)).fetchone()
        if row is None:
            return None
        recap = {"headline": row[0], "points": json.loads(row[1]), "made": row[3],
                 "stale": row[2] != self.day_material(day)[1]}
        if row[4]:
            recap["starred"] = json.loads(row[4])
        return recap

    def recap_day(self, day: str, summarizer: Summarizer) -> dict | None:
        """Write (or rewrite) the recap of one day. None if the day has too little in it."""
        text, signature, count, stars = self._recap_input(day)
        if count < MIN_RECAP_CONVERSATIONS:
            return None
        date = datetime.strptime(day, "%Y-%m-%d")
        result = summarizer.recap(f"{date:%A, %B} {date.day}, {date.year}\n\n{text}")
        starred = reconcile_stars(result.get("starred") or [], stars)
        self.db.execute(
            "INSERT OR REPLACE INTO day_recaps (day, headline, points, engine, signature, made_ms, starred) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (day, result["headline"], json.dumps(result["points"]), summarizer.name, signature,
             int(time.time() * 1000), json.dumps(starred) if starred else None))
        self.db.commit()
        return self.day_recap(day)

    def days_to_recap(self, everything: bool = False, today: str | None = None) -> list[str]:
        """Finished days whose recap is missing or out of date, oldest first.

        By default only days with something recorded from the pendant: sending
        the whole imported history to a model is a choice, made with `everything`.
        """
        today = today or datetime.now().strftime("%Y-%m-%d")
        ours = "" if everything else "AND engine IS NOT 'limitless' "
        days = [d for (d,) in self.db.execute(
            "SELECT DISTINCT strftime('%Y-%m-%d', start_ms / 1000, 'unixepoch', 'localtime') FROM conversations "
            f"WHERE status = 'done' {ours}ORDER BY 1") if d < today]
        out = []
        for day in days:
            _text, signature, count = self.day_material(day)
            saved = self.db.execute("SELECT signature FROM day_recaps WHERE day = ?", (day,)).fetchone()
            if count >= MIN_RECAP_CONVERSATIONS and (saved is None or saved[0] != signature):
                out.append(day)
        return out

    def recap_pending(self, summarizer: Summarizer, everything: bool = False,
                      on_progress: Callable[[int, int], None] | None = None, today: str | None = None) -> int:
        """Recap the days that need it. Returns how many were written."""
        days = self.days_to_recap(everything, today)
        done = 0
        for n, day in enumerate(days, 1):
            try:
                done += self.recap_day(day, summarizer) is not None
            except DigestDeclined:
                pass  # left without a recap; the conversations still have theirs
            if on_progress:
                on_progress(n, len(days))
        return done

    def forget_digests(self) -> None:
        """Drop every conversation, summary and reminder so they can be rebuilt."""
        # Imported conversations carry their own titles; only ours are rebuilt.
        ours = "SELECT id FROM conversations WHERE engine IS NOT 'limitless'"
        # Reminders the owner made or has sent elsewhere stay, so they are not made or sent twice.
        self.db.execute(f"DELETE FROM reminders WHERE conversation_id IN ({ours}) AND source IS NULL "
                        "AND id NOT IN (SELECT reminder_id FROM reminder_links)")
        self.db.execute(f"UPDATE reminders SET conversation_id = NULL, utterance_id = NULL "
                        f"WHERE conversation_id IN ({ours})")
        self.db.execute(f"DELETE FROM sections WHERE conversation_id IN ({ours})")
        self.db.execute("DELETE FROM conversations WHERE engine IS NOT 'limitless'")
        self.db.commit()
        self._rewrite_days("1 = 1", ())

    # --- calendar events -----------------------------------------------------------

    def first_line_ms(self) -> int | None:
        return self.db.execute("SELECT MIN(start_ms) FROM utterances").fetchone()[0]

    def replace_events(self, events: list[Event], source: str) -> None:
        """Swap the stored copy of one calendar (link or google) for a fresh one, all at once."""
        with self.db:
            self.db.execute("DELETE FROM events WHERE source = ? OR source IS NULL", (source,))
            self.db.executemany(
                "INSERT INTO events (start_ms, end_ms, title, location, people, source) VALUES (?, ?, ?, ?, ?, ?)",
                [(e.start_ms, e.end_ms, e.title, e.location, json.dumps(list(e.people)), source) for e in events])

    def event_count(self, source: str) -> int:
        return self.db.execute("SELECT COUNT(*) FROM events WHERE COALESCE(source, 'link') = ?", (source,)).fetchone()[0]

    def events_between(self, lo_ms: int, hi_ms: int) -> list[Event]:
        """Events with any part between two moments."""
        return [Event(start, end, title, location, tuple(json.loads(people)))
                for start, end, title, location, people in self.db.execute(
                    "SELECT start_ms, end_ms, title, location, people FROM events "
                    "WHERE end_ms > ? AND start_ms < ? ORDER BY start_ms, id", (lo_ms, hi_ms))]

    def hints_between(self, lo_ms: int, hi_ms: int) -> list[str]:
        """Names a transcriber should expect in a stretch of audio: from the events on at the time."""
        return event_hints(self.events_between(lo_ms, hi_ms))

    def event_note(self, start_ms: int, end_ms: int) -> str:
        """What the calendar had booked over a conversation, as a line to put above its
        transcript for the summary writer. Empty when there was nothing."""
        event = best_event(start_ms, end_ms, self.events_between(start_ms, end_ms))
        return f"Calendar event at this time: {describe_event(event)}\n\n" if event else ""

    def conversations(self, lo_ms: int, hi_ms: int) -> list[dict]:
        rows = self.db.execute(
            "SELECT id, start_ms, end_ms, title, summary, notes, kind, kind_by FROM conversations "
            "WHERE status = 'done' AND start_ms >= ? AND start_ms < ? ORDER BY start_ms",
            (lo_ms, hi_ms),
        ).fetchall()
        events = self.events_between(rows[0][1], max(row[2] for row in rows)) if rows else []
        wearers = self._wearers()
        marked = starred_conversations(self.db, lo_ms, hi_ms)
        links = self.reminder_links()
        out = []
        for cid, start_ms, end_ms, title, summary, notes, kind, kind_by in rows:
            said = self._conversation_lines(start_ms, end_ms, wearers)
            points = json.loads(summary or "[]")
            on_air = sum(line["podcast"] for line in said)
            by_lines = podcast.kind_from_lines(on_air, len(said))
            if kind_by != "you" and by_lines:  # lines the person labelled say more than any guess
                kind, kind_by = by_lines, "lines"
            elif kind is None:  # not labelled: guess from what was said, without saving
                kind, kind_by = podcast.guess(title, points, [line["text"] for line in said]), "guess"
            event = best_event(start_ms, end_ms, events)
            out.append({
                # The calendar event this conversation most overlaps, if a calendar is connected.
                "event": event and {"title": event.title, "start": event.start_ms, "end": event.end_ms,
                                    "location": event.location, "people": list(event.people)},
                "id": cid, "start": start_ms, "end": end_ms, "title": title,
                "summary": points,
                "kind": kind, "kind_by": kind_by,
                "podcast_lines": on_air,
                "stars": marked.get(cid, []),  # when the moments marked in it were
                # Not asked about once the person has said the whole conversation is talk.
                "suggest": [] if (kind, kind_by) == ("talk", "you") else podcast.suggest(said, bool(wearers)),
                "notes": json.loads(notes) if notes is not None else None,  # None: not written yet
                "lines": len(said),
                "sections": [
                    {"start": at, "level": level, "title": heading}
                    for at, level, heading in self.db.execute(
                        "SELECT start_ms, level, title FROM sections WHERE conversation_id = ? "
                        "ORDER BY start_ms, id", (cid,))
                ],
                "reminders": [
                    {"id": rid, "text": text, "status": status, "line": line_id, "links": links.get(rid, [])}
                    for rid, text, status, line_id in self.db.execute(
                        "SELECT id, text, status, utterance_id FROM reminders "
                        "WHERE conversation_id = ? ORDER BY id", (cid,))
                ],
            })
        return out

    def set_conversation_kind(self, conversation_id: int, kind: str) -> str:
        """Label a conversation talk, podcast or mixed, as the person says. Kept from then on."""
        if kind not in podcast.KINDS:
            raise ValueError(f"a conversation is one of {', '.join(podcast.KINDS)}")
        found = self.db.execute(
            "UPDATE conversations SET kind = ?, kind_by = 'you' WHERE id = ? AND status = 'done'",
            (kind, conversation_id)).rowcount
        if not found:
            raise ValueError("no such conversation")
        self.db.commit()
        return kind

    def kinds(self) -> dict[str, dict]:
        """For every summarised conversation: how many are of each kind and how many
        minutes they hold, with who labelled them (ai, you, or guess for unlabelled)."""
        convs = self.db.execute(
            "SELECT id, start_ms, end_ms, title, summary, kind, kind_by FROM conversations "
            "WHERE status = 'done' ORDER BY start_ms").fetchall()
        said: dict[int, list[str]] = {}
        unlabelled = [c for c in convs if c[5] is None]
        if unlabelled:
            starts = [c[1] for c in unlabelled]
            for start, text in self.db.execute("SELECT start_ms, text FROM utterances ORDER BY start_ms"):
                i = bisect.bisect_right(starts, start) - 1
                if i >= 0 and start <= unlabelled[i][2]:
                    said.setdefault(unlabelled[i][0], []).append(text)
        out: dict[str, dict] = {k: {"conversations": 0, "minutes": 0, "by": {}} for k in podcast.KINDS}
        for cid, start_ms, end_ms, title, summary, kind, kind_by in convs:
            if kind is None:
                kind, kind_by = podcast.guess(title, json.loads(summary or "[]"), said.get(cid, [])), "guess"
            row = out[kind]
            row["conversations"] += 1
            row["minutes"] += round((end_ms - start_ms) / 60000)
            row["by"][kind_by] = row["by"].get(kind_by, 0) + 1
        return out

    def reminders(self, include_done: bool = False) -> list[dict]:
        """Reminders still worth showing: suggested and accepted, newest first.

        With include_done, finished ones come too, so they can be shown ticked off
        and brought back. Dismissed ones never do.
        """
        statuses = "('suggested', 'accepted', 'done')" if include_done else "('suggested', 'accepted')"
        rows = self.db.execute(
            "SELECT r.id, r.text, r.status, r.created_ms, c.title, c.id, c.start_ms, "
            "u.id, u.text, u.start_ms, r.source, r.star_ts_ms FROM reminders r "
            "LEFT JOIN conversations c ON c.id = r.conversation_id "
            "LEFT JOIN utterances u ON u.id = r.utterance_id "
            f"WHERE r.status IN {statuses} "
            "ORDER BY COALESCE(c.start_ms, r.star_ts_ms, r.created_ms) DESC, r.id"
        ).fetchall()
        links = self.reminder_links()
        out = []
        for rid, text, status, when, title, cid, c_start, line_id, line_text, line_start, source, star_ts in rows:
            anchor = line_start if line_id else c_start or star_ts or when
            if cid is None:
                title = "Starred moment" if source == "star" else "Added by hand" if source == "manual" else "Added by an app"
            out.append({
                "id": rid, "text": text, "status": status, "when": when, "from": title,
                # Where to go: the day, the conversation, and the line when it is known.
                "day": datetime.fromtimestamp(anchor / 1000).strftime("%Y-%m-%d"),
                "conversation": cid,
                "start": c_start,
                "line": {"id": line_id, "text": line_text, "start": line_start} if line_id else None,
                "source": source, "links": links.get(rid, []),
            })
        return out

    def add_reminder(self, text: str, conversation_id: int | None = None, utterance_id: int | None = None,
                     source: str = "manual", status: str = "accepted", star_ts_ms: int | None = None) -> int:
        """Make a reminder and return its id. A starred moment has one reminder at most: asking
        again returns the one it has."""
        text = " ".join(text.split()) if isinstance(text, str) else ""
        if not text or len(text) > MAX_REMINDER_TEXT:
            raise ValueError(f"a reminder needs some text, at most {MAX_REMINDER_TEXT} characters")
        if source not in REMINDER_SOURCES:
            raise ValueError(f"source must be one of {', '.join(REMINDER_SOURCES)}")
        if status not in REMINDER_STATUSES:
            raise ValueError(f"status must be one of {', '.join(REMINDER_STATUSES)}")
        if (source == "star") != (star_ts_ms is not None):
            raise ValueError("a reminder from a star, and only that, says which star")
        if star_ts_ms is not None:
            have = self.db.execute("SELECT id FROM reminders WHERE star_ts_ms = ?", (star_ts_ms,)).fetchone()
            if have:
                return have[0]
            if not self.db.execute("SELECT 1 FROM stars WHERE ts_ms = ?", (star_ts_ms,)).fetchone():
                raise ValueError("there is no star at that time")
        if utterance_id is not None and not self.db.execute(
                "SELECT 1 FROM utterances WHERE id = ?", (utterance_id,)).fetchone():
            raise ValueError(f"there is no line {utterance_id}")
        if conversation_id is not None and not self.db.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)).fetchone():
            raise ValueError(f"there is no conversation {conversation_id}")
        rid = self.db.execute(
            "INSERT OR IGNORE INTO reminders (conversation_id, text, status, created_ms, utterance_id, source, "
            "star_ts_ms) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (conversation_id, text, status, int(time.time() * 1000), utterance_id, source, star_ts_ms)).lastrowid
        if star_ts_ms is not None:  # another Store may have just made it
            (rid,) = self.db.execute("SELECT id FROM reminders WHERE star_ts_ms = ?", (star_ts_ms,)).fetchone()
        self._place_reminders()
        self.db.commit()
        return rid

    def _place_reminders(self) -> None:
        """File each reminder made without a conversation under the one it was said in, once there is one."""
        self.db.execute(
            "UPDATE reminders SET conversation_id = (SELECT c.id FROM conversations c WHERE "
            "COALESCE((SELECT start_ms FROM utterances u WHERE u.id = reminders.utterance_id), reminders.star_ts_ms) "
            "BETWEEN c.start_ms AND c.end_ms ORDER BY c.start_ms DESC LIMIT 1) "
            "WHERE conversation_id IS NULL AND (utterance_id IS NOT NULL OR star_ts_ms IS NOT NULL)")

    def add_star_reminders(self, now_ms: int | None = None) -> int:
        """Make a reminder for each starred moment that has none and whose words are in, so a
        to-do flagged with the button is somewhere. Returns how many were made."""
        now_ms = int(time.time() * 1000) if now_ms is None else now_ms
        stars = self.db.execute(
            "SELECT ts_ms, created_ms FROM stars WHERE ts_ms NOT IN "
            "(SELECT star_ts_ms FROM reminders WHERE star_ts_ms IS NOT NULL) ORDER BY ts_ms").fetchall()
        if not stars:
            return 0
        waiting = self.pending_transcription()
        (since,) = self.db.execute("SELECT value FROM counters WHERE name = 'webhook_star_since'").fetchone()
        made = 0
        for ts, seen in stars:
            context = self.star_context(ts)
            pending = any(start <= ts + STAR_LIMIT_MS and start + length >= ts - STAR_BEFORE_MS
                          for _path, start, length in waiting)
            if pending:
                if now_ms - seen < STAR_BACKLOG_WAIT_MS:
                    continue
            elif not context["lines"] and now_ms - seen < STAR_WAIT_MS and not self.db.execute(
                    "SELECT 1 FROM segments WHERE start_ms <= ? AND start_ms + duration_ms >= ?",
                    (ts, ts)).fetchone():
                continue  # its audio may not have arrived yet
            ids = [line["id"] for line in context["lines"]]
            anchor = ids.index(context["line"]) if context["line"] else 0
            words = " ".join(" ".join(line["text"] for line in context["lines"][anchor:]).split())
            if len(words) > 200:
                words = words[:200].rstrip() + "…"
            text = words or f"Starred moment at {datetime.fromtimestamp(ts / 1000):%H:%M on %Y-%m-%d}"
            # Two marks close together over the same words are one thing to do.
            if self.db.execute("SELECT 1 FROM reminders WHERE source = 'star' AND text = ? "
                               "AND ABS(star_ts_ms - ?) <= ?", (text, ts, STAR_LIMIT_MS)).fetchone():
                continue
            self.add_reminder(text, context["conversation"], context["line"], "star", star_ts_ms=ts)
            made += 1
            if since and seen >= since:
                self.db.execute(
                    "INSERT OR IGNORE INTO webhook_queue (event, key, reminder_id, star_ts_ms, created_ms) "
                    "SELECT 'star.created', 'limitful:star:' || ?, id, ?, ? FROM reminders WHERE star_ts_ms = ?",
                    (ts, ts, now_ms, ts))
                self.db.commit()
        return made

    def link_reminder(self, reminder_id: int, system: str, key: str, url: str = "") -> str | None:
        """Record that a reminder is now `key` in another system: this takes it out of that
        system's outbox. Saying the same again changes nothing. Returns the key it had before."""
        system = clean_system(system)
        key = " ".join(key.split()) if isinstance(key, str) else ""
        if not key or len(key) > 100:
            raise ValueError("give the key the other system knows it by, at most 100 characters")
        url = url.strip() if isinstance(url, str) else ""
        if url:
            parts = urlsplit(url)
            if (parts.scheme not in ("http", "https") or not parts.netloc or parts.username is not None
                    or parts.password is not None or len(url) > 500 or any(c.isspace() for c in url)):
                raise ValueError("the link must be an http:// or https:// address without a password")
        if not self.db.execute("SELECT 1 FROM reminders WHERE id = ?", (reminder_id,)).fetchone():
            raise ValueError(f"there is no reminder {reminder_id}")
        had = self.db.execute("SELECT key FROM reminder_links WHERE reminder_id = ? AND system = ?",
                              (reminder_id, system)).fetchone()
        self.db.execute(
            "INSERT INTO reminder_links (reminder_id, system, key, url, created_ms) VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT (reminder_id, system) DO UPDATE SET key = excluded.key, "
            "url = CASE WHEN excluded.url = '' AND key = excluded.key THEN url ELSE excluded.url END",
            (reminder_id, system, key, url, int(time.time() * 1000)))
        self.db.commit()
        return had[0] if had else None

    def reminder_links(self) -> dict[int, list[dict]]:
        """{reminder id: [{"system", "key", "url"}]} for those that are somewhere else too."""
        out: dict[int, list[dict]] = {}
        for rid, system, key, url in self.db.execute(
                "SELECT reminder_id, system, key, url FROM reminder_links ORDER BY system"):
            out.setdefault(rid, []).append({"system": system, "key": key, "url": url})
        return out

    def set_reminder_status(self, reminder_id: int, status: str) -> None:
        if status not in REMINDER_STATUSES:
            raise ValueError(f"status must be one of {', '.join(REMINDER_STATUSES)}")
        cur = self.db.execute("UPDATE reminders SET status = ? WHERE id = ?", (status, reminder_id))
        if cur.rowcount == 0:
            raise ValueError(f"there is no reminder {reminder_id}")
        self.db.commit()

    def dismiss_suggested(self) -> int:
        """Dismiss every reminder still waiting as a suggestion. Returns how many.

        Kept, finished and already dismissed reminders are left as they are. The
        dismissed ones stay in the table, so summarising again does not suggest
        them a second time (a conversation that has reminders gets no new ones).
        """
        cur = self.db.execute("UPDATE reminders SET status = 'dismissed' WHERE status = 'suggested'")
        self.db.commit()
        return cur.rowcount

    # --- Ask threads ------------------------------------------------------------------

    def save_exchange(self, chat_id: int | None, question: str, answer: str, lines: dict) -> int:
        """Store a question and its answer, starting a new thread when chat_id is None."""
        now = int(time.time() * 1000)
        if chat_id is None or self.db.execute(
                "SELECT 1 FROM chats WHERE id = ?", (chat_id,)).fetchone() is None:
            title = " ".join(question.split())
            title = title if len(title) <= 80 else title[:79].rstrip() + "…"
            chat_id = self.db.execute(
                "INSERT INTO chats (title, created_ms, updated_ms) VALUES (?, ?, ?)",
                (title, now, now)).lastrowid
        self.db.executemany(
            "INSERT INTO chat_messages (chat_id, role, content, lines, created_ms) VALUES (?, ?, ?, ?, ?)",
            [(chat_id, "user", question, None, now), (chat_id, "assistant", answer, json.dumps(lines), now)])
        self.db.execute("UPDATE chats SET updated_ms = ? WHERE id = ?", (now, chat_id))
        self.db.commit()
        return chat_id

    def chats(self) -> list[dict]:
        """Saved threads, most recently used first."""
        return [{"id": cid, "title": title, "updated": updated, "questions": count}
                for cid, title, updated, count in self.db.execute(
                    "SELECT c.id, c.title, c.updated_ms, "
                    "(SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id AND m.role = 'user') "
                    "FROM chats c ORDER BY c.updated_ms DESC, c.id DESC")]

    def chat_messages(self, chat_id: int) -> list[dict]:
        return [{"role": role, "content": content, "lines": json.loads(lines) if lines else {}}
                for role, content, lines in self.db.execute(
                    "SELECT role, content, lines FROM chat_messages WHERE chat_id = ? ORDER BY id",
                    (chat_id,))]

    def delete_chat(self, chat_id: int) -> None:
        self.db.execute("DELETE FROM chat_messages WHERE chat_id = ?", (chat_id,))
        self.db.execute("DELETE FROM chats WHERE id = ?", (chat_id,))
        self.db.commit()

    # --- re-timing imported lines -------------------------------------------------------

    def pending_retime(self) -> list[tuple[str, int, int]]:
        """(path, start_ms, duration_ms) of imported recordings whose lines are not re-timed."""
        return self.db.execute(
            "SELECT s.path, s.start_ms, s.duration_ms FROM segments s "
            # IN, not EXISTS: lines have no index by recording, and EXISTS read every
            # line once per recording (20 s on 75 hours of imports; this takes 0.02 s).
            "WHERE s.retimed IS NULL AND s.path IN "
            "(SELECT segment FROM utterances WHERE source IS NOT NULL) "
            "ORDER BY s.start_ms DESC").fetchall()

    def retime_recording(self, path: str, words: list[tuple[float, str]]) -> tuple[int, int]:
        """Move the imported lines of one recording to where their words are heard.

        Lines too short to find on their own move with the nearest line that was
        found. Each line's original timestamp is kept. Returns (lines found, lines).
        """
        import statistics

        (file_start,) = self.db.execute("SELECT start_ms FROM segments WHERE path = ?", (path,)).fetchone()
        rows = self.db.execute(
            "SELECT id, COALESCE(orig_start_ms, start_ms), end_ms - start_ms, text, source FROM utterances "
            "WHERE segment = ? AND source IS NOT NULL ORDER BY COALESCE(orig_start_ms, start_ms), id",
            (path,)).fetchall()
        claimed = [(orig - file_start) / 1000 for _id, orig, _dur, _text, _source in rows]
        found = locate_lines([(at, row[3]) for at, row in zip(claimed, rows)], words)
        shifts = [None if at is None else at - was for at, was in zip(found, claimed)]
        known = [(was, shift) for was, shift in zip(claimed, shifts) if shift is not None]
        typical = statistics.median(shift for _was, shift in known) if known else 0.0
        sources = set()
        for (uid, orig, duration, _text, source), was, shift in zip(rows, claimed, shifts):
            if shift is None:
                # Borrow the correction of the nearest located line, if one is close by.
                near = min(known, key=lambda item: abs(item[0] - was), default=None)
                shift = near[1] if near and abs(near[0] - was) <= 30 else typical
            start = max(file_start, orig + round(shift * 1000))
            self.db.execute(
                "UPDATE utterances SET start_ms = ?, end_ms = ?, orig_start_ms = ? WHERE id = ?",
                (start, start + duration, orig, uid))
            sources.add(source)
        # Conversations and their headings are placed by line times, so move them too.
        for source in sources:
            first, last, first_orig = self.db.execute(
                "SELECT MIN(start_ms), MAX(end_ms), MIN(COALESCE(orig_start_ms, start_ms)) "
                "FROM utterances WHERE source = ?", (source,)).fetchone()
            row = self.db.execute(
                "SELECT id FROM conversations WHERE engine = 'limitless' AND "
                "(source = ? OR (source IS NULL AND start_ms = ?))", (source, first_orig)).fetchone()
            if row is None:
                continue
            self.db.execute("UPDATE conversations SET start_ms = ?, end_ms = ?, source = ? WHERE id = ?",
                            (first, last, source, row[0]))
            for sid, at in self.db.execute(
                    "SELECT id, COALESCE(orig_start_ms, start_ms) FROM sections WHERE conversation_id = ?",
                    (row[0],)).fetchall():
                moved = self.db.execute(
                    "SELECT start_ms FROM utterances WHERE source = ? AND COALESCE(orig_start_ms, start_ms) >= ? "
                    "ORDER BY COALESCE(orig_start_ms, start_ms), id LIMIT 1", (source, at)).fetchone()
                if moved:
                    self.db.execute("UPDATE sections SET start_ms = ?, orig_start_ms = ? WHERE id = ?",
                                    (moved[0], at, sid))
        self.db.execute("UPDATE segments SET retimed = 1 WHERE path = ?", (path,))
        self.db.commit()
        return len(known), len(rows)

    def undo_retime(self) -> int:
        """Put every re-timed line, heading and conversation back at its imported time."""
        (count,) = self.db.execute(
            "SELECT COUNT(*) FROM utterances WHERE orig_start_ms IS NOT NULL").fetchone()
        sources = [row[0] for row in self.db.execute(
            "SELECT DISTINCT source FROM utterances WHERE orig_start_ms IS NOT NULL")]
        self.db.execute(
            "UPDATE utterances SET end_ms = orig_start_ms + (end_ms - start_ms), start_ms = orig_start_ms, "
            "orig_start_ms = NULL WHERE orig_start_ms IS NOT NULL")
        self.db.execute(
            "UPDATE sections SET start_ms = orig_start_ms, orig_start_ms = NULL WHERE orig_start_ms IS NOT NULL")
        for source in sources:
            first, last = self.db.execute(
                "SELECT MIN(start_ms), MAX(end_ms) FROM utterances WHERE source = ?", (source,)).fetchone()
            self.db.execute("UPDATE conversations SET start_ms = ?, end_ms = ? WHERE source = ?",
                            (first, last, source))
        self.db.execute("UPDATE segments SET retimed = NULL")
        self.db.commit()
        if count:
            self.rewrite_all_transcripts()
        return count
