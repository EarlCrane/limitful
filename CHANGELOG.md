# Changelog

What changed in Limitful that you would notice, newest first. There are no
numbered releases yet, so changes are listed by the day they reached `main`.
To get them, pull and run `uv sync`. What is planned is in the
[roadmap](ROADMAP.md).

## 2026-12-11

- Open the Lifelog on your phone. Settings has a **Phone** section: choose a
  passcode, switch it on, and open the address it shows from a phone on the
  same Wi-Fi. Use Add to Home Screen to keep it like an app. It is off until
  you switch it on, and the computer still does the syncing and transcribing.
- The connection to the phone is not encrypted, so use it on a network you
  trust. See [On your phone](docs/guide.md#on-your-phone).
- On touch screens, small buttons are larger and the keyboard hint in the
  search box is gone.

## 2026-12-10

- Ask knows about your reminders. Ask "what did I promise Elena?" or "what is
  still on my to-do list?" and it looks through them, with what you did with
  each (kept, done or dismissed), as well as the transcripts.
- With that, Ask sends the reminders it looks at to the model you chose,
  Claude or Ollama, along with the lines it already read.

## 2026-12-09

- Choose the Claude model in Settings, from the latest ones your Anthropic
  account offers. It writes summaries, notes and recaps, and answers Ask.
- Choose the Ollama model from a list of what the server has, and set the
  server's address. Ask works with Ollama too.
- The app, guide and website say that Limitless has shut down.

## 2026-12-08

- Reminders has a **Clear all suggestions** button. It says how many will go
  and asks first. Cleared suggestions are not suggested again, and your to-do
  list is not touched.

## 2026-12-07

- Syncing shows how the download is going: pages and megabytes so far, the
  rate, and about how long is left, on the page and in `limitful sync`.

## 2026-12-06

- The calendar is put to use. Transcription is told the names of the people
  invited to the event that was on, so they come out spelled right. Summaries
  and notes are told which event was booked. Ask and the MCP server see the
  event beside each conversation.
- If you chose Deepgram or Claude, the event's name and the names invited now
  go to that service with the conversation. See
  [What leaves your computer](README.md#what-leaves-your-computer).

## 2026-12-05

- Settings has an **Integrations** section. Connect Google Calendar through
  Google's own sign-in, or any calendar by its private `.ics` link, and each
  conversation shows the event it overlaps, with who was invited.
- Google Calendar needs a client ID of your own for now; the guide has the
  steps.

## 2026-11-22

- Delete a conversation for good, or several at once: the audio, lines, notes
  and reminders go together.
- A **People** page: everyone you have named, and where each was heard.
- An MCP server (`limitful mcp`), so an assistant such as Claude can search and
  read your Lifelog.

## 2026-11-19

- Notes are one plain list, and what is still to do becomes reminders.
- The playback controls no longer run off the screen on a phone.

## 2026-11-18

- An open conversation shows its **Notes** or its **Transcript**.
- Search what one named person said.
- Rename a conversation from the day page.

## 2026-11-16

- The search box opens quick find, as ⌘K and `/` do.
- An open conversation's summary shows beside the day, and a day's reminders
  are acted on in the list beside it.
- Naming a speaker suggests people already named.
- Python 3.11 or newer is now required.

## 2026-11-15

- Add recordings made elsewhere: drop any audio file on the page, or let
  Limitful bring in the Voice Memos your Mac syncs from your iPhone.
- Quick find: ⌘K goes to a day or a page, finds lines by words and by meaning,
  or hands the question to Ask.
- A progress bar while recordings are added and transcribed.
- An import adds its lines to search by meaning by itself.
- The website, [limitful.ai](https://limitful.ai).

## 2026-11-14

- A calendar: a month at a time, days shaded by how much was said.
- Open conversations read as paragraphs, one per turn, with playable sentences.
- Search results show the matched words and the lines around them.
- Pair a plugged-in pendant without erasing it.
- Light and dark themes, and a layout that works on a phone.
- Ollama is checked when you choose it: that it is running and has the model.

## 2026-11-13

The first day, from an empty repository to the app:

- Sync the pendant over Bluetooth and transcribe locally with Whisper.
- The Lifelog web app: each day as conversations, with the audio behind every
  line.
- Summaries, reminders and a recap of each day, written by Claude or Ollama.
- **Ask**: questions answered from the transcripts, with links to the lines.
- Import a Limitless data export: conversations, transcripts, audio and
  reminders. Re-time imported lines against their audio.
- Search by meaning, running on your computer.
- Pendant controls: battery, storage, light, pause, pair and unpair.
- Opt-in transcription by Deepgram.
- A setup guide for the first run, a demo folder of made-up conversations, and
  starting at login on macOS.
- Automatic speaker labels were measured and turned off by default; the
  numbers are in [Experiments](docs/experiments.md).
