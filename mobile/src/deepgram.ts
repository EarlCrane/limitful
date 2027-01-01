/** Deepgram, which turns speech into text on its own computers, with the person's own key. The audio is sent to it. */

import { Failed, Stopped } from "./claude";
import type { Spoken } from "./library";

const API = "https://api.deepgram.com/v1/";
// Left out of training its models, which Deepgram otherwise does, and charges less for.
const LISTEN = "listen?model=nova-3&detect_language=true&utterances=true&punctuate=true&smart_format=true&mip_opt_out=true";

async function call(key: string, path: string, audio?: Uint8Array, signal?: AbortSignal): Promise<any> {
  const stop = new AbortController(), end = () => stop.abort();
  signal?.addEventListener("abort", end);
  const timer = setTimeout(() => stop.abort(), 60_000);
  try {
    const reply = await fetch(API + path, { signal: stop.signal, headers: { Authorization: `Token ${key}`, ...(audio && { "Content-Type": "audio/ogg" }) },
      ...(audio && { method: "POST", body: audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer }) });
    if (reply.status === 401 || reply.status === 403) throw new Stopped("Deepgram did not accept the key. Check it in Settings.");
    if (reply.status === 402) throw new Stopped("The Deepgram account behind the key has no credit left.");
    if (reply.status === 429) throw new Stopped("Deepgram is taking no more requests for now.");
    if (reply.status >= 500) throw new Stopped("Deepgram is not answering properly.");
    if (!reply.ok) throw new Failed(`Deepgram refused a recording (${reply.status}).`);
    return await reply.json();
  } catch (error) {
    if (error instanceof Stopped || error instanceof Failed) throw error;
    throw new Stopped("Could not reach Deepgram. Check this phone’s connection.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
  }
}

export async function listen(key: string, ogg: Uint8Array, signal?: AbortSignal): Promise<Spoken[]> {
  const said = (await call(key, LISTEN, ogg, signal))?.results?.utterances;
  if (!Array.isArray(said)) throw new Failed("Deepgram’s reply could not be read.");
  return said.filter((each) => typeof each?.transcript === "string" && each.transcript.trim() && Number.isFinite(each.start))
    .map((each) => ({ start: each.start * 1000, end: Math.max(Number(each.end) || 0, each.start + 0.05) * 1000, text: each.transcript.trim().replace(/\s+/g, " ") }))
    .sort((a, b) => a.start - b.start);
}

/** Whether Deepgram accepts a key. Sends no audio and costs nothing. */
export const check = async (key: string) => { await call(key, "projects"); };
