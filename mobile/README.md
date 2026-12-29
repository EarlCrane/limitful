# Limitful for the phone (experimental)

The phone pairs directly with the pendant and keeps the Lifelog in SQLite.
Play, name, search, share, export and delete recordings, transcribe with
Whisper Tiny and keep reminders offline. Connect a computer for backup, summaries, Ask and
the web client. See [setup and data retention](../docs/guide.md#the-phone-app-experimental).

**Start with expendable recordings and choose Keep audio on the pendant too.**
The standalone flow has run on an iPhone simulator and an Android emulator,
with sample recordings and no pendant. Locked-screen reliability and battery use on real devices are
unmeasured. The previous Bluetooth implementation was tested on one iPhone
and one pendant (firmware 1.1.20). Android has never been
tried with a pendant. No pendant? Choose **Look around with sample recordings**.

## Building it

Use Node 22.13 or newer and a native build. Expo Go lacks the required modules.

```sh
cd mobile
npm ci
npx expo run:ios --device       # a Mac with Xcode, and the iPhone plugged in
npx expo run:android --device   # Android Studio's SDK, and the phone plugged in
```

For an iPhone, Xcode needs an Apple ID to sign the app (a free one works; the
app then has to be reinstalled every seven days, and a paid developer account
removes that limit). A release build that runs without the computer nearby:
`npx expo run:ios --device --configuration Release`.

The app only shows local notifications (the "pendant has stopped syncing"
warning), so it does not need Apple's push notification entitlement, which a
free Apple ID cannot sign. `app.json` turns it off with
`enableRemoteNotifications: false` on the `expo-notifications` plugin. If Xcode
still reports a push notification (`aps-environment`) problem, run
`npx expo prebuild --platform ios --clean` to regenerate the iOS project.

Apple ties an app's identifier to one developer team. If Xcode says
`ai.limitful.app` is not available, change `ios.bundleIdentifier` in `app.json`
to one of your own, such as `com.yourname.limitful`, run
`npx expo prebuild --platform ios --clean`, and build again. Keep the same one
from then on: with a different one your phone installs a second, empty app.

## Checking changes

```sh
npm run typecheck
npm test
```

`npm run typecheck` and the tests need no phone. On each pull request GitHub also
builds both apps, walks through them with sample recordings (`.maestro/`) and
keeps the Android app and screenshots with the run. Releasing is described in
[docs/phone-release.md](../docs/phone-release.md).

Tests exercise the wire format, interrupted sync and release policy with a
simulated pendant, the SQLite schema, upgrade, retries, archive downloads,
offline edits and recording deletion. The desktop tests exercise the HTTPS
listener and page endpoints.

For a device check, sync a short non-sensitive phrase, enable transcription,
then use airplane mode to verify playback and search after reopening. Connect
the desktop, verify its copy and check that the phone can still play the
recording after upload. Check **Settings → Show sync history** over a locked-screen day.
