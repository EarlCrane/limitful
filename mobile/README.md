# Limitful for the phone (experimental)

The phone pairs directly with the pendant and keeps the Lifelog in SQLite.
Play, name, search, share, export and delete recordings, transcribe with
Whisper and keep reminders offline. Add your own Claude key for summaries, recaps and
answers, and a Deepgram key to transcribe in the cloud instead. Link the web app on your
computer for a second copy, speaker names and a big screen. See [setup and data retention](../docs/guide.md#the-phone-app).

**Start with expendable recordings and choose Phone and web app.**
The standalone flow has run on an iPhone simulator and an Android emulator,
with sample recordings and no pendant. Locked-screen reliability and battery use on real devices are
unmeasured. The previous Bluetooth implementation was tested on one iPhone
and one pendant (firmware 1.1.20). Android has never been
tried with a pendant. No pendant? Choose **Try it with sample recordings**.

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
Without `--configuration Release` you get a Debug build, which asks for a
development server on the computer. Xcode's Run button builds Debug while the
identifier is `ai.limitful.app`, and Release once you use your own (below), so
a copy signed with a free Apple ID works away from the computer. The project
cannot see which account you have: the identifier is what decides.

### Installing with AltStore or Sideloadly

No paid developer account is needed for either, but you still need a free Apple
ID. [AltStore Classic](https://altstore.io) and
[Sideloadly](https://sideloadly.io) install an `.ipa` from a Mac or Windows
computer and can re-sign it before it expires, while that computer is running
and can reach the phone. Building the `.ipa` still takes a Mac with Xcode:

```sh
cd mobile
npm ci
npx expo prebuild --platform ios
xcodebuild -workspace ios/Limitful.xcworkspace -scheme Limitful -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO build
rm -rf build/Payload && mkdir -p build/Payload
cp -R build/Build/Products/Release-iphoneos/Limitful.app build/Payload/
(cd build && zip -qry Limitful.ipa Payload)
```

Open `mobile/build/Limitful.ipa` in either tool. With a free Apple ID the app
still expires after seven days unless refreshed, at most three sideloaded apps
can be active, and iOS 16 and later needs Developer Mode turned on. These tools
may sign the app under a different bundle identifier, which installs a second,
empty copy beside one installed from Xcode. Keep using one method, and do not
delete the old copy until your recordings are backed up.

The app only shows local notifications (the "pendant has stopped syncing"
warning), so it does not need Apple's push notification entitlement, which a
free Apple ID cannot sign. `app.json` turns it off with
`enableRemoteNotifications: false` on the `expo-notifications` plugin. If Xcode
still reports a push notification (`aps-environment`) problem, run
`npx expo prebuild --platform ios --clean` to regenerate the iOS project.

Apple ties an app's identifier to one developer team. If Xcode says
`ai.limitful.app` is not available, make `mobile/.env.local` (git ignores it)
with a name of your own:

```sh
LIMITFUL_APPLE_ID=yourname
LIMITFUL_APPLE_TEAM_ID=XXXXXXXXXX   # optional
```

The app's identifier becomes `com.yourname.limitful`. Any unique name works; if
you give an email address, the part before `@` is used. The team ID saves
choosing your team in Xcode after each prebuild. Then run
`npx expo prebuild --platform ios --clean` and build again. Keep the same name
from then on: with a different one your phone installs a second, empty app.

## Checking changes

```sh
npm run typecheck
npm test
```

`npm run typecheck` and the tests need no phone. On each pull request GitHub also
builds both apps, walks through them with sample recordings (`.maestro/`) and
keeps the Android app and screenshots with the run. When only the TypeScript
changed, the last compiled app is reused with the new code put in it. Releasing is described in
[docs/phone-release.md](../docs/phone-release.md).

Tests exercise the wire format, interrupted sync and release policy with a
simulated pendant, the SQLite schema, upgrade, retries, archive downloads,
offline edits, recording deletion and reading the linking code. The Python tests
exercise linking, the HTTPS listener and the page endpoints.

For a device check, sync a short non-sensitive phrase, enable transcription,
then use airplane mode to verify playback and search after reopening. Link
the web app, verify its copy and check that the phone can still play the
recording after upload. Check **Settings → Sync history** over a locked-screen day.
