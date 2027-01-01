"""Linking a phone or a browser: nothing outside this computer gets in without a one-time code."""

import json
from datetime import datetime
import threading
import time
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
    """The local address, and a function giving the address other devices use while there is one."""
    phone._failures.clear()
    phone.cancel_code()
    server = make_server(tmp_path, 0)
    server.library.phone_port = 0  # any free port, instead of one above the local one
    threading.Thread(target=server.serve_forever, daemon=True).start()
    local = f"http://127.0.0.1:{server.server_port}"

    def remote():
        return f"http://127.0.0.1:{server.library.phone()['port']}"

    remote.library = server.library
    yield local, remote
    call(local, "/api/phone", JSON, b'{"unlink": "all"}')
    server.shutdown()
    server.server_close()


def new_code(local):
    status, _h, body = call(local, "/api/phone", JSON, b'{"link": true}')
    assert status == 200
    return json.loads(body)["code"]


def link_browser(local, remote):
    code = new_code(local)  # first: the other address is only there while a code is
    status, headers, body = call(remote(), "/api/login", JSON, json.dumps({"code": code}).encode())
    assert status == 200 and json.loads(body) == {}  # a browser is never shown its token
    cookie = headers["Set-Cookie"]
    assert "HttpOnly" in cookie and "SameSite=Strict" in cookie
    return {"Cookie": cookie.split(";")[0]}


def link_app(local, remote):
    """The way the phone app does it: it asks for the token and sends it as a header."""
    code = new_code(local)
    status, _h, body = call(remote(), "/api/login", JSON, json.dumps({"code": code, "token": True}).encode())
    assert status == 200
    return {"Authorization": f"Bearer {json.loads(body)['token']}"}


def closed(address):
    """Whether nothing listens there any more, given a moment to stop."""
    for _ in range(50):
        try:
            urllib.request.urlopen(address + "/", timeout=1).close()
        except OSError:
            return True
        time.sleep(0.05)
    return False


def test_nothing_is_open_until_a_code_is_asked_for(sites):
    local, _remote = sites
    state = json.loads(call(local, "/api/phone")[2])
    assert (state["devices"], state["code"], state["port"], state["qr"]) == ([], None, None, None)
    code = new_code(local)
    assert len(code) == 8 and code.isdigit()
    state = json.loads(call(local, "/api/phone")[2])
    assert state["port"] and state["code"] == code and state["code_until"] > time.time() * 1000
    if state["address"]:  # a machine with no network has no address to show
        assert state["address"].endswith(f":{state['port']}")
        assert len(state["qr"]) >= 21 and all(len(row) == len(state["qr"]) and set(row) <= {"0", "1"} for row in state["qr"])
    assert code not in json.dumps(config.load())
    address = f"http://127.0.0.1:{state['port']}"
    assert json.loads(call(local, "/api/phone", JSON, b'{"link": false}')[2])["code"] is None
    assert closed(address)


def test_the_qr_code_opens_the_app_with_every_address():
    assert phone.app_link(["http://100.64.0.1:4748", "http://192.168.1.20:4748"], "03064970") == (
        "limitful://link?code=03064970&address=http%3A%2F%2F100.64.0.1%3A4748&address=http%3A%2F%2F192.168.1.20%3A4748")
    rows = phone.qr("http://192.168.1.20:4748")
    assert len(rows) == 25 and rows[0].startswith("1111111") and rows[1].startswith("1000001")  # a finder corner


def test_another_device_sees_only_the_linking_page_until_it_is_linked(sites):
    local, remote = sites
    new_code(local)
    status, _h, page = call(remote(), "/")
    assert status == 200 and b"Link this browser" in page and b"showReminders" not in page
    assert call(remote(), "/api/days")[0] == 401
    assert call(remote(), "/audio/x.ogg")[0] == 401
    assert call(remote(), "/api/reminders/1", JSON, b'{"status": "done"}')[0] == 401
    assert call(remote(), "/manifest.webmanifest")[0] == 200  # needed to add it to the home screen
    assert call(remote(), "/api/login", JSON, b'{"code": "nonsense"}')[0] == 401
    linked = link_browser(local, remote)
    assert call(remote(), "/api/days", linked)[0] == 200
    assert b"showReminders" in call(remote(), "/", linked)[2]
    (device,) = json.loads(call(local, "/api/phone")[2])["devices"]
    assert device["kind"] == "browser" and device["linked"] and device["seen"]


