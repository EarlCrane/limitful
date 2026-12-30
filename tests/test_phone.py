"""Phone access: off by default, and behind a passcode when on."""

import json
from datetime import datetime
import threading
import urllib.error
import urllib.request

import pytest

from limitful import config, phone
from limitful.web import make_server

JSON = {"Content-Type": "application/json"}


def call(base, path, headers=None, data=None):
    req = urllib.request.Request(base + path, headers=headers or {}, data=data)
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers), err.read()


@pytest.fixture
def sites(tmp_path):
    """The local address, and a function giving the address other devices use once access is on."""
    phone._failures.clear()
    server = make_server(tmp_path, 0)
    server.library.phone_port = 0  # any free port, instead of one above the local one
    threading.Thread(target=server.serve_forever, daemon=True).start()
    local = f"http://127.0.0.1:{server.server_port}"

    def remote():
        return f"http://127.0.0.1:{server.library.phone()['port']}"

    remote.library = server.library
    yield local, remote
    call(local, "/api/phone", JSON, b'{"on": false}')
    server.shutdown()
    server.server_close()


def open_up(local, passcode=b"correct horse"):
    assert call(local, "/api/phone", JSON, json.dumps({"passcode": passcode.decode()}).encode())[0] == 200
    status, _h, body = call(local, "/api/phone", JSON, b'{"on": true}')
    assert status == 200 and json.loads(body)["on"] is True


def sign_in(remote, passcode="correct horse"):
    status, headers, _body = call(remote, "/api/login", JSON, json.dumps({"passcode": passcode}).encode())
    assert status == 200
    cookie = headers["Set-Cookie"]
    assert "HttpOnly" in cookie and "SameSite=Strict" in cookie
    return {"Cookie": cookie.split(";")[0]}


def test_it_is_off_until_a_passcode_is_chosen_and_it_is_switched_on(sites):
    local, _remote = sites
    state = json.loads(call(local, "/api/phone")[2])
    assert state["on"] is False and state["has_passcode"] is False and state["port"] is None
    status, _h, body = call(local, "/api/phone", JSON, b'{"on": true}')
    assert status == 400 and b"passcode first" in body
    assert call(local, "/api/phone", JSON, b'{"passcode": "short"}')[0] == 400
    open_up(local)
    state = json.loads(call(local, "/api/phone")[2])
    assert state["port"]
    if state["address"]:  # a machine with no network has no address to show
        assert state["address"].endswith(f":{state['port']}")
        assert len(state["qr"]) >= 21 and all(len(row) == len(state["qr"]) and set(row) <= {"0", "1"} for row in state["qr"])
    saved = config.load()["phone"]
    assert "correct horse" not in json.dumps(saved)  # only a salted hash is kept


def test_the_qr_code_says_the_address():
    rows = phone.qr("http://192.168.1.20:4748")
    assert len(rows) == 25 and rows[0].startswith("1111111") and rows[1].startswith("1000001")  # a finder corner


def test_another_device_sees_only_the_sign_in_page_until_it_signs_in(sites):
    local, remote = sites
    open_up(local)
    status, _h, page = call(remote(), "/")
    assert status == 200 and b"Sign in" in page and b"showReminders" not in page
    assert call(remote(), "/api/days")[0] == 401
    assert call(remote(), "/audio/x.ogg")[0] == 401
    assert call(remote(), "/api/reminders/1", JSON, b'{"status": "done"}')[0] == 401
    assert call(remote(), "/manifest.webmanifest")[0] == 200  # needed to add it to the home screen
    assert call(remote(), "/api/login", JSON, b'{"passcode": "wrong horse"}')[0] == 401
    signed = sign_in(remote())
    assert call(remote(), "/api/days", signed)[0] == 200
    assert b"showReminders" in call(remote(), "/", signed)[2]
    assert json.loads(call(local, "/api/phone")[2])["signed_in"] == 1


def test_a_signed_in_device_cannot_change_phone_access(sites):
    local, remote = sites
    open_up(local)
    signed = sign_in(remote())
    assert call(remote(), "/api/phone", signed)[0] == 403
    assert call(remote(), "/api/phone", {**signed, **JSON}, b'{"on": false}')[0] == 403
    assert call(remote(), "/api/autostart", {**signed, **JSON}, b'{"enabled": true}')[0] == 403


