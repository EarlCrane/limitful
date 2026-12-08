import json
import urllib.error
from datetime import datetime

import pytest

from limitful import config, events
from limitful.events import CalendarError, Event
from limitful.store import Store

from test_web import JSON, T0, site  # noqa: F401  (the fixture)

MIN = 60_000


def at(day: int, hour: int, minute: int = 0) -> int:
    return int(datetime(2026, 11, day, hour, minute).timestamp() * 1000)


# Times are written without a zone, so they mean the same clock time wherever the tests run.
CALENDAR = b"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//made up//EN
BEGIN:VEVENT
UID:weekly@example.com
DTSTART:20261102T100000
DTEND:20261102T103000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4
EXDATE:20261109T100000
SUMMARY:Weekly   budget review
LOCATION:Room 4
ATTENDEE;CN=Dana Ruiz:mailto:dana@example.com
ATTENDEE:mailto:lee@example.com
END:VEVENT
BEGIN:VEVENT
UID:weekly@example.com
RECURRENCE-ID:20261116T100000
DTSTART:20261116T140000
DTEND:20261116T150000
SUMMARY:Budget review, moved
END:VEVENT
BEGIN:VEVENT
UID:holiday@example.com
DTSTART;VALUE=DATE:20261103
DTEND;VALUE=DATE:20261104
SUMMARY:Holiday
END:VEVENT
BEGIN:VEVENT
UID:off@example.com
DTSTART:20261104T150000
DURATION:PT45M
STATUS:CANCELLED
SUMMARY:Called off
END:VEVENT
BEGIN:VEVENT
UID:dentist@example.com
DTSTART:20261113T090000
DTEND:20261113T093000
SUMMARY:Dentist
END:VEVENT
END:VCALENDAR
"""


def test_repeating_events_are_written_out_and_all_day_and_cancelled_ones_left_out():
    found = events.parse(CALENDAR, at(1, 0), at(30, 0))
    assert [(e.start_ms, e.end_ms, e.title) for e in found] == [
        (at(2, 10), at(2, 10, 30), "Weekly budget review"),  # the 9th was removed from the series
        (at(13, 9), at(13, 9, 30), "Dentist"),
        (at(16, 14), at(16, 15), "Budget review, moved"),    # one of the series, moved and renamed
        (at(23, 10), at(23, 10, 30), "Weekly budget review"),
    ]
    assert (found[0].location, found[0].people) == ("Room 4", ("Dana Ruiz", "lee@example.com"))
    assert events.parse(CALENDAR, at(3, 0), at(5, 0)) == []


def test_something_that_is_not_a_calendar_is_refused():
    with pytest.raises(CalendarError, match="not a calendar"):
        events.parse(b"<html>Sign in</html>", at(1, 0), at(30, 0))


def test_a_conversation_gets_the_event_it_shares_the_most_time_with():
    review = Event(at(2, 10), at(2, 10, 30), "Review")
    standup = Event(at(2, 9, 45), at(2, 10), "Stand-up")
    both = [standup, review]
    assert events.best(at(2, 10, 2), at(2, 10, 28), both) is review
    assert events.best(at(2, 9, 40), at(2, 10, 25), both) is review          # ran over from the stand-up
    assert events.best(at(2, 10, 10), at(2, 10, 12), both) is review         # a short one inside the meeting
    assert events.best(at(2, 9), at(2, 12), [review]) is review              # a long one around the meeting
    assert events.best(at(2, 10, 28), at(2, 11, 10), both) is None           # two minutes as it ended
    assert events.best(at(2, 10, 29) + 30_000, at(2, 10, 31), both) is None  # under a minute shared
    assert events.best(at(2, 13), at(2, 14), both) is None


def test_links_are_checked_and_never_shown_whole(tmp_path):
    assert events.clean_source(" webcal://calendar.example.com/private-abcd1234/basic.ics ") == \
        "https://calendar.example.com/private-abcd1234/basic.ics"
    with pytest.raises(CalendarError, match="https"):
        events.clean_source("http://calendar.example.com/basic.ics")
    for wrong in ("", "my calendar", str(tmp_path / "missing.ics"), "https://"):
        with pytest.raises(CalendarError):
            events.clean_source(wrong)
    file = tmp_path / "work.ics"
    file.write_bytes(CALENDAR)
    assert events.clean_source(str(file)) == str(file.resolve())
    assert events.hint("https://calendar.example.com/private-abcd1234/basic.ics") == "calendar.example.com, ends in .ics"
    assert events.hint(str(file)) == "work.ics"
    assert events.hint(None) is None


def test_a_refused_or_unreachable_link_is_explained_without_repeating_it(monkeypatch):
    link = "https://calendar.example.com/private-abcd1234/basic.ics"

    def refuse(request, timeout):
        assert request.full_url == link and request.get_header("User-agent") == "limitful"
        raise urllib.error.HTTPError(link, 404, "Not Found", {}, None)

    monkeypatch.setattr(events.urllib.request, "urlopen", refuse)
    with pytest.raises(CalendarError) as refused:
        events.fetch(link)
    assert "refused" in str(refused.value) and "abcd1234" not in str(refused.value)

    def away(request, timeout):
        raise urllib.error.URLError("no route to host")

    monkeypatch.setattr(events.urllib.request, "urlopen", away)
    with pytest.raises(CalendarError) as unreachable:
        events.fetch(link)
    assert "no route to host" in str(unreachable.value) and "abcd1234" not in str(unreachable.value)


def test_refresh_keeps_only_the_stretch_the_lifelog_covers(tmp_path):
    file = tmp_path / "work.ics"
    file.write_bytes(CALENDAR)
    store = Store(tmp_path / "data")
    try:
        store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES ('a.ogg', ?, ?, 'hello')",
                         (at(12, 8), at(12, 8) + 1000))
        store.db.commit()
        assert events.refresh(store, str(file), now_ms=at(17, 9)) == 2  # nothing before the first line, or after tomorrow
        assert [e.title for e in store.events_between(at(1, 0), at(30, 0))] == ["Dentist", "Budget review, moved"]
        assert [e.title for e in store.events_between(at(13, 9, 10), at(13, 9, 20))] == ["Dentist"]
        file.write_bytes(CALENDAR.replace(b"SUMMARY:Dentist", b"SUMMARY:Dentist, check-up"))
        assert events.refresh(store, str(file), now_ms=at(17, 9)) == 2      # replaced, not added to
        assert store.events_between(at(13, 0), at(14, 0))[0].title == "Dentist, check-up"
    finally:
        store.close()


def _calendar(site):  # noqa: F811
    return json.loads(site("/api/calendar")[2])


def test_connect_a_calendar_from_the_page(site, tmp_path):  # noqa: F811
    start = _calendar(site)
    assert {k: start[k] for k in ("connected", "hint", "events", "checked", "error")} == {
        "connected": False, "hint": None, "events": 0, "checked": None, "error": None}
    assert json.loads(site("/api/conversations/2026-11-13")[2])[0]["event"] is None
    # The conversation in the fixture lasts two seconds; make it a real visit to the dentist.
    store = Store(tmp_path)
    store.db.execute("UPDATE conversations SET end_ms = ? WHERE id = 1", (T0 + 20 * MIN,))
    store.db.commit()
    store.close()
    file = tmp_path / "work.ics"
    file.write_bytes(CALENDAR)

    status, _h, body = site("/api/calendar", JSON, json.dumps({"link": str(file)}).encode())
    now = json.loads(body)  # everything from the day before the first line up to today: three events
    assert status == 200 and (now["connected"], now["hint"], now["events"], now["error"]) == (True, "work.ics", 3, None)
    assert now["checked"] and str(file) not in body.decode()
    assert config.calendar() == str(file.resolve())
    (talk,) = json.loads(site("/api/conversations/2026-11-13")[2])
    assert talk["event"] == {"title": "Dentist", "start": at(13, 9), "end": at(13, 9, 30), "location": "", "people": []}

    # A calendar that stops answering keeps the events already here, and says so.
    file.write_bytes(b"not a calendar any more")
    status, _h, body = site("/api/calendar", JSON, b'{"action": "refresh"}')
    after = json.loads(body)
    assert status == 200 and after["events"] == 3 and "not a calendar" in after["error"]
    file.write_bytes(CALENDAR)
    assert json.loads(site("/api/calendar", JSON, b'{"action": "refresh"}')[2])["error"] is None

    status, _h, body = site("/api/calendar", JSON, b'{"link": ""}')
    assert (status, json.loads(body)["connected"], json.loads(body)["events"]) == (200, False, 0)
    assert config.calendar() is None
    assert json.loads(site("/api/conversations/2026-11-13")[2])[0]["event"] is None


def test_a_wrong_calendar_link_is_refused_and_nothing_saved(site, tmp_path):  # noqa: F811
    bad = tmp_path / "page.ics"
    bad.write_text("<html>Sign in</html>")
    for link in (str(bad), "http://calendar.example.com/basic.ics", "nonsense"):
        status, _h, body = site("/api/calendar", JSON, json.dumps({"link": link}).encode())
        assert status == 400 and "Nothing was saved" in body.decode()
    assert site("/api/calendar", JSON, b'{"link": 7}')[0] == 400
    assert site("/api/calendar", dict(JSON, Host="evil.example"), b'{"link": ""}')[0] == 403
    assert config.calendar() is None and _calendar(site)["connected"] is False


# --- Google Calendar, against a stand-in for Google ---------------------------------

from urllib.parse import parse_qs, urlparse  # noqa: E402

from limitful import google_calendar  # noqa: E402

CLIENT = {"client_id": "1234-abc.apps.googleusercontent.com", "client_secret": "made-up-client-secret"}


class Google:
    """Answers the handful of addresses the app calls, and remembers what it was asked."""

    def __init__(self, monkeypatch):
        self.asked, self.revoked, self.refuse = [], [], None
        self.granted = " ".join(google_calendar.SCOPES)
        self.calendars = [
            {"id": "me@example.com", "primary": True, "selected": True, "accessRole": "owner"},
            {"id": "team@group.calendar.google.com", "selected": True, "accessRole": "reader"},
            {"id": "unticked@group.calendar.google.com", "accessRole": "reader"},
            {"id": "busy-only@example.com", "selected": True, "accessRole": "freeBusyReader"},
        ]
        zone = datetime(2026, 11, 13, 9).astimezone().strftime("%z")
        zone = f"{zone[:3]}:{zone[3:]}"
        self.events = {
            "me@example.com": [
                {"summary": "Dentist ", "location": "Mill Lane", "status": "confirmed",
                 "start": {"dateTime": f"2026-11-13T09:00:00{zone}"}, "end": {"dateTime": f"2026-11-13T09:30:00{zone}"},
                 "attendees": [{"email": "me@example.com", "self": True, "responseStatus": "accepted"},
                               {"email": "ruiz@example.com", "displayName": "Dr. Ruiz"},
                               {"email": "room-2@example.com", "resource": True}]},
                {"summary": "Turned down", "start": {"dateTime": f"2026-11-13T09:00:00{zone}"},
                 "end": {"dateTime": f"2026-11-13T09:30:00{zone}"},
                 "attendees": [{"email": "me@example.com", "self": True, "responseStatus": "declined"}]},
                {"summary": "Holiday", "start": {"date": "2026-11-13"}, "end": {"date": "2026-11-14"}},
            ],
            "team@group.calendar.google.com": [
                {"summary": "Team lunch", "start": {"dateTime": "2026-11-14T12:00:00Z"}, "end": {"dateTime": "2026-11-14T13:00:00Z"}},
            ],
        }
        self.real = urllib.request.urlopen
        monkeypatch.setattr(google_calendar.urllib.request, "urlopen", self.answer)

    def answer(self, request, timeout=None):
        url = urlparse(request.full_url)
        if url.hostname == "127.0.0.1":
            return self.real(request)  # the test's own requests to the app
        assert url.scheme == "https" and url.hostname.endswith(("googleapis.com", "google.com"))
        form = {k: v[0] for k, v in parse_qs((request.data or b"").decode()).items()}
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        self.asked.append((url.path, form or query, request.get_header("Authorization")))
        if self.refuse and url.path == "/token":
            raise urllib.error.HTTPError(request.full_url, 400, "Bad Request", {}, _Body({"error": self.refuse}))
        if url.path == "/token" and form["grant_type"] == "authorization_code":
            return _Body({"access_token": "made-up-access", "refresh_token": "made-up-refresh", "scope": self.granted})
        if url.path == "/token":
            return _Body({"access_token": "made-up-access"})
        if url.path == "/revoke":
            self.revoked.append(query["token"])
            return _Body({})
        if url.path == "/calendar/v3/users/me/calendarList":
            return _Body({"items": self.calendars})
        calendar = url.path.split("/calendars/")[1].removesuffix("/events").replace("%40", "@")
        items = self.events[calendar]
        if calendar == "me@example.com" and "pageToken" not in query:  # hand the first calendar over in two pages
            return _Body({"items": items[:1], "nextPageToken": "second"})
        return _Body({"items": items[1:] if query.get("pageToken") else items})


class _Body:
    def __init__(self, payload):
        self.payload = json.dumps(payload).encode()

    def read(self, *_size):
        return self.payload

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _sign_in(site):  # noqa: F811
    """Press Connect, and come back from Google's page as the browser would."""
    status, _h, body = site("/api/google", JSON, json.dumps(CLIENT).encode())
    assert status == 200
    asked = {k: v[0] for k, v in parse_qs(urlparse(json.loads(body)["url"]).query).items()}
    return asked


