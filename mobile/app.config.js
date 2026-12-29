/** app.json, with your own signing details from mobile/.env.local, which git ignores. */

module.exports = ({ config }) => {
  // A name or an email address. An app identifier cannot hold "@", so only the part before it is used.
  const name = (process.env.LIMITFUL_APPLE_ID ?? "").split("@")[0].toLowerCase().replace(/[^a-z0-9-]/g, "");
  const team = process.env.LIMITFUL_APPLE_TEAM_ID;
  return {
    ...config,
    ios: {
      ...config.ios,
      ...(name && { bundleIdentifier: `com.${name}.limitful` }),
      ...(team && { appleTeamId: team }),
    },
  };
};
