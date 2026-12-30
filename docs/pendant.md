# The pendant

## Buttons and lights

Summarised from Limitless's help centre, which went offline with the service
on December 1, 2026. The pendant has one button, on its side, and one light.

- **Power on or off:** hold the button for two seconds.
- **Mark a moment:** one quick press. Limitful shows these as stars; see
  [Marks in the stored pages](#marks-in-the-stored-pages).
- **Factory reset and pairing mode:** press and release, then immediately press
  and hold. A purple light appears; keep holding until it goes out, then
  release. A blue light means it is ready to pair. This deletes any recordings
  not yet synced.
- **Solid red light (recovery mode):** hold the button for ten seconds or more
  until the light goes out.
- **Charging:** any standard USB-C charger, but not a Power Delivery (PD)
  charger. It keeps recording while it charges.

Light colours: blue is ready to pair, purple is a factory reset in progress,
solid red is recovery mode, blinking or breathing red is an error. White,
orange and green indicate recording and charging states.

## Moving a pendant to another computer without erasing it

Pairing mode is a factory reset, but it is only needed because the pendant
refuses new computers while it remembers an old one. With a USB cable it can
be told to forget, and then it pairs like new and keeps its audio. This was
done on a real pendant (firmware 1.1.20), and the 1,400 pages stored on it
survived:

1. Plug the pendant in with its USB cable. In the setup guide choose
   **Keep its recordings** at the pairing step, or open Settings, Pendant,
   Pairing and click **Pair without erasing**. Click **Forget the old
   computer**: Limitful types `ble unpair` into the pendant's USB shell and
   waits for it to confirm. The pendant forgets every computer and phone.
2. On a computer that was paired with it before, remove Pendant under
   Bluetooth in System Settings, then turn Bluetooth off and on. Without this
   the computer keeps trying its old key and cannot connect at all. A computer
   that has never seen the pendant should not need this step; that case was
   not tried.
3. Click **Pair** and accept the connection request. No button press on the
   pendant is needed.

The steps were done by hand on the real pendant. The buttons that now do them
have only been run against a simulated one.

## Marks in the stored pages

A press is written into the flash pages along with the audio. This was worked
out from the marks in one pendant's stored pages, a few dozen of them, and one
press that was watched. Treat the meanings as guesses.

A page is a protobuf message: field 1 is the pendant's clock, field 2 the time
since it started, and field 3 repeats. Each field 3 is a record holding a small
number and one payload. Payload 2 is audio and payload 3 is a mark:

| Field | Seen | Guess |
|---|---|---|
| 1 | 1, 2, and 3 once | the kind: 1 is a button press, 2 an unidentified event, 3 something at start-up |
| 2 | always 1 | unknown |
| 3 | counts up | presses since the pendant started |
| 4 | counts up | kind 2 events since the pendant started |
| 6 | milliseconds since 1970 | when it happened (since start-up if the clock was not set) |
| 7 | 900, kind 1 only | a debounce or hold time in ms |
| 8 | 800, kind 2 only | unknown |

Kind 2 is not understood. The marks tend to come in pairs, sometimes seconds
apart and sometimes hours, and the page holding the second is often much older
than the mark, as if nothing was being recorded in between. A pair may also be
two thoughts marked one after the other, so both are shown: a star is a point
to go back and look at, and an extra one costs little.

Field 6 lines up with the words said at the press with no correction. Both
counters go back to zero when the pendant restarts. A mark reaches the computer
with its page, so a minute or so after the press when a phone relays it.
Limitful shows kinds 1 and 2 as stars and keeps every field, so they can be
told apart once kind 2 is understood.

## Hardware notes

Observed on one pendant; treat as provisional.

- Firmware is built on Zephyr. Over USB it appears as "Pendant" by "ZEPHYR"
  (vendor 0x2fe3, product 0x0110) with a serial port.
- Bluetooth services: battery, the Limitless data service, and Zephyr's device
  management (SMP) service, which is normally used for firmware updates.
- Commands are refused with "Insufficient Encryption" until the computer is
  paired. The pendant only accepts a new computer once it has forgotten the old one: by
  pairing mode (a factory reset) or by `ble unpair` over USB.
- Audio is mono Opus in 20 ms frames. A flash page is about 4 KB and holds
  roughly 1.45 s; the pendant reports 95,232 pages, so about 38 hours.
- Bluetooth commands 18 and 17 stop and start recording. Stopped, it logs
  "Switching to idle mode after event BUTTON_LONG_PRESS": the same as holding
  the button, except that it was still connected and could be told to start
  again. In one run with speech playing it stored 39 pages in the minute
  before the stop, none in the minute after it, and 40 in the minute after the
  start. It was plugged in at the time. Hours of idling, and going out of
  reach while idle, have not been tried.
- It says over Bluetooth whether it is recording, when that changes and in its
  status. Silence and idle mode look the same there.
- The pendant stops recording during silence, so audio arrives as short bursts.

The USB serial port (115200 baud) carries the firmware's log and a Zephyr
shell prompt (`uart:~$`). Listening to it, without typing anything, showed:

- The chip is a Nordic nRF53, running nRF Connect SDK with the MCUboot
  bootloader. Firmware version 1.1.20, about 512 KB, with a primary and a
  secondary image slot, which is how MCUboot installs updates.
- Start-up initialises, in order: usb, led, watchdog, button, poll, storage,
  pendant_settings, device_state, battery, imu, crypto, wifi, comm, bluetooth.
  So there is a motion sensor, and at least a Wi-Fi module in the firmware.
- Storage reports four flash chip positions, two of them working. The other
  two fail at start-up; whether they are fitted on this model is not known.
- A crypto module holds a device key, a storage key and a server public key.
  After a factory reset the last two are missing.
- The firmware logs its own state as it changes: "Recording state set to
  RECORDING" / "NOT_RECORDING", storage sessions starting, and the light's
  colour ("Recording while charging, LED alternating colors").
- Bluetooth also offers the Nordic UART Service.

The shell is a developer console. `help` lists its commands and `<command> -h`
lists subcommands. Only read-only commands and `ble unpair` have been run.
What they showed:

- `config list`: settings include `led_brightness`, `vad_threshold_ms` (5000),
  `allow_recording_on_usb`, `sync_mode`, microphone and beamforming debug
  options, and an unset server upload (`server_name`, `port_num`,
  `ingest_token`, `upload_method: STREAM`, `upload_period_sec: 300`). There is
  no setting that switches recording off.
- `device list`: a battery gauge (bq27427), a motion sensor (lsm6dsm), NAND
  flash, and no Wi-Fi device. The firmware has a Wi-Fi module, but this
  pendant shows no radio for it.
- `storage status`, `battery info`, `dev ver`, `config get led_brightness`
  and `time synced` print the
  readings their names suggest, matching what Bluetooth reports.

Commands that exist but have not been run: `button push [short|long|double-short]`
(simulates the button, so a long push may switch the pendant off),
`dev shipping_mode`, `dev reset`, `config set`, `ble set_name`,
`date set`, `imu enable/disable`, `settings write/delete` and
`mcuboot request_upgrade`. Several others erase storage or flash (`flash
erase`, `ftl clear`, `storage clear`, `storage full-wipe`, `config reset`,
`mcuboot erase`); do not run them unless you mean to.
