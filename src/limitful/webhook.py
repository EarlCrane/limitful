"""Telling one address, typed by the owner, that there is something new. Off by default.

Events are queued by the store (ids only, so deleted words are never sent) and
posted from a thread of their own while the Lifelog runs. Each request is signed:

    X-Limitful-Timestamp: <seconds since 1970>
    X-Limitful-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from . import config, tasks
from .store import Store

EVENTS = ("reminder.accepted", "star.created")
MAX_ATTEMPTS = 12
TIMEOUT_S = 10
_FIRST_WAIT_MS, _LONGEST_WAIT_MS = 30_000, 6 * 60 * 60 * 1000
_EVERY_S = 10


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # only the address the owner typed is ever called


# No proxies either: the words go to that address and nowhere in between.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def settings() -> dict:
    """The saved webhook: {"url", "secret", "events"}, or {} when off."""
    saved = config.load().get("webhook")
    return saved if isinstance(saved, dict) and saved.get("url") and saved.get("secret") else {}


def save(store: Store, url: str, secret: str | None, events: list[str]) -> None:
    """Turn the webhook on, or off with an empty url. `secret` None keeps the saved one.
    Only what happens from now on is sent."""
    url = url.strip()
    if url:
        parts = urlsplit(url)
        if (parts.scheme not in ("http", "https") or not parts.netloc or parts.username is not None
                or parts.password is not None or any(c.isspace() for c in url)):
            raise ValueError("the webhook address must be an http:// or https:// URL without a password")
        old = settings()
        secret = (secret or "").strip() or old.get("secret")
        if not secret or len(secret) < 16:
            raise ValueError("give a signing secret of at least 16 characters")
        if not events or any(e not in EVENTS for e in events):
            raise ValueError("choose which events to send")
    events = sorted(set(events)) if url else []
    config.update(webhook={"url": url, "secret": secret, "events": events} if url else None)
    _set(store, "webhook_accepted", int("reminder.accepted" in events))
    (since,) = store.db.execute("SELECT value FROM counters WHERE name = 'webhook_star_since'").fetchone()
    _set(store, "webhook_star_since", (since or int(time.time() * 1000)) if "star.created" in events else 0)
    for event in EVENTS:  # nothing waits for an event that is no longer wanted
        if event not in events:
            store.db.execute("DELETE FROM webhook_queue WHERE event = ? AND sent_ms IS NULL", (event,))
    store.db.commit()


def _set(store: Store, name: str, value: int) -> None:
    store.db.execute("UPDATE counters SET value = ? WHERE name = ?", (value, name))


def status(store: Store) -> dict:
    """What Settings shows: never the secret."""
    saved = settings()
    (waiting,) = store.db.execute(
        "SELECT COUNT(*) FROM webhook_queue WHERE sent_ms IS NULL AND attempts < ?", (MAX_ATTEMPTS,)).fetchone()
    (failed,) = store.db.execute(
        "SELECT COUNT(*) FROM webhook_queue WHERE sent_ms IS NULL AND attempts >= ?", (MAX_ATTEMPTS,)).fetchone()
    error = store.db.execute(
        "SELECT error FROM webhook_queue WHERE sent_ms IS NULL AND error IS NOT NULL ORDER BY id DESC").fetchone()
    return {"url": saved.get("url", ""), "has_secret": bool(saved), "events": saved.get("events", []),
            "waiting": waiting, "failed": failed, "error": error[0] if error else None}


def signature(secret: str, timestamp: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()


def post(url: str, body: bytes, headers: dict) -> None:
    """Send one event. Raises OSError unless the answer is a success."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with _OPENER.open(request, timeout=TIMEOUT_S):
        pass


def deliver(store: Store, send=post, now_ms: int | None = None) -> int:
    """Send what is due. Returns how many got through."""
    saved = settings()
    if not saved:
        return 0
    clock = (lambda: int(time.time() * 1000)) if now_ms is None else (lambda: now_ms)
    due = store.db.execute(
        "SELECT id, event, key, reminder_id, star_ts_ms, created_ms, attempts FROM webhook_queue "
        "WHERE sent_ms IS NULL AND attempts < ? AND next_try_ms <= ? ORDER BY id LIMIT 50",
        (MAX_ATTEMPTS, clock())).fetchall()
    sent = 0
    for qid, event, key, reminder_id, _star_ts, created, attempts in due:
        if event not in saved["events"]:
            continue
        now = clock()  # read for each: the ones before may have taken a while
        # Claimed first, so that two running copies of Limitful do not both send it.
        claimed = store.db.execute(
            "UPDATE webhook_queue SET next_try_ms = ? WHERE id = ? AND next_try_ms <= ? AND sent_ms IS NULL",
            (now + 2 * TIMEOUT_S * 1000, qid, now)).rowcount
        store.db.commit()
        if not claimed:
            continue
        item = tasks.candidate(store.db, reminder_id)
        if item is None or item["status"] == "dismissed":
            store.db.execute("DELETE FROM webhook_queue WHERE id = ?", (qid,))
            store.db.commit()
            continue
        body = json.dumps({"event": event, "event_id": key, "idempotency_key": item["idempotency_key"],
                           "created_ms": created, "task": item},
                          ensure_ascii=False).encode()
        stamp = str(now // 1000)
        try:
            send(saved["url"], body, {
                "Content-Type": "application/json", "User-Agent": "Limitful", "X-Limitful-Event": event,
                "X-Limitful-Timestamp": stamp, "X-Limitful-Signature": signature(saved["secret"], stamp, body)})
        except (OSError, ValueError, http.client.HTTPException) as err:
            wait = min(_FIRST_WAIT_MS * 2 ** attempts, _LONGEST_WAIT_MS)
            why = f"HTTP {err.code}" if isinstance(err, urllib.error.HTTPError) else str(err)[:200]
            store.db.execute("UPDATE webhook_queue SET attempts = attempts + 1, next_try_ms = ?, error = ? "
                             "WHERE id = ?", (now + wait, why, qid))
        else:
            store.db.execute("UPDATE webhook_queue SET sent_ms = ?, error = NULL WHERE id = ?", (now, qid))
            sent += 1
        store.db.commit()
    return sent


def tick(data_dir: Path) -> None:
    """One round: make reminders for stars whose words are in, then send what is due."""
    if not settings():
        return
    store = Store(data_dir)
    try:
        store.add_star_reminders()
        deliver(store)
    finally:
        store.close()


def start(data_dir: Path) -> None:
    """Send in the background for as long as this process runs, apart from syncing and transcribing."""
    def loop() -> None:
        while True:
            time.sleep(_EVERY_S)
            try:
                tick(data_dir)
            except Exception as err:  # said once a round; whatever was not sent is still queued
                print(f"webhook: {err}", flush=True)

    threading.Thread(target=loop, daemon=True, name="webhook").start()
