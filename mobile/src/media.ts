import { sha256 } from "@noble/hashes/sha2.js";
import { File, Paths } from "expo-file-system";
import { opusDecode, opusStart, opusStop } from "expo-opus";
import { Platform } from "react-native";
import { initWhisper } from "whisper.rn/index";
import { envelope, unpack, wavHeader } from "./audio";
import { toHex } from "./pendant/bytes";
import { concat } from "./pendant/protocol";
import type { Spoken } from "./library";
import { oggOpus } from "./ogg";
import { openQueue } from "./queue";

/** Whisper, by OpenAI: the best one the phone can keep up with. An iPhone runs it on its graphics chip, Android on the processor. */
const WHISPER = Platform.OS === "ios"
  ? { name: "ggml-small-q5_1.bin", megabytes: 190, hash: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" }
  : { name: "ggml-base-q5_1.bin", megabytes: 60, hash: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898" };
export const modelSize = `${WHISPER.megabytes} MB`;
const model = () => new File(Paths.document, WHISPER.name);
// Only a file whose contents were checked is ever given this name.
export const installed = () => model().exists;

export function uninstall() {
  if (model().exists) model().delete();
}
/** The first version used a smaller model. Nothing reads it now. */
export function dropOld() {
  const old = new File(Paths.document, "whisper-tiny.bin");
  if (old.exists) old.delete();
}

export async function install(signal: AbortSignal, progress: (megabytes: number) => void) {
  const temp = new File(Paths.cache, "whisper.part");
  try {
    await File.downloadFileAsync("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/" + WHISPER.name,
      temp, { idempotent: true, signal, onProgress: ({ bytesWritten }) => progress(Math.round(bytesWritten / 1e6)) });
    const hash = sha256.create();
    const handle = temp.open();
    try {
      for (let offset = 0; offset < temp.size; offset += 1048576) {
        hash.update(await handle.readBytes(Math.min(1048576, temp.size - offset)));
        // Hashing holds everything else up, so let the screen have a turn.
        if (offset % 8388608 === 0) await new Promise((done) => setTimeout(done, 0));
        if (signal.aborted) throw new Error("Stopped.");
      }
    } finally {
      handle.close();
    }
    if (toHex(hash.digest()) !== WHISPER.hash) throw new Error("The speech model download was incomplete. Try again.");
    uninstall();
    await temp.move(model());
  } catch (error) {
    if (temp.exists) temp.delete();
    throw error;
  }
}

/** A recording as sound: 16 kHz, mono, 16 bits. Its shape is kept the first time, to be drawn later. */
async function decode(id: number): Promise<Uint8Array[]> {
  const { library } = await openQueue();
  const pages = await library.audio(id);
  const pcm: Uint8Array[] = [];
  let good = 0;
  // The decoder has one state. Never interleave two clips.
  opusStart();
  try {
    for (const { data } of pages) {
      for (const packet of unpack(data).packets) {
        const samples = opusDecode(packet.slice(), packet.length);
        // A damaged frame becomes silence, so the rest of the recording still plays and keeps its timing.
        if (samples.length) good++;
        pcm.push(samples.length ? samples : new Uint8Array(packet[0] & 8 ? 640 : 320));
      }
    }
  } finally {
    opusStop();
  }
  if (!good) throw new Error("The audio in this recording could not be read.");
  return pcm;
}

/** The shape of a recording's sound. The last one made can still grow, so `whole` says whether to keep it. */
export async function measure(id: number, whole: boolean): Promise<number[]> {
  const { library } = await openQueue();
  const known = await library.peaks(id);
  if (known) return known;
  const peaks = envelope(await decode(id), 64);
  if (whole) await library.keepPeaks(id, peaks);
  return peaks;
}

/** One file of these recordings, one after another. */
export async function renderAudio(ids: number[], purpose: "play" | "speech" | "share") {
  const file = new File(Paths.cache, purpose + "-" + ids[0] + ".wav");
  file.create({ overwrite: true });
  const handle = file.open();
  try {
    let size = 0;
    await handle.writeBytes(wavHeader(0)); // the length is not known yet
    for (const id of ids) {
      const sound = concat(...await decode(id));
      size += sound.length;
      await handle.writeBytes(sound);
    }
    handle.offset = 0;
    await handle.writeBytes(wavHeader(size));
  } catch (error) {
    handle.close();
    file.delete();
    throw error;
  }
  handle.close();
  return file;
}

/** A recording as a file for Deepgram: the pendant's own packets, not re-encoded. */
export async function oggOf(id: number): Promise<Uint8Array> {
  const { library } = await openQueue();
  return oggOpus((await library.audio(id)).flatMap(({ data }) => unpack(data).packets));
}

/** What Whisper writes for a sound that is not speech, such as [BLANK_AUDIO] or (music). */
const noise = /^\s*(?:[[(*][^\])*]*[\])*]\s*)*[.♪\s]*$/;

export type Hearing = {
  /** The words in a recording, or null if it was stopped. */
  hear(id: number): Promise<Spoken[] | null>;
  stop(): void;
  close(): Promise<void>;
};

/** Load the model. `front` is whether the app is on screen: iOS does not let it use the graphics chip otherwise. */
export async function listenHere(front: boolean): Promise<Hearing> {
  const open = (useGpu: boolean) => initWhisper({ filePath: model().uri, useGpu, useCoreMLIos: false });
  const gpu = Platform.OS === "ios" && front;
  const whisper = await open(gpu).catch((error) => { if (!gpu) throw error; return open(false); });
  let halt: (() => Promise<void>) | null = null, stopped = false;
  return {
    async hear(id) {
      const file = await renderAudio([id], "speech");
      try {
        if (stopped) return null;
        const run = whisper.transcribe(file.uri, { language: "auto" });
        halt = run.stop;
        const { segments, isAborted } = await run.promise;
        if (isAborted || stopped) return null;
        // Whisper counts in hundredths of a second.
        return segments.filter(({ text }) => !noise.test(text)).map(({ text, t0, t1 }) => ({ start: t0 * 10, end: Math.max(t1, t0 + 5) * 10, text: text.trim() }));
      } finally {
        halt = null;
        if (file.exists) file.delete();
      }
    },
    stop() { stopped = true; halt?.().catch(() => {}); },
    close: () => whisper.release(),
  };
}
