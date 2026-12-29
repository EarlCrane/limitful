// The composition: everything round the two real pages, as a function of the beat. Nothing here runs on a clock.
const $ = (id) => document.getElementById(id);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const out = (p) => 1 - Math.pow(1 - clamp(p), 4);
const both = (p) => { p = clamp(p); return p < .5 ? 8 * p ** 4 : 1 - Math.pow(-2 * p + 2, 4) / 2; };
const mix = (a, b, p) => a + (b - a) * p;

/** Keyframes: [beat, {values}], eased from each to the next. */
const track = (keys) => (b) => {
  let i = 0;
  while (i < keys.length - 1 && keys[i + 1][0] <= b) i++;
  const [from, a] = keys[i], next = keys[i + 1];
  if (!next || b <= from) return a;
  const p = both((b - from) / (next[0] - from)), value = {};
  for (const k of Object.keys(a)) value[k] = mix(a[k], next[1][k] ?? a[k], p);
  return value;
};

const INK = "#13201a", PAPER = "#eef2ef", GOLD = "#f4c63a", GREEN = "#0b6b58", SOFT = "#a9b8b0", DIM = "#566960";

// Each wash of colour opens as a circle from a point: [beat, colour, x, y].
const washes = [[0, PAPER, 960, 540], [4, GOLD, 1390, 560], [8, INK, 1390, 560], [34, GREEN, 1300, 520], [56.3, GOLD, 560, 260],
  [62, PAPER, 560, 540], [90, INK, 960, 540]];
for (const [, colour] of washes) { const d = document.createElement("div"); d.className = "wash"; d.style.cssText = `position:absolute;background:${colour}`; $("washes").append(d); }

// Words: from, to, where, size, colour, lines, and a quieter line under them.
const texts = [
  { a: .1, z: 3.9, x: 130, y: 400, s: 138, c: INK, t: ["Limitless", "shut down."] },
  { a: 4.3, z: 7.9, x: 130, y: 400, s: 138, c: INK, t: ["Your pendant", "didn’t."] },
  { a: 10, z: 13.6, x: 130, y: 610, s: 84, c: GOLD, t: ["Now an app", "for your phone."] },
  { a: 14.3, z: 23.6, x: 110, y: 130, s: 92, c: PAPER, t: ["Straight from", "your pendant."], sub: "No computer. No account.", sc: SOFT },
  { a: 24.3, z: 33.7, x: 130, y: 360, s: 108, c: PAPER, t: ["Transcribed", "on the phone."], sub: "Even in airplane mode.", sc: GOLD, sa: 28 },
  { a: 34.4, z: 41.6, x: 130, y: 400, s: 124, c: PAPER, t: ["Name it.", "Hear it again."] },
  { a: 41.9, z: 48.4, x: 130, y: 330, s: 92, c: GOLD, t: ["“A pilot. One depot,", "six weeks, with real", "numbers at the end.”"], pace: .62 },
  { a: 48.9, z: 50.6, x: 130, y: 430, s: 92, c: PAPER, t: ["“Done. Which depot?”"], pace: .3 },
  { a: 50.9, z: 56.1, x: 130, y: 380, s: 92, c: GOLD, t: ["“The northern one.", "It’s our worst for fuel.”"], pace: .4 },
  { a: 56.7, z: 61.7, x: 900, y: 370, s: 128, c: INK, t: ["Search every", "word of it."], sub: "Offline, on the phone." , sc: INK },
  { a: 62.4, z: 69.6, x: 0, w: 1920, y: 64, s: 82, c: INK, t: ["Near your computer, it syncs."], mid: 1 },
  { a: 70.2, z: 75.7, x: 0, w: 1920, y: 64, s: 82, c: INK, t: ["Recaps and notes, in the web client."], mid: 1 },
  { a: 76.3, z: 84, x: 0, w: 1920, y: 64, s: 82, c: INK, t: ["Ask it anything."], mid: 1 },
  { a: 84.4, z: 89.7, x: 0, w: 1920, y: 64, s: 82, c: INK, t: ["Reminders, on both."], mid: 1 },
  { a: 90.4, z: 96.6, x: 0, w: 1920, y: 372, s: 118, c: PAPER, t: ["Your conversations,", "on your own devices."], sub: "Nothing leaves them unless you choose.", sc: GOLD, sa: 92.5, mid: 1 },
  { a: 98.4, z: 200, x: 0, w: 1920, y: 520, s: 74, c: PAPER, t: ["Keep the pendant. Keep your recordings."], mid: 1 },
];
for (const t of texts) {
  const d = document.createElement("div");
  d.className = "words" + (t.mid ? " mid" : "");
  d.style.cssText = `position:absolute;left:${t.x}px;top:${t.y}px;font-size:${t.s}px;color:${t.c};${t.w ? `width:${t.w}px` : ""}`;
  d.innerHTML = t.t.map((line) => `<span class="line">${line.split(" ").map((w) => `<span class="w"><b>${w}</b></span>`).join(" ")}</span>`).join("")
    + (t.sub ? `<span class="sub" style="font-size:${Math.max(38, t.s * .4)}px;color:${t.sc}">${t.sub}</span>` : "");
  $("text").append(d);
  t.el = d; t.words = [...d.querySelectorAll("b")]; t.under = d.querySelector(".sub");
}
const last = document.createElement("div");
last.className = "mid";
last.style.cssText = "position:absolute;left:0;width:1920px;top:660px";
last.innerHTML = `<div style="font:600 44px/1.3 'Outfit Display';color:${GOLD}">github.com/andreibondarev/limitful</div>
  <div style="font:400 32px/1.4 'Outfit Display';color:${SOFT};margin-top:14px">Free and open source.</div>
  <div style="font:400 23px/1.5 'Outfit Display';color:#8c9c94;margin-top:118px">The phone app is experimental, and for now you build it yourself. The conversations are made up and the voices synthetic.<br>Not affiliated with Limitless or Meta.</div>`;
