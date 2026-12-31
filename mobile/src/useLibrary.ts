/** What the pages show: this phone's recordings, joined with what the linked computer has written. */

import { Paths } from "expo-file-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { archive, type Reminder } from "./archive";
import { dayKey, fromKey, midnight, shiftDay } from "./dates";
import type { Status } from "./engine";
import type { Task } from "./library";
import { install, installed, transcribe } from "./media";
import { openQueue } from "./queue";
import type { Saved } from "./settings";
import { find, group, type Hit, keywords, type Talk } from "./talks";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const failed = (error: unknown) => Alert.alert("Limitful", message(error));

/** A day with something on it: how many conversations, and roughly how long they were in ms. */
export type Day = { day: number; talks: number; length: number };
type Local = Awaited<ReturnType<typeof openQueue>>;
export type Library = ReturnType<typeof useLibrary>;

/** About how long a line lasts, for a day the phone has words from but no audio. */
const LINE_MS = 4000;

export function useLibrary(saved: Saved, change: (next: Saved) => void, status: Status | null) {
  const [local, setLocal] = useState<Local>();
  const [pass, sync] = useState(0);
  const [version, update] = useState(0);
  const [days, setDays] = useState<Day[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [totals, setTotals] = useState({ duration: 0, untold: 0 });
  const [unsent, setUnsent] = useState(0);
  const [linkState, setLinkState] = useState<"checking" | "ok" | string>("checking"); // or what went wrong
  const [speech, setSpeech] = useState<"" | "downloading" | "working">("");
  const redraw = () => update((n) => n + 1);
  const again = () => sync((n) => n + 1);
  const linked = useMemo(() => local && saved.token ? archive(local.db, saved.address, saved.token) : null,
    [local, saved.address, saved.token]);

  useEffect(() => {
    openQueue().then(setLocal).catch(failed);
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") again(); });
    const timer = setInterval(() => { if (AppState.currentState === "active") again(); }, 60_000);
    return () => { sub.remove(); clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (status?.received && status.received % 25 === 0) redraw();
  }, [status?.received]);

  useEffect(() => {
    if (!linked || !local) return;
    let active = true;
    (async () => {
      await linked.refresh(() => active);
      if (active) redraw();
      if (active && saved.restore) {
        await linked.restore(local.restore, () => active && AppState.currentState === "active" && Paths.availableDiskSpace > 1024 ** 3);
      }
      if (active) setLinkState("ok");
    })().catch((error) => { if (active) setLinkState(message(error)); }).finally(() => { if (active) redraw(); });
    return () => { active = false; };
  }, [linked, local, pass, saved.restore]);

  useEffect(() => {
    if (!local) return;
    let active = true;
    (async () => {
      const [dates, archived, list, items, sums, waiting] = await Promise.all([
        local.library.dates(), linked?.calendar() ?? [], local.library.tasks(), linked?.reminders() ?? [], local.library.totals(), linked?.unsent() ?? 0,
      ]);
      if (!active) return;
      const found = new Map<number, Day>();
      for (const { start, total, duration } of dates) found.set(midnight(start), { day: midnight(start), talks: total, length: duration });
      for (const { day, lines, talks } of archived) {
        const ms = fromKey(day), here = found.get(ms);
        found.set(ms, { day: ms, talks: Math.max(talks, here && !talks ? here.talks : 0, 1), length: Math.max(here?.length ?? 0, lines * LINE_MS) });
      }
      setDays([...found.values()].sort((a, b) => b.day - a.day));
      setTasks(list); setReminders(items); setTotals(sums); setUnsent(waiting);
    })().catch(failed);
    return () => { active = false; };
  }, [local, linked, version, status?.lastSyncMs, pass]);

  // One at a time, newest first, for as long as the app is open.
  const running = useRef(false);
  const enabled = useRef(saved.speech);
  useEffect(() => {
    enabled.current = saved.speech;
    return () => { enabled.current = false; };
  }, [saved.speech]);
  useEffect(() => {
    if (!saved.speech || running.current || !installed()) return;
    running.current = true;
    setSpeech("working");
    transcribe(() => enabled.current, redraw).catch(failed).finally(() => { running.current = false; setSpeech(""); });
  }, [saved.speech, status?.lastSyncMs, pass]);

  async function talksOn(day: number): Promise<Talk[]> {
    if (!local) return [];
    const [clips, snapshot, marks] = await Promise.all([
      local.library.day(day), linked?.day(dayKey(day)), local.library.marks(day, shiftDay(day, 1)),
    ]);
    return group(clips, snapshot, marks);
  }

  return {
    local, linked, version, days, tasks, reminders, totals, unsent, linkState, redraw, again, talksOn,
    speech: { on: saved.speech && installed(), state: speech },
    async setSpeech(on: boolean) {
      if (!on) return change({ ...saved, speech: false });
      setSpeech("downloading");
      try { if (!installed()) await install(); change({ ...saved, speech: true }); } catch (error) { failed(error); } finally { setSpeech(""); }
    },
    /** Every conversation with these words in it, from this phone's own recordings and the computer's text. */
    async search(query: string): Promise<Hit[]> {
      const words = keywords(query);
      if (!local || !words.length) return [];
      const clips = await local.library.withWords(words);
      const wanted = new Set(clips.map((clip) => midnight(clip.start)));
      if (linked) for (const word of words) for (const { day } of await linked.days(word)) wanted.add(fromKey(day));
      const hits: Hit[] = [];
      for (const day of [...wanted].sort((a, b) => b - a).slice(0, 120)) hits.push(...find(await talksOn(day), words));
      return hits.sort((a, b) => b.found - a.found || b.talk.start - a.talk.start).slice(0, 60);
    },
    /** Remember this moment. */
    async mark(at = Date.now()) {
      if (!local) return;
      await local.library.mark(at);
      redraw();
    },
  };
}
