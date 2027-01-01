#!/usr/bin/env node
// Films the launch video, limitful-app.mp4, and takes poster.jpg from it.
//
//   (cd mobile && npm ci); (cd assets/promo/app && npm ci)
//   node assets/promo/make_app_video.mjs
//
// The phone shows the app's own screens from mobile/, drawn by react-native-web, syncing from the pretend pendant
// its tests use. The browser window shows the real web app, served by pretend_server.py. Everything round them
// is app/stage.js. The clock is stepped a frame at a time, so the video comes out the same however slow the machine is.
//
// Needs node 22+, uv, ffmpeg and Playwright with Chromium. Settings, all optional, from the environment:
//   PROMO_WORK    folder for frames and scratch data (default: a new temp folder)
//   PROMO_PORT    first of two ports to use (default 4811)
//   PROMO_JOBS    how many browsers film at once, each a stretch of the video (default 3)
//   PROMO_STILLS  beats to take a still of, such as "3,17.5,48", instead of making the video

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computer, DAY, serve, talk, TZ } from "./app/serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BEAT = 60000 / 117.5;            // the music's
const BEATS = 107, FPS = 30;
const FRAMES = Math.round(BEATS * BEAT / 1000 * FPS);
const POSTER = 68.6;                   // the beat the poster is taken at
const HEARD = 42;                      // the beat the exchange is heard from
const heardFrom = talk.lines[talk.heard[0]][0] - 0.1, heardTo = talk.lines[talk.heard[1]][1] + 0.35;
const beatOf = (frame) => frame / FPS * 1000 / BEAT;

const work = process.env.PROMO_WORK ? resolve(process.env.PROMO_WORK) : mkdtempSync(join(tmpdir(), "limitful-app-"));
const port = Number(process.env.PROMO_PORT || 4811);
const stills = process.env.PROMO_STILLS?.split(",").map((b) => Math.round(Number(b) * BEAT / 1000 * FPS));

