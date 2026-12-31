"""Does the pendant obey Bluetooth "stop recording" (18) and "start recording" (17)?

Run from a limitful checkout:  uv run python stop_test.py --backup NEW_FOLDER [--send]
Without --send it only copies the recordings and checks that audio is being stored.
It never acknowledges pages, so it never deletes anything from the pendant. The only
commands it adds to Limitful's own are 17 and 18, each with an empty body.
Talk near the pendant throughout: it stores nothing in silence.
"""
import argparse, asyncio, re, sys, threading, time
from pathlib import Path

from bleak.exc import BleakError
from limitful import client, usb
from limitful.store import Store

START, STOP = 17, 18
T0 = time.monotonic()


def say(text):
    print(f"[{time.monotonic() - T0:6.1f}s] {text}", flush=True)


def listen_usb(done):
    """Print the pendant's own log lines about recording. Types nothing."""
    port = usb.find_port()
    if port is None:
        return say("USB: not plugged in, so relying on page counts alone")
    try:
        with usb._open(port) as link:
            say("USB: listening to the pendant's log")
            buf = ""
            while not done.is_set():
                buf += usb._ANSI.sub("", link.read(4096).decode("utf-8", "replace"))
                *lines, buf = buf.split("\n")
                for line in lines:
                    if re.search(r"recording|storage session|button", line, re.I):
                        say("USB log: " + line.strip())
    except Exception as err:
        say(f"USB: stopped listening ({err})")


class Tester(client.Pendant):
    raw = None

    def _on_notify(self, sender, data):
        if self.raw is not None:
            self.raw.append(bytes(data))
        super()._on_notify(sender, data)

    async def command(self, field):
        self.raw = []
        await self._write(self._encoder._command(field, b""))
        await asyncio.sleep(2)
        for each in self.raw:  # short replies only: long ones could hold audio
            if len(each) <= 120:
                say(f"  reply to {field}: {each.hex()}")
        self.raw = None


async def newest(p):
    return (await p.status()).newest_flash_page


async def growth(p, label, seconds):
    """Pages stored in each half of the wait."""
    say(f"{label}: keep talking for {seconds:g} seconds")
    marks = [await newest(p)]
    for _ in range(2):
        await asyncio.sleep(seconds / 2)
        marks.append(await newest(p))
    first, second = marks[1] - marks[0], marks[2] - marks[1]
    say(f"{label}: {first} pages in the first half, {second} in the second")
    return first, second


async def start_again(device):
    """Send start on a fresh connection, retrying: the pendant must not be left stopped."""
    for _ in range(5):
        try:
            async with Tester(device) as p:
                await p.command(START)
                return True
        except Exception as err:
            say(f"could not send start yet: {err}")
            await asyncio.sleep(3)
    return False


async def run(args):
    if not args.skip_copy and args.backup.exists() and any(args.backup.iterdir()):
        say("the backup folder must be new or empty"); return 2
    device = await client.find(20)
    if device is None:
        say("pendant not found: is it on, near, and not held by the phone?"); return 2
    stopped = False
    try:
        async with Tester(device) as p:
            before = await p.status()
            say(f"pages on the pendant: {before.page_count}")
            if args.skip_copy:
                say("not copying the recordings, as asked")
            else:
                store = Store(args.backup)
                try:
                    result = await p.sync(store, ack=False)
                    kept = store.page_count()
                    store.export_audio()
                finally:
                    store.close()
                say(f"copy: {result.reason}, {result.pages_received} received, {kept} saved")
                if result.reason not in ("caught_up", "empty") or result.pages_received < before.page_count:
                    say("the copy is not complete, so nothing was sent"); return 1
            base = await growth(p, "BASELINE", args.seconds)
            if min(base) < 3:
                say("the pendant is not steadily storing audio, so a test would prove nothing"); return 1
            if not args.send:
                say("ready. Nothing was sent. Run again with --send to test."); return 0
            say("sending STOP (18)")
            stopped = True
            await p.command(STOP)
            after = await growth(p, "AFTER STOP", args.seconds)
            say("sending START (17)")
            await p.command(START)
            stopped = False
            again = await growth(p, "AFTER START", args.seconds)
    finally:
        if stopped:
            say("cut short after STOP: sending START on a new connection")
            if not await start_again(device):
                say("START NOT SENT. Press the pendant's button and check its light.")
    # Audio already buffered may still land just after the stop, so judge the second half.
    say("RESULT stop: " + ("WORKS" if after[1] == 0 else "NO EFFECT" if after[1] >= base[1] / 2 else "UNCLEAR"))
    if after[1] == 0:
        say("RESULT start: " + ("WORKS" if again[1] >= 3 else "DID NOT RESUME: use the button, check the light"))
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--backup", type=Path, help="new folder to copy the recordings to")
    ap.add_argument("--skip-copy", action="store_true", help="when nothing on the pendant matters")
    ap.add_argument("--send", action="store_true")
    ap.add_argument("--seconds", type=float, default=60)
    args = ap.parse_args()
    if bool(args.backup) == args.skip_copy:
        ap.error("give either --backup NEW_FOLDER or --skip-copy")
    done = threading.Event()
    threading.Thread(target=listen_usb, args=(done,), daemon=True).start()
    try:
        return asyncio.run(run(args))
    except (client.PendantError, BleakError, asyncio.TimeoutError) as err:
        say(f"stopped: {err}"); return 1
    finally:
        done.set()


if __name__ == "__main__":
    sys.exit(main())
