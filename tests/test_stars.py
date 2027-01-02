"""Moments marked with the pendant's button: parsing, keeping and finding the words around them."""

import json
from datetime import datetime

from limitful.cli import main
from limitful.forget import forget
from limitful.protocol import FlashPage, extract_marks
from limitful.store import Store

from wire import MARK_MS, flash_page, ld, mark_page, opus_frame, vi

FAR = 2**61


def page(data, index=0):
    return FlashPage(index=index, session=1, seq=0, data=data)


def stars(store):
    return [(s["ts"], s["count"], s["kind"]) for s in store.stars(0, FAR)]


def say(store, *spans):
    """Lines at (seconds from the mark, seconds long). Returns their ids."""
    return [store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text) VALUES ('x', ?, ?, 'said')",
                             (MARK_MS + round(at * 1000), MARK_MS + round((at + long) * 1000))).lastrowid
            for at, long in spans]


def test_a_mark_is_read_from_its_record():
    mark, = extract_marks(mark_page())
    assert (mark.ts_ms, mark.count, mark.kind) == (MARK_MS, 5, 1)
    assert mark.raw == {1: 1, 2: 1, 3: 5, 4: 2, 6: MARK_MS, 7: 900}
    assert mark.has_own_time


def test_a_page_without_marks_and_damaged_pages_give_none_and_do_not_raise():
    assert extract_marks(flash_page(MARK_MS, [opus_frame(1)])) == []
    whole = mark_page()
    for cut in range(len(whole)):
        assert extract_marks(whole[:cut]) == []
    for junk in (b"", b"\x1a\xff\xff\xff\xff", b"\xff" * 40, ld(0x1A, ld(0x1A, b"\x30\x80")), ld(0x1A, ld(0x1A, b""))):
        assert extract_marks(junk) == []


def test_without_a_time_of_its_own_a_mark_takes_the_page_clock():
    mark, = extract_marks(mark_page(at=None, clock=MARK_MS - 7000))
    assert mark.ts_ms == MARK_MS - 7000 and not mark.has_own_time
    assert extract_marks(mark_page(at=12_345, clock=MARK_MS))[0].ts_ms == MARK_MS


def test_adding_a_page_keeps_its_star_once(tmp_path):
    store = Store(tmp_path)
    assert store.add_page(page(mark_page()))
    assert not store.add_page(page(mark_page(), index=9))  # synced again
    store.commit()
    assert stars(store) == [(MARK_MS, 5, 1)]
    store.close()


def test_rescan_rebuilds_and_can_be_run_again(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page()))
    store.add_page(page(mark_page(at=MARK_MS + 60_000, count=6), 1))
    store.add_page(page(flash_page(MARK_MS, [opus_frame(1)]), 2))
    store.db.execute("DELETE FROM stars")  # pages synced before stars were kept
    assert store.rescan_stars() == 2 and store.rescan_stars() == 2
    assert stars(store) == [(MARK_MS, 5, 1), (MARK_MS + 60_000, 6, 1)]
    assert [s["count"] for s in store.stars(MARK_MS, MARK_MS + 1)] == [5]
    store.close()


def test_a_paused_stretch_leaves_no_star(tmp_path):
    store = Store(tmp_path)
    store.db.execute("INSERT INTO pauses (start_ms, end_ms) VALUES (?, ?)", (MARK_MS - 1000, MARK_MS + 1000))
    store.db.commit()
    assert not store.add_page(page(mark_page(clock=MARK_MS)))
    # The page was sent later, but the press itself was during the pause.
    assert store.add_page(page(mark_page(clock=MARK_MS + 5000), 1))
    assert stars(store) == [] and store.rescan_stars() == 0
    store.close()


def test_the_clock_correction_of_the_lines_applies_to_a_mark_without_a_time(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page(at=None, clock=50_000, uptime=50_000)))  # clock not set yet
    assert stars(store) == []
    store.add_page(page(flash_page(MARK_MS, [opus_frame(1)], uptime_ms=60_000), 1))
    store.export_audio()
    assert stars(store) == [(MARK_MS - 10_000, 5, 1)]
    assert store.rescan_stars() == 1 and stars(store) == [(MARK_MS - 10_000, 5, 1)]
    store.close()


