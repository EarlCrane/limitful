# Limitful for the phone (experimental)

An iPhone and Android app that copies recordings off the pendant while you are
away from your computer, and passes them to the Lifelog on your computer when
it is in reach. The computer still transcribes and stores everything; the app
shows the same Lifelog page it serves.

**Status: run on one iPhone with one real pendant (firmware 1.1.20), never on
Android.** Syncing with the app off screen is new and not yet measured over a
day. Leave "Free up the pendant away from the computer" off until you have
seen recordings arrive on the computer.

What it is for, and how to pair the pendant with it, is in
[the guide](../docs/guide.md#the-phone-app-experimental).

## Building it

It uses Bluetooth, so it does not run in Expo Go; it needs its own build.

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

## Checking changes

```sh
npm run typecheck
npm test
```

The tests cover the wire format (against vectors written by the Python code),
the download, and the hand-over to the computer, using a pretend pendant. The
Bluetooth, storage and screens are only type-checked.

## How it treats your recordings

- A page from the pendant is written to the phone's storage before anything
  else happens to it.
- The pendant is told it may delete a page only once the computer has
  confirmed receiving it, unless you switch that off in the app.
- Nothing is deleted past a page that went missing in transfer.
- The connection to the computer is the same as the phone page's: a passcode,
  and not encrypted. Use it on a network you trust, or over Tailscale.
