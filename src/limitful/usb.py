"""Making the pendant forget what it is paired with, over its USB cable.

The pendant refuses a new phone while it remembers an old phone or computer. Its
button clears that with a factory reset, which erases what it has recorded.
Plugged in, it shows up as a serial port carrying its firmware log and a
developer shell, where `ble unpair` clears the pairing and keeps the recordings.
That shell can also erase the device, so this module types nothing else.
"""

from __future__ import annotations

import re
import threading
import time

VENDOR_ID, PRODUCT_ID = 0x2FE3, 0x0110
BAUD = 115200

# The only line this module will type, and the log line that confirms it worked.
FORGET, FORGOTTEN = "ble unpair", "Unpaired BLE devices"
_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_lock = threading.Lock()


class UsbError(Exception):
    pass


def find_port() -> str | None:
    """The serial port of a plugged-in pendant, or None."""
    from serial.tools import list_ports

    for port in list_ports.comports():
        if port.vid == VENDOR_ID and port.pid == PRODUCT_ID:
            return port.device
    return None


def _open(device: str):
    import serial

    return serial.Serial(device, BAUD, timeout=0.1, write_timeout=1)


def _session(device: str | None, opener, talk):
    """Open the pendant's shell, let its log settle, run `talk(link)`, close."""
    if not _lock.acquire(timeout=5):
        raise UsbError("already talking to the pendant over USB")
    try:
        try:
            link = opener(device)
        except OSError as err:
            raise UsbError(f"could not open {device}: {err}") from None
        try:
            # On connecting, the pendant replays its log. Let it finish before asking.
            quiet_since, deadline = time.monotonic(), time.monotonic() + 3
            while time.monotonic() < deadline and time.monotonic() - quiet_since < 0.3:
                if link.read(4096):
                    quiet_since = time.monotonic()
            return talk(link)
        except OSError as err:
            raise UsbError(f"lost the pendant on {device}: {err}") from None
        finally:
            link.close()
    finally:
        _lock.release()


def forget(device: str | None = None, timeout: float = 4.0, opener=_open) -> bool:
    """Make the pendant forget every computer and phone it was paired with.

    Its recordings are kept. Returns False if no pendant is plugged in, and
    raises UsbError if the pendant does not confirm.
    """
    device = device or find_port()
    if device is None:
        return False

    def talk(link):
        link.write(FORGET.encode() + b"\r")
        heard, deadline = "", time.monotonic() + timeout
        while time.monotonic() < deadline:
            heard += _ANSI.sub("", link.read(4096).decode("utf-8", "replace"))
            if FORGOTTEN in heard:
                return True
        return False

    if not _session(device, opener, talk):
        raise UsbError("the pendant did not confirm that it has forgotten what it was paired with")
    return True
