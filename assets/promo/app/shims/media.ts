// src/media.ts: Whisper is not run and nothing is decoded. The words are the made-up ones, and arrive one recording at a time.
import { openQueue } from "../../../../mobile/src/queue";
import { clips, envelope } from "../recordings";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
let have = false;
export const modelSize = "190 MB";
export const installed = () => have;
export const uninstall = () => { have = false; };
export const dropOld = () => {};
export async function install(_: AbortSignal, progress: (megabytes: number) => void) {
  for (let done = 0; done < 190; done += 19) { progress(done); await wait(70); }
  have = true;
}

const row = async (id: number) => (await (await openQueue()).db.getFirstAsync<{ start: number; duration: number }>("SELECT start,duration FROM clips WHERE id=?", id))!;
export const measure = async (id: number) => envelope((await row(id)).start);
export async function renderAudio(ids: number[]) {
  let ms = 0;
  for (const id of ids) ms += (await row(id)).duration;
  return { uri: "quiet#" + ms / 1000, exists: false, delete() {} };
}

export const oggOf = async (id: number) => new Uint8Array(id);
export async function listenHere() {
  return {
    async hear(id: number) {
      await wait(330);
      const { start, duration } = await row(id), said = clips.find((each) => Math.abs(each.start - start) < 5000);
      return said ? [{ start: 0, end: duration, text: said.text }] : [];
    },
    stop() {},
    async close() {},
  };
}