def test_sessions_end_on_sign_out_a_new_passcode_or_switching_off(sites):
    local, remote = sites
    open_up(local)
    one, two = sign_in(remote()), sign_in(remote())
    assert call(remote(), "/api/logout", {**one, **JSON}, b"{}")[0] == 200
    assert call(remote(), "/api/days", one)[0] == 401 and call(remote(), "/api/days", two)[0] == 200
    assert call(local, "/api/phone", JSON, b'{"sign_out": true}')[0] == 200
    assert call(remote(), "/api/days", two)[0] == 401
    three = sign_in(remote())
    open_up(local, b"another passcode")
    assert call(remote(), "/api/days", three)[0] == 401
    assert call(remote(), "/api/login", JSON, b'{"passcode": "correct horse"}')[0] == 401
    address = remote()
    assert call(local, "/api/phone", JSON, b'{"on": false}')[0] == 200
    with pytest.raises(OSError):  # nothing listens there any more
        for _ in range(50):
            urllib.request.urlopen(address + "/", timeout=1)


def test_wrong_passcodes_are_cut_off(sites):
    local, remote = sites
    open_up(local)
    for _ in range(5):
        assert call(remote(), "/api/login", JSON, b'{"passcode": "guess guess"}')[0] == 401
    assert call(remote(), "/api/login", JSON, b'{"passcode": "correct horse"}')[0] == 429


def test_the_local_address_still_refuses_other_hosts(sites):
    local, _remote = sites
    open_up(local)
    assert call(local, "/api/days", {"Host": "evil.example"})[0] == 403
    assert call(local, "/api/days")[0] == 200  # and needs no sign-in on this computer


def app_sign_in(remote, passcode="correct horse"):
    """Sign in the way the phone app does: it asks for the token and sends it as a header."""
    status, _h, body = call(remote, "/api/login", JSON, json.dumps({"passcode": passcode, "token": True}).encode())
    assert status == 200
    return {"Authorization": f"Bearer {json.loads(body)['token']}"}


