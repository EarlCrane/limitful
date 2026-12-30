"""Test helpers that build pendant-side wire data (the direction the client only parses)."""

from __future__ import annotations

from limitful.protocol import encode_varint


def ld(tag: int, body: bytes) -> bytes:
    """A length-delimited field with a single-byte tag."""
    return bytes([tag]) + encode_varint(len(body)) + body


def vi(tag: int, value: int) -> bytes:
    return bytes([tag]) + encode_varint(value)


def opus_frame(seed: int, size: int = 40, toc: int = 0xB8) -> bytes:
    return bytes([toc]) + bytes((seed + i) % 251 for i in range(size - 1))


def flash_page(timestamp_ms: int, frames: list[bytes], uptime_ms: int | None = None) -> bytes:
    audio = b"".join(ld(0x22, f) for f in frames)
    uptime = timestamp_ms % 100_000_000 if uptime_ms is None else uptime_ms
    return vi(0x08, timestamp_ms) + vi(0x10, uptime) + ld(0x1A, vi(0x08, 0) + ld(0x12, audio))


def storage_buffer(index: int, page: bytes, session: int = 7, seq: int = 0) -> bytes:
    # Like the pendant, leave out fields whose value is zero.
    fields = [(0x10, session), (0x20, seq), (0x28, index)]
    return b"".join(vi(tag, v) for tag, v in fields if v) + ld(0x32, page)


def pendant_message(*buffers: bytes) -> bytes:
    return b"".join(ld(0x12, b) for b in buffers)


def ble_packets(index: int, payload: bytes, fragments: int = 1) -> list[bytes]:
    size = -(-len(payload) // fragments)
    chunks = [payload[i : i + size] for i in range(0, len(payload), size)] or [b""]
    return [
        vi(0x08, index) + vi(0x10, seq) + vi(0x18, len(chunks)) + ld(0x22, chunk)
        for seq, chunk in enumerate(chunks)
    ]


def device_status(oldest: int, newest: int, session: int = 7,
                  free: int = 100_000, total: int = 200_000) -> bytes:
    storage = (vi(0x08, oldest) + vi(0x10, newest) + vi(0x18, session)
               + vi(0x20, free) + vi(0x28, total))
    return ld(0x22, ld(0x2A, ld(0x2A, storage)))


# A mark as the pendant wrote one: fields 1:1, 2:1, 3:5, 4:2, 6:its time, 7:900.
MARK = bytes.fromhex("080110011805200230c98fc3a0ac34388407")
MARK_MS = 1_798_585_763_785


def mark_page(at: int | None = MARK_MS, count: int = 5, clock: int | None = None,
              uptime: int | None = None, kind: int = 1) -> bytes:
    """A flash page holding one mark, timed `at` (None: without a time of its own)."""
    if at == MARK_MS and count == 5 and kind == 1:
        body = MARK
    else:
        body = vi(0x08, kind) + vi(0x10, 1) + vi(0x18, count) + vi(0x20, 2) + (b"" if at is None else vi(0x30, at)) + vi(0x38, 900)
    clock = clock if clock is not None else at or MARK_MS
    uptime = clock % 100_000_000 if uptime is None else uptime
    return vi(0x08, clock) + vi(0x10, uptime) + ld(0x1A, vi(0x08, 1) + ld(0x1A, body))
