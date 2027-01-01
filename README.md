<p align="center"><img src="assets/banner.svg" width="560" alt="Limitful. Fine print: limits apply."></p>

# Limitful

An open-source replacement for the Limitless app, for people who want to keep
using their Limitless Pendant. It comes in two parts:

- **The phone app** looks after the pendant. It pairs with it, copies its
  recordings over Bluetooth, and keeps, plays, transcribes and searches them,
  offline. With your own Claude key it writes summaries and answers questions too.
- **The web app** is its companion on your computer. Everything the phone
  records is copied there by itself, transcribed with a larger model,
  summarised, and ready to search and ask about on a big screen. It is optional.

No Limitless account or server is involved.

Limitless ended its service on December 1, 2026 and deleted the data it held.
This project keeps the hardware working, and keeps the history you exported
before then usable.

<p align="center"><a href="assets/promo/limitful-app.mp4"><img src="assets/promo/poster.jpg" width="720" alt="The phone app beside the web app, both showing the same day. Opens the video."></a></p>

<p align="center">A 55-second tour, with music. The conversations in it are made up. <a href="assets/promo/limitful-app.mp4">Watch the video</a>.</p>

## What it does

On your phone ([iPhone and Android](docs/guide.md#the-phone-app), still experimental):

- **Runs the pendant**: pairs with it, syncs it over Bluetooth, pauses and
  resumes it, and shows its battery and how much room is left.
- **Works offline**: playback, search, reminders and, if you turn it on,
  transcription with Whisper. Or choose Deepgram, with your own key.
- **Summaries, recaps, suggested reminders and Ask**, written by Claude with your
  own key. Off until you add one. No computer needed.
- **Shares and exports** single recordings or whole months.

On your computer:

- **Everything from the phone**, copied over whenever the two can reach each
  other, and transcribed there with a larger Whisper model.
- **Lifelog**: each day as a list of conversations, with playback from
  any sentence, a calendar, and search by exact words or by meaning.
- **Summaries, recaps and reminders**, written by Claude or a local Ollama
  model. Off until you choose one.
- **Ask**: questions about what was said, answered with links to the lines
  behind the answer.
- **Imports your Limitless export**: transcripts, audio and reminders.
- **Takes other recordings**: drop any audio file on the page, or let it bring in the Voice Memos your Mac syncs from your iPhone.
- **Knows your calendar**: connect Google Calendar, or any calendar by its private link. Each conversation shows the meeting it was, and names come out spelled as the calendar spells them.
- **Works with other apps**: an MCP server lets an assistant such as Claude search and read your Lifelog, and, if you allow it, add and tick off reminders and rename conversations.

## Set it up

**1. The phone app.** [Build it](mobile/README.md) and open it near your
pendant. It is not in the app stores yet. **Pairing by the button erases the
pendant's audio.** If it is paired with something else, you can
[free it over USB](docs/pendant.md#moving-a-pendant-to-your-phone-without-erasing-it)
instead. While you are trying it out, choose **Keep audio on the pendant too**:
otherwise the phone may hold the only copy.

**2. The web app**, on a computer with Python 3.11+ and
[uv](https://docs.astral.sh/uv/):

```sh
git clone https://github.com/andreibondarev/limitful.git
cd limitful
uv sync
uv run limitful serve
```

Open http://localhost:4747. The setup guide shows a code; point your phone's
camera at it and the two are linked. The first recordings to arrive also fetch
the speech model, 1.6 GB, once.

No phone or pendant at hand? Look around with made-up conversations:

```sh
uv run limitful demo
uv run limitful serve --data-dir ~/Limitful-demo
```

## Commands

Most of what the web app does is also a command; `uv run limitful --help` lists them all.

```sh
uv run limitful serve              # the web app, which your phone syncs to
uv run limitful autostart on       # macOS: run it from login, no terminal needed
uv run limitful transcribe         # turn waiting audio into text
uv run limitful free-pendant       # over USB: let a paired pendant move to your phone
uv run limitful import export.zip  # bring in a Limitless data export
uv run limitful ask "what did the dentist say about the crown?"
uv run limitful stars              # moments marked with the pendant's button
```

## What leaves your computer or phone

Transcription, search and playback are local by default. The optional choices below can send data out:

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

Nothing outside the computer can reach the web app until you link a device to it. A linked
phone or browser can read and change the Lifelog, and the phone keeps a copy. The connection
between them is not encrypted by default. See
[Linking your phone](docs/guide.md#linking-your-phone) for HTTPS and Tailscale.

Keys you give the phone app stay in its keychain, or the Android equivalent, and go only to the company each is for.
On the computer, API keys, the calendar link and the Google sign-in are kept in `~/.config/limitful/config.json`, readable only by you.
Models are downloaded on first use from Hugging Face and GitHub.

## Status

Early. The web app runs daily on macOS. Not yet verified:

- The phone app over weeks of daily use. An earlier version of its Bluetooth
  side ran on one iPhone with one real pendant (firmware 1.1.20).
- The phone app's own summaries, Ask, Deepgram and transcription while charging, on a real phone.
- Android with a real pendant, and any other pendant.
- The web app on Linux and Windows.

## More

- [Using Limitful](docs/guide.md): every feature, option and environment variable.
- [The pendant](docs/pendant.md): buttons and lights, moving it to your phone without erasing it, hardware notes.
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
TitaNet-small from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and
[pyserial](https://github.com/pyserial/pyserial). The wordmark is set in
[Outfit](https://github.com/Outfitio/Outfit-Fonts) (SIL Open Font License).

Not affiliated with or endorsed by Limitless or Meta. [MIT licence](LICENSE).
