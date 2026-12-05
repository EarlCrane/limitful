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
    assert _calendar(site) == {"connected": False, "hint": None, "events": 0, "checked": None, "error": None}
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