def test_a_star_dropped_with_a_page_found_to_be_paused(tmp_path):
    store = Store(tmp_path)
    store.db.execute("INSERT INTO pauses (start_ms, end_ms) VALUES (?, ?)", (MARK_MS - 20_000, MARK_MS - 5_000))
    store.db.commit()
    store.add_page(page(mark_page(at=MARK_MS + 1, clock=50_000, uptime=50_000)))  # pause not yet checkable
    store.add_page(page(flash_page(MARK_MS, [opus_frame(1)], uptime_ms=60_000), 1))
    assert len(stars(store)) == 1
    store.export_audio()
    assert stars(store) == [] and store.rescan_stars() == 0
    store.close()


def test_the_words_can_arrive_after_the_star(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page()))
    empty = store.star_context(MARK_MS)
    assert (empty["lines"], empty["line"], empty["conversation"]) == ([], None, None)
    ids = say(store, (-30, 2), (-4, 2), (-0.8, 3), (10, 3), (18, 3), (25, 3), (33, 3), (48, 3))
    store.db.execute("INSERT INTO conversations (id, start_ms, end_ms, status) VALUES (3, ?, ?, 'done')",
                     (MARK_MS - 800, MARK_MS + 60_000))
    found = store.star_context(MARK_MS)
    assert [u["id"] for u in found["lines"]] == ids[1:7]  # stops at the 12 s of quiet
    assert (found["line"], found["conversation"]) == (ids[2], 3)
    store.close()


def test_the_window_never_runs_past_a_minute_and_picks_the_line_just_after(tmp_path):
    store = Store(tmp_path)
    ids = say(store, *[(at, 4) for at in range(3, 90, 5)])
    found = store.star_context(MARK_MS)
    assert [u["id"] for u in found["lines"]] == ids[:12] and found["line"] == ids[0]
    store.close()


def test_forgetting_a_stretch_takes_its_stars_for_good(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page()))
    store.commit()
    forget(store, MARK_MS - 1000, MARK_MS + 1000)
    assert stars(store) == [] and store.rescan_stars() == 0
    store.close()


def test_retiming_imported_lines_leaves_stars_where_they_were(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page()))
    store.db.execute("INSERT INTO segments (path, start_ms, duration_ms, first_page, last_page) VALUES ('x', ?, 9000, -1, -1)", (MARK_MS - 3000,))
    store.db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text, source) "
                     "VALUES ('x', ?, ?, 'does it take a long time', 'i')", (MARK_MS, MARK_MS + 2000))
    store.retime_recording("x", [(1.0 + i / 3, w) for i, w in enumerate("does it take a long time".split())])
    assert stars(store) == [(MARK_MS, 5, 1)]
    store.close()


def test_the_command_rescans_and_prints(tmp_path, capsys):
    store = Store(tmp_path)
    store.add_page(page(mark_page()))
    say(store, (0, 3))
    store.db.execute("DELETE FROM stars")
    store.commit()
    store.close()
    assert main(["stars", "--rescan", "--json", "--data-dir", str(tmp_path)]) == 0
    out, err = capsys.readouterr()
    (found,) = json.loads(out)
    assert found["ts"] == MARK_MS and found["raw"]["7"] == 900 and found["lines"][0]["text"] == "said"
    assert "1 starred moment" in err
    assert main(["stars", "--since", "2027-01-01", "--data-dir", str(tmp_path)]) == 0
    assert "No starred moments" in capsys.readouterr().out
    assert main(["stars", "--since", "soon", "--data-dir", str(tmp_path)]) == 1


def test_a_press_after_the_last_words_goes_on_the_last_line(tmp_path):
    store = Store(tmp_path)
    ids = say(store, (-4, 1), (-2.5, 1))
    assert store.star_context(MARK_MS)["line"] == ids[1]
    store.close()


def test_only_presses_and_the_unidentified_kind_are_stars(tmp_path):
    store = Store(tmp_path)
    store.add_page(page(mark_page(kind=2)))
    store.add_page(page(mark_page(at=114_957, count=1, clock=114_957, kind=3), 1))  # at start-up
    store.add_page(page(flash_page(MARK_MS, [opus_frame(1)], uptime_ms=200_000), 2))
    store.export_audio()
    assert [s["kind"] for s in store.stars(0, FAR)] == [2] and store.rescan_stars() == 1
    store.close()
