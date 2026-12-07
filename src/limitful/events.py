"""Calendar events, so a conversation can say which meeting it was.

Events come from a private calendar link (an .ics address, which Google
Calendar, iCloud and Outlook each give out) or an .ics file. They are kept in
the database as a copy that every refresh replaces; the calendar is only read.
"""

from __future__ import annotations

import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import urlparse

if TYPE_CHECKING:
    from .store import Store

MAX_BYTES = 30 * 1024 * 1024
TIMEOUT_S = 20
# An event belongs to a conversation when they share at least half of the shorter
# of the two, and at least this much: two minutes of chat as a long meeting ends
# is not that meeting.
MIN_OVERLAP_MS = 60_000


class CalendarError(Exception):
    """The calendar could not be read; the message says why, without the link."""


@dataclass(frozen=True)
class Event:
    start_ms: int
    end_ms: int
    title: str
    location: str = ""
    people: tuple[str, ...] = ()


def clean_source(source: str) -> str:
    """A link or file as it will be saved. Raises CalendarError for anything that is neither."""
    source = (source or "").strip()
    if source.lower().startswith("webcal://"):
        source = "https://" + source[len("webcal://"):]
    if source.lower().startswith("https://"):
        if not urlparse(source).hostname:
            raise CalendarError("that is not a complete link")
        return source
    if source.lower().startswith("http://"):
        raise CalendarError("the link must start with https://, so it is not sent in the clear")
    if source.lower().endswith(".ics") and Path(source).expanduser().is_file():
        return str(Path(source).expanduser().resolve())
    raise CalendarError("paste the calendar's private .ics link (it starts with https:// or webcal://)")


def hint(source: str | None) -> str | None:
    """Enough to recognise a saved calendar by, never the link itself: the link is the password."""
    if not source:
        return None
    if source.startswith("https://"):
        return f"{urlparse(source).hostname}, ends in {source[-4:]}"
    return Path(source).name


def fetch(source: str) -> bytes:
    """The calendar's text. Only the calendar's own address is contacted."""
    if not source.startswith("https://"):
        try:
            return Path(source).read_bytes()
        except OSError as err:
            raise CalendarError(f"could not read the file: {err.strerror or err}") from None
    request = urllib.request.Request(source, headers={"User-Agent": "limitful", "Accept": "text/calendar, */*"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as reply:
            data = reply.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as err:
        if err.code in (401, 403, 404):
            raise CalendarError("the calendar refused that link. Copy the private .ics address again") from None
        raise CalendarError(f"the calendar answered with an error ({err.code})") from None
    except (urllib.error.URLError, OSError, ValueError) as err:
        reason = getattr(err, "reason", err)
        raise CalendarError(f"could not reach the calendar: {reason}") from None
    if len(data) > MAX_BYTES:
        raise CalendarError("the calendar is larger than 30 MB")
    return data


def _ms(when) -> int:
    # A time with no zone means "whatever the clock says here", as the calendar app shows it.
    return int(when.timestamp() * 1000)


def _people(component) -> tuple[str, ...]:
    listed = component.get("ATTENDEE") or []
    names = []
    for person in listed if isinstance(listed, list) else [listed]:
        name = str(person.params.get("CN") or "").strip() or str(person).removeprefix("mailto:").removeprefix("MAILTO:")
        if name and name not in names:
            names.append(name)
    return tuple(names)


def parse(data: bytes, lo_ms: int, hi_ms: int) -> list[Event]:
    """The timed events between two moments, repeating ones written out one by one.

    All-day events are left out: a holiday or a trip says nothing about one conversation.
    """
    import icalendar
    import recurring_ical_events

    try:
        calendar = icalendar.Calendar.from_ical(data)
        found = recurring_ical_events.of(calendar, skip_bad_series=True).between(
            datetime.fromtimestamp(lo_ms / 1000), datetime.fromtimestamp(hi_ms / 1000))
    except Exception as err:  # the libraries raise many kinds for a file that is not a calendar
        raise CalendarError(f"that is not a calendar this can read ({type(err).__name__})") from None
    events = []
    for component in found:
        if component.name != "VEVENT" or str(component.get("STATUS") or "").upper() == "CANCELLED":
            continue
        try:
            start, end = component.start, component.end
        except Exception:
            continue  # an event with no usable time
        if not isinstance(start, datetime) or not isinstance(end, date):
            continue
        if not isinstance(end, datetime):
            end = start
        events.append(Event(_ms(start), max(_ms(end), _ms(start)),
                            " ".join(str(component.get("SUMMARY") or "").split()) or "Untitled event",
                            " ".join(str(component.get("LOCATION") or "").split()), _people(component)))
    return sorted(set(events), key=lambda e: (e.start_ms, e.end_ms, e.title))


def window(store: "Store", now_ms: int | None = None) -> tuple[int, int]:
    """The stretch events are kept for: what the Lifelog covers, from its first line to tomorrow."""
    now_ms = now_ms or int(time.time() * 1000)
    first = store.first_line_ms()
    day = int(timedelta(days=1).total_seconds() * 1000)
    return (first if first is not None else now_ms) - day, now_ms + day


def refresh(store: "Store", source: str, now_ms: int | None = None) -> int:
    """Read the calendar behind a link and replace the stored copy. Returns how many events are kept."""
    events = parse(fetch(source), *window(store, now_ms))
    store.replace_events(events, "link")
    return len(events)


def best(start_ms: int, end_ms: int, events: list[Event]) -> Event | None:
    """The event a conversation most likely was: the one it shares the most time with."""
    chosen, most = None, 0
    for event in events:
        shared = min(end_ms, event.end_ms) - max(start_ms, event.start_ms)
        shorter = min(end_ms - start_ms, event.end_ms - event.start_ms)
        if shared >= MIN_OVERLAP_MS and shared * 2 >= shorter and shared > most:
            chosen, most = event, shared
    return chosen


MAX_HINTS = 30  # names and titles offered to a transcriber at once


def hints(events: list[Event]) -> list[str]:
    """Words a transcriber should expect while these events are on: the names of the
    people invited, then the events' titles. Email addresses are left out: nobody says them."""
    out: list[str] = []
    for text in [name for e in events for name in e.people] + [e.title for e in events]:
        text = text.strip()[:60]
        if text and "@" not in text and text != "Untitled event" and text not in out:
            out.append(text)
    return out[:MAX_HINTS]


def describe(event: Event) -> str:
    """One line saying what the calendar had booked: for a summary writer, or an assistant."""
    from datetime import datetime as when

    clock = lambda ms: when.fromtimestamp(ms / 1000).strftime("%H:%M")  # noqa: E731
    people = [name for name in event.people if name][:12]
    return (f'"{event.title}", {clock(event.start_ms)} to {clock(event.end_ms)}'
            + (f", invited: {', '.join(people)}" if people else "")
            + (f", at {event.location}" if event.location else ""))
