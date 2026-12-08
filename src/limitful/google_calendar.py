"""Google Calendar, read through Google's own sign-in.

The user signs in on Google's page and allows two read-only things: the list of
their calendars, and the events on them. Google hands back a token that is kept
in the settings file; no password is ever seen here. The OAuth client is the
user's own (a "Desktop app" client from the Google Cloud console), so nothing
goes through anyone else's servers.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import quote, urlencode

from .events import CalendarError, Event

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
API = "https://www.googleapis.com/calendar/v3"
# Read-only, and nothing but calendars: which ones there are, and their events.
SCOPES = ("https://www.googleapis.com/auth/calendar.calendarlist.readonly",
          "https://www.googleapis.com/auth/calendar.events.readonly")
# Limitful's own client, for "Sign in with Google" with nothing to set up. Empty until the
# project has one; until then (and for anyone who prefers it) a user brings their own.
# Google treats a Desktop app's secret as public: it only names the app, and the sign-in is
# protected by PKCE and by Google sending the answer to this computer alone.
BUILT_IN_CLIENT_ID = ""
BUILT_IN_CLIENT_SECRET = ""
TIMEOUT_S = 20
MAX_PAGES = 40  # of 2,500 events each, per calendar


class SignInExpired(CalendarError):
    """Google no longer accepts the saved sign-in; the user has to connect again."""


def client(saved: dict) -> tuple[str, str] | None:
    """The client to sign in with: the user's own if they saved one, else Limitful's, else none."""
    if saved.get("client_id") and saved.get("client_secret"):
        return saved["client_id"], saved["client_secret"]
    if BUILT_IN_CLIENT_ID and BUILT_IN_CLIENT_SECRET:
        return BUILT_IN_CLIENT_ID, BUILT_IN_CLIENT_SECRET
    return None


def sign_in(client_id: str, redirect_uri: str) -> tuple[str, str, str]:
    """Where to send the browser, plus the two secrets that prove the answer is for us.

    Returns (address, state, verifier). `state` comes back with the answer;
    `verifier` goes with the code when it is exchanged (PKCE).
    """
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return AUTH_URL + "?" + urlencode({
        "client_id": client_id, "redirect_uri": redirect_uri, "response_type": "code",
        "scope": " ".join(SCOPES), "state": state,
        "code_challenge": challenge, "code_challenge_method": "S256",
        # A Desktop app client always gets a lasting sign-in. A Web application client only
        # does when asked like this, so both kinds work.
        "access_type": "offline", "prompt": "consent",
    }), state, verifier


def _call(url: str, form: dict | None = None, token: str | None = None) -> dict:
    """One request to Google. Failures are explained without repeating any token or secret."""
    headers = {"User-Agent": "limitful", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=urlencode(form).encode() if form is not None else None,
                                     headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            return json.loads(reply.read() or b"{}")
    except urllib.error.HTTPError as err:
        try:
            said = json.loads(err.read() or b"{}")
        except ValueError:
            said = {}
        problem = said.get("error")
        code = problem if isinstance(problem, str) else (problem or {}).get("status") or ""
        detail = said.get("error_description") if isinstance(problem, str) else (problem or {}).get("message")
        if code == "invalid_grant":
            raise SignInExpired("Google no longer accepts the saved sign-in. Connect again") from None
        if code in ("invalid_client", "unauthorized_client"):
            raise CalendarError("Google does not recognise that client ID and secret") from None
        if err.code == 403 and "has not been used" in str(detail):
            raise CalendarError("the Google Calendar API is not switched on for that Google Cloud project") from None
        raise CalendarError(f"Google answered with an error ({err.code}{f': {code}' if code else ''})") from None
    except (urllib.error.URLError, OSError, ValueError) as err:
        raise CalendarError(f"could not reach Google: {getattr(err, 'reason', err)}") from None


def exchange(client_id: str, client_secret: str, code: str, verifier: str, redirect_uri: str) -> str:
    """Turn the code Google sent back into a lasting token. Returns the refresh token."""
    said = _call(TOKEN_URL, {"client_id": client_id, "client_secret": client_secret, "code": code,
                             "code_verifier": verifier, "grant_type": "authorization_code",
                             "redirect_uri": redirect_uri})
    token = said.get("refresh_token")
    if not token:
        raise CalendarError("Google did not give a lasting sign-in. Connect again")
    granted = set(str(said.get("scope") or "").split())
    if not set(SCOPES) <= granted:
        raise CalendarError("the calendar boxes were left unticked on Google's page. Connect again and tick both")
    return token


def access_token(client_id: str, client_secret: str, refresh_token: str) -> str:
    """A short-lived token for the next few requests."""
    said = _call(TOKEN_URL, {"client_id": client_id, "client_secret": client_secret,
                             "grant_type": "refresh_token", "refresh_token": refresh_token})
    if not said.get("access_token"):
        raise CalendarError("Google gave no token")
    return said["access_token"]


def revoke(refresh_token: str) -> None:
    """Tell Google to forget the sign-in. Raises CalendarError if it could not be told."""
    _call(REVOKE_URL + "?" + urlencode({"token": refresh_token}), {})


def _pages(url: str, params: list[tuple[str, str]], token: str):
    page = None
    for _ in range(MAX_PAGES):
        said = _call(url + "?" + urlencode(params + ([("pageToken", page)] if page else [])), token=token)
        yield from said.get("items") or []
        page = said.get("nextPageToken")
        if not page:
            return


def _stamp(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _event(item: dict) -> Event | None:
    """One of Google's events as ours; None for those that say nothing about a conversation."""
    start, end = (item.get("start") or {}).get("dateTime"), (item.get("end") or {}).get("dateTime")
    if not start or not end or item.get("status") == "cancelled":
        return None  # all-day events carry a date and no time
    guests = [g for g in item.get("attendees") or [] if isinstance(g, dict)]
    if any(g.get("self") and g.get("responseStatus") == "declined" for g in guests):
        return None  # an invitation that was turned down
    people = []
    for guest in guests:
        name = str(guest.get("displayName") or guest.get("email") or "").strip()
        if name and not guest.get("self") and not guest.get("resource") and name not in people:
            people.append(name)
    try:
        start_ms = int(datetime.fromisoformat(start).timestamp() * 1000)
        end_ms = int(datetime.fromisoformat(end).timestamp() * 1000)
    except ValueError:
        return None
    return Event(start_ms, max(start_ms, end_ms), " ".join(str(item.get("summary") or "").split()) or "Untitled event",
                 " ".join(str(item.get("location") or "").split()), tuple(people))


def read(token: str, lo_ms: int, hi_ms: int) -> tuple[str | None, list[Event]]:
    """The account's name, and the timed events between two moments on the calendars it shows.

    Those are the main calendar and the ones ticked in Google Calendar's own list.
    Repeating events arrive already written out one by one.
    """
    account, found = None, set()
    for calendar in _pages(f"{API}/users/me/calendarList", [("maxResults", "250")], token):
        if calendar.get("primary"):
            account = calendar.get("id")
        if not (calendar.get("primary") or calendar.get("selected")) or calendar.get("hidden") or calendar.get("deleted"):
            continue
        if calendar.get("accessRole") == "freeBusyReader":
            continue  # only "busy", with no names
        params = [("singleEvents", "true"), ("timeMin", _stamp(lo_ms)), ("timeMax", _stamp(hi_ms)),
                  ("maxResults", "2500"), ("eventTypes", "default")]
        for item in _pages(f"{API}/calendars/{quote(str(calendar['id']), safe='')}/events", params, token):
            event = _event(item)
            if event:
                found.add(event)
    return account, sorted(found, key=lambda e: (e.start_ms, e.end_ms, e.title))
