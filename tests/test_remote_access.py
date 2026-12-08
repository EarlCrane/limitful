"""`serve --host`: answering on one more address, such as the computer's Tailscale address."""

import socket
import sys
import threading
import urllib.error
import urllib.request

import pytest

from limitful import autostart
from limitful.web import make_server

# A documentation address: never really this computer's, so only its name is used here.
ELSEWHERE = "192.0.2.10"


def _serve(tmp_path, **kw):
    server = make_server(tmp_path, 0, **kw)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def _status(port, host_header, address="127.0.0.1"):
    req = urllib.request.Request(f"http://{address}:{port}/api/days", headers={"Host": host_header})
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            return res.status
    except urllib.error.HTTPError as err:
        return err.code


def _own_address():
    """This computer's address on its network, if it has one."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # sends nothing
            address = s.getsockname()[0]
        except OSError:
            return None
    return None if address.startswith("127.") else address


def test_by_default_only_localhost_names_are_answered(tmp_path):
    server = _serve(tmp_path)
    try:
        assert server.server_address[0] == "127.0.0.1"
        assert _status(server.server_port, "localhost") == 200
        assert _status(server.server_port, ELSEWHERE) == 403
    finally:
        server.shutdown()
        server.server_close()


def test_the_extra_address_and_its_names_are_answered_but_nothing_else(tmp_path):
    server = _serve(tmp_path, host=ELSEWHERE, allow_names=["mac.example.ts.net."])
    try:
        port = server.server_port
        assert _status(port, "localhost") == 200
        assert _status(port, f"{ELSEWHERE}:{port}") == 200
        assert _status(port, "MAC.example.ts.net") == 200
        assert _status(port, "evil.example") == 403  # DNS tricks are still turned away
    finally:
        server.shutdown()
        server.server_close()


def test_other_addresses_of_this_computer_are_hung_up_on(tmp_path):
    own = _own_address()
    if not own:
        pytest.skip("this computer has no network address to try")
    server = _serve(tmp_path, host=ELSEWHERE)
    try:
        with pytest.raises((urllib.error.URLError, ConnectionError, OSError)):
            _status(server.server_port, own, address=own)
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("bad", ["0.0.0.0", "::", "my-mac"])
def test_listening_everywhere_or_on_a_name_is_refused(tmp_path, bad):
    with pytest.raises(OSError, match="one address of this computer"):
        make_server(tmp_path, 0, host=bad)


def test_the_login_item_keeps_the_extra_address(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    job = autostart.job(tmp_path, 4747, host="100.64.0.1", allow_names=["mac.example.ts.net"])
    assert job["ProgramArguments"][-4:] == ["--host", "100.64.0.1", "--allow-name", "mac.example.ts.net"]
    assert "--host" not in autostart.job(tmp_path, 4747)["ProgramArguments"]
