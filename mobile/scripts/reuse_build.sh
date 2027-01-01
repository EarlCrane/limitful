#!/bin/bash
# Test a change to the TypeScript without compiling the whole app again. Only the bundled
# script differs from the last build, so take that build and put the new script in it.
#   scripts/reuse_build.sh key android|ios         bundles into build/js, prints what a build depends on
#   scripts/reuse_build.sh swap android built.apk debug.keystore out.apk
#   scripts/reuse_build.sh swap ios Limitful.app   in place, on a Mac
set -euo pipefail
cd "$(dirname "$0")/.."
js=build/js

case "$1 $2" in
  key*)
    rm -rf $js && mkdir -p $js/assets
    name=main.jsbundle; [ "$2" = ios ] || name=index.android.bundle
    npx expo export:embed --platform "$2" --dev false --minify false --bytecode true --entry-file index.ts \
      --bundle-output "$js/$name" --assets-dest $js/assets >&2
    # The native side: packages, plugins, app.json and modules/. Then the pictures and fonts, which
    # are compiled in, so a new one needs a real build too.
    native=$(npx fingerprint fingerprint:generate --platform "$2" | node -p 'JSON.parse(fs.readFileSync(0, "utf8")).hash')
    assets=$(cd $js/assets && find . -type f | LC_ALL=C sort | while read -r file; do echo "$file"; git hash-object --no-filters "$file"; done | git hash-object --stdin)
    [[ $native =~ ^[0-9a-f]{40}$ ]] # an error must not become a key that matches other errors
    echo "$native-$assets"
    ;;
  "swap android")
    tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
    work=$(mktemp -d)
    cp "$3" "$work/app.apk"
    mkdir "$work/assets" && cp $js/index.android.bundle "$work/assets/"
    unzip -l "$work/app.apk" assets/index.android.bundle > /dev/null # it must be there to be replaced
    (cd "$work" && zip -q -0 app.apk assets/index.android.bundle)
    "$tools/zipalign" -f -P 16 4 "$work/app.apk" "$5"
    "$tools/apksigner" sign --ks "$4" --ks-pass pass:android --ks-key-alias androiddebugkey --key-pass pass:android "$5"
    rm -r "$work"
    ;;
  "swap ios")
    test -f "$3/main.jsbundle"
    cp $js/main.jsbundle "$3/main.jsbundle"
    codesign --force --sign - --preserve-metadata=identifier,entitlements,flags "$3"
    ;;
esac
