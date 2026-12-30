<p align="center"><img src="assets/banner.svg" width="560" alt="Limitful. Fine print: limits apply."></p>

# Limitful

An open-source replacement for the Limitless app, for people who want to keep
using their Limitless Pendant. It pulls recordings off the pendant over
Bluetooth. The [phone app](mobile/README.md) can keep, play, transcribe and
search them offline without a computer. Connect a computer for a second copy,
summaries, Ask and the web client. You can also use the computer on its own.
No Limitless account or server is involved.

Limitless ended its service on December 1, 2026 and deleted the data it held.
This project keeps the hardware working, and keeps the history you exported
before then usable.

https://github.com/user-attachments/assets/4c651f8a-7ab8-4a4d-a4d8-974244b0b999

<p align="center">An 80-second tour (with captions and music; the conversations in it are made up). <a href="assets/promo/limitful-promo.mp4">Download the video</a>.</p>

## What it does

- **Syncs the pendant** over Bluetooth: on demand, or by itself from login (macOS).
- **Transcribes on your machine** with Whisper.
- **Lifelog web app**: each day as a list of conversations, with playback from
  any sentence, a calendar, and search by exact words or by meaning.
- **Summaries, recaps and reminders**, written by Claude or a local Ollama
  model. Off until you choose one.
- **Ask**: questions about what was said, answered with links to the lines
  behind the answer.
- **Imports your Limitless export**: transcripts, audio and reminders.
- **Takes other recordings**: drop any audio file on the page, or let it bring in the Voice Memos your Mac syncs from your iPhone.
- **Knows your calendar**: connect Google Calendar, or any calendar by its private link. Each conversation shows the meeting it was, and names come out spelled as the calendar spells them.
- **Works with other apps**: an MCP server lets an assistant such as Claude search and read your Lifelog, and, if you allow it, add and tick off reminders and rename conversations.
- **On your phone**: a native [iPhone and Android app](docs/guide.md#the-phone-app-experimental)
  with Bluetooth sync, offline playback, optional Whisper Tiny and reminders.
  Still experimental. The web client also works in your phone browser.
- **Pendant controls**: battery, storage, light, pause, pair and unpair.

## Install on a phone

[Build the app](mobile/README.md) and open it near your pendant. No desktop
sign-in is needed. **Pairing by the button erases audio.** If already paired,
[move the pairing over USB](docs/pendant.md#moving-a-pendant-to-another-computer-without-erasing-it).
Choose **Keep audio on the pendant too** while testing. Phone-only setup can
leave the phone with the sole copy. The app is not in the stores yet.

## Install on a computer

Requires Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```sh
git clone https://github.com/andreibondarev/limitful.git
cd limitful
uv sync
uv run limitful serve
```

Open http://localhost:4747. The first time, a setup guide pairs the pendant,
does the first sync (with a one-off 1.6 GB speech model download) and offers to
import a Limitless export. Before you start:

- Turn off Bluetooth on your phone or quit the Limitless app. The pendant only
  shows up when nothing else is connected to it.
- **Pairing by the button resets the pendant and clears the audio stored on
  it**. With a USB cable you can
  [pair without erasing](docs/pendant.md#moving-a-pendant-to-another-computer-without-erasing-it).

No pendant? Look around with made-up conversations:

```sh
uv run limitful demo
uv run limitful serve --data-dir ~/Limitful-demo
```

## Commands

Everything the app does is also a command; `uv run limitful --help` lists them all.

```sh
uv run limitful pair               # first use only
uv run limitful sync               # download new audio into ~/Limitful
uv run limitful transcribe         # turn new audio into text
uv run limitful watch              # do both every two minutes, and free synced audio on the pendant
uv run limitful autostart on       # macOS: run from login, no terminal needed
uv run limitful import export.zip  # bring in a Limitless data export
uv run limitful ask "what did the dentist say about the crown?"
uv run limitful stars              # moments marked with the pendant's button
```

## What leaves your computer

Nothing, by default. Syncing, transcription, search and playback are local.
Three choices in Settings send data out, and all are off until you make them:

| If you choose | What is sent | To |
|---|---|---|
| Claude for summaries and Ask | The text of conversations, your questions, and what Claude reads to answer them | Anthropic |
| Deepgram for transcription | The audio of new recordings | Deepgram |
| A Whisper server for transcription | The audio of new recordings | The server you name, such as one on your own network |

On the command line, a flag or an environment variable makes the same choice for one run,
and the `score-speakers` experiment sends the audio of the imported conversations it measures to Deepgram.

Connecting a calendar downloads its events from Google, or from the address of the link you paste;
nothing from your Lifelog is sent there. If you have also chosen Claude or Deepgram, the name of the event
a conversation overlaps and the names of the people invited go to that service along with the conversation.

Phone access, off until you switch it on in Settings, lets devices on your network that know your passcode
open the Lifelog and sync copies to a phone. HTTP is unencrypted by default.
See [On your phone](docs/guide.md#on-your-phone) for HTTPS and Tailscale.

API keys, the calendar link and the Google sign-in are kept in `~/.config/limitful/config.json`, readable only by you.
Models are downloaded on first use from Hugging Face and GitHub.

## Status

Early, but working: it runs daily against one real pendant on macOS. Not yet
verified:

- Linux and Windows.
- Unpair over Bluetooth, and the pairing buttons in the app (run against a
  simulated pendant only).
- Any pendant other than the one it was built on.

## More

- [Using Limitful](docs/guide.md): every feature, option and environment variable.
- [The pendant](docs/pendant.md): buttons and lights, pairing without erasing, hardware notes.
- [Experiments](docs/experiments.md): what was measured, including what did not work (speaker labels, Apple GPU, filler words).
- [Development](docs/development.md), the [roadmap](ROADMAP.md) and the [changelog](CHANGELOG.md).

## Credits

The pendant's Bluetooth protocol was reverse-engineered by the
[Omi](https://github.com/BasedHardware/omi) project (MIT); this is an
independent implementation of the same wire format. Built on
[Whisper](https://github.com/openai/whisper) through
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) and CTranslate2,
[bge-small-en-v1.5](https://huggingface.co/BAAI/bge-small-en-v1.5) in
[Xenova's ONNX conversion](https://huggingface.co/Xenova/bge-small-en-v1.5),
TitaNet-small from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx),
[bleak](https://github.com/hbldh/bleak) and
[pyserial](https://github.com/pyserial/pyserial). The wordmark is set in
[Outfit](https://github.com/Outfitio/Outfit-Fonts) (SIL Open Font License).

Not affiliated with or endorsed by Limitless or Meta. [MIT licence](LICENSE).