def test_a_code_works_once_and_not_after_it_runs_out(sites, monkeypatch):
    local, remote = sites
    code = new_code(local)
    typed = json.dumps({"code": f"{code[:4]} {code[4:]}"}).encode()  # as the page shows it
    address = remote()
    assert call(address, "/api/login", JSON, typed)[0] == 200
    assert call(address, "/api/login", JSON, typed)[0] == 401
    late = json.dumps({"code": new_code(local)}).encode()
    monkeypatch.setitem(phone._code, "until", time.time() - 1)
    assert call(address, "/api/login", JSON, late)[0] == 401


def test_a_round_closes_the_listener_when_a_code_runs_out_unused(sites, monkeypatch):
    local, remote = sites
    new_code(local)
    address = remote()
    monkeypatch.setitem(phone._code, "until", time.time() - 1)
    remote.library.job["running"] = True  # only the listener is of interest here
    remote.library.round()
    assert closed(address)


def test_a_linked_device_cannot_link_others_or_change_this_computer(sites):
    local, remote = sites
    linked = link_browser(local, remote)
    assert call(remote(), "/api/phone", linked)[0] == 403
    for body in (b'{"link": true}', b'{"unlink": "all"}', b'{"free_pendant": true}'):
        assert call(remote(), "/api/phone", {**linked, **JSON}, body)[0] == 403
    assert call(remote(), "/api/autostart", {**linked, **JSON}, b'{"enabled": true}')[0] == 403


def test_a_device_is_out_once_it_signs_out_or_is_unlinked(sites):
    local, remote = sites
    one, two, three = (link_browser(local, remote) for _ in range(3))
    app = link_app(local, remote)
    address = remote()
    assert call(address, "/api/logout", {**one, **JSON}, b"{}")[0] == 200
    assert call(address, "/api/days", one)[0] == 401 and call(address, "/api/days", two)[0] == 200
    devices = json.loads(call(local, "/api/phone")[2])["devices"]
    assert sorted(d["kind"] for d in devices) == ["browser", "browser", "phone"]
    (the_app,) = [d["id"] for d in devices if d["kind"] == "phone"]
    call(local, "/api/phone", JSON, json.dumps({"unlink": the_app}).encode())
    assert call(address, "/api/days", app)[0] == 401 and call(address, "/api/days", three)[0] == 200
    assert call(local, "/api/phone", JSON, b'{"unlink": "all"}')[0] == 200
    assert closed(address)  # with nothing linked, nothing listens


def test_a_device_not_seen_for_90_days_has_to_be_linked_again(sites):
    local, remote = sites
    app = link_app(local, remote)
    address = remote()

    def last_seen(days):
        settings = config.load()
        settings["phone"]["sessions"][0]["at"] = time.time() - days * 86400
        config.save(settings)

    last_seen(89)
    assert call(address, "/api/days", app)[0] == 200
    assert time.time() - config.load()["phone"]["sessions"][0]["at"] < 60  # and the 90 days start over
    last_seen(91)
    assert call(address, "/api/days", app)[0] == 401


def test_devices_signed_in_before_codes_existed_stay_linked_unless_access_was_off(sites):
    old = {"salt": "s", "hash": "h", "sessions": [{"hash": phone._token_hash("t"), "at": time.time()}]}
    config.save({"phone": {"on": True, **old}})
    assert phone.session_ok("t") and phone.devices()[0]["kind"] == "phone"
    config.save({"phone": {"on": False, **old}})
    assert not phone.session_ok("t") and not phone.reachable()


def test_guessing_is_cut_off(sites):
    local, remote = sites
    code = new_code(local)
    wrong = b'{"code": "%08d"}' % ((int(code) + 1) % 10**8)
    for _ in range(5):
        assert call(remote(), "/api/login", JSON, wrong)[0] == 401
    assert call(remote(), "/api/login", JSON, json.dumps({"code": code}).encode())[0] == 429