def test_google_calendar_from_sign_in_to_disconnect(site, tmp_path, monkeypatch):  # noqa: F811
    google = Google(monkeypatch)
    store = Store(tmp_path)
    store.db.execute("UPDATE conversations SET end_ms = ? WHERE id = 1", (T0 + 20 * MIN,))
    store.db.commit()
    store.close()
    assert _calendar(site)["google"] == {"configured": False, "built_in": False, "connected": False, "account": None,
                                         "events": 0, "checked": None, "error": None}

    asked = _sign_in(site)
    assert asked["client_id"] == CLIENT["client_id"] and asked["response_type"] == "code"
    assert asked["scope"].split() == list(google_calendar.SCOPES) and asked["code_challenge_method"] == "S256"
    assert (asked["access_type"], asked["prompt"]) == ("offline", "consent")  # so a Web application client works too
    assert asked["redirect_uri"].startswith("http://127.0.0.1:") and asked["redirect_uri"].endswith("/api/google/callback")
    assert _calendar(site)["google"]["configured"] is True and not google.asked  # nothing sent to Google yet

    # An answer with the wrong state is not ours, and uses the sign-in up.
    site("/api/google/callback?state=forged&code=abc")
    assert "not for a sign-in started here" in _calendar(site)["google"]["error"] and not google.asked

    asked = _sign_in(site)
    status, _h, body = site(f"/api/google/callback?state={asked['state']}&code=the-code")
    assert status == 200 and b"<html" in body.lower()  # sent back to the page
    path, form, _auth = google.asked[0]
    assert path == "/token" and form["code"] == "the-code" and form["redirect_uri"] == asked["redirect_uri"]
    assert form["client_secret"] == CLIENT["client_secret"] and len(form["code_verifier"]) >= 43
    assert all(auth == "Bearer made-up-access" for path, _f, auth in google.asked if path.startswith("/calendar/"))
    assert not any("unticked" in path or "busy-only" in path for path, _f, _a in google.asked)
    now = _calendar(site)["google"]
    assert (now["connected"], now["account"], now["events"], now["error"]) == (True, "me@example.com", 2, None)
    saved = config.google_calendar()
    assert saved["refresh_token"] == "made-up-refresh"
    whole = site("/api/calendar")[2].decode() + site("/api/settings")[2].decode()
    assert not any(secret in whole for secret in ("made-up-refresh", "made-up-access", CLIENT["client_secret"]))
    (talk,) = json.loads(site("/api/conversations/2026-11-13")[2])
    assert talk["event"] == {"title": "Dentist", "start": at(13, 9), "end": at(13, 9, 30), "location": "Mill Lane",
                             "people": ["Dr. Ruiz"]}

    # A calendar link can be connected as well; each keeps its own events.
    file = tmp_path / "work.ics"
    file.write_bytes(CALENDAR)
    both = json.loads(site("/api/calendar", JSON, json.dumps({"link": str(file)}).encode())[2])
    assert (both["events"], both["google"]["events"]) == (3, 2)

    # Google ends the sign-in (seven days, for a project left in Testing): say so, keep the events.
    google.refuse = "invalid_grant"
    after = json.loads(site("/api/calendar", JSON, b'{"action": "refresh"}')[2])["google"]
    assert (after["connected"], after["configured"], after["events"]) == (False, True, 2)
    assert "Connect again" in after["error"]
    google.refuse = None
    asked = json.loads(site("/api/google", JSON, b"{}")[2])  # the saved client ID and secret are enough
    state = parse_qs(urlparse(asked["url"]).query)["state"][0]
    site(f"/api/google/callback?state={state}&code=again")
    assert _calendar(site)["google"]["connected"] is True

    status, _h, body = site("/api/google", JSON, b'{"action": "disconnect"}')
    gone = json.loads(body)
    assert status == 200 and gone["google"] == {"configured": False, "built_in": False, "connected": False,
                                                "account": None, "events": 0, "checked": None, "error": None}
    assert google.revoked == ["made-up-refresh"] and config.google_calendar() == {}
    assert gone["events"] == 3  # the linked calendar is untouched


