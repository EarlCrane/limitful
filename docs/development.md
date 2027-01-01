# Development

```sh
uv run pytest
```

The video is rebuilt as described in [assets/promo/README.md](../assets/promo/README.md).
The screenshots in the guide and on the website, and the link-preview image, are re-shot with
`node assets/make_shots.mjs`, after the video, since the preview is cut from its poster.

## Where the code is

All under `src/limitful/`.

- `cli.py` and `__main__.py`: the commands, and the entry point the login item uses.
- `protocol.py`: the wire format (protobuf-style messages over one BLE service).
  The computer only uses it to read the audio and button marks from the pages the phone sends; `mobile/` is tested against it.
- `usb.py`: `ble unpair` over the pendant's USB shell, the one thing the computer does to a pendant.
- `store.py`: the SQLite store: raw pages, recordings, lines, conversations,
  speakers, reminders, day recaps, deleted stretches and chats.
- `ogg.py`: a small Ogg Opus writer.
- `convert.py`: writing recordings out again as WAV or MP3, for another transcript system.
- `transcribe.py`: speech-to-text engines (local Whisper by default).
- `speech_model.py`: whether the Whisper model is downloaded yet, and how far along.
- `hosted.py`: hosted transcription with speaker labels (Deepgram).
- `scoring.py`: scoring a service's speaker labels against Limitless's.
- `speakers.py`: voice fingerprints for speaker labels.
- `digest.py`: titles, summaries, notes and reminders from a language model.
- `tasks.py`: the outbox of reminders for other task systems, and exporting it.
- `webhook.py`: the optional signed POSTs to one address of the owner's.
- `ask.py`: question answering over the transcripts, with citations.
- `phone.py`: linking devices: the one-time codes and sessions behind the second listener in `web.py`.
- `forget.py`: deleting a stretch for good: lines, notes, reminders and the audio.
- `mcp_server.py`: the same lookups, and a few more, offered to other apps over the Model
  Context Protocol, with four tools that act when started with `--allow-changes`.
- `events.py`: calendar events from a private .ics link, and which one a conversation was.
- `google_calendar.py`: the same events from Google Calendar, through Google's sign-in.
- `search.py`: search by meaning: the local model and its index.
- `upkeep.py`: long jobs the Lifelog can start and stop (re-timing, indexing).
- `config.py`: saved settings, including the API keys and the calendar link.
- `importer.py`: import of a Limitless data export.
- `demo.py`: the made-up data folder. `demo_filler.py` writes its long stretches, the talks and the visitors at the stand.
- `autostart.py`: the macOS login item.
- `web.py` and `web/index.html`: the web app. `Library.round` is what it does by itself every two minutes.

## The phone app

`mobile/` is an Expo (React Native) app, apart from the Python package. Its
logic is plain TypeScript with no device code in it, so it is tested here:

```sh
cd mobile && npm ci && npm run typecheck && npm test
```

- `src/pendant/protocol.ts`: the wire format again, matching `protocol.py`.
  `mobile/test/vectors.json` holds the two together: `tests/test_mobile_vectors.py`
  checks it is what the Python code produces, and the app's tests read it.
- `src/pendant/sync.ts`: one connection's download.
- `src/engine.ts`: pendant to phone to computer, and when the pendant may delete.
- `src/ble.ts`, `src/queue.ts`, `src/server.ts`: Bluetooth, the pages kept on
  the phone (SQLite), and the calls to the computer. These need a device.
- `src/service.ts`: when to sync, on screen or woken in the background, and
  the diary of what it did.
- `src/alerts.ts`: the notification booked ahead after every sync, shown only
  if no sync comes to move it on.
- `App.tsx` holds the settings and chooses between `src/Welcome.tsx` (setting up)
  and `src/Home.tsx`: four tabs (`Lifelog`, `Search`, `Asking`, `Reminders`), the
  pendant's bar above them (`Dock`), and the pages that open over them
  (`Pendant`, `Conversation`, `Days`, `Preferences`, `WebApp`). `src/brand.tsx`
  has the colours and the shared pieces.
- `src/words.ts` decides what the bar says, and `src/talks.ts` joins clips into
  conversations. Both are plain functions with tests.
- `src/useLibrary.ts` gives the pages this phone's recordings joined with the
  computer's text. `src/playback.ts` is the one player they share.
- `Engine.setRecording` pauses and resumes the pendant. Asked while it is away,
  the wish is kept and settled when it reconnects.
- `src/library.ts` indexes clips in SQLite. `src/audio.ts` unpacks pendant
  frames. `src/media.ts` decodes Opus, plays WAV and runs Whisper.
- `src/bundle.ts`, `src/ogg.ts` and `src/share.ts` export recordings.
  `src/demo.ts` adds the sample recordings, whose audio
  `scripts/make_demo.py` cuts from the promo video's.
- `modules/background-sync` is the Android foreground service that keeps
  Bluetooth and timers going off screen. `plugins/android.js` sets up signing
  and permissions when `expo prebuild` writes the native projects.
- `src/archive.ts` caches the web app's days, queues reminder changes and restores
  historical audio through authenticated GET requests to `/api/pages` with
  an `after` cursor. POST to the same path still uploads recordings.

The QR code on the Phone page holds `limitful://link?code=…&address=…`, with one
`address` for each way to reach the computer; `readOffer` in `src/server.ts` reads it.
The app swaps the code for a session at `/api/login` with `"token": true`, and then uses an
`Authorization: Bearer` header, `/api/adopt` (the token as a cookie for the web
view), `/api/pages` and `/api/pages/finish`, all in `web.py`.

Building and publishing a version: [phone-release.md](phone-release.md).

## The website

[limitful.ai](https://limitful.ai) is the single page in `site/`, published
to GitHub Pages by `.github/workflows/site.yml` on every push to main that
touches it. The video, poster and logos are borrowed from `assets/` when the
site is assembled, so nothing is kept twice. To look at it locally:

```sh
sh site/build.sh && open _site/index.html
```

The screenshots in `site/img/` are crops of the app showing `limitful demo`
data; take them again when the app's look changes.
