/** Recordings as files anyone can open: a zip of Ogg audio, a transcript for each day, and the reminders. */

import { strToU8, Zip, ZipPassThrough } from "fflate";

import { unpack } from "./audio";
import type { Clip, Task } from "./library";
import { oggOpus } from "./ogg";

const two = (n: number) => String(n).padStart(2, "0");

export function names(ms: number) {
  const at = new Date(ms);
  return {
    day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}`,
  };
}

export const fileName = (clip: Clip) => `${names(clip.start).day}_${names(clip.start).time}_${clip.id}`;

export function transcript(clip: Clip): string {
  const time = names(clip.start).time.replace(/-/g, ":");
  return `## ${time}${clip.title ? ` ${clip.title}` : ""}\n\n${clip.transcript || (clip.transcript === null ? "(not transcribed)" : "(no speech detected)")}\n`;
}

/**
 * Written a recording at a time, so a month of audio never has to fit in memory. A recording
 * whose audio cannot be read is named in the zip instead of ending the export.
 */
export async function bundle(options: {
  clips: Clip[]; // oldest first
  tasks: Task[];
  audio(id: number): Promise<{ data: Uint8Array }[]>;
  write(bytes: Uint8Array): Promise<void>;
  progress?(done: number, total: number): void;
}): Promise<{ problems: number }> {
  let chunks: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else chunks.push(chunk);
  });
  const add = async (name: string, bytes: Uint8Array) => {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(bytes, true);
    await flush();
  };
  const flush = async () => {
    if (failure) throw failure;
    const ready = chunks;
    chunks = [];
    for (const chunk of ready) if (chunk.length) await options.write(chunk);
  };

  const days = new Map<string, string[]>();
  const problems: string[] = [];
  for (const [index, clip] of options.clips.entries()) {
    const { day } = names(clip.start);
    days.set(day, [...(days.get(day) ?? []), transcript(clip)]);
    const packets = (await options.audio(clip.id)).flatMap(({ data }) => unpack(data).packets);
    if (packets.length) await add(`audio/${day}/${fileName(clip)}.ogg`, oggOpus(packets));
    else problems.push(fileName(clip));
    options.progress?.(index + 1, options.clips.length);
  }
  for (const [day, parts] of days) await add(`transcripts/${day}.md`, strToU8(`# ${day}\n\n${parts.join("\n")}`));
  if (options.tasks.length) {
    await add("reminders.md", strToU8(options.tasks.map((task) => `- [${task.done ? "x" : " "}] ${task.text}\n`).join("")));
  }
  if (problems.length) await add("unreadable.txt", strToU8(`No audio could be read for:\n${problems.join("\n")}\n`));
  zip.end();
  await flush();
  return { problems: problems.length };
}