def test_google_sign_in_that_is_refused_or_incomplete(site, monkeypatch):  # noqa: F811
    google = Google(monkeypatch)
    assert site("/api/google", JSON, b'{"client_id": "nonsense", "client_secret": "x"}')[0] == 400
    assert site("/api/google", JSON, json.dumps(dict(CLIENT, client_secret="")).encode())[0] == 400
    assert site("/api/google", JSON, b'{"client_id": 7}')[0] == 400
    assert site("/api/google", dict(JSON, Host="evil.example"), json.dumps(CLIENT).encode())[0] == 403
    assert config.google_calendar() == {}

    state = _sign_in(site)["state"]
    site(f"/api/google/callback?state={state}&error=access_denied")
    now = _calendar(site)["google"]
    assert now["connected"] is False and "without allowing access" in now["error"] and not google.asked

    google.granted = google_calendar.SCOPES[0]  # one box left unticked on Google's page
    state = _sign_in(site)["state"]
    site(f"/api/google/callback?state={state}&code=the-code")
    now = _calendar(site)["google"]
    assert now["connected"] is False and "tick both" in now["error"]
    assert "refresh_token" not in config.google_calendar()

    google.refuse = "invalid_client"
    state = _sign_in(site)["state"]
    site(f"/api/google/callback?state={state}&code=the-code")
    assert "does not recognise" in _calendar(site)["google"]["error"]


