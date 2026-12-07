from limitful.transfer import TransferMeter, TransferProgress, format_bytes, format_duration

from test_client import pendant, run_sync  # noqa: F401  (pendant is a fixture)


def test_meter_measures_rate_and_estimates_what_is_left():
    now = [0.0]
    seen: list[TransferProgress] = []
    meter = TransferMeter(100, seen.append, clock=lambda: now[0])
    for _ in range(20):
        now[0] += 0.5  # two pages a second, 1,000 bytes each
        meter.add(1000)
    p = seen[-1]
    assert (p.pages_done, p.pages_total, p.pages_left, p.bytes_done) == (20, 100, 80, 20_000)
    assert p.bytes_total_estimate == 100_000 and p.bytes_left_estimate == 80_000
    assert p.pages_per_s == 2.0 and p.bytes_per_s == 2000.0
    assert p.seconds_left == 40.0
    assert p.describe().startswith("20 of 100 pages · 20.0 KB of about 100 KB · 2.0 KB/s · about 40 s left")


def test_rate_follows_recent_pages_not_the_whole_run():
    now = [0.0]
    meter = TransferMeter(1000, lambda p: None, clock=lambda: now[0])
    for _ in range(10):
        now[0] += 1.0  # slow start: one page a second
        meter.add(500)
    for _ in range(100):
        now[0] += 0.1  # then ten a second
        p = meter.add(500)
    assert 9.5 <= p.pages_per_s <= 10.5


def test_more_pages_than_reported_never_goes_negative():
    now = [0.0]
    meter = TransferMeter(2, lambda p: None, clock=lambda: now[0])
    for _ in range(3):
        now[0] += 1
        p = meter.add(10)
    assert p.pages_left == 0 and p.pages_total == 3 and p.bytes_left_estimate == 0
    assert "left" not in p.describe()


def test_formatting():
    assert format_bytes(512) == "512 B"
    assert format_bytes(22_400) == "22.4 KB"
    assert format_bytes(1_800_000) == "1.8 MB"
    assert format_duration(42) == "42 s"
    assert format_duration(180) == "3 min"
    assert format_duration(5400) == "1 h 30 min"


def test_sync_reports_transfer_progress(pendant, tmp_path):
    pendant.page_indices = list(range(200, 260))
    seen = []
    result, _ = run_sync(tmp_path, on_transfer=seen.append)
    assert result.pages_received == 60
    assert [p.pages_done for p in seen] == list(range(1, 61))
    assert all(p.bytes_done > 0 for p in seen)
    assert seen[-1].pages_left == 0
