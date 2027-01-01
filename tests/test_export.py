"""Portable export: copies of recordings, or a day's transcript and summary as Markdown."""

import json
import wave
from datetime import datetime

from limitful.cli import main
from limitful.convert import write_merged, write_recording
from limitful.protocol import FlashPage
from limitful.recordings import add_recording, to_ogg
from limitful.store import Store

from test_web import _spoken_file
from wire import flash_page, opus_frame


def _page(index, ts, frames, session=7):
    return FlashPage(index=index, session=session, seq=0, data=flash_page(ts, frames))


def _real_ogg(folder, seconds=2):
    """A decodable Ogg Opus recording, as the export would have written one."""
    target = folder / "memo.ogg"
    to_ogg(_spoken_file(folder, "20261114 093012.m4a", seconds=seconds), target)
    return target


def _two_days(tmp_path):
    data = tmp_path / "data"
    store = Store(data)
    day1 = int(datetime(2026, 11, 13, 9, 0).timestamp() * 1000)
    day2 = int(datetime(2026, 11, 14, 9, 30).timestamp() * 1000)
    frames = [opus_frame(i) for i in range(50)]  # a second of audio, one page each
    store.add_page(_page(1, day1, frames))
    store.add_page(_page(2, day2, frames))
    store.commit()
    store.close()
    return data


def test_a_wav_copy_is_plain_pcm_the_transcript_systems_take(tmp_path):
    target = tmp_path / "memo.wav"
    write_recording(_real_ogg(tmp_path), target, "wav")
    with wave.open(str(target)) as w:
        assert (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, 48000)
        assert w.getnframes() > 48000  # a two-second recording, not a stub


def test_an_mp3_copy_is_an_mp3(tmp_path):
    import av

    target = tmp_path / "memo.mp3"
    write_recording(_real_ogg(tmp_path), target, "mp3")
    with av.open(str(target)) as f:
        assert f.format.name == "mp3"


def test_an_ogg_copy_is_the_file_itself(tmp_path):
    ogg = _real_ogg(tmp_path)
    target = tmp_path / "copy.ogg"
    write_recording(ogg, target, "ogg")
    assert target.read_bytes() == ogg.read_bytes()


def test_copies_mode_writes_every_recording_under_its_own_day(tmp_path, capsys):
    data = _two_days(tmp_path)
    out = tmp_path / "out"
    assert main(["export", "--data-dir", str(data), "--format", "ogg", "--out", str(out)]) == 0
    got = sorted(p.relative_to(out).as_posix() for p in out.rglob("*.ogg"))
    assert got == ["2026-11-13/09-00-00_1.ogg", "2026-11-14/09-30-00_2.ogg"]
    assert "Wrote 2 OGG file(s)" in capsys.readouterr().out


def test_copies_mode_filters_by_day(tmp_path):
    data = _two_days(tmp_path)
    later = tmp_path / "later"
    assert main(["export", "--data-dir", str(data), "--format", "ogg", "--out", str(later),
                 "--since", "2026-11-14"]) == 0
    assert [p.name for p in later.rglob("*.ogg")] == ["09-30-00_2.ogg"]

    through = tmp_path / "through"
    assert main(["export", "--data-dir", str(data), "--format", "ogg", "--out", str(through),
                 "--until", "2026-11-13"]) == 0
    assert [p.name for p in through.rglob("*.ogg")] == ["09-00-00_1.ogg"]


def test_copies_mode_writes_wav_of_a_recording_added_from_a_file(tmp_path, capsys):
    data = tmp_path / "data"
    store = Store(data)
    source = _spoken_file(tmp_path, "20261114 093012.m4a", seconds=2)
    add_recording(store, source, source.name)
    store.close()

    out = tmp_path / "out"
    assert main(["export", "--data-dir", str(data), "--format", "wav", "--out", str(out)]) == 0
    (wav,) = out.rglob("*.wav")
    assert wav.parent.name == "2026-11-14"
    with wave.open(str(wav)) as w:
        assert w.getframerate() == 48000 and w.getnframes() > 48000
    assert "Wrote 1 WAV file(s)" in capsys.readouterr().out


def test_a_bad_day_is_refused(tmp_path):
    data = tmp_path / "data"
    Store(data).close()
    assert main(["export", "--data-dir", str(data), "--since", "the day before"]) == 1


def test_nothing_to_copy_says_so(tmp_path, capsys):
    data = tmp_path / "data"
    Store(data).close()
    assert main(["export", "--data-dir", str(data), "--format", "wav"]) == 1
    assert "No audio files to copy yet" in capsys.readouterr().err


def _say(store, ms, text):
    store.db.execute(
        "INSERT INTO utterances (segment, start_ms, end_ms, text, speaker_id) VALUES ('x', ?, ?, ?, NULL)",
        (ms, ms + 5_000, text))


