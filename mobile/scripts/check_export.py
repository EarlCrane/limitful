"""Check a zip exported from the sample recordings: three that play, a transcript and the reminder."""

import sys
import zipfile

with zipfile.ZipFile(sys.argv[1]) as made:
    assert made.testzip() is None
    names = made.namelist()
    print("\n".join(names))
    audio = [made.read(n) for n in names if n.endswith(".ogg")]
    assert len(audio) == 3 and all(a[:4] == b"OggS" and len(a) > 20_000 for a in audio)
    text = b"".join(made.read(n) for n in names if n.startswith("transcripts/")).decode()
    assert "When a van breaks down" in text and "security questionnaire" in text
    assert b"Send Elena" in made.read("reminders.md")
