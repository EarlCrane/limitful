#!/usr/bin/env node
// Re-shoot the still images of the app: the two in the guide (assets/screenshots/)
// and the three on the website (site/img/), plus the link-preview image, which is
// cut from the video's poster.
//
//   node assets/make_shots.mjs
//
// Needs node 22 or newer, uv, ffmpeg and Google Chrome. Everything shown is the
// made-up conversations `limitful demo` writes, in a scratch folder with a scratch
// settings file; no real data folder, pendant or hosted model is touched.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const work = process.env.SHOTS_WORK ? resolve(process.env.SHOTS_WORK) : mkdtempSync(join(tmpdir(), "limitful-shots-"));
mkdirSync(work, { recursive: true });
const port = Number(process.env.SHOTS_PORT || 4813);
const chromePort = Number(process.env.SHOTS_CHROME_PORT || 9346);
const chrome = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1280, HEIGHT = 773, SCALE = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];
process.on("exit", () => { for (const child of children) { try { child.kill(); } catch { /* already gone */ } } });
process.on("SIGINT", () => process.exit(1));

// Claude is chosen in the scratch settings so Ask reads as it does in use; nothing is asked of it.
const env = { ...process.env, LIMITFUL_CONFIG: join(work, "config.json") };
delete env.LIMITFUL_LLM;
// A phone is linked, by a session nobody holds the key to.
writeFileSync(env.LIMITFUL_CONFIG, JSON.stringify({ provider: "claude",
  phone: { sessions: [{ hash: "0".repeat(64), at: Date.now() / 1000, kind: "phone" }] } }));
const data = join(work, "data");
if (spawnSync("uv", ["run", "limitful", "demo", "--data-dir", data], { cwd: repo, env, stdio: "ignore" }).status !== 0) throw new Error("limitful demo failed");
const synced = Date.now() - 100000;
writeFileSync(join(data, "phone.json"), JSON.stringify({ at: synced, through: synced,
  reading: { battery: 81, minutes_waiting: 0, hours_free: 38.2, free_pages: 94820, total_pages: 95232, at: synced } }));
children.push(spawn("uv", ["run", "limitful", "serve", "--data-dir", data, "--port", String(port)], { cwd: repo, env, stdio: "ignore" }));
children.push(spawn(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio",
  `--remote-debugging-port=${chromePort}`, `--user-data-dir=${join(work, "chrome")}`, `--window-size=${WIDTH},${HEIGHT}`, "about:blank"], { stdio: "ignore" }));

const reachable = async (url) => { try { return (await fetch(url)).ok; } catch { return false; } };
for (let i = 0; i < 240 && !(await reachable(`http://127.0.0.1:${port}/api/days`)); i++) await sleep(250);
let target;
for (let i = 0; i < 80 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${chromePort}/json`)).json()).find((t) => t.type === "page"); } catch { await sleep(250); }
}
if (!target) throw new Error("Chrome did not start");

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let seq = 0;
const waiting = new Map();
ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const run = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.result.exceptionDetails) throw new Error(`${r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text}\n  in: ${expression.slice(0, 200)}`);
  return r.result.result.value;
};
const until = async (expression, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await run(`Boolean(${expression})`)) return; await sleep(120); }
  throw new Error(`never became true: ${expression}`);
};
const open = async (hash, ready) => {
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/?shot=${++seq}#${hash}` });
  await until(`document.readyState === "complete" && (${ready})`);
  await run("document.fonts.ready.then(() => true)");
  await sleep(500);
};
// The whole window, or the part of the page given as { x, y, width, height } in page pixels.
const shoot = async (file, format, clip) => {
  const shot = await send("Page.captureScreenshot", { format, ...(format === "webp" ? { quality: 88 } : {}),
    ...(clip ? { clip: { ...clip, scale: 1 }, captureBeyondViewport: true } : {}) });
  writeFileSync(join(repo, file), Buffer.from(shot.result.data, "base64"));
  console.log(`  ${file}`);
};
const box = (expression) => run(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`);

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

const yesterday = new Date(Date.now() - 86400000);
const dayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`;
const answered = "document.querySelectorAll('.answer a.cite').length >= 4";

console.log("the guide");
await open("ask", "document.querySelector('.composer textarea')");
if (!(await run(answered))) await run("[...document.querySelectorAll('main button')].find((b) => b.textContent.includes('What does Elena'))?.click(); true");
await until(answered);
await sleep(300);
await shoot("assets/screenshots/ask.png", "png");
// The website's is the same answer closer up: from the question to the line under the box.
const asked = await box("document.querySelector('.thread .asked')"), fine = await box("document.querySelector('p.fine')");
const column = await box("document.querySelector('.thread')");
await shoot("site/img/ask.webp", "webp", { x: column.x - 12, y: asked.y - 18, width: column.width + 24, height: fine.y + fine.height + 14 - (asked.y - 18) });

await open("reminders", "document.querySelector('.idea')");
await shoot("assets/screenshots/reminders.png", "png");

console.log("the website");
// A conversation open on its transcript, with its summary and the day's reminders beside it,
// scrolled so the picture starts just under the header. The window is as wide as the picture.
await send("Emulation.setDeviceMetricsOverride", { width: 1106, height: 900, deviceScaleFactor: SCALE, mobile: false });
await open(dayKey, "document.querySelector('.recap .headline')");
const talk = "[...document.querySelectorAll('details.card summary')].find((s) => s.textContent.includes('Coffee with Elena'))";
await run(`${talk}.querySelector('h2').click(); true`);
await until(`${talk}.parentElement.open && ${talk}.parentElement.querySelector('.words')`);
await run(`[...${talk}.parentElement.querySelectorAll('.viewbar button')].find((b) => b.textContent === 'Transcript')?.click(); true`);
const under = await run("document.querySelector('header').getBoundingClientRect().bottom");
await run(`window.scrollBy(0, ${talk}.getBoundingClientRect().top - ${under} - 140); true`);
await sleep(700);
await shoot("site/img/talk.webp", "webp", { x: 0, y: (await run("scrollY")) + under + 4, width: 1106, height: 656 });

await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: SCALE, mobile: false });
await open(dayKey, "document.querySelector('.recap .headline')");
await run("document.getElementById('search').click(); true");
await until("document.getElementById('quick').open");
await send("Input.insertText", { text: "pilot" });
await until("document.querySelectorAll('#quickList .row:not(.wide)').length > 0");
await sleep(600);
const quick = await box("document.getElementById('quick')");
await shoot("site/img/quick.webp", "webp", { x: quick.x - 20, y: quick.y - 14, width: quick.width + 40, height: quick.height + 28 });

// The link preview is the top of the video's poster, at the size social sites ask for.
if (spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-i", join(here, "promo/poster.jpg"), "-vf", "scale=1200:-1,crop=1200:630:0:0",
  "-q:v", "3", join(repo, "site/img/og.jpg")], { stdio: "inherit" }).status !== 0) throw new Error("ffmpeg failed");
console.log("  site/img/og.jpg");
ws.close();
process.exit(0);
