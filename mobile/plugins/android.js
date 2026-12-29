/** What the Android project needs that app.json has no setting for. */

const { withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

// Finding the pendant needs location permission only up to Android 11. The Bluetooth library asks for it on every version.
const LOCATION = ["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"];

function limitLocation(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    delete manifest["uses-permission-sdk-23"];
    manifest["uses-permission"] = (manifest["uses-permission"] ?? [])
      .filter((each) => !LOCATION.includes(each.$["android:name"]))
      .concat(LOCATION.map((name) => ({
        $: { "android:name": name, "android:maxSdkVersion": "30", "tools:replace": "android:maxSdkVersion" },
      })));
    return mod;
  });
}

// With LIMITFUL_KEYSTORE set, a release build is signed with that key. Without it, with the public debug key.
const SIGNING = `        release {
            if (System.getenv("LIMITFUL_KEYSTORE")) {
                storeFile file(System.getenv("LIMITFUL_KEYSTORE"))
                storePassword System.getenv("LIMITFUL_KEYSTORE_PASSWORD")
                keyAlias System.getenv("LIMITFUL_KEY_ALIAS")
                keyPassword System.getenv("LIMITFUL_KEY_PASSWORD")
            }
        }
`;

function signReleases(config) {
  return withAppBuildGradle(config, (mod) => {
    let text = mod.modResults.contents;
    if (text.includes("LIMITFUL_KEYSTORE")) return mod;
    const change = (from, to) => {
      if (!from.test(text)) throw new Error("The Android template changed: update mobile/plugins/android.js.");
      text = text.replace(from, to);
    };
    change(/signingConfigs \{\n/, (found) => found + SIGNING);
    change(/(buildTypes \{[\s\S]*?\n        release \{[\s\S]*?)signingConfig signingConfigs\.debug/,
      '$1signingConfig System.getenv("LIMITFUL_KEYSTORE") ? signingConfigs.release : signingConfigs.debug');
    mod.modResults.contents = text;
    return mod;
  });
}

module.exports = (config) => signReleases(limitLocation(config));
