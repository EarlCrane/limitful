"""Serve the Lifelog for the promo video: made-up conversations and a pretend pendant.

Run by make_promo.mjs. Nothing here reaches a real pendant, a hosted model or
anyone's own data folder: Bluetooth, USB, the speech model, summaries and Ask
are all replaced with stand-ins, and the conversations are the ones
`limitful demo` writes.

    python pretend_server.py <empty data folder> <port> [ready]

With `ready`, the conversations are there from the start and the setup guide never opens.
With `phone`, for the cut about the phone, they are there too, and switching phone access on shows
made-up addresses without opening anything to the network.
With `news`, for the cut about what is new, they are there too, the pendant has audio waiting,
a sync shows its progress and ends with the pendant dropping off, and a pretend Ollama has models.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import sys
import time
from datetime import date, datetime
from pathlib import Path

from limitful import ask, autostart, client, demo, digest, speech_model, transcribe, usb, watch
from limitful.events import Event
from limitful.protocol import PAGE_SECONDS
from limitful.store import Store
from limitful.transfer import TransferProgress
from limitful.web import make_server

DATA_DIR = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2])
if "Limitful" in DATA_DIR.parts and DATA_DIR.parent == Path.home():
    sys.exit("refusing to run on a real data folder")

state = {"paired": False, "model_ready": False, "download_began": None}
MODEL_BYTES = speech_model.KNOWN_BYTES["large-v3-turbo"]
DOWNLOAD_SECONDS = 3.2


# --- the pendant: unpaired at first, pairs after a few seconds, then answers ---------

async def read_state(timeout: float = 8.0) -> dict:
    await asyncio.sleep(1.2)
    if not state["paired"]:
        raise client.PendantError(client._NOT_PAIRED)
    return {"battery": 81, "pages": 0, "free_pages": 94820, "total_pages": 95232,
            "minutes_waiting": 0.0, "hours_free": 38.2}


async def pair(timeout: float = 180, log=print) -> dict:
    await asyncio.sleep(2.6)
    state["paired"] = True
    return {"battery": 81}


def read_usb() -> dict:
    return {"firmware": "1.1.20", "brightness": 80, "millivolts": 4012, "celsius": 29, "battery": 81}


# --- the first sync: a pretend model download, then the made-up conversations arrive ---

def make_transcriber(engine: str = "local", *args, **kwargs):
    state["download_began"] = time.time()
    time.sleep(DOWNLOAD_SECONDS)
    state["model_ready"] = True
    return object()


def downloaded_bytes(model: str | None = None) -> int:
    began = state["download_began"]
    return int(min(1.0, (time.time() - began) / DOWNLOAD_SECONDS) * MODEL_BYTES) if began else 0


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


async def run_cycle(store, ack, get_transcriber, get_embedder, summarizer, on_stage=lambda stage: None, **kwargs):
    on_stage("Downloading from the pendant")
    await asyncio.sleep(1.0)
    on_stage("Transcribing")
    await asyncio.to_thread(get_transcriber)
    made = await asyncio.to_thread(demo.build, DATA_DIR)
    await asyncio.to_thread(add_stand_in_audio)
    return watch.CycleResult(found=True, pages_new=412, audio_files=made["conversations"], lines=made["lines"])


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
client.read_state, client.pair = read_state, pair
usb.read = read_usb
watch.run_cycle = run_cycle
transcribe.make_transcriber = make_transcriber
speech_model.ready = lambda model=None: state["model_ready"]
speech_model.downloaded_bytes = downloaded_bytes
digest.make_summarizer = lambda *args, **kwargs: None
demo.present = lambda data_dir: False  # the video says the conversations are made up on its own cards
ask.answer = answer

# --- what is new: a sync that shows how it is going and is cut short, and a pretend Ollama ---

NEWS_PAGES, NEWS_ARRIVE, NEWS_PAGE_BYTES, NEWS_SECONDS = 5200, 3900, 1480, 7.0


async def read_state_waiting(timeout: float = 8.0) -> dict:
    await asyncio.sleep(1.0)
    return {"battery": 81, "pages": NEWS_PAGES, "free_pages": 90032, "total_pages": 95232,
            "minutes_waiting": NEWS_PAGES * PAGE_SECONDS / 60, "hours_free": 36.1}


async def run_cycle_news(store, ack, get_transcriber, get_embedder, summarizer, on_stage=lambda stage: None,
                         on_transfer=lambda progress: None, **kwargs):
    """The numbers a real download reports, at a made-up steady rate; the link drops three quarters in."""
    on_stage("Downloading from the pendant")
    per_s = 31.0  # pages a second, about what Bluetooth manages
    began = time.time()
    while (elapsed := time.time() - began) < NEWS_SECONDS:
        done = int(NEWS_ARRIVE * elapsed / NEWS_SECONDS)
        on_transfer(TransferProgress(done, NEWS_PAGES, done * NEWS_PAGE_BYTES, done / per_s,
                                     per_s * NEWS_PAGE_BYTES if done else None, per_s if done else None))
        await asyncio.sleep(0.2)
    return watch.CycleResult(found=True, pages_new=NEWS_ARRIVE, audio_files=3, lines=212, cut_short=True)


def more_suggestions() -> None:
    """Two more of the made-up reminders go back to being suggestions, so there are four to clear."""
    store = Store(DATA_DIR)
    try:
        store.db.execute("UPDATE reminders SET status = 'suggested' WHERE status = 'done' OR text LIKE '%Hiro%'")
        store.db.commit()
    finally:
        store.close()


mode = sys.argv[3] if sys.argv[3:] else ""
if mode in ("ready", "news", "phone"):
    # PROMO_TODAY pins the date the made-up days are counted back from, so a video does not depend on when it is filmed.
    demo.build(DATA_DIR, date.fromisoformat(os.environ["PROMO_TODAY"]) if os.environ.get("PROMO_TODAY") else None)
    add_stand_in_audio()
    state.update(paired=True, model_ready=True)
if mode == "news":
    more_suggestions()
    client.read_state = read_state_waiting
    watch.run_cycle = run_cycle_news
    digest.ollama_models = lambda host=None: ["gemma3:12b", "llama3.1:latest", "qwen3:14b"]

if mode == "phone":
    # Phone access, as Settings shows it, with nothing behind it: no second listener is opened,
    # no passcode is kept, and the addresses are made up.
    from limitful import phone as phone_mod
    from limitful.web import Library

    HOME, AWAY = "http://192.168.1.20:4748", "http://100.101.102.103:4748"
    access = {"on": False}

    def phone_now(self) -> dict:
        on = access["on"]
        return {"on": on, "has_passcode": True, "signed_in": 1 if on else 0, "min_passcode": phone_mod.MIN_PASSCODE,
                "address": HOME if on else None, "qr": phone_mod.qr(HOME) if on else None,
                "away": AWAY if on else None, "away_qr": phone_mod.qr(AWAY) if on else None,
                "port": 4748 if on else None, "error": None}

    def set_phone(self, body: dict) -> dict:
        if isinstance(body.get("on"), bool):
            access["on"] = body["on"]
        return phone_now(self)

    Library.phone, Library.set_phone = phone_now, set_phone
    Library.apply_phone = lambda self: None

server = make_server(DATA_DIR, PORT)
print(f"pretend Lifelog on http://127.0.0.1:{PORT}", flush=True)
server.serve_forever()