def test_the_local_address_still_refuses_other_hosts(sites):
    local, _remote = sites
    new_code(local)
    assert call(local, "/api/days", {"Host": "evil.example"})[0] == 403
    assert call(local, "/api/days")[0] == 200  # and needs no sign-in on this computer


def test_the_app_signs_in_with_a_token_and_hands_its_web_view_a_cookie(sites):
    local, remote = sites
    app = link_app(local, remote)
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
    app = link_app(local, remote)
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


def test_the_page_gives_a_tailscale_address_when_the_computer_has_one(sites, monkeypatch):
    local, remote = sites
    new_code(local)
    monkeypatch.setattr(phone, "tailscale_address", lambda: None)
    assert json.loads(call(local, "/api/phone")[2])["away"] is None
    monkeypatch.setattr(phone, "tailscale_address", lambda: "100.101.102.103")
    state = json.loads(call(local, "/api/phone")[2])
    assert state["away"] == f"http://100.101.102.103:{state['port']}"


def test_the_app_reports_battery_and_space_since_the_computer_cannot_ask(sites):
    local, remote = sites
    app = {**link_app(local, remote), **JSON}
    assert json.loads(call(local, "/api/pendant")[2])["reading"] is None
    sent = {"action": "reading", "battery": 64, "pages": 414, "free_pages": 150_000, "total_pages": 200_000}
    status, _h, body = call(remote(), "/api/pendant", app, json.dumps(sent).encode())
    assert status == 200
    seen = json.loads(body)
    assert seen["linked"] and seen["at"] and seen["reading"]["at"]
    assert {k: seen["reading"][k] for k in ("battery", "minutes_waiting", "hours_free", "free_pages", "total_pages")} == {
        "battery": 64, "minutes_waiting": 10.0, "hours_free": 60.4, "free_pages": 150_000, "total_pages": 200_000}
    # A pendant that does not say its battery level is still a reading; nonsense is refused and changes nothing.
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "battery": None}).encode())[0] == 200
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "battery": 400}).encode())[0] == 400
    assert call(remote(), "/api/pendant", app, json.dumps({**sent, "pages": "many"}).encode())[0] == 400
    assert json.loads(call(local, "/api/pendant")[2])["reading"]["battery"] is None


def test_the_page_can_say_how_far_the_phones_recordings_reach(tmp_path):
    from limitful.web import Library

    from wire import flash_page, opus_frame, pendant_message, storage_buffer

    now = int(time.time() * 1000)

    def upload(*stamps):
        library.add_pages(pendant_message(*(storage_buffer(ms, flash_page(ms, [opus_frame(1)])) for ms in stamps)))

    library = Library(tmp_path)
    assert library.pendant() == {"at": None, "through": None, "reading": None, "linked": False}
    upload(5_000)  # recorded before the pendant's clock was set
    assert library.pendant()["at"] and library.pendant()["through"] is None
    upload(now - 60_000, now - 3_600_000)
    upload(now - 7_200_000)  # an older stretch, sent later
    assert Library(tmp_path).pendant()["through"] == now - 60_000  # and it is remembered


def test_incomplete_tls_configuration_never_falls_back_to_http(sites, monkeypatch):
    local, _remote = sites
    monkeypatch.setenv("LIMITFUL_PHONE_CERT", "missing")
    new_code(local)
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
    new_code(local)
    state = json.loads(call(local, "/api/phone")[2])
    assert state["secure"] and state["address"].startswith("https://localhost:")
    context = ssl.create_default_context(cafile=str(cert))
    req = urllib.request.Request(state["address"] + "/api/login", headers=JSON,
                                 data=json.dumps({"code": state["code"], "token": True}).encode())
    with urllib.request.urlopen(req, context=context, timeout=5) as res:
        assert "Secure" in res.headers["Set-Cookie"]
        assert json.loads(res.read())["token"]


def test_a_star_uploaded_with_no_audio_has_the_recap_written_again(sites, tmp_path, monkeypatch):
    from limitful import config
    from limitful.store import Store

    from wire import mark_page, pendant_message, storage_buffer

    local, remote = sites
    app = link_app(local, remote)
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
    app = link_app(local, remote)
    assert call(remote(), "/api/webhook", app)[0] == 403
    assert call(remote(), "/api/webhook", {**app, **JSON}, b'{"url": ""}')[0] == 403
