"""Live numbers for a Bluetooth download: how much came over, how fast, and how long is left.

The pendant says how many flash pages it holds, not how many bytes, so the
page counts, bytes received, rate and time left are measured, while the total
size and the bytes still to come are estimated from the average page so far.
"""

from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

from .protocol import PAGE_SECONDS

# The rate is averaged over this many recent seconds, so a brief stall or
# burst does not throw the estimate around.
RATE_WINDOW_S = 10.0


@dataclass(frozen=True)
class TransferProgress:
    pages_done: int
    pages_total: int
    bytes_done: int
    elapsed_s: float
    bytes_per_s: float | None  # None until there is enough to measure
    pages_per_s: float | None

    @property
    def pages_left(self) -> int:
        return max(0, self.pages_total - self.pages_done)

    @property
    def bytes_total_estimate(self) -> int | None:
        """The pendant reports pages, not bytes: assume the rest average like those so far."""
        if not self.pages_done:
            return None
        return max(self.bytes_done, round(self.bytes_done / self.pages_done * self.pages_total))

    @property
    def bytes_left_estimate(self) -> int | None:
        total = self.bytes_total_estimate
        return None if total is None else total - self.bytes_done

    @property
    def seconds_left(self) -> float | None:
        if not self.pages_per_s:
            return None
        return self.pages_left / self.pages_per_s

    @property
    def audio_left_s(self) -> float:
        return self.pages_left * PAGE_SECONDS

    def describe(self) -> str:
        """One line, such as '1,234 of 5,000 pages · 1.8 MB of about 7.2 MB · 22 KB/s · about 3 min left'."""
        parts = [f"{self.pages_done:,} of {self.pages_total:,} pages"]
        total = self.bytes_total_estimate
        if total is not None:
            parts.append(f"{format_bytes(self.bytes_done)} of about {format_bytes(total)}")
        if self.bytes_per_s is not None:
            parts.append(f"{format_bytes(self.bytes_per_s)}/s")
        left = self.seconds_left
        if left is not None and self.pages_left:
            parts.append(f"about {format_duration(left)} left")
        if self.pages_left:
            parts.append(f"{format_duration(self.audio_left_s)} of audio to go")
        return " · ".join(parts)


class TransferMeter:
    """Feed it each page as it arrives; it calls `report` with fresh numbers."""

    def __init__(self, pages_total: int, report: Callable[[TransferProgress], None],
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._total = pages_total
        self._report = report
        self._clock = clock
        self._start = clock()
        self._pages = 0
        self._bytes = 0
        self._recent: deque[tuple[float, int, int]] = deque([(self._start, 0, 0)])

    def add(self, page_bytes: int) -> TransferProgress:
        now = self._clock()
        self._pages += 1
        self._bytes += page_bytes
        self._recent.append((now, self._pages, self._bytes))
        # Keep one sample older than the window so the window is always full width.
        while len(self._recent) > 2 and now - self._recent[1][0] >= RATE_WINDOW_S:
            self._recent.popleft()
        t0, p0, b0 = self._recent[0]
        span = now - t0
        progress = TransferProgress(
            pages_done=self._pages,
            pages_total=max(self._total, self._pages),
            bytes_done=self._bytes,
            elapsed_s=now - self._start,
            bytes_per_s=(self._bytes - b0) / span if span >= 0.5 else None,
            pages_per_s=(self._pages - p0) / span if span >= 0.5 else None,
        )
        self._report(progress)
        return progress


def format_bytes(n: float) -> str:
    for unit in ("B", "KB", "MB"):
        if n < 1000:
            return f"{n:.0f} {unit}" if unit == "B" or n >= 100 else f"{n:.1f} {unit}"
        n /= 1000
    return f"{n:.2f} GB"


def format_duration(seconds: float) -> str:
    seconds = max(0, round(seconds))
    if seconds < 60:
        return f"{seconds} s"
    minutes = round(seconds / 60)
    if minutes < 60:
        return f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes} min" if minutes else f"{hours} h"