$("text").append(last);
fetch("/video/wordmark.svg").then((r) => r.text()).then((svg) => { $("logo").innerHTML = svg.replace(/<title[^>]*>.*?<\/title>/, ""); });

for (let i = 0; i < 4; i++) $("rings").append(document.createElement("i"));
for (let i = 0; i < 34; i++) { const d = document.createElement("div"); d.className = "dot"; $("dots").append(d); }

const pendant = track([
  [0, { x: 1330, y: 560, s: 1.02, r: 7 }], [4, { x: 1390, y: 560, s: 1.1, r: 2 }], [8, { x: 1390, y: 560, s: 1.18, r: -3 }],
  [9.4, { x: 1390, y: 1700, s: 1, r: -20 }], [13.4, { x: 420, y: 1600, s: .62, r: -14 }], [15.6, { x: 440, y: 740, s: .62, r: -8 }],
  [23, { x: 440, y: 730, s: .62, r: -4 }], [24.6, { x: 300, y: 1600, s: .62, r: -16 }]]);
const phone = track([
  [8, { x: 1380, y: 1800, s: 1.12, ry: -34, rx: 14, rz: 6 }], [10.6, { x: 1380, y: 540, s: 1.12, ry: -16, rx: 5, rz: 2 }],
  [15, { x: 1400, y: 540, s: 1.13, ry: -5, rx: 2, rz: 0 }], [24, { x: 1390, y: 540, s: 1.13, ry: -5, rx: 2, rz: 0 }],
  [26, { x: 1390, y: 600, s: 1.3, ry: -9, rx: 3, rz: 1 }], [33, { x: 1390, y: 590, s: 1.3, ry: -7, rx: 3, rz: 1 }],
  [35, { x: 1400, y: 700, s: 1.52, ry: 0, rx: 0, rz: 0 }], [40, { x: 1400, y: 700, s: 1.52, ry: 0, rx: 0, rz: 0 }],
  [43, { x: 1420, y: 740, s: 1.62, ry: -8, rx: 3, rz: 1 }], [54.8, { x: 1420, y: 700, s: 1.62, ry: -4, rx: 2, rz: 0 }],
  [56.8, { x: 510, y: 720, s: 1.46, ry: 9, rx: 3, rz: -1.500 }], [61, { x: 510, y: 700, s: 1.46, ry: 6, rx: 3, rz: -1 }],
  [63.4, { x: 280, y: 610, s: .92, ry: 0, rx: 0, rz: 0 }], [69.4, { x: 280, y: 610, s: .92, ry: 0, rx: 0, rz: 0 }],
  [71.2, { x: -400, y: 610, s: .92, ry: 20, rx: 0, rz: -4 }], [83.4, { x: -400, y: 640, s: 1, ry: 16, rx: 0, rz: -4 }],
  [85.2, { x: 280, y: 610, s: .92, ry: 0, rx: 0, rz: 0 }], [89.3, { x: 280, y: 610, s: .92, ry: 0, rx: 0, rz: 0 }], [91, { x: 280, y: 1800, s: .9, ry: 0, rx: 0, rz: 0 }]]);
const web = track([
  [62, { x: 2700, y: 620, s: .96, ry: -24 }], [64, { x: 1190, y: 620, s: .96, ry: 0 }], [69.6, { x: 1190, y: 620, s: .96, ry: 0 }],
  [71.4, { x: 960, y: 700, s: 1.2, ry: 0 }], [83.6, { x: 960, y: 700, s: 1.2, ry: 0 }], [85.4, { x: 1190, y: 620, s: .96, ry: 0 }],
  [89.3, { x: 1190, y: 620, s: .96, ry: 0 }], [91, { x: 1190, y: 1800, s: .9, ry: 0 }]]);

