import { sha256 } from "@noble/hashes/sha2.js";
import { File, Paths } from "expo-file-system";
import { opusDecode, opusStart, opusStop } from "expo-opus";
import { AppState } from "react-native";
import { initWhisper } from "whisper.rn/index";
import { envelope, unpack, wavHeader } from "./audio";
import { toHex } from "./pendant/bytes";
import { concat } from "./pendant/protocol";
import { openQueue } from "./queue";

const model = () => new File(Paths.document, "whisper-tiny.bin");
const bytes = 77691713;
export const installed = () => model().exists && model().size === bytes;

export function uninstall() {
  if (model().exists) model().delete();
}

export async function install() {
  const temp = new File(Paths.cache, "whisper.part");
  try {
    await File.downloadFileAsync("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
      temp, { idempotent: true });
    const hash = sha256.create();
    const handle = temp.open();
    try {
      for (let offset = 0; offset < temp.size; offset += 1048576) {
        hash.update(await handle.readBytes(Math.min(1048576, temp.size - offset)));
      }
    } finally {
      handle.close();
    }
    if (toHex(hash.digest()) !== "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21") {
      throw new Error("The speech model download was incomplete. Try again.");
    }
    if (model().exists) model().delete();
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

const skipped: number[] = [];

/** Returns how many recordings had to be passed over. They are tried again when the app is next started. */
export async function transcribe(active: () => boolean, updated: () => void): Promise<number> {
  const { library } = await openQueue();
  let clip = await library.next(skipped);
  if (!clip || !active()) return skipped.length;
  const whisper = await initWhisper({ filePath: model().uri, useGpu: false, useCoreMLIos: false });
  try {
    while (clip && active() && AppState.currentState === "active") {
      // One recording that cannot be read must not hold up every one behind it.
      const file = await renderAudio([clip.id], "speech").catch(() => null);
      if (!file) {
        skipped.push(clip.id);
        clip = await library.next(skipped);
        continue;
      }
      try {
        const result = await whisper.transcribe(file.uri, { language: "auto" }).promise;
        if (result.isAborted) return skipped.length;
        await library.transcribed(clip, result.result.trim());
        updated();
      } finally {
        if (file.exists) file.delete();
      }
      clip = await library.next(skipped);
    }
  } finally {
    await whisper.release();
  }
  return skipped.length;
}