def test_sign_in_with_google_needs_no_client_once_limitful_has_its_own(site, monkeypatch):  # noqa: F811
    google = Google(monkeypatch)
    assert site("/api/google", JSON, b"{}")[0] == 400  # nothing to sign in with yet
    monkeypatch.setattr(google_calendar, "BUILT_IN_CLIENT_ID", "9999-limitful.apps.googleusercontent.com")
    monkeypatch.setattr(google_calendar, "BUILT_IN_CLIENT_SECRET", "made-up-built-in-secret")
    assert _calendar(site)["google"]["built_in"] is True

    asked = json.loads(site("/api/google", JSON, b"{}")[2])
    query = {k: v[0] for k, v in parse_qs(urlparse(asked["url"]).query).items()}
    assert query["client_id"] == "9999-limitful.apps.googleusercontent.com"
    site(f"/api/google/callback?state={query['state']}&code=the-code")
    now = _calendar(site)["google"]
    assert (now["connected"], now["configured"], now["account"]) == (True, False, "me@example.com")
    assert google.asked[0][1]["client_id"] == "9999-limitful.apps.googleusercontent.com"
    # Only the sign-in is saved: the built-in client stays in the code, so a later one replaces it.
    assert set(config.google_calendar()) == {"refresh_token", "account"}
    assert json.loads(site("/api/calendar", JSON, b'{"action": "refresh"}')[2])["google"]["error"] is None

    # A client of the user's own still wins over the built-in one.
    state = _sign_in(site)["state"]
    site(f"/api/google/callback?state={state}&code=mine")
    assert [form["client_id"] for path, form, _a in google.asked if path == "/token"][-1] == CLIENT["client_id"]
    assert _calendar(site)["google"]["configured"] is True