// --- one browser, filming frames [from, to) -----------------------------------------
async function film(from, to) {
  let playwright;
  for (const base of [import.meta.url, "/usr/lib/node_modules/", "/usr/local/lib/node_modules/", "/opt/node22/lib/node_modules/"]) {
    try { playwright = createRequire(base)("playwright"); break; } catch { /* look in the next place */ }
  }
  if (!playwright) throw new Error("Playwright is not installed");
  const browser = await playwright.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, timezoneId: TZ, locale: "en-US" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.clock.install({ time: new Date(`${DAY}T17:20:00-05:00`) });
  await page.goto(`http://127.0.0.1:${port}/video/stage.html`);
  const frame = (part) => page.frames().find((f) => f.url().includes(part));
  const phone = frame("/video/phone.html");
  await phone.waitForSelector("text=Set up on this phone");
  await page.clock.pauseAt(new Date(`${DAY}T17:20:30-05:00`));
  const breathe = (ms = 60) => new Promise((done) => setTimeout(done, ms));

  /** Move every clock on: timers and animation frames, then the pages' own transitions. */
  const step = async (ms) => {
    await page.clock.runFor(ms);
    await Promise.all(page.frames().map((f) => f.evaluate((ms) => {
      for (const each of document.getAnimations()) {
        if (each.playState === "finished") continue;
        if (!each.held) { each.held = true; each.pause(); each.currentTime = 0; continue; }
        const next = each.currentTime + ms, end = each.effect.getComputedTiming().endTime;
        if (next >= end) each.finish(); else each.currentTime = next;
      }
    }, ms).catch(() => {})));
  };
  /** Let something finish off camera. */
  const pass = async (ms) => { for (let i = 0; i < ms; i += 50) { await step(50); await breathe(5); } };
  const settle = async (where, selector) => {
    for (let i = 0; i < 200; i++) { if (await where.locator(selector).first().isVisible().catch(() => false)) return; await step(20); await breathe(20); }
    throw new Error(`never appeared: ${selector}`);
  };

  let now = 0;
  const middle = (where, selector, across = .5) => where.locator(selector).first().evaluate((el, across) => {
    const r = el.getBoundingClientRect(); return { x: r.left + r.width * across, y: r.top + r.height / 2 };
  }, across);
  // A finger shows half a beat before it lands, so each tap is aimed first and made after.
  const press = (where, selector, across = .5) => where.locator(selector).first().evaluate((el, across) => {
    const r = el.getBoundingClientRect();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: r.left + r.width * across, clientY: r.top + r.height / 2 });
    click.locationX = r.width * across;  // what React Native calls it
    el.dispatchEvent(click);
  }, across);
  const cues = [];
  const cue = (beat, act) => cues.push([beat, act]);
  const tap = (beat, selector, across) => {
    cue(beat - .5, async () => { const at = await middle(phone, selector, across); await page.evaluate(([b, x, y]) => stage.tap(b, x, y), [beat, at.x, at.y]); });
    cue(beat, () => press(phone, selector, across));
  };
  let web;
  const webTap = (beat, selector) => {
    cue(beat - .5, async () => { const at = await middle(web, selector); await page.evaluate(([b, x, y]) => stage.tap(b, x, y + 44, "webtap"), [beat, at.x, at.y]); });
    cue(beat, () => press(web, selector));
  };
  const write = (beat, where, selector, text, each = .11) => [...text].forEach((_, i) =>
    cue(beat + i * each, () => (typeof where === "function" ? where() : where).locator(selector).first().fill(text.slice(0, i + 1))));
  /** Scroll a list or page over some beats. */
  const scroll = (beat, lasts, where, selector, by) => {
    let start;
    for (let k = 0; k <= lasts * 16; k++) cue(beat + k / 16, async () => {
      const p = k / (lasts * 16), eased = p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2;
      start = await (typeof where === "function" ? where() : where).evaluate(([selector, by, eased, start]) => {
        let el = selector ? document.querySelector(selector) : document.scrollingElement;
        while (selector && el && !(el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
        start ??= el.scrollTop;
        el.scrollTo({ top: start + by * eased, behavior: "instant" });
        return start;
      }, [selector, by, eased, start]);
    });
  };
  const label = (name) => `[aria-label="${name}"]`;

  // --- the script, in beats --------------------------------------------------------
  tap(16, label("Set up on this phone"));
  tap(25.6, 'text="Enable offline transcription · 78 MB"');
  cue(27.6, () => page.evaluate(() => { stage.flags.plane = true; }));
  const elena = '[aria-label^="Recording at 10:05"]';
  scroll(32.6, 2, phone, elena, 560);
  tap(35.4, elena);
  tap(36.8, label("Rename recording"), .96);
  cue(37, () => phone.locator(label("Recording name")).first().fill(""));
  write(37.3, phone, label("Recording name"), "Coffee with Elena");
  tap(39.8, label("Save name"));
  // The bar is pressed where her answer starts, then played.
  tap(41, label("Playback position"), heardFrom / talk.seconds);
  tap(HEARD, label("Play"));
  cue(55.9, () => press(phone, label("Pause")));
  cue(56.2, async () => { await press(phone, label("Back to Lifelog")); });
  tap(57.3, label("Search recordings"));
  write(58, phone, label("Search all recordings"), "vans", .25);

  // Off camera, as the picture changes: the phone is connected to the computer, and the web client opens.
  cue(62.35, async () => {
    await press(phone, label("Close search"));
    await pass(100);
    await press(phone, label("Settings"));
    await settle(phone, 'text="Link the web app"');
    await press(phone, label("Link the web app"));
    await settle(phone, label("Address"));
    await phone.locator(label("Address")).fill(`http://127.0.0.1:${port}`);
    await phone.locator(label("Code")).fill("1234 5678");
    await page.evaluate(() => { stage.flags.plane = false; });
    await press(phone, label("Link and sync"));
    await settle(phone, label("Archive"));
    await page.evaluate((day) => { document.getElementById("webpage").src = "/#" + day; }, DAY);
    for (let i = 0; i < 200 && !(web = page.frames().find((f) => f.url().endsWith("#" + DAY))); i++) await breathe(20);
    await settle(web, ".recap .headline");
    await web.evaluate(() => new Promise((done) => {
      const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/video/fonts.css", onload: done });
      document.head.append(link);
    }));
    await web.addStyleTag({ content: "* { scrollbar-width: none; } main { transition: opacity .7s; } .waits main { opacity: 0; transition: none; }" });
    await web.evaluate(() => { document.documentElement.classList.add("waits"); return document.fonts.ready.then(() => {}); });
  });
  // The day fills in as the recordings land.
  cue(67.6, () => web.evaluate(() => { document.documentElement.classList.remove("waits"); }));

  const card = "details.card:has(h2:text('Coffee with Elena')) summary h2";
  webTap(72.4, card);
  scroll(72.9, 1.6, () => web, "", 300);
  cue(75.9, async () => {
    await press(web, "#ask");
    await settle(web, ".composer textarea");
    await web.evaluate(() => scrollTo(0, 0));
  });
  write(76.8, () => web, ".composer textarea", "What does Elena need before a pilot?", .055);
  // The answer is taken in whole and handed to the page on the video's clock, so it is written at the same pace every time.
  cue(79, () => web.evaluate(() => {
    const fetched = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const reply = await fetched(url, init);
      if (!String(url).includes("/api/ask") || init?.method !== "POST") return reply;
      const lines = (await reply.text()).split("\n").filter(Boolean);
      window.answered = lines.length;
      const body = new ReadableStream({ start(to) {
        const next = () => {
          if (!lines.length) return to.close();
          to.enqueue(new TextEncoder().encode(lines.shift() + "\n"));
          setTimeout(next, 1500 / window.answered);
        };
        setTimeout(next, 120);
      } });
      return new Response(body, { status: reply.status, headers: reply.headers });
    };
  }));
  webTap(79.2, ".composer button[type=submit]");
  cue(79.25, async () => {
    for (let i = 0; i < 400 && !(await web.evaluate(() => window.answered)); i++) await breathe(25);
  });
  cue(83.9, async () => {
    await press(web, "#remind");
    await press(phone, label("Reminders"));
    await settle(phone, "text=Send Hiro the API documentation");
  });
  tap(86.6, "text=Send Hiro the API documentation");
  // The phone tells the computer; the web client's list, opened again, has it done.
  cue(87.7, async () => {
    for (let i = 0; i < 100; i++) {
      const left = await web.evaluate(() => fetch("/api/reminders?done=1").then((r) => r.json()));
      if (left.some((each) => each.text.includes("Hiro") && each.status === "done")) break;
      if (i === 99) throw new Error("the reminder never reached the computer");
      await breathe(30);
    }
    await press(web, "#remind");
  });
  cues.sort((a, b) => a[0] - b[0]);

  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const wanted = stills ? new Set(stills) : null;
  for (now = 0; now < to; now++) {
    const beat = beatOf(now);
    while (cues.length && cues[0][0] <= beat) {
      const [at, act] = cues.shift();
      try { await act(); } catch (error) { throw new Error(`at beat ${at}: ${error.message}`); }
    }
    await step(now % 3 ? 33 : 34);
    if (wanted ? !wanted.has(now) : now < from) { await breathe(4); continue; }
    await page.evaluate((b) => stage.render(b), beat);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 94, optimizeForSpeed: true });
    writeFileSync(join(work, "frames", wanted ? `still-${beat.toFixed(1).padStart(5, "0")}.jpg` : `${String(now).padStart(5, "0")}.jpg`), Buffer.from(data, "base64"));
  }
  await browser.close();
}

