"""Phone access: opening the Lifelog from another device, behind a passcode.

Off unless turned on in Settings. When on, a second listener answers on every
network address of this computer, one port above the local one, and each
request through it needs a signed-in session. The local listener is unchanged.

The passcode is kept as a salted scrypt hash, and sessions as hashes of their
tokens, in the settings file. The phone listener uses HTTPS when configured
with a certificate and key. Plain HTTP exposes the passcode on shared networks.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import socket
import time

from . import config

MIN_PASSCODE = 8
SESSION_DAYS = 30
MAX_SESSIONS = 20
COOKIE = "limitful_session"
_TRIES = 5              # wrong passcodes allowed ...
_TRIES_WINDOW_S = 300   # ... in this long, from everyone together
_failures: list[float] = []


class TooManyTries(Exception):
    pass


def _saved() -> dict:
    saved = config.load().get("phone")
    return saved if isinstance(saved, dict) else {}


def _change(change) -> dict:
    """Apply `change` to the saved phone settings, under the lock every settings write takes."""
    with config._updating:
        settings = config.load()
        phone = settings.get("phone") if isinstance(settings.get("phone"), dict) else {}
        change(phone)
        settings["phone"] = phone
        config.save(settings)
        return phone


def _hash(passcode: str, salt: bytes) -> str:
    return hashlib.scrypt(passcode.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32).hex()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _live(sessions: object) -> list[dict]:
    oldest = time.time() - SESSION_DAYS * 86400
    return [s for s in sessions if isinstance(s, dict) and isinstance(s.get("at"), (int, float))
            and s["at"] > oldest and isinstance(s.get("hash"), str)] if isinstance(sessions, list) else []


def enabled() -> bool:
    saved = _saved()
    return bool(saved.get("on")) and has_passcode()


def has_passcode() -> bool:
    saved = _saved()
    return isinstance(saved.get("salt"), str) and isinstance(saved.get("hash"), str)


def signed_in() -> int:
    """How many devices hold a session."""
    return len(_live(_saved().get("sessions")))


def set_passcode(passcode: str) -> None:
    """Set a new passcode. Every device has to sign in again."""
    if not isinstance(passcode, str) or len(passcode) < MIN_PASSCODE:
        raise ValueError(f"the passcode needs at least {MIN_PASSCODE} characters")
    salt = secrets.token_bytes(16)

    def change(phone: dict) -> None:
        phone.update(salt=salt.hex(), hash=_hash(passcode, salt), sessions=[])
    _change(change)


def set_enabled(on: bool) -> None:
    if on and not has_passcode():
        raise ValueError("choose a passcode first")
    _change(lambda phone: phone.update(on=bool(on)))


def sign_out_all() -> None:
    _change(lambda phone: phone.update(sessions=[]))


def sign_in(passcode: object) -> str | None:
    """A new session token if the passcode is right, else None. Raises TooManyTries."""
    now = time.time()
    _failures[:] = [at for at in _failures if at > now - _TRIES_WINDOW_S]
    if len(_failures) >= _TRIES:
        raise TooManyTries
    saved = _saved()
    right = (enabled() and isinstance(passcode, str)
             and hmac.compare_digest(_hash(passcode, bytes.fromhex(saved["salt"])), saved["hash"]))
    if not right:
        _failures.append(now)
        return None
    token = secrets.token_urlsafe(32)

    def change(phone: dict) -> None:
        phone["sessions"] = [*_live(phone.get("sessions")), {"hash": _token_hash(token), "at": now}][-MAX_SESSIONS:]
    _change(change)
    return token


def sign_out(token: str) -> None:
    gone = _token_hash(token)
    _change(lambda phone: phone.update(sessions=[s for s in _live(phone.get("sessions")) if s["hash"] != gone]))


def session_ok(token: str | None) -> bool:
    if not token or not enabled():
        return False
    wanted = _token_hash(token)
    return any(hmac.compare_digest(s["hash"], wanted) for s in _live(_saved().get("sessions")))


def qr(text: str) -> list[str]:
    """A QR code for `text`, as rows of "1" (dark) and "0", without the quiet border."""
    import segno

    return ["".join("1" if dark else "0" for dark in row) for row in segno.make(text, error="m", micro=False).matrix]


def address() -> str | None:
    """This computer's address on the local network, as best it can be told."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))  # nothing is sent; this only picks the outgoing interface
        found = probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()
    return None if found.startswith("127.") or found == "0.0.0.0" else found


def tailscale_address() -> str | None:
    """This computer's address on a Tailscale network, if it is on one: reachable from the
    person's own devices anywhere, and encrypted by Tailscale."""
    import ipaddress

    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("100.100.100.100", 9))  # Tailscale's own address; nothing is sent
        found = probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()
    return found if ipaddress.ip_address(found) in ipaddress.ip_network("100.64.0.0/10") else None
