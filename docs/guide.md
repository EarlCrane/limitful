# Using Limitful

The [phone app](#the-phone-app) looks after the pendant. The web app, on your
computer, is its companion: everything the phone records is copied there. Most
of this guide is about the web app and its commands. The short version is in
the [README](../README.md).

## Where things are kept

Transcripts are written to `transcripts/<date>.md`, one timestamped line
per utterance, with each summarised conversation's title and summary above
its lines. Transcription uses Whisper (`large-v3-turbo`) locally; the model
is about 1.6 GB and downloads on first use. No audio leaves your computer,
unless you choose a hosted service (see [Experiments](experiments.md#speaker-labels-from-a-hosted-service-opt-in-measured-not-better)).

Recordings, transcripts and the database are stored in `~/Limitful` (change
it with `--data-dir` or the `LIMITFUL_DATA` environment variable). Settings
are kept apart, in `~/.config/limitful/config.json`, and downloaded models in
`~/.cache/limitful` and the Hugging Face cache. Audio lands in
`audio/<date>/<time>_<page>.ogg` (Ogg Opus, plays in VLC, ffmpeg and most browsers).
The raw pages from the pendant are kept in `pendant.db`, so audio can be
re-exported later with `uv run limitful export`.

To take the recordings to another transcript system, ask for copies in a
format it accepts. The app's own audio is not changed:

```sh
uv run limitful export --format wav                   # every recording, into ~/Limitful/export
uv run limitful export --format mp3 --out ~/Desktop/talks
uv run limitful export --since 2026-11-01 --until 2026-11-30 --format wav
```

Any of `--format`, `--out`, `--since` or `--until` asks for these copies
instead of the usual export. WAV is what nearly every system takes, MP3 keeps
the folder small, and OGG copies the files as they are. The copies keep the
`<date>/<time>_<page>` naming, so a file can be traced back to its day in
the Lifelog.

## Reading and listening

```sh
uv run limitful serve
```

Serves the Lifelog at http://localhost:4747 (another port with `--port` or
the `PORT` environment variable); open that address in a browser. The page
only answers on your own machine until you [link a device](#linking-your-phone).

**A day.** Each day is a list of its conversations, with time, title and a bar
for how long each ran, under headings for night, morning, afternoon and evening.
Stray words with no conversation around them fold into one quiet row. On a
wide screen the day's recap, its open reminders and the named people heard
that day sit beside the list.

**The strip.** Above the list, a strip shows when speech happened, with a pin
where each open reminder came up. Pointing at a conversation lights up its
stretch of the strip, and pointing at the strip names the conversation there.
Click the strip to jump to that moment; click a pin to go to the line.

**Starred moments.** A quick press of the pendant's button marks a moment.
After the next sync it shows as a star on the strip, on its conversation, and
on the line said as you pressed, or the next one (the last one, if nothing
followed); the lines around it are shaded. The pendant also records a second
kind of mark that is not yet understood; it shows as a star too. The words run from 5 seconds before to 20 seconds after, longer while
the talking carries on, up to a minute. A star can arrive before its words and
appears on them once they are transcribed. **Starred only**, above a day's
conversations, hides the rest. **Starred** in the list of places (or the `s`
key) lists them, newest first, with what was said; click one to hear it.
Stars during a pause are not kept, and deleting a conversation deletes its
stars. For audio synced before stars were kept, run this once; it is safe to
run again:

```sh
uv run limitful stars --rescan
```

`uv run limitful stars` lists them in the terminal, with `--since 2026-11-09`
to narrow it and `--json` for every field the pendant sent. What the pendant
records for a press was worked out by watching one, so treat the list as a best
guess: see [The pendant](pendant.md#marks-in-the-stored-pages).

**A conversation.** Open one and it shows its **Notes**: what it came to, and
an outline of what it covered, each topic opening the transcript where it
begins. Switch to **Transcript** to read it all, under its section headings,
each speaker's turn set as a paragraph in that speaker's colour; the side you
choose is where the next conversation opens. A conversation with no notes
opens on its transcript. Notes proper are a few sentences on what a
conversation came to, the most important first, each with the moment it was
said, and what is still to be done is suggested as reminders. For now they
are written a day at a time with `limitful notes 2026-11-09`, which sends
those conversations to the summary provider you chose. While you read the transcript its summary takes the
recap's place beside it, above the day's reminders, which are kept, dismissed
or ticked off right there. Click a
speaker's name to say who it is; people you have already named are suggested
as you type. The pencil beside the title renames the conversation. Click any sentence to hear it; playback
carries on through the conversation, with a timeline to jump around in. The
title stays in view as you scroll, and the whole thing can be copied as
Markdown.

**Getting around.** The places are listed down the left: Lifelog, Starred, Ask, People
and Reminders. At the foot are Settings and a card for your phone, which says when it
last synced and opens the Phone page. On a narrow screen they are tabs
along the top. On a day, the arrows beside its date step
through the days with recordings, and Calendar between them opens a calendar, each day shaded
by how much was said, with its recap shown as you point at it. The search box
opens quick find (below); its "Search everything" row lists every hit across
all days, each with the words marked, the line before and
after, and the conversation it is from.

**Deleting.** "Delete…" on an open conversation, or on a short moment, asks
once and then removes it for good: the lines, the title, notes and reminders,
its entries in search, and the audio. A recording that runs past the
conversation has that part replaced with silence, so the rest keeps its
timing. What is deleted stays deleted: the phone sending the same audio
again does not bring it back. The phone keeps its own copy until you delete it there. There is no undo, and it is refused while something else is
running. To delete several at once, click **Select** above the day's
conversations, tick the ones to go (the box on a row of short moments ticks
all of them), then **Delete…**. It asks once for the lot. Choosing is for one
day at a time and ends when you leave the day or click **Done**.

**People.** The People button lists everyone you have named, most recently
heard first, with how many conversations and days each was heard in and how
long they spoke. Open a person for those conversations, or to search what
they said. Only lines that carry the name are counted, and a name given in
one recording does not yet carry to that voice elsewhere, so the figures are
floors.

**Speaker turns (experimental).** With a learned voice, each line is normally
judged on its own, so a line where two people talk goes to one of them. Turn on
"Split lines by speaker turns" in Settings, Voices, to find where the voice
changes in each new recording and judge each stretch as a whole. It runs on
this computer and downloads one more model, about 7 MB, the first time. From a
terminal, `limitful speakers --turns on` does the same, `--older` also splits
the recordings already there (slow), and `--turns off` stops it; labels already
given stay.

**Quick find.** Click the search box, or press ⌘K (Ctrl+K on Linux and Windows) or `/` anywhere, for one box
that goes places. Type a date ("yesterday", "12 nov", "thursday", "march
2025") to open that day, the start of "reminders", "starred", "ask", "phone" or "settings" to go
there, or any words to see the first lines that contain them, with lines
close in meaning underneath if that index is built. Arrow keys move, Enter
opens, and the last row hands what you typed to Ask as a question, unsent.

**What one person said.** Start a search with `from:` and the name of someone
you have named, as in `from:elena pilot` or `from:"Elena Ruiz" pilot`, to see
only their lines; `from:elena` alone lists everything they said. Typing a
name in quick find offers the same. The "Said by" chip above the results
takes the filter off. It finds only lines tagged with that name, and a name
given in one recording does not yet carry to that voice elsewhere.

**Appearance.** Light or dark follows your computer, or choose one under
Settings, Appearance. The layout adapts to a phone-sized window.

Recordings are Ogg Opus, which Chrome and Firefox play; older versions of
Safari do not.

## Transcription

Recordings from the pendant are turned into text by one of three engines.
Choose under Settings, Transcription; conversations imported from Limitless
keep the transcript they came with.

- **On this computer** (the default): Whisper, running here with
  [faster-whisper](https://github.com/SYSTRAN/faster-whisper). No audio leaves
  the computer. The speech model (about 1.6 GB) downloads the first time it is
  used. It cannot tell speakers apart.
- **Deepgram**: a hosted service that adds Speaker 1, Speaker 2 to each
  conversation. The audio of every new recording is sent to Deepgram and billed
  to your Deepgram account. In our measurements its speaker labels were no
  better than guessing; see [Experiments](experiments.md).
- **Whisper server**: a Whisper server of your own, such as a GPU machine on
  your network, so a laptop does not have to do the work. Any server that
  speaks the OpenAI audio API will do (faster-whisper-server,
  Speaches, whisper.cpp's server, or OpenAI itself). Enter three things:
  - **Server address**, ending in `/v1`, for example `http://<SERVERIP>:8000/v1`.
    Limitful adds `/audio/transcriptions` to it.
  - **Model**, `large-v3` unless you change it. Use the name your server
    lists; OpenAI's own service needs `whisper-1`.
  - **Key**, only if the server asks for one. It is kept in
    `~/.config/limitful/config.json` like the other keys, readable only by you;
    Settings shows only its last four characters, and it is sent only to that
    server. An `http://` address is not encrypted, so use one only on a network
    you trust, such as your own or [Tailscale](https://tailscale.com).

  Each recording is sent as a file and comes back with the time each sentence
  begins, so playing from a sentence, search and speaker labels work as they do
  with local Whisper. Like local Whisper it cannot tell speakers apart. When
  you save, Limitful asks the server which models it has and shows a plain
  message if it cannot be reached, does not accept the key, or lacks the model;
  nothing is saved until that passes.

  **If the server is out of reach** (it is switched off, the network is down, it
  is overloaded or it answers too slowly), the recording is transcribed on this
  computer with local Whisper, provided its speech model is already downloaded.
  A fallback never starts a 1.6 GB download. Without that model the recording
  stays on the list of audio waiting to be transcribed and is tried again at the
  next sync, with the reason shown. Audio is never dropped. The server is asked
  again every few minutes, and used as soon as it answers. The log says which
  engine did the work, and the engine is kept with each recording. A server
  that refuses the request, with a wrong key or a model it does not have, is
  not treated as an outage: the error is shown so that the setting can be fixed.

The command line follows the saved choice. `uv run limitful transcribe --engine
external` (or `LIMITFUL_TRANSCRIBER=external`) uses the Whisper server for one
run, and `--language en` is passed on to it.

## Summaries and reminders

Recordings are grouped into conversations (five minutes of silence ends one).
A language model can then give each a title and a short summary, and suggest
reminders for things someone said they would do. This is off until you choose
what writes them, under Settings, Summaries:

- **Claude**: paste an Anthropic API key, or leave the field empty to use the
  `ANTHROPIC_API_KEY` environment variable or an `ant auth login` sign-in.
  The text of each conversation is sent to Anthropic; audio is not. Settings
  lets you pick which of the latest Claude models writes them and answers Ask; smaller models
  cost less.
- **Ollama**: a model served by Ollama (`llama3.1` at
  `http://localhost:11434` by default). Settings lets you pick from the models
  that server has and enter another server URL; it checks that the server is running and has the model before
  saving the choice. Conversation text is sent to that server, so a remote
  Ollama server receives it. Run `ollama pull <model>` first. Tried on the
  made-up demo conversations, it took about seven seconds each and wrote
  usable titles and summaries, but suggested three times as many reminders as
  Claude and got some details wrong.

New conversations are summarised as they arrive. `uv run limitful digest`
does it by hand, and `--redo` writes them again for conversations recorded
from the pendant. Imported conversations keep Limitless's titles and are not
summarised.

Each day also gets a recap at the top of its page: one sentence on what the
day was about, then its main threads. It is written from the titles and
summaries of that day's conversations, not from the transcripts, once the day
is over and it has at least two summarised conversations. For today, or for
days imported from Limitless, click "Write a recap of this day"; imported days
are not sent anywhere until you do. `uv run limitful digest --days` writes a
recap for every finished day that lacks one, imported history included.

The Reminders page shows suggestions grouped by day, each with a link that
plays the moment it came up. Keep one and it moves to your to-do list; tick it
off when it is done.

A recap always covers the day's starred moments. Under its headline, **Starred
moments** lists one entry per star: the time (click it to go to the line), a
sentence on what was starred, and "To do" or "Important" when that can be told.
If the model leaves a star out, the words around it are shown instead. A star
that syncs after the recap was written, or whose words are transcribed later,
has the recap written again with the next summaries. A day without stars shows
nothing extra, and, as before, a day needs two summarised conversations to have
a recap at all.

## Ask

| Ask, with links to the lines behind the answer | Reminders, found in what was said |
|---|---|
| <img src="../assets/screenshots/ask.png" alt="A question answered with citations"> | <img src="../assets/screenshots/reminders.png" alt="Suggested reminders beside a to-do list"> |

The conversations in these pictures are made up.

The Ask page answers questions such as "what did the dentist say about the
crown?" by searching and reading your transcripts. It also looks through your
reminders, with what you did with each, for questions such as "what did I
promise Elena?" or "what is still on my to-do list?". Answers cite the lines they
rest on, and each citation opens that line. Chats are saved. From the command
line: `uv run limitful ask "..."`.

Ask uses the model chosen under Settings, Summaries, Claude or Ollama. Your
questions, the earlier messages of that chat and whatever the model reads to
answer (search hits, conversation titles, whole conversations, reminders) go to that
model: to Anthropic for Claude, or to the Ollama server named in Settings,
which may be this computer or another machine on your network. With Ollama,
pick a model that supports tool calling (such as gpt-oss, qwen3 or llama3.1);
a model that cannot call tools is given the best search hits up front and
answers once. A model with a long context length set in its Modelfile
(num_ctx) reads more before it answers.

## Bringing your Limitless history

Limitless shut down on December 1, 2026 and deleted its copy of your history.
If you requested a data export before then, import the zip from Settings,
Import, or with:

```sh
uv run limitful import data-export.zip
```

Transcripts, section headings, audio and reminders are imported, and
importing the same export twice adds nothing. Speakers keep Limitless's
"Speaker 1", "Speaker 2" within each conversation. Chats in the export are not
imported yet.

## Adding other recordings

Audio recorded somewhere else, such as a Voice Memo from your phone, can join
the Lifelog. Drop the files anywhere on the page, choose them in Settings
under Import, or run:

```sh
uv run limitful add "New Recording.m4a"
uv run limitful transcribe
```

To get a Voice Memo onto the computer, share it from the phone by AirDrop, or
drag it out of the Voice Memos app on a Mac. `.m4a`, `.mp3`, `.wav` and most
other kinds of audio are read. Each recording is kept as Ogg Opus beside the
pendant's audio and transcribed the same way, by whichever engine
you chose under [Transcription](#transcription). Adding the same file twice adds nothing.

A recording is filed at the moment it began. That is read from a date and time
in the file's name (`20261114 093012.m4a`), then from the date written inside
the file, then from when the file was last changed. A file that has been
edited or copied by another app can carry the wrong date. Settings, Import
lists every recording you added: **Change time** moves one, with its lines and
summary, and **Remove** deletes its audio and lines from Limitful (never the
original).

### Voice Memos on a Mac

On a Mac signed in to the same Apple account as your iPhone, the Voice Memos
app keeps a copy of every memo. Limitful can read that copy, so a memo
recorded on the phone appears in the Lifelog within minutes, with its title
and exact time. Turn it on in Settings, Import, **Bring in Voice Memos**, or
run it once with:

```sh
uv run limitful voice-memos --since 2026-11-01
uv run limitful transcribe
```

- Only memos recorded after you turn it on are brought in, unless you choose
  to bring in older ones too.
- Nothing is fetched from Apple, and the Voice Memos library is only read.
  Memos in Recently Deleted are skipped, and one you remove in Limitful does
  not come back.
- macOS guards that folder. Limitful needs **Full Disk Access**: System
  Settings, Privacy & Security, Full Disk Access, then add the program that
  Settings names (the Python that runs Limitful) and reopen Limitful. That
  lets the program read any file you can, so it is your call.
- Voice Memos must be turned on under System Settings, your name, iCloud, on
  both devices. Apple does not document this folder and has moved it before;
  if a macOS update breaks it, dropping files still works.

Lines in a Limitless transcript usually sit about a second away from where
they are heard. `uv run limitful retime` listens to the imported audio with Whisper
and moves each line to where its words are; `--minutes 60` does it in
stages and `--undo` puts everything back. It takes roughly a fifth of the
audio's length on a laptop CPU, and nearer a third when the laptop is busy.

The same job runs from Settings, under **Timing of imported lines**, which
shows how many recordings and hours are left. Progress shows at the top of the
page, the page stays usable, and nothing else (transcribing, an import) can start
until it finishes. **Stop** lets the recording in hand finish, then stops;
starting again carries on with the rest.

## Calendar

Connect a calendar and each conversation shows the event it overlaps: its
name, the time it was booked for, who was invited and where. There are two
ways in, under Settings, Integrations, and both can be on at once.

### Google Calendar

You sign in on Google's own page and allow Limitful to read your calendars.
It covers your main calendar and the others ticked in Google Calendar, and
leaves out invitations you declined. Google asks every app for a client ID;
you make your own, once, so nothing passes through anyone else's servers:

1. Create a project at <https://console.cloud.google.com/projectcreate>.
2. Enable the Google Calendar API for it:
   <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com>.
3. Open Google Auth Platform, <https://console.cloud.google.com/auth/overview>,
   and press Get started. App name: Limitful. Audience: External.
4. Under Audience, press **Publish app**. Left in "Testing", Google ends the
   sign-in after seven days.
5. Under Clients, create a client of the type **Desktop app**, and copy its
   client ID and client secret into Settings.
6. Press **Connect Google Calendar**. Google warns that it has not verified
   the app, because it is your own: choose Advanced, then "Go to Limitful",
   and tick both calendar boxes.

Limitful asks for two read-only permissions: the list of your calendars, and
their events. The sign-in, client ID and secret are kept in the settings file
and never shown on the page. **Disconnect** tells Google to end the access
and forgets all of it.

### Any calendar, by its link

Paste the calendar's private `.ics` link:

- **Google Calendar**: Settings, the calendar under "Settings for my
  calendars", Integrate calendar, "Secret address in iCal format".
- **iCloud**: share the calendar as a Public Calendar and copy its link.
- **Outlook**: Settings, Calendar, Shared calendars, Publish a calendar, then
  copy the ICS link.

### What the calendar is used for

- Each conversation shows the event it overlaps.
- **Transcription** is told the names of the people invited and the event's
  title, so they come out spelled right. This applies to recordings
  transcribed from then on.
- **Summaries and notes** are told which event was booked, to recognise the
  meeting and spell names. They are told to go by the transcript when the two
  disagree.
- **Ask and the MCP server** see the event beside each conversation, so "the
  budget review" finds the right one.

With local Whisper and Ollama none of this leaves your computer. If you chose
Deepgram or Claude, the event's name and the names invited are sent to that
service with the conversation. Email addresses are not used as name hints.

### How it behaves

- Anyone holding a calendar link can read the calendar, so it is kept like an API
  key: in the settings file, sent only to the calendar's own address, and
  never shown on the page again.
- Calendars are only read. Events since your first recording are copied
  into the data folder and replaced every half hour or
  when you press **Check now**. Disconnecting deletes the copy.
- A conversation takes the event it shares the most time with, as long as
  that is at least a minute and half of the shorter of the two. All-day and
  cancelled events are left out.
- The Mac's own Calendar app is not read: macOS only lets a packaged app ask
  for that, and Limitful runs as a plain program.

## Search by meaning

The search box and Ask match words exactly. Search by meaning also finds lines
that say the same thing in other words: asking about a "massage for the lymph
system" finds the talk about lymphatic drainage. It is off until you set it
up, in Settings under **Search by meaning** or with:

```sh
uv run limitful index                       # build it, or add what is new
uv run limitful index --find "heat cabin"   # try it from the terminal
uv run limitful index --remove              # delete it; transcripts are untouched
```

It runs on this computer. A small model (34 MB, downloaded once and checked
against a pinned checksum) turns each line, together with the two lines either
side of it, into a list of numbers; these are kept in `search.db` next to
`pendant.db`, 26 MB for 31,750 lines. Building it for those lines took 9
minutes on one run and 23 on another, on a laptop busy with other work both
times; a search then takes about a fiftieth of a second. It can be stopped and carries
on where it left off, and once it exists new lines are added as they are
transcribed or imported. A big import takes a few minutes to add; in the app
it shows as a job at the top of the page and can be stopped.

Once the index exists:

- **Ask** gets a second way to look things up and is told when to use it.
- **A full search** lists exact matches first, exactly as before, and under
  them up to eight moments that are close in meaning.

How well it works was measured: see [Experiments](experiments.md#search-by-meaning).

## Linking your phone

The web app never talks to the pendant. Your phone does, and copies what it
records to the web app whenever it can reach it. Link the two once:

1. On the computer, open **Phone** and choose **Link your phone**. A QR code
   appears.
2. With the phone on the same Wi-Fi, point its camera at the code. Limitful
   opens and shows the computer's address.
3. Choose **Link and sync**.

Without the camera: in the phone app open **Settings → Web app** and
type the address and the eight digits shown beside the QR code.

**Another browser**, on a tablet or a second computer, is linked the same way:
choose **Link another device**, open the address shown there and type the
code. The page adapts to a small screen, and Add to Home Screen in the
browser's menu keeps it like an app.

The **Phone** page then shows when the phone last synced, how it found the
pendant's battery and storage, how far the recordings here reach, and every
linked device, each with an **Unlink** button.

What to know:

- **Nothing is open until you ask for a code.** The computer answers other
  devices only while a code is waiting or something is linked. Unlink the last
  device and it stops.
- **A code works once, for ten minutes.** Five wrong codes in five minutes
  stop all linking for five minutes. A device unused for 90 days has to be
  linked again.
- **A linked device can do what you can do at the computer**: read, search,
  play, ask, rename, delete. It cannot link other devices, or change
  start-at-login or the Google sign-in; those stay on the computer.
- **The connection is not encrypted.** On your home Wi-Fi that means other
  devices on it could, with effort, read what passes. Do not link anything on
  shared or public Wi-Fi.
- The address uses the port one above the web app's own (4748 for the usual
  4747). If your computer's address on the network changes, link the phone
  again.

If the phone cannot reach the computer:

- Both must be on the same Wi-Fi, not mobile data. Guest networks, and some
  routers' "client isolation", keep devices apart.
- The computer's firewall must let Python accept incoming connections. On
  macOS, System Settings, Network, Firewall, Options: allow the `python` entry,
  or answer Allow when macOS asks as you make a code.
- A VPN on the computer can make it show an address the phone cannot reach.
  Turn it off, or type the computer's Wi-Fi address from its network settings
  with the same port.
- With a code waiting, `http://localhost:4748` on the computer itself should
  show the linking page.

**Away from home**, a private network such as Tailscale reaches the computer
without opening anything to the internet, and encrypts the connection. With
Tailscale on the computer, the QR code holds its Tailscale address as well, and
the phone uses that one if it can. Do not forward the port on your router.

**HTTPS.** Start Limitful with `LIMITFUL_PHONE_CERT` set to the PEM
certificate chain and `LIMITFUL_PHONE_KEY` to its private key, and
`LIMITFUL_PHONE_HOST` to the hostname on the certificate. Use a certificate
the phone trusts, and check that the address shown starts with `https://`. If
either file is missing or invalid, the web app stays closed to other devices.

## The phone app

Experimental. [Build it for iPhone or Android](../mobile/README.md). A computer is
optional after installation. The earlier Bluetooth client ran on one real
iPhone and pendant. The new library, playback and transcription have been
exercised on an iPhone simulator and an Android emulator with sample recordings. Test with expendable
recordings before relying on it.

- **The pendant talks to one device.** While it is paired with a computer or
  another phone, it refuses this one. Make it forget first, with a USB cable
  (see [Moving a pendant](pendant.md#moving-a-pendant-to-your-phone-without-erasing-it)).
  Then choose **Connect my pendant**, **Pair**, and accept when the phone asks.
- **Choose where audio stays.** With **Phone and web app**, the pendant holds
  its copy until your computer has one too. Until you link the web app nothing
  is cleared, so the pendant can fill up. With **Phone only** it clears its copy
  once the phone has saved it, and losing the phone or deleting the app loses
  everything. Change this later under **Settings → When the pendant clears audio**.
- **Is it connected?** The bar above the tabs says so on every main page. A green
  light and **Connected** mean the phone holds a connection right now. If not, the
  whole bar turns gold, says **Not connected** and offers **Connect**. The ring
  is the battery. Tap the bar for the pendant's own page: battery, room left,
  what is still to copy, its light, **Mark this**, **Pause** and **Sync now**.
- **Pause** stops the pendant itself, as holding its button for two seconds
  does. The app says Paused only once the pendant confirms it. Choose under
  **Resume by itself** when it starts again: that happens on time while the app
  is running and the pendant is in reach; if the phone has put the app to
  sleep, a notification asks you to open it.
- **Pausing while it is out of reach.** The pendant goes on recording until it
  reconnects. The app then pauses it and deletes what it recorded in between
  from the phone, without sending that to the computer. If it stays away for
  more than 12 hours the request is dropped and the audio is kept.
- **Not tried with a real pendant yet:** the app's Pause and Resume, the timed
  pause and the light. The commands to stop and start recording were tried on one
  pendant (firmware 1.1.20) from a computer; the app has so far only been run
  against a simulated one.
- **Read the day.** Lifelog lists the day's conversations, newest first, under a
  chart of when they were. Five minutes of silence ends a conversation. Tap the
  day's name for a calendar.
- **Listen and read.** Open a conversation to read it and play it. Tap a line to
  hear it from there, or the waveform to jump. Rename a conversation, or delete
  its audio, under the three dots. Sound carries on with the screen locked.
- **Speech into text**, under Settings, has three choices.
  - **On this phone** downloads a Whisper model from Hugging Face (190 MB on
    iPhone, 60 MB on Android) and checks the file. No audio leaves the phone. It
    works while the app is open, and while the phone charges: an iPhone chooses
    when, usually overnight, and Android needs **Sync in the background** on.
  - **Deepgram** is faster and more accurate, and gets the audio of your
    recordings. Paste a key from [console.deepgram.com](https://console.deepgram.com/signup).
    Limitful asks Deepgram not to train on it. Deepgram's list price was about
    $0.26 to $0.29 for an hour of audio in December 2026. Opting out of training
    can cost a discount, so check your first bill: it may be about double that.
  - **Off** leaves recordings as sound, or to your computer if one is linked.
- **Summaries and answers**, under Settings, needs a key from
  [platform.claude.com](https://platform.claude.com/settings/keys). Claude then
  writes a title, a summary and suggested reminders for each conversation of the
  last seven days once it has been over for five minutes, and a recap of each day that
  is over. For an older conversation, open it and tap **Summarise**. The text of
  your conversations and your questions go to Anthropic, never the audio, and
  Anthropic charges your account. You can choose the model there.
- **No speaker names.** What the phone transcribes does not say who
  was talking. The web app does that.
- **With both a Claude key and the web app linked**, the computer goes on writing
  its own summaries, and the phone writes only what has had none for a day.
  The phone answers questions itself, so the computer need not be on.
- **Mark a moment**, from the pendant's page as it happens or while listening
  back. Marks show in the Lifelog and beside the line. They stay on this phone.
- **Search** looks through names and transcripts on the phone as you type.
  Its first row hands what you typed to Ask.
- **Ask** answers questions about what was said, and links to the moments it
  used. Ask a follow-up in the same chat; the clock opens earlier chats, which
  are kept on this phone. The line under the title says who answers: Claude from
  this phone if it has a key, or else the linked computer. Claude looks through
  the text on the phone and sees what it finds. The computer keeps its own copy
  of what it answered, on its Ask page. If the computer cannot be reached, or
  goes quiet for two minutes, the app says so. Deleting a recording's audio also
  deletes the answers that link to it.
- **Reminders** holds the ones you add and, with a Claude key or the web app linked, the ones
  it heard. Tap where one came from to hear it.
- **Share and export.** Share a conversation's audio or transcript from its own
  page. **Settings → Export** makes a zip for each month, with
  the pendant's own audio, a transcript for each day and your reminders. Do
  this now and then if the phone holds your only copy.
- **Erase the pendant**, under Settings, deletes the audio stored on the
  pendant. Recordings on the phone and computer stay, and the pendant stays
  paired and goes on recording. If some of it is not on the phone yet, **Copy it
  first** brings it over; **Erase without copying** loses it for good. Hold the
  button for two seconds to erase. The app says the pendant is empty only once
  the pendant confirms it. **This has not been tried with a real pendant.** It
  uses the command that clears audio after a sync; whether the pendant
  overwrites the audio at once or only frees the space is not known, so do not
  rely on it before giving the pendant away.
- **Light or dark** follows your phone, or choose one under **Settings → Theme**.
- **Erase this phone**, under Settings, removes recordings,
  transcripts, summaries, reminders, chats, the speech model, your keys and the link to the web app.
  Copies on the pendant and computer stay.
- **No pendant yet?** Choose **Try it with sample recordings** on the
  first screen. **Set up** in the bar removes them.
- **Link the web app** under **Settings → Web app**, or with the camera (see
  [Linking your phone](#linking-your-phone)). This sends everything waiting,
  and from then on the pendant keeps its copy until the computer has
  received it. What was sent also stays on the phone. The computer
  applies its own transcription and summary settings, and its titles,
  summaries, names and reminders are saved on the phone for offline reading.
  Check off a reminder offline and the change is sent
  later, as long as the phone stays linked. Renaming the computer's
  conversations and asking it questions need a connection.
- **Older audio.** Linking also downloads earlier dated pendant audio
  in batches while the app is open and more than 1 GiB is free. Turn this
  off on the Web app page. Imported files remain on the computer.
- **Separate copies.** Disconnecting keeps the phone's recordings. A deletion
  on the computer does not erase the phone's copies. Deleting a conversation's
  audio on the phone also stops it being downloaded again.
  Delete the computer's copies separately. A transfer already underway can
  still finish.
- **Tell me when syncing stops** sends a notification if nothing has come from
  the pendant for four hours, or it has under four hours of room left. One
  that would come between 10 at night and 8 in the morning waits until 8:30.
- **Syncing with the app off screen (iPhone).** The app keeps its connection
  to the pendant and asks the phone to wake it when the pendant comes back in
  reach or its battery level moves; it then syncs, at most every five
  minutes. The phone has been seen to start the app this way, but how often
  it syncs over a day with the phone locked has not been measured. Swiping
  the app away in the app switcher stops it until you open it again. Open
  **Settings → Sync history** to see when it last synced and why.
- **Syncing with the app off screen (Android).** The app stays connected and
  shows a notification while it does. Turn it off with **Sync in the
  background**. Some makers' phones stop apps anyway: if syncing halts, set
  Limitful's battery use to unrestricted in Android's settings. **This has not
  been tried with a real pendant.**
- **Sync as you talk (experimental)** adds a third reason to wake: the pendant
  tells the phone whenever it hears something. It still records to its own
  storage. What this costs the pendant's battery has not been measured.
- A newly installed app starts unlinked, even if an earlier install was linked.

### When the pendant does not connect

1. Bring it within a metre or two of the phone and check it has charge.
2. Check that Bluetooth is on, and that Limitful may use it in the phone's
   settings.
3. Tap **Connect** in the gold bar.
4. If it has been paired with a computer or another phone since, it refuses
   this one until it [forgets the other](pendant.md#moving-a-pendant-to-your-phone-without-erasing-it).
   Do not hold its button to pair: that erases what is on it.
5. **Settings → Sync history** shows what the app last tried and why it stopped.

The pendant goes on recording while it is away, unless it was paused, and its
audio is copied when it reconnects.

## Using it from other apps (MCP)

Limitful can serve the Lifelog to an assistant over the Model Context
Protocol, so that Claude Desktop, Claude Code, Cursor or any other MCP client
can answer from what was said. Print the settings for your Lifelog:

```
uv run limitful mcp --config
```

and paste the result into the app's MCP settings (in Claude Desktop:
Settings, Developer, Edit Config). In Claude Code, the same thing is:

```
claude mcp add limitful -- /path/to/limitful/.venv/bin/python3 -m limitful mcp
```

with the path that `--config` printed. The app starts the server itself when
it needs it; the Lifelog page does not have to be open.

The assistant gets nine tools, and every one only reads:

| Tool | What it answers |
|---|---|
| `limitful_overview` | What the Lifelog holds, and the most recent days |
| `limitful_get_day` | A day's recap and starred moments, conversations with their notes, and open reminders |
| `limitful_list_conversations` | The conversations in a range of dates |
| `limitful_read_conversation` | A conversation's transcript, 250 lines at a time |
| `limitful_search_lines` | Lines containing given words or names |
| `limitful_search_meaning` | Moments about a subject, once that index is built |
| `limitful_list_reminders` | Reminders, open or otherwise |
| `limitful_list_people` | The people you have named |
| `limitful_list_stars` | The moments you marked with the pendant's button, with what was said |
| `limitful_list_task_candidates` | Reminders not yet in a given task system |

Whatever a tool returns goes to the app that asked and
on to the model that app uses, so connect only apps you would hand your
transcripts to. A hosted assistant sees every line it reads.

**Letting it act.** As set up above, nothing is changed through it. To let
the assistant add, link, keep, finish or dismiss a reminder and rename a
conversation, add `--allow-changes`:

```
uv run limitful mcp --config --allow-changes
```

That adds four tools, `limitful_add_reminder`, `limitful_link_reminder`,
`limitful_set_reminder` and `limitful_rename_conversation`. None can delete
anything: a status or title can be changed back, and an added reminder can be
dismissed. The
assistant is told to change things only when you ask. A transcript is still
text a model reads, so keep the app's own confirmation for these tools
switched on if it has one.

## Sending tasks to other tools

Limitful has no client for Jira, Google Tasks or any other service, and keeps
none of their passwords or tokens. It offers an **outbox** that another program
(an assistant over MCP, or a script) reads, files the tasks from, and reports
back to.

**What waits there.** A reminder you have kept, and one still "suggested" that
came from a star or from your assistant. Finished and dismissed ones do not.
Each starred moment becomes a kept reminder once its words are transcribed, so
pressing the button is enough. A star with nothing said around it becomes
"Starred moment at 10:51 on 2026-12-04". Two marks within a
minute of each other over the same words make one reminder.

**The contract.**

```
GET  /api/tasks/outbox?system=jira            everything not yet in "jira"
GET  /api/tasks/outbox?system=jira&since=41   only what became a task after cursor 41
POST /api/reminders/<id>/link                 {"system": "jira", "key": "PER-312", "url": "https://..."}
POST /api/reminders                           {"text": "Call the plumber"}
```

POSTs are sent as `application/json`. The outbox answers
`{"system", "items", "cursor"}`, up to 100 items (`limit=` up to 500). Each item
has `idempotency_key` (`limitful:reminder:<id>`, never changed or reused),
`id`, `cursor`, `text`, `status`, `source` (`conversation`, `star`, `agent` or
`manual`), `conversation_id`, `conversation_title`, `line_id`, `line_time`,
`star_time`, `context` (the lines around it), `due` and `person`. The last two
are empty unless the words give a full calendar date, or name exactly one person
you have named in Limitful.

- **Linking is the acknowledgement.** A linked reminder leaves that system's
  outbox and stays in the others'. Linking again with the same key changes
  nothing.
- **Delivery is at least once.** Before creating a task, look for its
  `idempotency_key` in the other system, for example in a label or the
  description.
- **The cursor is a shortcut, not the record.** Read without `since` now and
  then, so that anything you read but failed to file comes round again.
- **The first read includes the backlog:** every star and every reminder you
  had already kept, imported ones too. To start from now instead, read once
  without filing anything, note the largest cursor (ask with `limit=500`, and
  carry on from each answer's cursor until it is empty), and use it as `since`.

**Over MCP** the same is `limitful_list_task_candidates`, then
`limitful_link_reminder` and, to add one, `limitful_add_reminder`. The last two
change the Lifelog, so they are only there with `--allow-changes`.

**As a file:**

```sh
uv run limitful tasks export --system jira --format csv --out tasks.csv
```

`--format` is `json` (the outbox answer), `csv` or `ics` (iCalendar to-dos).
Exporting marks nothing as sent.

**Webhook (optional).** In Settings, Integrations, give an address, a secret of
at least 16 characters, and choose "a reminder is kept" or "a starred moment
becomes a reminder". Both send the task's words and the lines around it to that
address, and nowhere else: redirects are not followed and no proxy is used.
Nothing from before you turned it on is sent. Each POST carries
`{"event", "event_id", "idempotency_key", "created_ms", "task"}` and the headers
`X-Limitful-Timestamp` and `X-Limitful-Signature`, which is `sha256=` followed
by the HMAC-SHA256, with your secret, of the timestamp, a full stop and the body
exactly as sent. Failed sends are retried, waiting longer each time, and given
up after twelve tries. With both events on, a starred moment is sent twice,
once as each, with the same `idempotency_key`: dedupe on that, as for the
outbox. Sending happens only while `limitful serve` is running. It can be set up only on the computer itself, not
from a phone.

A possible next step, not built: reading a task's status back through its link,
to mark the reminder done.

## Running in the background

If you are upgrading from a release where the computer synced the pendant by
Bluetooth, the phone now does that job. Follow [Moving a pendant to your phone
without erasing it](pendant.md#moving-a-pendant-to-your-phone-without-erasing-it),
then [link the phone](#linking-your-phone). Keep using the same data folder on
the computer. An old login item can still start the companion, but its
`--sync-every` option no longer starts Bluetooth sync. If you used a custom
service that ran `limitful watch`, switch it to `limitful serve` before upgrading.

The phone can only hand recordings over while the web app is running. On macOS
it can start when you log in, with no terminal open. Switch it on under
**Phone, Start when I log in**, or:

```sh
uv run limitful autostart on      # off, or status
```

This adds a login item (`~/Library/LaunchAgents/dev.limitful.app.plist`) that
runs `limitful serve`. Its log is `limitful.log` in the data folder. Switched
on from the page, it takes effect at your next login. On other systems, leave
`uv run limitful serve` running in a terminal.

While it runs, it transcribes and summarises recordings as the phone sends
them. Every two minutes it also looks for anything left over, such as a
conversation that had not ended yet or one cut short by a restart, and for new
Voice Memos and calendar events if you turned those on.

## Options and environment variables

`uv run limitful --help` lists the commands, and `uv run limitful <command>
--help` lists every option. The ones not mentioned above:

| Option | On | What it does |
|---|---|---|
| `--model`, `--language` | `transcribe`, `retime` | Another Whisper model, or a fixed language such as `en` |
| `--engine` | `transcribe` | `local`, `deepgram` or `external` (a Whisper server) for this run |
| `--redo` | `transcribe` | Transcribe the pendant's recordings again |
| `--reset`, `--unlink-imported` | `speakers` | Start speaker grouping over, or undo `--link-imported` |
| `--provider`, `--llm-model` | `digest`, `notes`, `ask` | Use another summary writer or model for this run |
| `--redo` | `notes` | Write notes again for conversations that have them |
| `--data-dir` | `mcp` | Serve another Lifelog than the default |
| `--allow-changes` | `mcp` | Let the app add, link and set reminders and rename conversations too |
| `--port` | `serve`, `autostart` | Port for the Lifelog |

| Environment variable | What it sets |
|---|---|
| `LIMITFUL_DATA` | The data folder (default `~/Limitful`) |
| `LIMITFUL_CONFIG` | The settings file (default `~/.config/limitful/config.json`) |
| `LIMITFUL_CACHE` | Where the voice and search models are kept (default `~/.cache/limitful`) |
| `LIMITFUL_LLM` | `claude` or `ollama`, overriding the Summaries choice in Settings |
| `LIMITFUL_TRANSCRIBER` | `local`, `deepgram` or `external`, overriding the Transcription choice |
| `LIMITFUL_PHONE_CERT`, `LIMITFUL_PHONE_KEY`, `LIMITFUL_PHONE_HOST` | HTTPS for linked devices: see [Linking your phone](#linking-your-phone) |
| `PORT` | The Lifelog's port (default 4747) |
| `ANTHROPIC_API_KEY` | Used for Claude when no key is saved in Settings |

Settings shows the saved choices, not these overrides. The login item passes
on only `LIMITFUL_CONFIG`, so at login the saved settings apply. A data folder
named `~/PendantSync`, from before the project had a name, is used if it
exists and `~/Limitful` does not.
