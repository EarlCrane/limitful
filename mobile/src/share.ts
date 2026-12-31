/** Getting recordings off this phone, through the share sheet. */

import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Share } from "react-native";

import { bundle, fileName } from "./bundle";
import { clock } from "./dates";
import type { Month } from "./library";
import { renderAudio } from "./media";
import { openQueue } from "./queue";
import type { Talk } from "./talks";

// The app shared with may still be reading a file after the share sheet closes, so files stay
// until the next share or launch instead of being deleted straight away.
const folder = () => new Directory(Paths.cache, "share");
export function tidy(): void {
  if (folder().exists) folder().delete();
}
function fresh(name: string): File {
  tidy();
  folder().create({ intermediates: true });
  return new File(folder(), name);
}

const LARGEST = 3.5 * 1024 ** 3; // a zip of this kind stops at 4 GB

/** Who said what and when, for a conversation the computer has worked out, or just the words. */
export const shareText = (talk: Talk) => Share.share({ title: talk.title, message: [talk.title, ...talk.lines.map((line) =>
  line.who ? `${clock(line.start)}  ${line.who}: ${line.text}` : line.text)].join("\n\n") });

/** WAV, since the pendant's own format does not open on an iPhone. */
export async function shareAudio(talk: Talk): Promise<void> {
  if (Paths.availableDiskSpace < talk.audio * 32 * 2 + 200 * 1024 ** 2) throw new Error("There is not enough free space on this phone to prepare the audio.");
  const made = await renderAudio(talk.clips.map((clip) => clip.id), "share");
  const file = fresh(`Limitful ${fileName(talk.clips[0])}.wav`);
  await made.move(file);
  await Sharing.shareAsync(file.uri, { mimeType: "audio/wav", UTI: "com.microsoft.waveform-audio" });
}

export async function exportMonth(month: Month, progress: (done: number, total: number) => void): Promise<number> {
  if (month.bytes > LARGEST) throw new Error("This month is too large for one file. Link the web app to back it up instead.");
  if (Paths.availableDiskSpace < month.bytes * 1.2 + 200 * 1024 ** 2) {
    throw new Error("There is not enough free space on this phone to prepare the export.");
  }
  const { library } = await openQueue();
  const file = fresh(`Limitful ${month.month}.zip`);
  file.create();
  const handle = file.open();
  let problems = 0;
  try {
    ({ problems } = await bundle({
      clips: await library.inMonth(month.month), tasks: await library.tasks(),
      audio: library.audio, write: (bytes) => handle.writeBytes(bytes), progress,
    }));
  } catch (error) {
    handle.close();
    tidy();
    throw error;
  }
  handle.close();
  await Sharing.shareAsync(file.uri, { mimeType: "application/zip", UTI: "public.zip-archive" });
  return problems;
}