if (process.env.PROMO_PART) {
  const [from, to] = process.env.PROMO_PART.split("-").map(Number);
  await film(from, to);
  process.exit(0);
}

rmSync(join(work, "frames"), { recursive: true, force: true });
mkdirSync(join(work, "frames"), { recursive: true });
const began = Date.now();

// Each browser has a computer of its own: ticking a reminder changes it.
async function part(n, from, to) {
  const mine = port + n * 2, folder = join(work, `computer-${n}`);
  mkdirSync(folder, { recursive: true });
  await computer(folder, mine + 1);
  await serve(mine, mine + 1);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, PROMO_PART: `${from}-${to}`, PROMO_PORT: String(mine), PROMO_WORK: work }, stdio: "inherit" });
  process.on("exit", () => child.kill());
  if (await new Promise((done) => child.on("exit", done))) throw new Error("filming stopped");
}
if (stills) {
  await part(0, 0, Math.max(...stills) + 1);
  console.log(`stills in ${join(work, "frames")}`);
  process.exit(0);
}
// Later stretches first play through all that comes before them, so they are given fewer frames.
const jobs = Number(process.env.PROMO_JOBS || 3);
const cuts = Array.from({ length: jobs + 1 }, (_, i) => Math.round(FRAMES * (i / jobs) ** 0.85));
await Promise.all(cuts.slice(1).map((to, i) => part(i, cuts[i], to)));

// --- sound: the music, dropping while the exchange from the recording is heard ---------
const total = FRAMES / FPS, at = HEARD * BEAT / 1000, lasts = heardTo - heardFrom;
const duck = `volume='1-0.8*min(1\\,max(0\\,min((t-${(at - 0.5).toFixed(2)})/0.5\\,(${(at + lasts + 0.6).toFixed(2)}-t)/0.6)))':eval=frame`;
const out = join(here, "limitful-app.mp4");
const made = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-framerate", String(FPS), "-i", join(work, "frames", "%05d.jpg"),
  "-i", join(here, "launch-music.ogg"), "-i", join(here, "featured-talk.ogg"), "-filter_complex",
  `[0:v]scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p[picture];` +
  `[1:a]loudnorm=I=-18:TP=-2:LRA=11,afade=t=in:d=0.15,afade=t=out:st=${(total - 2.4).toFixed(2)}:d=2.4,${duck}[music];` +
  `[2:a]atrim=start=${heardFrom.toFixed(2)}:duration=${lasts.toFixed(2)},asetpts=PTS-STARTPTS,afade=t=in:d=0.04,afade=t=out:st=${(lasts - 0.3).toFixed(2)}:d=0.3,volume=4dB,adelay=${Math.round(at * 1000)}:all=1[line];` +
  `[music][line]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.89:level=false[sound]`,
  "-map", "[picture]", "-map", "[sound]", "-c:v", "libx264", "-preset", "medium", "-crf", "21", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-t", total.toFixed(3), out], { stdio: "inherit" });
if (made.status !== 0) throw new Error("ffmpeg failed");
// The still shown before it plays: the phone beside the web app, both on the same day.
const still = join(work, "frames", `${String(Math.round(POSTER * BEAT / 1000 * FPS)).padStart(5, "0")}.jpg`);
if (spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-i", still, "-q:v", "3", join(here, "poster.jpg")], { stdio: "inherit" }).status !== 0) throw new Error("no poster");
console.log(`${FRAMES} frames, ${total.toFixed(1)} s, made in ${Math.round((Date.now() - began) / 1000)} s -> ${out}`);
process.exit(0);