def test_export_md_writes_one_markdown_per_day(tmp_path):
    data = tmp_path / "data"
    store = Store(data)
    for day, line in (("2026-11-13", "thirteen spoken"), ("2026-11-14", "fourteen spoken")):
        _say(store, int(datetime.strptime(day, "%Y-%m-%d").replace(hour=9).timestamp() * 1000), line)
    store.db.commit()
    store.close()

    out = tmp_path / "out"
    assert main(["export", "--data-dir", str(data), "--format", "md", "--out", str(out)]) == 0
    assert sorted(p.name for p in out.glob("*.md")) == ["2026-11-13.md", "2026-11-14.md"]
    assert "thirteen spoken" in (out / "2026-11-13.md").read_text()
    assert "fourteen spoken" in (out / "2026-11-14.md").read_text()


def test_export_md_carries_the_recap_summary_and_the_transcript(tmp_path):
    data = tmp_path / "data"
    store = Store(data)
    t0 = int(datetime(2026, 11, 13, 9, 0).timestamp() * 1000)
    _say(store, t0, "first line")
    _say(store, t0 + 60_000, "second line")
    store.db.execute(
        "INSERT INTO conversations (start_ms, end_ms, status, title, summary) VALUES (?, ?, 'done', 'Morning talk', ?)",
        (t0, t0 + 65_000, json.dumps(["We planned the week."])))
    store.db.execute(
        "INSERT INTO day_recaps (day, headline, points, engine, signature, made_ms) VALUES (?, ?, ?, 'test', 'sig', ?)",
        ("2026-11-13", "Day headline", json.dumps(["First thread.", "Second thread."]), t0))
    store.db.commit()
    store.close()

    out = tmp_path / "out"
    assert main(["export", "--data-dir", str(data), "--format", "md", "--out", str(out)]) == 0
    text = (out / "2026-11-13.md").read_text()
    assert "# 2026-11-13" in text
    assert "## Recap — Day headline" in text  # the day's summary leads
    assert "> First thread." in text
    assert "## 09:00 Morning talk" in text  # the conversation's summary, where it was said
    assert "> We planned the week." in text
    assert "- **09:00:00** first line" in text  # and the transcript itself
    assert "- **09:01:00** second line" in text


def test_md_export_says_so_when_there_is_nothing(tmp_path, capsys):
    Store(tmp_path / "data").close()
    assert main(["export", "--data-dir", str(tmp_path / "data"), "--format", "md"]) == 1
    assert "No transcripts yet" in capsys.readouterr().err


def _quiet_ogg(folder, seconds=1):
    """A quiet tone recording, like a pendant picked up from across the room."""
    import av
    import numpy as np

    m4a = folder / "quiet.m4a"
    with av.open(str(m4a), "w", format="ipod") as out:
        stream = out.add_stream("aac", rate=44100)
        stream.layout = "mono"
        tone = (np.sin(np.arange(44100 * seconds) * 2 * np.pi * 220 / 44100) * 0.05).astype(np.float32)
        frame = av.AudioFrame.from_ndarray(tone.reshape(1, -1), format="fltp", layout="mono")
        frame.sample_rate = 44100
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)
    ogg = folder / "quiet.ogg"
    to_ogg(m4a, ogg)
    return ogg


def _seconds_of(path):
    import av

    with av.open(str(path)) as f:
        stream = next(s for s in f.streams if s.type == "audio")
        return sum(frame.samples for frame in f.decode(stream)) / stream.rate


def test_write_merged_joins_recordings_into_one_mp3(tmp_path):
    sources = []
    for i in range(2):
        folder = tmp_path / f"src{i}"
        folder.mkdir()
        sources.append(_real_ogg(folder, seconds=1))
    target = tmp_path / "joined.mp3"
    write_merged(sources, target, "mp3")
    assert _seconds_of(target) > 1.2  # two ~1 s recordings, back to back, in one file


def test_write_merged_clean_lifts_quiet_audio(tmp_path):
    import av
    import numpy as np

    folder = tmp_path / "src"
    folder.mkdir()
    quiet = _quiet_ogg(folder)
    raw, clean = tmp_path / "raw.mp3", tmp_path / "clean.mp3"
    write_merged([quiet], raw, "mp3")
    write_merged([quiet], clean, "mp3", clean=True)

    def peak(path):
        with av.open(str(path)) as f:
            stream = next(s for s in f.streams if s.type == "audio")
            return max(float(np.abs(frame.to_ndarray()).max()) for frame in f.decode(stream))

    assert peak(clean) > peak(raw)  # the cleanup levels quiet audio up to a usable loudness
