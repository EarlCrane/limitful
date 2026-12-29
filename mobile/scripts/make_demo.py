"""Rewrite src/demo-audio.ts from assets/promo/featured-talk.ogg: a made-up conversation read by
synthetic voices, cut at pauses into three recordings. Run from the repository's top folder:

    uv run python mobile/scripts/make_demo.py      (needs ffmpeg)
"""

import base64
import json
import subprocess
import tempfile
from pathlib import Path

import av

from limitful.demo import FEATURED, TALKS
from limitful.protocol import VALID_OPUS_TOC

HERE = Path(__file__).parent
PROMO = HERE.parent.parent / "assets" / "promo"
CUTS = [  # title, first line, line after the last
    ("Fuel is up eighteen percent", 0, 4),
    ("When a van breaks down", 4, 10),
    ("What Elena needs to decide", 10, 14),
]

spoken = json.loads((PROMO / "featured-talk.json").read_text())
lines = [line for talk in TALKS if talk[2] == FEATURED for _h, said in talk[4] for line in said]
clips = []
for title, first, last in CUTS:
    start = max(0, spoken["lines"][first][0] - 0.2)
    end = spoken["lines"][last][0] - 0.2 if last < len(lines) else spoken["seconds"]
    with tempfile.NamedTemporaryFile(suffix=".ogg") as out:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(start), "-to", str(end), "-i", str(PROMO / "featured-talk.ogg"),
                        "-ac", "1", "-c:a", "libopus", "-b:a", "16k", "-frame_duration", "20", out.name], check=True)
        with av.open(out.name) as file:
            packets = [bytes(packet) for packet in file.demux(audio=0) if packet.size]
    assert all(packet[0] in VALID_OPUS_TOC and 10 <= len(packet) <= 200 for packet in packets)
    clips.append({
        "title": title,
        "transcript": " ".join(text for _who, text in lines[first:last]),
        # Each packet after a byte saying how long it is.
        "audio": base64.b64encode(b"".join(bytes([len(p)]) + p for p in packets)).decode(),
    })

(HERE.parent / "src" / "demo-audio.ts").write_text(
    "// Written by scripts/make_demo.py. The conversation is made up and the voices are synthetic.\n"
    f"export const samples = {json.dumps(clips, indent=2, ensure_ascii=False)};\n")