const taps = [];  // { beat, x, y, on }
window.stage = {
  tap(beat, x, y, on = "tap") { taps.push({ beat, x, y, on }); },
  flags: { plane: false },
  render(b) {
    washes.forEach(([at, , x, y], i) => {
      const d = $("washes").children[i], p = i ? both((b - at + .25) / 1.5) : 1;
      d.style.display = p > 0 ? "" : "none";
      d.style.clipPath = p < 1 ? `circle(${p * 1900}px at ${x}px ${y}px)` : "none";
    });

    const q = pendant(b), bob = Math.sin(b * .7) * 9;
    $("pendant").style.transform = `translate(${q.x - 450}px, ${q.y - 450 + bob}px) scale(${q.s}) rotate(${q.r}deg)`;
    $("pendant").style.filter = b < 9 ? "drop-shadow(0 30px 36px rgba(19,32,26,.3))" : "brightness(1.9) contrast(.86) drop-shadow(0 0 40px rgba(113,197,169,.4))";
    $("pendant").style.display = b < 25 ? "" : "none";
    [...$("rings").children].forEach((ring, i) => {
      const p = ((b - 16) / 3 + i / 4) % 1, on = clamp((b - 16) / 1) * (1 - clamp((b - 22.4) / 1));
      const size = 330 + p * 620;
      ring.style.cssText = `left:${q.x - size / 2}px;top:${q.y - size / 2}px;width:${size}px;height:${size}px;opacity:${b > 16 ? on * (1 - p) * .55 : 0}`;
    });

    // What travels: sound from the pendant to the phone, then from the phone to the computer.
    const legs = [[17.4, 22.6, 610, 1130, 700], [64.2, 66.6, 440, 1180, 640]];
    [...$("dots").children].forEach((d, i) => {
      const leg = legs.find(([from, to]) => b > from && b < to + 1.6);
      if (!leg) return void (d.style.opacity = 0);
      const [from, to, x0, x1, y] = leg, n = $("dots").children.length;
      const turn = (b - from) / 2.4 + i / n, p = turn % 1, born = b - p * 2.4;
      const h = 14 + 54 * Math.abs(Math.sin(i * 2.3) * Math.cos(i * .7)) * Math.sin(p * Math.PI);
      const seen = born > from - .05 && born < to ? Math.min(1, p * 6, (1 - p) * 6) : 0;
      d.style.cssText = `left:${mix(x0, x1, p)}px;top:${y - h / 2}px;width:6px;height:${h}px;opacity:${seen};background:${b > 40 ? GREEN : GOLD}`;
    });

    const f = phone(b);
    $("phone").style.transform = `translate(${f.x - 210}px, ${f.y - 440}px) perspective(1900px) scale(${f.s}) rotateY(${f.ry}deg) rotateX(${f.rx}deg) rotateZ(${f.rz}deg)`;
    $("phone").style.visibility = b > 8 && b < 91 && f.x > -390 ? "" : "hidden";
    $("plane").style.display = this.flags.plane ? "" : "none";
    $("bars").style.display = this.flags.plane ? "none" : "";
    const w = web(b);
    $("web").style.transform = `translate(${w.x - 640}px, ${w.y - 422}px) perspective(2200px) scale(${w.s}) rotateY(${w.ry}deg)`;
    $("web").style.visibility = b > 62 && b < 91 ? "" : "hidden";

    for (const id of ["tap", "webtap"]) {
      const t = taps.findLast((each) => each.on === id && b >= each.beat - .5 && b < each.beat + .7);
      const el = $(id);
      if (!t) { el.style.opacity = 0; continue; }
      const p = b - t.beat, size = p < 0 ? mix(64, 40, out((p + .5) / .5)) : mix(40, 92, out(p / .7));
      el.style.cssText = `left:${t.x - size / 2}px;top:${t.y - size / 2}px;width:${size}px;height:${size}px;opacity:${p < 0 ? clamp((p + .5) * 5) : 1 - clamp(p / .7)}`;
    }

    for (const t of texts) {
      const on = b >= t.a && b < t.z;
      t.el.style.display = on ? "" : "none";
      if (!on) continue;
      const leave = both((b - t.z + .55) / .55);
      t.words.forEach((word, i) => {
        const p = out((b - t.a - i * (t.pace ?? .22)) / 1.2);
        word.style.transform = `translateY(${(1 - p) * 118 - leave * 118}%)`;
      });
      if (t.under) {
        const p = out((b - (t.sa ?? t.a + 1.4)) / 1.4);
        t.under.style.opacity = p * (1 - leave);
        t.under.style.transform = `translateY(${(1 - p) * 26}px)`;
      }
    }

    // The name: once as the app arrives, once at the end.
    const first = b < 60, at = first ? 8.7 : 97, p = out((b - at) / 1.5), gone = first ? both((b - 13.1) / .6) : 0;
    $("logo").style.display = p > 0 && gone < 1 ? "" : "none";
    $("logo").style.opacity = p * (1 - gone);
    $("logo").style.transform = first ? `translate(116px, ${330 + (1 - p) * 60 - gone * 50}px) scale(${mix(.92, 1, p)})` : `translate(530px, ${230 + (1 - p) * 60}px) scale(${mix(.92, 1, p)})`;
    const e = out((b - 100) / 1.6);
    last.style.opacity = e;
    last.style.transform = `translateY(${(1 - e) * 24}px)`;
  },
};