# --- what the calendar is used for ----------------------------------------------------

REVIEW = Event(T0 - 5 * MIN, T0 + 30 * MIN, "Budget review", "Room 4", ("Dana Ruiz", "lee@example.com"))


def test_hints_are_names_then_titles_without_email_addresses():
    other = Event(T0, T0 + MIN, "Untitled event", "", ("Dana Ruiz", "Hiro Tanaka"))
    assert events.hints([REVIEW, other]) == ["Dana Ruiz", "Hiro Tanaka", "Budget review"]
    assert events.hints([]) == []
    assert len(events.hints([Event(T0, T0 + MIN, f"Event {n}") for n in range(80)])) == events.MAX_HINTS
    assert events.describe(REVIEW).startswith('"Budget review", ') and events.describe(REVIEW).endswith(
        "invited: Dana Ruiz, lee@example.com, at Room 4")


def test_a_transcriber_that_takes_hints_gets_the_names_on_the_calendar(tmp_path):
    from limitful.protocol import FlashPage
    from limitful.transcribe import Utterance
    from wire import flash_page, opus_frame

    class Hinted:
        name, takes_hints, got = "fake", True, []

        def transcribe(self, audio_path, hints=None):
            self.got.append(hints)
            return [Utterance(0, 900, "the budget is fine")]

    store = Store(tmp_path)
    try:
        frames = [opus_frame(i) for i in range(50)]
        for index, ts in [(0, T0), (1, T0 + 1000), (2, T0 + 3 * 3_600_000)]:
            store.add_page(FlashPage(index=index, session=1, seq=0, data=flash_page(ts, frames)))
        store.commit()
        store.export_audio()
        store.replace_events([REVIEW], "google")
        store.transcribe_pending(Hinted())
        assert Hinted.got == [["Dana Ruiz", "Budget review"], None]  # the second recording is hours later
    finally:
        store.close()