def test_the_app_signs_in_with_a_token_and_hands_its_web_view_a_cookie(sites):
    local, remote = sites
    open_up(local)
    status, _h, body = call(remote(), "/api/login", JSON, b'{"passcode": "correct horse"}')
    assert status == 200 and json.loads(body) == {}  # a browser is never shown its token
    app = app_sign_in(remote())
    assert call(remote(), "/api/days", app)[0] == 200
    assert call(remote(), "/api/days", {"Authorization": "Bearer nope"})[0] == 401
    assert call(remote(), "/api/adopt")[0] == 401

    class Stay(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None
    try:
        urllib.request.build_opener(Stay).open(urllib.request.Request(remote() + "/api/adopt", headers=app))
        raise AssertionError("expected a redirect")
    except urllib.error.HTTPError as err:
        assert err.code == 302 and err.headers["Location"] == "/"
        cookie = err.headers["Set-Cookie"]
    assert "HttpOnly" in cookie
    assert call(remote(), "/api/days", {"Cookie": cookie.split(";")[0]})[0] == 200


def test_the_app_uploads_pages_and_they_become_a_recording(sites, tmp_path):
    from limitful.store import Store

    from wire import flash_page, opus_frame, pendant_message, storage_buffer

    local, remote = sites
    open_up(local)
    app = app_sign_in(remote())
    raw = {**app, "Content-Type": "application/octet-stream"}
    t0 = 1_800_000_000_000
    body = pendant_message(*(
        storage_buffer(i, flash_page(t0 + i * 100, [opus_frame(i * 10 + n) for n in range(5)])) for i in range(4)))
    assert call(remote(), "/api/pages", {"Content-Type": "application/octet-stream"}, body)[0] == 401
    assert call(remote(), "/api/pages", {**app, **JSON}, body)[0] == 415
    assert call(remote(), "/api/pages", raw, b"not pages")[0] == 400
    status, _h, reply = call(remote(), "/api/pages", raw, body)
    assert status == 200 and json.loads(reply) == {"received": 4, "new": 4, "discarded": 0}
    assert json.loads(call(remote(), "/api/pages", raw, body)[2])["new"] == 0  # sent twice, kept once
    store = Store(tmp_path)
    try:
        assert store.page_count() == 4
    finally:
        store.close()
    started = []
    remote.library.start_transcribing = lambda: started.append(1) or {"waiting": 1}  # no speech model in tests
    status, _h, reply = call(remote(), "/api/pages/finish", {**app, **JSON}, b"{}")
    assert status == 200 and json.loads(reply) == {"recordings": 1, "waiting": 1} and started == [1]
    assert len(list((tmp_path / "audio").rglob("*.ogg"))) == 1
    assert call(remote(), "/api/pages?after=0")[0] == 401
    assert call(remote(), "/api/pages?after=-1", app)[0] == 400
    batch = json.loads(call(remote(), "/api/pages?after=0", app)[2])
    assert [page["index"] for page in batch["pages"]] == [0, 1, 2, 3]
    assert not json.loads(call(remote(), f"/api/pages?after={batch['after']}", app)[2])["pages"]
    store = Store(tmp_path)
    try:
        store.db.execute("INSERT INTO pauses(start_ms,end_ms) VALUES (?,?)", (t0 + 50, t0 + 80))
        store.commit()
    finally:
        store.close()
    assert not json.loads(call(remote(), "/api/pages?after=0", app)[2])["pages"]


def test_once_the_phone_hands_over_pages_syncing_by_itself_leaves_the_pendant_alone(tmp_path):
    from limitful.web import Library

    from wire import flash_page, opus_frame, pendant_message, storage_buffer

    library = Library(tmp_path)
    tried = []
    library._pendant_sync = lambda quiet=False: tried.append(quiet)
    library._voice_memos_step = lambda: None
    library.refresh_calendar = lambda every_s=0: {}

    library._sync_job(quiet=True)
    assert tried == [True] and library.pendant()["on_phone"] is None

    library.add_pages(pendant_message(storage_buffer(0, flash_page(1_800_000_000_000, [opus_frame(1)]))))
    assert library.pendant()["on_phone"]
    library._sync_job(quiet=True)
    assert tried == [True]  # by itself: not tried
    library._sync_job()
    assert tried == [True, False]  # asked for: still tried

    library._pendant_is_ours()  # what a sync or a check that gets through does
    library._sync_job(quiet=True)
    assert tried == [True, False, True]


def test_a_pendant_that_refuses_this_computer_is_not_tried_again_by_itself(tmp_path):
    from limitful.web import Library

    library = Library(tmp_path)
    tried = []

    def refuse(quiet=False):
        tried.append(quiet)
        raise RuntimeError("the pendant kept dropping the connection. Check it is nearby")

    library._pendant_sync = refuse
    library._voice_memos_step = lambda: None
    library.refresh_calendar = lambda every_s=0: {}
    library._sync_job(quiet=True)
    assert library.pendant()["refused"] and "dropping" in library.job["error"]
    library._sync_job(quiet=True)
    assert tried == [True]  # by itself: not tried again
    library._sync_job()
    assert tried == [True, False]  # asked for: tried
    library._pendant_is_ours()
    assert not library.pendant()["refused"]


def test_settings_gives_a_tailscale_address_when_the_computer_has_one(sites, monkeypatch):
    local, remote = sites
    open_up(local)
    monkeypatch.setattr(phone, "tailscale_address", lambda: None)
    assert json.loads(call(local, "/api/phone")[2])["away"] is None
    monkeypatch.setattr(phone, "tailscale_address", lambda: "100.101.102.103")
    state = json.loads(call(local, "/api/phone")[2])
    assert state["away"] == f"http://100.101.102.103:{state['port']}" and len(state["away_qr"]) >= 21


def test_the_app_reports_battery_and_space_since_the_computer_cannot_ask(sites):
    local, remote = sites
    open_up(local)
    app = {**app_sign_in(remote()), **JSON}
    assert json.loads(call(local, "/api/pendant")[2])["phone_reading"] is None
    sent = {"action": "reading", "battery": 64, "pages": 414, "free_pages": 150_000, "total_pages": 200_000}
    status, _h, body = call(remote(), "/api/pendant", app, json.dumps(sent).encode())
    assert status == 200
    seen = json.loads(body)
    assert seen["on_phone"] and seen["phone_reading"]["at"]
    assert {k: seen["phone_reading"][k] for k in ("battery", "minutes_waiting", "hours_free", "free_pages", "total_pages")} == {
        "battery": 64, "minutes_waiting": 10.0, "hours_free": 60.4, "free_pages": 150_000, "total_pages": 200_000}
    # A pendant that does not say its battery level is still a reading; nonsense is refused and changes nothing.
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "battery": None}).encode())[0] == 200
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "battery": 400}).encode())[0] == 400
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "pages": "many"}).encode())[0] == 400
    assert json.loads(call(local, "/api/pendant")[2])["phone_reading"]["battery"] is None
    # Once this computer reaches the pendant itself, what the phone said is out of date.
    remote.library._pendant_is_ours()
    assert json.loads(call(local, "/api/pendant")[2])["phone_reading"] is None


