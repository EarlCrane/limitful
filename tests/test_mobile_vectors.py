"""The phone app has its own copy of the wire format, in TypeScript (mobile/src/pendant).

Both are checked against mobile/test/vectors.json: this test says the file is what the
Python code produces, and the app's own tests say its code produces and reads the same.
After changing the protocol, rewrite the file with

    LIMITFUL_WRITE_VECTORS=1 uv run pytest tests/test_mobile_vectors.py
"""

import io
import json
import os
from pathlib import Path

from limitful.ogg import write_ogg_opus
from limitful.protocol import CommandEncoder, parse_pendant_message

from wire import ble_packets, device_status, flash_page, opus_frame, pendant_message, storage_buffer

VECTORS = Path(__file__).parent.parent / "mobile" / "test" / "vectors.json"
T0 = 1_800_000_000_000


def build() -> dict:
    encoder = CommandEncoder()
    commands = [
        ["setTime", [T0], encoder.set_time(T0)],
        ["getStatus", [], encoder.get_status()],
        ["setMode", [True, False], encoder.set_mode(download=True, realtime=False)],
        ["acknowledge", [70_000], encoder.acknowledge(70_000)],
        ["setMode", [False, False], encoder.set_mode(download=False, realtime=False)],
        ["setMode", [False, True], encoder.set_mode(download=False, realtime=True)],
        ["startRecording", [], encoder.start_recording()],
        ["stopRecording", [], encoder.stop_recording()],
        ["setLedBrightness", [40], encoder.set_led_brightness(40)],
    ]
    # Index 0, session 0 and a five-byte index: zero fields are left out, and big ones are multi-byte.
    pages = [(0, 0, 0), (1, 7, 0), (300, 7, 2), (3_000_000_000, 70_000, 0)]
    buffers = [storage_buffer(index, flash_page(T0 + n * 1450, [opus_frame(n * 10 + k) for k in range(3)]),
                              session=session, seq=seq)
               for n, (index, session, seq) in enumerate(pages)]
    message = pendant_message(*buffers)
    parsed = parse_pendant_message(message)
    assert [(p.index, p.session, p.seq) for p in parsed] == pages
    # Over one Ogg page of 20 ms frames, with one 10 ms frame among them.
    packets = [opus_frame(k, toc=0xB0 if k == 7 else 0xB8) for k in range(60)]
    ogg = io.BytesIO()
    write_ogg_opus(ogg, packets)
    return {
        "ogg": {"packets": [p.hex() for p in packets], "hex": ogg.getvalue().hex()},
        "commands": [{"call": name, "args": args, "hex": packet.hex()} for name, args, packet in commands],
        "pages": [{"index": p.index, "session": p.session, "seq": p.seq, "timestamp_ms": p.timestamp_ms,
                   "data": p.data.hex()} for p in parsed],
        "message": message.hex(),
        "packets": [packet.hex() for packet in ble_packets(4, message, fragments=3)],
        "status": {"hex": ble_packets(9, device_status(120, 3_000_000_000, session=70_000,
                                                       free=150_000, total=200_000))[0].hex(),
                   "oldest": 120, "newest": 3_000_000_000, "session": 70_000, "free": 150_000, "total": 200_000},
    }


def test_the_app_and_the_computer_agree_on_the_wire_format():
    wanted = json.dumps(build(), indent=1) + "\n"
    if os.environ.get("LIMITFUL_WRITE_VECTORS"):
        VECTORS.write_text(wanted)
    assert VECTORS.read_text() == wanted
