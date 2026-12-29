// What the pretend pendant is carrying: made-up recordings from the day `limitful demo` calls day two of the summit.
// Each runs under two minutes, as the app cuts them, and reads as Whisper writes: no names, no titles.
declare const DAY: string, PEAKS: number[], TALK_SECONDS: number;

const at = (clock: string, days = 0) => new Date(`${DAY}T${clock}:00`).getTime() - days * 86_400_000;

export const clips = [
  { start: at("09:12", 3), seconds: 64, text: "Badge pick-up opens at eight on Monday. Let's meet at the side entrance, it's closer to our stand." },
  { start: at("08:20", 1), seconds: 41, text: "Screen's up and the demo is running. What are we actually trying to leave with? Ten conversations worth a follow-up. A badge scan doesn't count unless they run a fleet." },
  { start: at("14:15", 1), seconds: 52, text: "We're forty riders across two cities. Everything I've looked at is priced for companies ten times our size. How are you planning the routes today? A spreadsheet and a group chat." },
  { start: at("08:30"), seconds: 58, text: "Elena Ruiz from Castellan Foods is on the nine o'clock panel. I've got coffee with her straight after. And Nordvik? Tobias is in the cold-chain session at eleven." },
  { start: at("10:05"), seconds: TALK_SECONDS, text: "Elena, thanks for making time. On the panel you said fuel keeps you up at night. It does. A hundred and forty vans, three depots, and fuel is up eighteen percent on last year. Eighteen. How are the routes planned now? By hand. Each depot manager, the night before. And when a van breaks down? Then nobody plans again. We just run late. That's exactly where we help. What would you need to see before trying it? A pilot. One depot, six weeks, with real numbers at the end. Done. Which depot? The northern one. It's our worst for fuel. Easy. Anything else in the way? Our IT team. They won't look at anything without a security questionnaire. Then you'll have a pilot proposal and the questionnaire by Friday. Friday works. The board meets on the nineteenth, and I'd like to bring them a decision." },
  { start: at("11:40"), seconds: 71, text: "Tobias, good session. You said your planner can't mix chilled and frozen on one van. It can't, so we send two vans down the same street. It's absurd." },
  { start: at("13:02"), seconds: 88, text: "We have trackers in about nine thousand vehicles, and customers keep asking us for route planning. We don't want to build it. And we keep being asked for live vehicle positions." },
  { start: at("15:31"), seconds: 63, text: "We're twenty-two vans, and every café wants its bread before half past six. Can it plan around that? That's the part I needed to see." },
  { start: at("16:45"), seconds: 49, text: "Keep them warm with the demo on Wednesday. Golden Crust is small, but she could sign this month. I'll write up the Castellan pilot tonight." },
];

/** The shape of the sound: the real one for the recording that is played, a made-up one for the rest. */
export function envelope(start: number): number[] {
  if (Math.abs(start - at("10:05")) < 5000) return PEAKS;
  return Array.from({ length: 64 }, (_, i) => 0.25 + 0.7 * Math.abs(Math.sin(i * 12.9898 + start / 1e7) * Math.sin(i * 0.31)));
}
