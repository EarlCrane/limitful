# The video

`limitful-app.mp4` is a 55-second tour: the phone app syncing straight from the
pendant, transcribing and searching offline, playing a recording back, then handing over to the
web app on the computer. `poster.jpg` is a still from it; both are on the website and in the README.

The phone in it runs the app's own screens from `mobile/`, drawn by
react-native-web, with the pretend pendant from the app's tests; Bluetooth, Whisper and the audio
decoder are stood in for by `app/shims/`. The browser shows the real web app. It is filmed on Linux
or a Mac, one frame at a time. When the look of either changes, make it again with

```sh
(cd mobile && npm ci); (cd assets/promo/app && npm ci)
node assets/promo/make_app_video.mjs
```

It needs `uv`, `ffmpeg` and Playwright with Chromium, and takes a few minutes. The words, colours and
camera moves are in `app/stage.js`, the taps are in `make_app_video.mjs`, both counted in beats of the music.
`PROMO_STILLS=17.5,48` takes stills of those beats instead. If a button is renamed, the script stops and
names what it was waiting for. The last card says the app is
experimental and has to be built: change that line when it reaches the stores.

Everything in it is made up. The conversations are the ones `limitful demo`
writes, two days at a trade show spent meeting possible customers, and `pretend_server.py` stands in for Ask, and gives one conversation notes and a calendar event, so making the video touches no real pendant, sends nothing to
a hosted model and never opens your own data folder.

What is played back comes from `featured-talk.ogg`: the opening of one
made-up conversation, read by synthetic voices from ElevenLabs over generated
hall noise. `featured-talk.json` says when each line is spoken in it and which lines are played. Nobody
real is heard.

It opens on Limitless's own mark and a photo of the pendant, so it
is plain what the video is about. `limitless-mark.svg` and
`limitless-pendant.webp` are Limitless's, taken from limitless.ai, and are not
covered by this project's licence.

The music is the start of "One Cool Minute" by Loyalty Freak Music, which the
artist released into the public domain (CC0). `launch-music.ogg` is its first
82 seconds, from
[Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Loyalty_Freak_Music_-_02_-_One_Cool_Minute.ogg).

## Older videos

`limitful-promo.mp4`, `limitful-launch.mp4`, `limitful-news.mp4` and
`limitful-phone.mp4` were made in 2026, when the computer paired with the pendant
itself. They show screens that no longer exist and are kept only as a record. The
script that filmed them is in the project's history.
