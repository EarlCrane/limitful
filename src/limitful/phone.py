"""Linking the phone app, and any browser, to this Lifelog.

Nothing outside this computer can reach the Lifelog until a device is linked.
"Link a phone" makes a code that works once and lasts ten minutes. A device that
types it (or scans it) gets a session of its own, which lasts until it is
unlinked here or has not been used for 90 days. A second listener, one port
above the local one, answers on every network address of this computer while a
code is waiting or a device is linked, and is closed the rest of the time. The
local listener is unchanged.

Sessions are kept as hashes of their tokens, in the settings file. The code is
only ever in memory. The listener uses HTTPS when configured with a certificate
and key. Plain HTTP exposes what passes on a shared network.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import socket
import threading
import time

from . import config

CODE_DIGITS = 8
CODE_S = 600            # how long a code waits to be used
SESSION_DAYS = 90       # a device not seen for this long has to be linked again
MAX_SESSIONS = 20
COOKIE = "limitful_session"
KINDS = ("phone", "browser")
_SEEN_EVERY_S = 3600    # a device's last visit is written down at most this often
_TRIES = 5              # wrong codes allowed ...
_TRIES_WINDOW_S = 300   # ... in this long, from everyone together
_failures: list[float] = []
_code: dict = {}        # the code waiting to be used: {"code", "until"}
_code_lock = threading.Lock()


class TooManyTries(Exception):
    pass


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _live(phone: object) -> list[dict]:
    """The devices still linked. Access switched off in an earlier version stays off."""
    if not isinstance(phone, dict) or phone.get("on") is False or not isinstance(phone.get("sessions"), list):
        return []
    oldest = time.time() - SESSION_DAYS * 86400
    return [s for s in phone["sessions"] if isinstance(s, dict) and isinstance(s.get("at"), (int, float))
            and s["at"] > oldest and isinstance(s.get("hash"), str)]


def _sessions() -> list[dict]:
    return _live(config.load().get("phone"))


def _change(change) -> None:
    """Replace the linked devices with `change(devices)`, under the lock every settings write takes."""
    with config._updating:
        settings = config.load()
        settings["phone"] = {"sessions": change(_live(settings.get("phone")))[-MAX_SESSIONS:]}
        config.save(settings)


def new_code() -> dict:
    """A code for linking one device. It replaces any code still waiting."""
    with _code_lock:
        _code.update(code=f"{secrets.randbelow(10**CODE_DIGITS):0{CODE_DIGITS}d}", until=time.time() + CODE_S)
        return dict(_code)


def waiting_code() -> dict | None:
    """The code waiting to be used, if there is one."""
    with _code_lock:
        return dict(_code) if _code and _code["until"] > time.time() else None


def cancel_code() -> None:
    with _code_lock:
        _code.clear()


def reachable() -> bool:
    """Whether other devices should be able to reach this computer at all."""
    return waiting_code() is not None or bool(_sessions())


def devices() -> list[dict]:
    """The linked devices, most recently seen first. The id is no secret: it cannot be used to sign in."""
    return [{"id": s["hash"][:16], "kind": s.get("kind") if s.get("kind") in KINDS else "phone",
             "linked": int(s.get("linked", s["at"]) * 1000), "seen": int(s["at"] * 1000)}
            for s in sorted(_sessions(), key=lambda s: -s["at"])]


def link(code: object, kind: str) -> str | None:
    """A new session token if the code is right, else None. The code is used up. Raises TooManyTries."""
    now = time.time()
    typed = "".join(c for c in code if c not in " -") if isinstance(code, str) else ""
    with _code_lock:
        _failures[:] = [at for at in _failures if at > now - _TRIES_WINDOW_S]
        if len(_failures) >= _TRIES:
            raise TooManyTries
        right = bool(_code) and _code["until"] > now and hmac.compare_digest(typed.encode(), _code["code"].encode())
        if not right:
            _failures.append(now)
            return None
        _code.clear()
    token = secrets.token_urlsafe(32)
    _change(lambda sessions: [*sessions, {"hash": _token_hash(token), "at": now, "linked": now,
                                          "kind": kind if kind in KINDS else "browser"}])
    return token


def unlink(device: str) -> None:
    """Forget one device, by the id `devices` gives it."""
    _change(lambda sessions: [s for s in sessions if s["hash"][:16] != device])


def unlink_all() -> None:
    cancel_code()
    _change(lambda sessions: [])


def sign_out(token: str) -> None:
    unlink(_token_hash(token)[:16])


def session_ok(token: str | None) -> bool:
    if not token:
        return False
    wanted, now = _token_hash(token), time.time()
    found = next((s for s in _sessions() if hmac.compare_digest(s["hash"], wanted)), None)
    if found is None:
        return False
    if now - found["at"] > _SEEN_EVERY_S:
        _change(lambda sessions: [{**s, "at": now} if s["hash"] == wanted else s for s in sessions])
    return True


def app_link(addresses: list[str], code: str) -> str:
    """What the QR code says: opens the phone app with the code and every address to try filled in."""
    from urllib.parse import urlencode

    return "limitful://link?" + urlencode([("code", code), *(("address", each) for each in addresses)])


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