def test_incomplete_tls_configuration_never_falls_back_to_http(sites, monkeypatch):
    local, _remote = sites
    monkeypatch.setenv("LIMITFUL_PHONE_CERT", "missing")
    open_up(local)
    state = json.loads(call(local, "/api/phone")[2])
    assert not state["port"] and "LIMITFUL_PHONE_KEY" in state["error"]


def test_tls_phone_listener(sites, monkeypatch, tmp_path):
    import shutil
    import ssl
    import subprocess

    if not shutil.which("openssl"):
        pytest.skip("openssl needed to create a temporary test certificate")
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    settings = tmp_path / "localhost.cnf"
    settings.write_text("[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n"
                        "[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-config", settings, "-keyout", key, "-out", cert], check=True)
    monkeypatch.setenv("LIMITFUL_PHONE_CERT", str(cert))
    monkeypatch.setenv("LIMITFUL_PHONE_KEY", str(key))
    monkeypatch.setenv("LIMITFUL_PHONE_HOST", "localhost")
    local, _remote = sites
    open_up(local)
    state = json.loads(call(local, "/api/phone")[2])
    assert state["secure"] and state["address"].startswith("https://localhost:")
    context = ssl.create_default_context(cafile=str(cert))
    req = urllib.request.Request(state["address"] + "/api/login", headers=JSON,
                                 data=b'{"passcode":"correct horse","token":true}')
    with urllib.request.urlopen(req, context=context, timeout=5) as res:
        assert "Secure" in res.headers["Set-Cookie"]
        assert json.loads(res.read())["token"]


def test_a_star_uploaded_with_no_audio_has_the_recap_written_again(sites, tmp_path, monkeypatch):
    from limitful import config
    from limitful.store import Store

    from wire import mark_page, pendant_message, storage_buffer

    local, remote = sites
    open_up(local)
    app = app_sign_in(remote())
    at = int(datetime(2026, 11, 13, 9).timestamp() * 1000)
    store = Store(tmp_path)
    for n in range(2):
        store.db.execute("INSERT INTO conversations (start_ms, end_ms, status, title, summary, engine) "
                         "VALUES (?, ?, 'done', 'Talk', '[]', 'x')", (at + n * 600_000, at + n * 600_000 + 1000))
    store.db.commit()

    class Engine:
        name = "fake"

        def recap(self, text):
            return {"headline": "Day", "points": []}

    store.recap_day("2026-11-13", Engine())
    store.close()
    config.update(provider="ollama")
    started = []
    monkeypatch.setattr(remote.library, "start_digest", lambda: started.append(1))

    def finish():
        return call(remote(), "/api/pages/finish", {**app, **JSON}, b"{}")[0]

    assert finish() == 200 and started == []  # nothing is due
    body = pendant_message(storage_buffer(0, mark_page(at=at + 5000)))
    assert call(remote(), "/api/pages", {**app, "Content-Type": "application/octet-stream"}, body)[0] == 200
    assert finish() == 200 and started == [1]


def test_a_signed_in_phone_cannot_see_or_set_the_webhook(sites):
    local, remote = sites
    open_up(local)
    app = app_sign_in(remote())
    assert call(remote(), "/api/webhook", app)[0] == 403
    assert call(remote(), "/api/webhook", {**app, **JSON}, b'{"url": ""}')[0] == 403
