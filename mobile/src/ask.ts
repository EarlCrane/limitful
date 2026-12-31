/** Ask, on the phone: Claude looks through what is here with the same tools it has on the computer. */

import type { Answer, Reminder, Said } from "./archive";
import { type Block, type Claude, Declined, Failed, type Message, send, textOf } from "./claude";
import { dayKey, fromKey, shiftDay } from "./dates";
import prompts from "./prompts.json";
import { allDays, daysWith, heard, type Linked, type Local, talksOn } from "./shelf";
import type { Line, Talk } from "./talks";
import { hour } from "./write";

const TURNS = 14, HITS = 40, PAGE = 250, MOST_TALKS = 200, MOST_REMINDERS = 100;
const STATES: Record<string, string> = { suggested: "suggested", accepted: "to do", done: "done", dismissed: "dismissed" };
const stamp = (ms: number) => `${dayKey(ms)} ${hour(ms)}`;
const wordsOf = (query: string) => (query.toLowerCase().match(/[\p{L}\p{N}_']+/gu) ?? []).filter((word) => word.length > 1).slice(0, 8);
const count = (text: string, words: string[]) => words.filter((word) => text.toLowerCase().includes(word)).length;

/** The lookups. Lines and conversations are numbered as they are first shown, for as long as one question lasts. */
export function lookup(local: Local, linked: Linked) {
  const lines: Line[] = [], lineNumbers = new Map<string, number>();
  const talks: Talk[] = [], talkNumbers = new Map<number, number>();
  const number = <T, K>(list: T[], known: Map<K, number>, key: K, item: T) => {
    if (!known.has(key)) known.set(key, list.push(item));
    return known.get(key)!;
  };
  const L = (line: Line) => `[L${number(lines, lineNumbers, `${line.start} ${line.text}`, line)}]`;
  const C = (talk: Talk) => number(talks, talkNumbers, talk.start, talk);
  const show = (line: Line) => `${line.who ?? "Unknown"}: ${line.text}`;

  /** The days asked for, as a test. Null if a date is not one. */
  function between(from: string, to: string): ((ms: number) => boolean) | null {
    const good = (date: string) => !date || (/^\d{4}-\d\d-\d\d$/.test(date) && !Number.isNaN(fromKey(date)));
    if (!good(from) || !good(to)) return null;
    const lo = from ? fromKey(from) : -Infinity, hi = to ? shiftDay(fromKey(to), 1) : Infinity;
    return (ms) => ms >= lo && ms < hi;
  }
  const badDates = "Dates must look like 2026-11-08.";

  const tools = {
    async search_lines(query: string, from: string, to: string) {
      const words = wordsOf(query), within = between(from, to);
      if (!words.length) return "Give at least one word to search for.";
      if (!within) return badDates;
      const found: { talk: Talk; line: Line; score: number }[] = [];
      for (const day of (await daysWith(local, linked, words)).filter(within)) {
        for (const talk of await talksOn(local, linked, day)) {
          for (const line of talk.lines) {
            const score = count(line.text, words);
            if (score) found.push({ talk, line, score });
          }
        }
      }
      if (!found.length) return `No line contains any of: ${words.join(", ")}.`;
      const best = found.sort((a, b) => b.score - a.score || b.line.start - a.line.start).slice(0, HITS);
      return [`${found.length} lines contain at least one of: ${words.join(", ")}. Showing the ${best.length} best matches (most words matched, then newest).`,
        ...best.map(({ talk, line }) => `${L(line)} ${stamp(line.start)} ${line.who ?? "Unknown"} (conversation ${C(talk)} "${talk.title}"): ${line.text}`)].join("\n");
    },
    async list_conversations(from: string, to: string) {
      const within = between(from, to);
      if (!within) return badDates;
      const shown: Talk[] = [];
      const days = (await allDays(local, linked)).filter(({ day }) => within(day));
      let more = false;
      for (const { day } of days) {
        if (shown.length >= MOST_TALKS) { more = true; break; }
        shown.push(...(await talksOn(local, linked, day)).filter((talk) => talk.lines.length || talk.told));
      }
      if (!shown.length) return "No conversations in that range.";
      return [`${shown.length} conversations:`, ...shown.reverse().map((talk) =>
        `conversation ${C(talk)} | ${stamp(talk.start)} to ${hour(talk.end)} | ${talk.lines.length} lines | ${talk.title}`),
      ...(more ? ["(earlier ones are left out; narrow the dates)"] : [])].join("\n");
    },
    async read_conversation(id: number, skip: number) {
      const talk = talks[id - 1];
      if (!talk) return `There is no conversation ${id}.`;
      const page = talk.lines.slice(skip, skip + PAGE), end = skip + page.length;
      return [`Conversation ${id}, "${talk.title}", ${stamp(talk.start)}, ${talk.lines.length} lines.`
        + (page.length < talk.lines.length ? ` Showing lines ${skip + 1} to ${end}.` : "")
        + (end < talk.lines.length ? ` For more, call again with skip=${end}.` : ""),
      ...page.map((line) => `${L(line)} ${hour(line.start)} ${show(line)}`)].join("\n");
    },
    async list_reminders(query: string, status: string, from: string, to: string) {
      const words = wordsOf(query), within = between(from, to);
      if (query.trim() && !words.length) return "Give at least one word to look for, or leave the query out.";
      if (status && !Object.values(STATES).includes(status)) return `status must be one of: ${Object.values(STATES).join(", ")}.`;
      if (!within) return badDates;
      const when = (item: Reminder) => item.line?.start ?? item.start ?? 0;
      // The person's own notes to self are to do or done like any other, and came from no conversation.
      const own: Reminder[] = (await local.library.tasks()).map((task) => ({ id: 0, text: task.text, status: task.done ? "done" : "accepted", from: "", start: task.made_ms ?? 0 }));
      let items = [...await heard(local, linked), ...own].filter((item) => within(when(item)) && (status ? STATES[item.status] === status : item.status !== "dismissed"));
      if (words.length) items = items.filter((item) => count(item.text, words)).sort((a, b) => count(b.text, words) - count(a.text, words));
      if (!items.length) return `No ${status ? status + " " : ""}reminders${words.length ? ` containing any of: ${words.join(", ")}` : ""}.`;
      const rows = [];
      for (const item of items.slice(0, MOST_REMINDERS)) {
        const at = item.line?.start;
        const talk = item.from && item.start ? (await talksOn(local, linked, new Date(item.start).setHours(0, 0, 0, 0))).find((each) => each.start <= item.start! && each.end >= item.start!) : undefined;
        const line = talk && at ? talk.lines.find((each) => each.start === at) : undefined;
        rows.push(`${STATES[item.status] ?? item.status} | ${when(item) ? stamp(when(item)) : "date not known"} | ${item.text} | ${talk ? `conversation ${C(talk)} "${talk.title}"` : "written down by the owner"}${line ? ` | said in ${L(line)}: ${line.text}` : ""}`);
      }
      return [`${items.length} reminders${items.length > rows.length ? `. Showing the first ${rows.length}; narrow the dates or add a query.` : ":"}`, ...rows].join("\n");
    },
  };

  return {
    /** Carry out one lookup. What the model sends is checked here. */
    async run(name: string, given: unknown, step: (what: string) => void): Promise<string> {
      const input = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
      const text = (key: string) => typeof input[key] === "string" ? input[key] as string : "";
      const whole = (key: string) => Number.isInteger(input[key]) ? Math.max(0, input[key] as number) : 0;
      const from = text("start_date"), to = text("end_date");
      if (name === "search_lines") { step(`Searching for “${text("query")}”`); return tools.search_lines(text("query"), from, to); }
      if (name === "list_conversations") { step("Looking through conversations"); return tools.list_conversations(from, to); }
      if (name === "read_conversation") {
        const id = whole("conversation_id");
        step(`Reading “${talks[id - 1]?.title ?? "a conversation"}”`);
        return tools.read_conversation(id, whole("skip"));
      }
      if (name === "list_reminders") { step("Looking at reminders"); return tools.list_reminders(text("query"), text("status"), from, to); }
      return `There is no tool called ${name}.`;
    },
    /** The lines an answer names as its sources. */
    cited(answer: string): Record<string, Said> {
      const out: Record<string, Said> = {};
      for (const [bracket] of answer.matchAll(/\[L\d+[^\]]*\]/g)) {
        for (const [n] of bracket.matchAll(/\d+/g)) if (lines[Number(n) - 1]) out[n] = lines[Number(n) - 1];
      }
      return out;
    },
    async coverage(): Promise<string> {
      const days = await allDays(local, linked);
      return days.length ? `The Lifelog has something on ${days.length} days, from ${dayKey(days[days.length - 1].day)} to ${dayKey(days[0].day)}.` : "The Lifelog is empty.";
    },
  };
}

export async function ask(local: Local, linked: Linked, claude: Claude, question: string, step: (what: string) => void = () => {}, earlier: Message[] = []): Promise<Answer> {
  const look = lookup(local, linked);
  const today = new Date();
  const system = `${prompts.ask.system}\n\nToday is ${today.toLocaleDateString("en-US", { weekday: "long" })}, ${dayKey(today.getTime())}. ${await look.coverage()}`;
  const messages: Message[] = [...earlier, { role: "user", content: question }];
  for (let turn = 0; turn < TURNS; turn++) {
    const reply = await send(claude, { system, tools: prompts.ask.tools, messages, cache_control: { type: "ephemeral" } }).catch((error) => {
      throw error instanceof Declined ? new Declined("Claude declined to answer that.") : error;
    });
    if (reply.stop_reason !== "tool_use") {
      const answer = textOf(reply);
      if (!answer) throw new Failed("Claude gave no answer. Ask again.");
      return { answer, lines: look.cited(answer) };
    }
    // Handed back unchanged, then every result in one message.
    messages.push({ role: "assistant", content: reply.content });
    const results: Block[] = [];
    for (const block of reply.content) {
      if (block.type === "tool_use") results.push({ type: "tool_result", tool_use_id: block.id, content: await look.run(block.name!, block.input, step) });
    }
    messages.push({ role: "user", content: results });
  }
  throw new Failed("Claude kept looking things up without an answer. Ask something narrower.");
}
