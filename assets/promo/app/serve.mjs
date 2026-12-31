// Builds the phone app for a browser, and serves it, the stage and the web client from one address.
import { build } from "esbuild";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, "../../..");
const promo = resolve(here, ".."), mobile = join(repo, "mobile");
export const DAY = "2026-12-16";        // the day on screen
const TOMORROW = "2026-12-17";          // the web client recaps finished days, so its server lives a day later
export const TZ = "America/New_York";
export const talk = JSON.parse(readFileSync(join(promo, "featured-talk.json"), "utf8"));

function peaks() {
  const { stdout } = spawnSync("ffmpeg", ["-v", "error", "-i", join(promo, "featured-talk.ogg"), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 });
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1);
  const top = Array(64).fill(0);
  samples.forEach((v, i) => { const n = Math.floor(64 * i / samples.length); top[n] = Math.max(top[n], Math.abs(v)); });
  const max = Math.max(...top);
  return top.map((v) => Math.sqrt(v / max));
}

const shim = (name) => join(here, "shims", name);
const stand = {
  "react-native": shim("react-native.ts"), "@expo/vector-icons/Feather": shim("feather.tsx"),
  "expo-sqlite": shim("sqlite.ts"), "react-native-svg": shim("svg.tsx"),
};
for (const name of ["expo-font", "expo-status-bar", "react-native-webview", "react-native-safe-area-context", "expo-secure-store", "expo-file-system",
  "expo-audio", "expo", "expo-constants", "expo-sharing", "@expo-google-fonts/outfit/400Regular", "@expo-google-fonts/outfit/500Medium", "@expo-google-fonts/outfit/600SemiBold"]) stand[name] = shim("native.tsx");

export async function bundle() {
  const made = await build({
    entryPoints: [join(here, "phone.tsx")], bundle: true, write: false, format: "iife", jsx: "automatic", logLevel: "warning",
    define: { DAY: JSON.stringify(DAY), PEAKS: JSON.stringify(peaks()), TALK_SECONDS: String(talk.seconds), "process.env.NODE_ENV": '"production"', global: "window" },
    loader: { ".png": "dataurl" }, nodePaths: [join(here, "node_modules"), join(mobile, "node_modules")],
    external: ["fs", "path", "crypto", "node:fs", "node:path", "node:crypto"],
    plugins: [{ name: "stand-ins", setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (stand[args.path]) return { path: stand[args.path] };
        // One copy of React, the app's own.
        if (/^(react|scheduler)(\/|$)/.test(args.path) && !args.pluginData) return b.resolve(args.path, { resolveDir: mobile, kind: args.kind, pluginData: 1 });
        if (args.importer.startsWith(join(mobile, "src")) || args.importer === join(mobile, "App.tsx")) {
          const own = /^\.\/(?:src\/)?(ble|media|alerts)$/.exec(args.path)?.[1];
          if (own) return { path: shim(own === "alerts" ? "native.tsx" : own + ".ts") };
        }
      });
    } }],
  });
  return made.outputFiles[0].contents;
}

/** The pretend computer, with the web app on it. */
export async function computer(work, port) {
  rmSync(join(work, "data"), { recursive: true, force: true });
  mkdirSync(join(work, "data"), { recursive: true });
  writeFileSync(join(work, "config.json"), JSON.stringify({ provider: "claude" }));
  const child = spawn("uv", ["run", "python", join(promo, "pretend_server.py"), join(work, "data"), String(port)], {
    cwd: repo, env: { ...process.env, TZ, PROMO_TODAY: TOMORROW, LIMITFUL_CONFIG: join(work, "config.json") }, stdio: "ignore", detached: true,
  });
  // uv starts Python as its own child: stop them both, however this ends.
  process.on("exit", () => { try { process.kill(-child.pid); } catch { /* already gone */ } });
  for (let i = 0; i < 240; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/days`)).ok) return child; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("the pretend computer did not start");
}

export async function serve(port, behind) {
  const from = (dir) => (name) => join(dir, name);
  const mine = from(here), modules = from(join(here, "node_modules")), theirs = from(join(mobile, "node_modules"));
  const outfit = (n, name) => theirs(`@expo-google-fonts/outfit/${n}/Outfit_${n}.ttf`);
  const files = {
    "stage.html": mine("stage.html"), "stage.js": mine("stage.js"), "phone.html": mine("phone.html"), "fonts.css": mine("fonts.css"),
    "sql-wasm.wasm": modules("sql.js/dist/sql-wasm.wasm"), "nunito.woff2": modules("@fontsource-variable/nunito-sans/files/nunito-sans-latin-wght-normal.woff2"),
    "charis.woff2": modules("@fontsource/charis-sil/files/charis-sil-latin-400-normal.woff2"), "charis-bold.woff2": modules("@fontsource/charis-sil/files/charis-sil-latin-700-normal.woff2"),
    "outfit-400.ttf": outfit("400Regular"), "outfit-500.ttf": outfit("500Medium"), "outfit-600.ttf": outfit("600SemiBold"),
    "feather.ttf": theirs("@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Feather.ttf"),
    "outfit.woff2": join(repo, "site/fonts/outfit.woff2"), "pendant.webp": join(promo, "limitless-pendant.webp"), "wordmark.svg": join(repo, "assets/wordmark-dark.svg"),
  };
  for (const file of Object.values(files)) if (!existsSync(file)) throw new Error(`missing ${file}: run npm ci in mobile and in assets/promo/app`);
  const app = await bundle();
  const types = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", wasm: "application/wasm", svg: "image/svg+xml", webp: "image/webp", woff2: "font/woff2", ttf: "font/ttf" };
  const server = http.createServer((req, res) => {
    const name = /^\/video\/([\w.-]+)/.exec(req.url)?.[1];
    if (name) {
      const body = name === "phone.js" ? app : files[name] && readFileSync(files[name]);
      res.writeHead(body ? 200 : 404, { "Content-Type": types[name.split(".").pop()] ?? "application/octet-stream" });
      return res.end(body || "");
    }
    const on = http.request({ host: "127.0.0.1", port: behind, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${behind}`, origin: `http://127.0.0.1:${behind}` } }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    on.on("error", () => res.destroy());
    req.pipe(on);
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return server;
}
