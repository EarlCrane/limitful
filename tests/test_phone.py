"""Phone access: off by default, and behind a passcode when on."""

import json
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