def test_deepgram_is_sent_the_names_as_keyterms(monkeypatch):
    from limitful import hosted

    seen = []

    def answer(request, timeout=None):
        seen.append(parse_qs(urlparse(request.full_url).query))
        return _Body({"results": {"utterances": []}})

    monkeypatch.setattr(hosted.urllib.request, "urlopen", answer)
    service = hosted.DeepgramTranscriber("k")
    service.transcribe_session(b"x", hints=["Dana Ruiz", "Budget review"])
    service.transcribe_session(b"x")
    assert seen[0]["keyterm"] == ["Dana Ruiz", "Budget review"] and seen[0]["redact_usage"] == ["true"]
    assert "keyterm" not in seen[1] and "redact_usage" not in seen[1]
    hosted.DeepgramTranscriber("k", model="nova-2").transcribe_session(b"x", hints=["Dana Ruiz"])
    assert "keyterm" not in seen[2]  # only nova-3 understands them


def test_the_summary_writer_and_ask_are_told_what_was_booked(site, tmp_path):  # noqa: F811
    from limitful.ask import Lookup

    class Writer:
        name, seen = "fake", []

        def notes(self, transcript):
            self.seen.append(transcript)
            return {"notes": [], "todos": []}

    store = Store(tmp_path)
    try:
        # Stretch the fixture's conversation so it holds enough words and overlaps the booking.
        store.db.execute("UPDATE conversations SET end_ms = ?, notes = NULL WHERE id = 1", (T0 + 20 * MIN,))
        store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES ('x.ogg', ?, ?, ?)",
                         (T0 + 5000, T0 + 9000, " ".join(["word"] * 40)))
        store.db.commit()
        assert store.write_notes(Writer(), T0 - MIN, T0 + MIN) == 1
        assert not Writer.seen[0].startswith("Calendar event")
        store.replace_events([REVIEW], "google")
        assert store.write_notes(Writer(), T0 - MIN, T0 + MIN, redo=True) == 1
        first, rest = Writer.seen[1].split("\n\n", 1)
        assert first.startswith('Calendar event at this time: "Budget review", ') and "Dana Ruiz" in first
        assert rest == Writer.seen[0]  # the numbered lines are untouched
    finally:
        store.close()
    lookup = Lookup(tmp_path)
    try:
        assert '| calendar: "Budget review", ' in lookup.conversations("2026-11-13", "2026-11-13")
        assert 'The calendar had booked at this time: "Budget review"' in lookup.read(1).split("\n")[1]
    finally:
        lookup.close()
