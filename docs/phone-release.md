# Releasing the phone app

What a release of `mobile/` takes. The parts that need an account, a key or a
real pendant are for a person; the rest runs on GitHub.

## Before the first release: try it on real phones

The builds on each pull request run the app on an Android emulator and an
iPhone simulator, with sample recordings. Neither has Bluetooth to a pendant.
On one iPhone and one Android phone, with recordings you can afford to lose:

1. Set up with **Phone and web app**. Pair, sync, play a
   recording, turn on transcription, and find a word from it in airplane mode.
2. Lock the phone for a day with the pendant worn. In **Settings → Sync
   history**, check that it synced along the way. Note both batteries.
3. Walk out of range and back. The next sync should start by itself.
4. Link the web app with the camera, then again by typing the code. Check the same audio is in its Lifelog, and that the
   phone still plays it.
5. Under **Settings → When the pendant clears audio** choose **Phone only**, sync, and check the
   new recordings play before trusting it with anything.
6. Pause and resume from the bar. Pause with **30 min** and leave the phone locked.
   Ask for a pause with the pendant out of reach, talk, come back, and check that part is gone.
   Move the light slider.
7. Export a month and open the zip on a computer.
8. With **On this phone** chosen, leave the phone locked on its charger overnight and
   check that the day's recordings were turned into text. Try **Deepgram** and a
   Claude key, on mobile data too, and turn each off again.
9. Install the next build over this one and check nothing is lost.

## Each version

Raise `version` in `mobile/app.json` and `mobile/package.json`, and
`android.versionCode` and `ios.buildNumber` in `mobile/app.json`. The stores
refuse a build number they have seen. Add it to the changelog.

## Android

Once only, make the signing key and keep a copy somewhere safe. **If it is
lost, nobody can update**: Android refuses an update signed by another key,
and uninstalling erases the recordings.

```sh
keytool -genkeypair -v -keystore limitful.keystore -alias limitful \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -i limitful.keystore      # the value for ANDROID_KEYSTORE_BASE64
```

In the repository's Settings, Secrets and variables, Actions, add
`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
(`limitful`) and `ANDROID_KEY_PASSWORD`. Then, for each version:

```sh
git tag app-v1.0.0 && git push origin app-v1.0.0
```

That builds a draft release with an APK to install directly, an AAB for Google
Play and their checksums. Try the APK, then publish the draft, so anyone can
install it from the Releases page. After the first one, link it under "Install
on a phone" in the README. The builds on
pull requests are signed with a public debug key: they are for testing, and
have to be uninstalled before a release will install.

Google Play also asks for:

- A declaration for the `connectedDevice` foreground service: it keeps the
  Bluetooth connection to the pendant while the app is off screen, so
  recordings copy over as they are made. The person can turn it off in
  Settings. A short screen recording of it is required.
- `mediaPlayback`: recordings keep playing with the screen locked.
- Data safety: nothing is sent to the makers of the app. If the person adds their own
  keys, conversation text goes to Anthropic and audio to Deepgram. Declare voice
  recordings and other user-generated content as optional, for app functionality,
  and check Google's current definition of sharing at a person's own request.

## iPhone

This needs a Mac with Xcode and a paid Apple Developer account.

```sh
cd mobile && npm ci && npx expo prebuild --platform ios
open ios/Limitful.xcworkspace
```

Choose your team under Signing & Capabilities, then Product, Archive, and
Distribute App to TestFlight. For people outside your team, add an external
testing group with a public link: Apple reviews the first build, then anyone
with the link can install it without Xcode. Put the link in the README too.
In App Store Connect:

- App Privacy: Audio Data and Other User Content, for App Functionality, not used
  for tracking. Both are optional, sent only with the person's own Deepgram or
  Claude key. `app.json` says the same in its privacy manifest.
- Review notes: "No account or hardware is needed. On the first screen, tap
  *Try it with sample recordings*. The app is for the Limitless Pendant,
  a Bluetooth recorder. Bluetooth runs in the background to copy recordings
  from it; background audio plays them with the screen locked. Plain HTTP is
  allowed because the optional backup goes to the person's own computer on
  their local network, at an address they type in. Summaries and cloud
  transcription are optional, need the person's own Anthropic or Deepgram key, and
  the page where a key is added says what is sent. Background processing turns
  speech into text on the phone while it charges."
- Export compliance is already answered in `app.json`.

## Store listing

**Name:** Limitful
**Subtitle:** Keep using your pendant
**Category:** Productivity
**Privacy policy:** https://limitful.ai/privacy.html
**Support:** https://github.com/andreibondarev/limitful/issues

> Limitful keeps your Limitless Pendant useful now that the service has shut
> down. It copies recordings off the pendant over Bluetooth and keeps them on
> your phone, where you can play, read and search them offline.
>
> - Syncs with the pendant directly. No account and no server.
> - Turns speech into text on the phone, if you choose to.
> - Writes summaries, day recaps and reminders and answers questions, with your own Claude key.
> - Browse by day, search every transcript, and name what matters.
> - Export your recordings and transcripts whenever you like.
> - Link the web app on your own computer for a second copy and speaker names.
>
> Free and open source. Requires a Limitless Pendant; sample recordings are
> included for a look around. Ask people before you record them.
>
> Not affiliated with or endorsed by Limitless or Meta.

The pictures from the walk through the app are attached to each run of
[Phone app builds](https://github.com/andreibondarev/limitful/actions/workflows/mobile-builds.yml).
