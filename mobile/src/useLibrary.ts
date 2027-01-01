/** What the pages show: this phone's recordings, joined with what the linked computer has written. */

import { Paths } from "expo-file-system";
import { useEffect, useMemo, useState } from "react";
import { Alert, AppState } from "react-native";
import { archive, type Reminder } from "./archive";
import { dayKey } from "./dates";
import { type Asked, answerIn, type By } from "./chats";
import type { Status } from "./engine";
import type { Task } from "./library";
import { installed, modelSize } from "./media";
import { openQueue } from "./queue";
import type { Saved } from "./settings";
import { allDays, type Day, daysWith, heard, type Local, recapOf, talksOn } from "./shelf";
import { find, type Hit, keywords, ours, type Talk } from "./talks";
import { onWork, retry, type Work } from "./work";
import { writeTalk } from "./write";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const failed = (error: unknown) => Alert.alert("Limitful", message(error));

export type { Day };
export type Library = ReturnType<typeof useLibrary>;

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
  const [work, setWork] = useState<Work | null>(null);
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
  useEffect(() => onWork(setWork), []);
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
      const [found, list, items, sums, waiting] = await Promise.all([
        allDays(local, linked), local.library.tasks(), heard(local, linked), local.library.totals(), linked?.unsent() ?? 0,
      ]);
      if (!active) return;
      setDays(found);
      setTasks(list); setReminders(items); setTotals(sums); setUnsent(waiting);
    })().catch(failed);
    return () => { active = false; };
  }, [local, linked, version, status?.lastSyncMs, pass, work?.changes]);

  const claude = saved.claudeKey ? { key: saved.claudeKey, model: saved.claudeModel } : null;
  const on = saved.speech && (saved.hears === "phone" || !!saved.deepgramKey);

  return {
    local, linked, days, tasks, reminders, totals, unsent, linkState, redraw, again,
    version: version + (work?.changes ?? 0),
    talksOn: async (day: number): Promise<Talk[]> => local ? talksOn(local, linked, day) : [],
    /** Bring an older day into the cache when opened; local recordings still work offline. */
    async linkedDay(day: number) {
      return linked?.open(dayKey(day)).catch(() => null) ?? null;
    },
    recap: async (day: number) => local && !saved.demo ? recapOf(local, linked, day) : null,
    /** Whether this phone can ask Claude by itself. */
    claude: !!claude,
    claudeProblem: work?.claude ?? null,
    speech: {
      on, state: work?.doing ?? "", problem: on ? work?.speech ?? null : null,
      /** The size of the model, or how much of it has arrived. */
      size: work?.doing === "downloading" ? `${work.got} of ${modelSize}` : modelSize,
      here: saved.hears === "phone",
      /** What the button to begin says. */
      offer: saved.hears === "deepgram" && saved.deepgramKey || installed() ? "Turn speech into text" : `Turn speech into text (${modelSize})`,
    },
    /** Turn speech into text, in the way last chosen, which is on this phone to begin with. */
    startSpeech: () => { if (on) retry(); else change({ ...saved, speech: true, hears: saved.deepgramKey ? saved.hears : "phone" }); },
    /** Who answers questions: this phone where it can, so that no computer is needed. */
    answers: (claude ? "phone" : linked ? "computer" : null) as By | null,
    /** Ask in a chat, or in a new one, and keep the answer. Gives the chat's number. */
    async ask(asked: Asked): Promise<number> {
      if (!local) throw new Error("Still opening your recordings. Try again.");
      return answerIn(local, linked, claude, asked);
    },
    /** Have one conversation written up now, however old it is. */
    async write(talk: Talk) {
      if (!local || !claude) return;
      await writeTalk(local, claude, talk);
      redraw();
    },
    /** Tick a reminder that was heard, or untick it. The list is left as it is, so the tick can be drawn first. */
    async tick(item: Reminder) {
      if (ours(item.id)) await local!.library.settle(-item.id, item.status === "done" ? "accepted" : "done");
      else await linked?.toggle(item);
    },
    /** Take away a reminder this phone picked out. */
    async dismiss(item: Reminder) {
      await local!.library.settle(-item.id, "dismissed");
      redraw();
    },
    /** Every conversation with these words in it, from this phone's own recordings and the computer's text. */
    async search(query: string): Promise<Hit[]> {
      const words = keywords(query);
      if (!local || !words.length) return [];
      const hits: Hit[] = [];
      for (const day of (await daysWith(local, linked, words)).slice(0, 120)) hits.push(...find(await talksOn(local, linked, day), words));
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
