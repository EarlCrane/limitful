"""Freeing a pendant over USB, against a stand-in serial port."""

import pytest

from limitful import usb

class FakePort:
    """Echoes what is typed, answers known commands, and chatters log lines like the real one."""

    def __init__(self, replies):
        self.replies, self.typed, self.closed = replies, [], False
        self.waiting = b"\x1b[1;32muart:~$ \x1b[m[00:00:01.2] <inf> main: VER: 0.0.1 old\r\n"

    def write(self, data):
        command = data.decode().strip()
        self.typed.append(command)
        self.waiting += (f"{command}\r\n{self.replies.get(command, '')}\x1b[1;32muart:~$ \x1b[m"
                         "[09:16:49.2] <inf> storage: Session num:1605 started with err:0\r\n").encode()

    def read(self, _size):
        out, self.waiting = self.waiting, b""
        return out

    def close(self):
        self.closed = True


def test_forget_types_one_line_and_waits_for_the_pendant_to_confirm(monkeypatch):
    port = FakePort({"ble unpair": "[10:33:54.8] <inf> bluetooth: Unpairing BLE\r\n"
                                   "[10:33:55.0] <inf> bluetooth: Unpaired BLE devices\r\n"})
    assert usb.forget("/dev/fake", timeout=0.3, opener=lambda device: port) is True
    assert port.typed == ["ble unpair"] and port.closed

    silent = FakePort({})
    with pytest.raises(usb.UsbError, match="did not confirm"):
        usb.forget("/dev/fake", timeout=0.2, opener=lambda device: silent)
    assert silent.typed == ["ble unpair"] and silent.closed

    monkeypatch.setattr(usb, "find_port", lambda: None)
    assert usb.forget() is False


def test_a_port_that_cannot_be_opened_says_so():
    def refuse(device):
        raise OSError("Resource busy")
    with pytest.raises(usb.UsbError, match="could not open /dev/fake: Resource busy"):
        usb.forget("/dev/fake", opener=refuse)
