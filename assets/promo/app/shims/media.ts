// src/media.ts: Whisper is not run and nothing is decoded. The words are the made-up ones, and arrive one recording at a time.
import { openQueue } from "../../../../mobile/src/queue";
import { clips, envelope } from "../recordings";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
let have = false;
export const installed = () => have;
export const uninstall = () => { have = false; };
export async function install() { await wait(700); have = true; }

export async function renderAudio(id: number, _purpose: "play" | "speech", peaks?: (values: number[]) => void) {
  const { db } = await openQueue();
  const row = await db.getFirstAsync<{ start: number; duration: number }>("SELECT start,duration FROM clips WHERE id=?", id);
  peaks?.(envelope(row!.start));
  return { uri: "quiet#" + row!.duration / 1000, exists: false, delete() {} };
}

export async function transcribe(active: () => boolean, updated: () => void) {
  const { library } = await openQueue();
  for (let clip = await library.next(); clip && active(); clip = await library.next()) {
    await wait(330);
    const said = clips.find((each) => Math.abs(each.start - clip!.start) < 5000);
    await library.transcribed(clip, said?.text ?? "");
    updated();
  }
  return 0;
}
