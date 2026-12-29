/** What the iOS project needs that app.json has no setting for. */

const { withDangerousMod } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

// Xcode's Run button builds Debug, and a Debug app stops at "development server" away from the computer.
// `npx expo run:ios` names its own configuration, so this does not change what it builds.
// An Apple account cannot be seen from here. The project's identifier belongs to one developer team, so anyone
// who has changed it is building their own copy to carry around: for them Run builds Release.
const PROJECT_ID = "ai.limitful.app";
const RUN = /(<LaunchAction\s+buildConfiguration\s*=\s*")(Debug|Release)(")/;

module.exports = function ios(config) {
  return withDangerousMod(config, ["ios", (mod) => {
    const { platformProjectRoot, projectName } = mod.modRequest;
    const file = path.join(platformProjectRoot, `${projectName}.xcodeproj`, "xcshareddata", "xcschemes", `${projectName}.xcscheme`);
    const text = fs.readFileSync(file, "utf8");
    if (!RUN.test(text)) throw new Error("The iOS template changed: update mobile/plugins/ios.js.");
    fs.writeFileSync(file, text.replace(RUN, `$1${config.ios?.bundleIdentifier === PROJECT_ID ? "Debug" : "Release"}$3`));
    return mod;
  }]);
};
