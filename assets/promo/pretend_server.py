"""Serve the Lifelog for the phone app's video: made-up conversations, and a phone that has just synced.

Run by make_app_video.mjs, through app/serve.mjs. Nothing here reaches a real pendant,
a hosted model or anyone's own data folder: summaries and Ask are replaced with stand-ins,
and the conversations are the ones `limitful demo` writes.

    python pretend_server.py <empty data folder> <port>
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from limitful import ask, autostart, demo, digest, speech_model
from limitful.events import Event
from limitful.store import Store
from limitful.web import Library, make_server

DATA_DIR = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2])
if "Limitful" in DATA_DIR.parts and DATA_DIR.parent == Path.home():
    sys.exit("refusing to run on a real data folder")

def add_stand_in_audio() -> None:
    """Give one conversation a recording, so its lines can be played on screen.

    featured-talk.ogg is the opening of that conversation read by synthetic voices over
    the noise of a hall, and featured-talk.json says when each line is spoken in it.
    """
    here = Path(__file__).parent
    spoken = json.loads((here / "featured-talk.json").read_text())
    store = Store(DATA_DIR)
    try:
        cid, start, end = store.db.execute(
            "SELECT id, start_ms, end_ms FROM conversations WHERE title = ?", (demo.FEATURED,)).fetchone()
        day = datetime.fromtimestamp(start / 1000)
        path = f"audio/{day:%Y-%m-%d}/{day:%H-%M-%S}_stand-in.ogg"
        (DATA_DIR / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(here / "featured-talk.ogg", DATA_DIR / path)
        store.db.execute(
            "INSERT INTO segments (path, start_ms, duration_ms, first_page, last_page, retimed) VALUES (?, ?, ?, 0, 0, 1)",
            (path, start, int(spoken["seconds"] * 1000)))
        # The written lines come first; each moves to where it is heard in the recording.
        ids = [uid for (uid,) in store.db.execute(
            "SELECT id FROM utterances WHERE start_ms BETWEEN ? AND ? ORDER BY start_ms LIMIT ?",
            (start, end, len(spoken["lines"])))]
        for uid, (begins, ends) in zip(ids, spoken["lines"]):
            store.db.execute("UPDATE utterances SET segment = ?, start_ms = ?, end_ms = ? WHERE id = ?",
                             (path, start + int(begins * 1000), start + int(ends * 1000), uid))
        # Notes on it, each tied to the line it came from, and the meeting a calendar would have had for it.
        said = lambda words: store.db.execute(  # noqa: E731
            "SELECT id FROM utterances WHERE start_ms BETWEEN ? AND ? AND text LIKE ?", (start, end, f"%{words}%")).fetchone()
        store.db.execute("UPDATE conversations SET notes = ? WHERE id = ?", (json.dumps(
            [{"text": text, "line": (said(words) or [None])[0]} for text, words in NOTES]), cid))
        store.replace_events([Event(start, end, "Coffee with Elena Ruiz", "Freight Futures Summit", ("Elena Ruiz",))], "link")
        # The demo folder comes with this question already asked; the video asks it live.
        store.db.execute("DELETE FROM chat_messages")
        store.db.execute("DELETE FROM chats")
        store.db.commit()
    finally:
        store.close()


# (note, words from the line it was taken from)
NOTES = [
    ("Elena wants a six-week pilot at one depot, with real numbers at the end", demo.CITES["needs"]),
    ("The pilot proposal and the security questionnaire are due Friday", demo.CITES["friday"]),
    ("Her board meets on the 19th and she wants a decision to bring to it", demo.CITES["board"]),
]


# --- Ask: the demo's own answer, written out at reading speed, with nothing sent anywhere ---

def answer(data_dir, history, api_key=None, model=None, on_step=lambda step: None, on_text=lambda text: None,
           **which_model) -> dict:
    lookup = ask.Lookup(data_dir)
    try:
        def find(words: str) -> int:
            return lookup.db.execute("SELECT id FROM utterances WHERE text LIKE ?", (f"%{words}%",)).fetchone()[0]

        text = demo.ANSWER.format(**{key: f"[L{find(words)}]" for key, words in demo.CITES.items()})
        on_step("Searching for “Elena”")
        time.sleep(0.7)
        on_step(f"Reading “{demo.FEATURED}”")
        time.sleep(0.7)
        for piece in re.findall(r"\S+\s*", text):
            on_text(piece)
            time.sleep(0.03)
        return {"answer": text, "lines": lookup.cited(text)}
    finally:
        lookup.close()


def no_login_item(*args, **kwargs):
    raise autostart.AutostartError("the pretend server never installs a login item")


# Start at login is shown as available and off; the real login items are neither read nor changed.
autostart.status = lambda *args, **kwargs: {"supported": True, "enabled": False, "running": False}
autostart.enable = autostart.disable = no_login_item
speech_model.ready = lambda model=None: True
digest.make_summarizer = lambda *args, **kwargs: None
demo.present = lambda data_dir: False  # the video says the conversations are made up on its own cards
ask.answer = answer

# PROMO_TODAY pins the date the made-up days are counted back from, so a video does not depend on when it is filmed.
today = date.fromisoformat(os.environ["PROMO_TODAY"]) if os.environ.get("PROMO_TODAY") else date.today()
demo.build(DATA_DIR, today)
add_stand_in_audio()

# The phone on screen has just synced: twenty past five on the last of the made-up days.
synced = int(datetime.combine(today - timedelta(days=1), datetime.min.time()).replace(hour=17, minute=20).timestamp() * 1000)
Library.pendant = lambda self: {"at": synced, "through": synced, "linked": True, "reading": {
    "battery": 81, "minutes_waiting": 0.0, "hours_free": 38.2, "free_pages": 94820, "total_pages": 95232, "at": synced}}

server = make_server(DATA_DIR, PORT)
print(f"pretend Lifelog on http://127.0.0.1:{PORT}", flush=True)
server.serve_forever()
