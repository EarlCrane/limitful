/**
 * The app's one job in the background: when the pendant is near, pull its audio onto the
 * phone. If linked, also send it to the computer. The release policy determines when
 * the pendant can clear its copy. Bluetooth, storage and the network are handed in, so this runs in tests.
 */

import { sha256 } from "@noble/hashes/sha2.js";

import { toHex } from "./pendant/bytes";
import { type FlashPage, PAGE_SECONDS, pageCount, pageTimestampMs, type StorageState, storedPages } from "./pendant/protocol";
import { type Link, Pendant, PendantError, type SyncReason, type SyncResult } from "./pendant/sync";

export const pageId = (page: FlashPage) => toHex(sha256(page.data));

/** Pages held on the phone, with optional desktop backup. */
export interface Queue {
  /** Keep pages for good. One already held, or already passed on, is left as it is. */
  save(pages: FlashPage[]): Promise<void>;
  /** The oldest pages not yet passed on, up to about `maxBytes` of them. */
  pending(maxBytes: number): Promise<FlashPage[]>;
  /** The computer has these: keep the audio and remember the receipt. */
  markUploaded(ids: string[]): Promise<void>;
  /** A deleted recording is deliberately skipped even if the pendant offers it again. */
  uploaded(ids: string[]): Promise<boolean[]>;
  /** Pages nobody wanted recorded: never kept, and the pendant may delete them. */
  skip(ids: string[]): Promise<void>;
  needsFinish?(): Promise<boolean>;
  finished?(): Promise<void>;
  waiting(): Promise<number>;
}

export class SignedOut extends Error {}
export class Unreachable extends Error {}

/** How the pendant was at the end of a sync, for the computer to show: it cannot ask the pendant itself. */
export type Reading = { battery: number | null; pages: number; freePages: number; totalPages: number };

/** The Lifelog on the computer. Every call throws SignedOut or Unreachable. */
export interface Computer {
  report(reading: Reading): Promise<void>;
  upload(pages: FlashPage[]): Promise<void>;
  /** Everything waiting has been sent: cut it into recordings and transcribe it. */
  finish(): Promise<void>;
}

export interface Connection {
  link: Link;
  battery(): Promise<number | null>;
  close(): Promise<void>;
  /** Done for now, with nothing wrong. A radio that holds its connection open has this; otherwise it is closed. */
  rest?(): Promise<void>;
}

export interface Radio {
  /** Look for a pendant. Null if none is advertising nearby. */
  find(timeoutMs: number): Promise<{ open(): Promise<Connection> } | null>;
  /** Whether an error means the pendant will not talk until the phone is paired with it. */
  refused(err: unknown): boolean;
}

/** When the pendant may delete a page: once the computer has it, or as soon as this phone does. */
export type FreeWhen = "computer" | "phone";

/** What the person asked of the pendant's recording, kept while the app is closed. */
export type Control = {
  /** When this phone paused the pendant, or null if it is not paused as far as the phone knows. */
  pausedMs: number | null;
  /** When it is to start again by itself, or null for when the person says so. */
  resumeAtMs: number | null;
  /** Asked for, and not yet carried out: the pendant was out of reach. */
  wish: { on: boolean; sinceMs: number } | null;
  /** Recorded only because a pause had to wait for the pendant to come back. */
  skips: { fromMs: number; toMs: number }[];
};
export const NO_CONTROL: Control = { pausedMs: null, resumeAtMs: null, wish: null, skips: [] };

/** What was last heard from the pendant and the computer, to show before the first sync after opening. */
export type Last = Pick<Status, "lastSyncMs" | "battery" | "hoursFree" | "computerMs" | "stored">;

export type Status = {
  /** Whether the pendant is connected at this moment. */
  connected: boolean;
  /** Whether the pendant has been looked for since the app started. */
  tried: boolean;
  pendant: "idle" | "looking" | "away" | "connecting" | "syncing" | "error";
  /** What went wrong, in words for the person, when pendant is "error". */
  problem: string | null;
  received: number;
  total: number;
  /** When the download under way began. */
  startedMs: number | null;
  battery: number | null;
  /** Hours of recording space left on the pendant, when last asked. */
  hoursFree: number | null;
  /** Pages on this phone the computer does not have yet. */
  waiting: number;
  computer: "ok" | "unreachable" | "signed_out" | "unknown";
  /** When the computer last had everything on this phone. */
  computerMs: number | null;
  lastSyncMs: number | null;
  /** How the last download ended, and how much audio the pendant still held after it. */
  ended: SyncReason | null;
  left: number;
  /** Pages on the pendant when last asked, and how many of those are not on this phone. */
  stored: number | null;
  uncopied: number | null;
  /** Pages the last sync should have brought and did not. Until they come, an erase cannot copy everything first. */
  missing: number;
  /** The pendant is being erased. Nothing syncs meanwhile. */
  erasing: boolean;
  pausedMs: number | null;
  resumeAtMs: number | null;
  /** Waiting for the pendant to come back, to be paused or started again. */
  wish: "pause" | "resume" | null;
  changing: "pausing" | "resuming" | null;
  /** Why the last pause or resume did not happen, in words for the person. */
  pauseProblem: string | null;
};

/** Audio stamped this long after a pause was not already on its way to storage: the pendant was turned back on. */
const PAUSE_SLACK_MS = 10_000;
/** A pause carried out within this long of being asked for lost nothing worth deleting. */
const AT_ONCE_MS = 30_000;
/** A pause that waited longer than this is dropped and the audio kept: nobody means to delete a day of it. */
const WISH_MS = 12 * 3_600_000;
const UPLOAD_BYTES = 2 << 20;
const RETRY_COMPUTER_MS = 60_000;

export type EngineOptions = {
  radio: Radio;
  queue: Queue;
  computer?: Computer;
  stopped?(): boolean;
  freeWhen(): FreeWhen;
  /** Between syncs, have the pendant send audio as it hears it, purely as a sign there is more to fetch. */
  live?(): boolean;
  /** How things stood when the app was last closed. */
  control?: Control;
  last?: Last | null;
  /** Keep this for next time. */
  onControl?(control: Control): void;
  /** The pendant sent something between syncs. */
  onHeard?(): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  scanMs?: number;
  pairingMs?: number;
  sync?: { stallTimeoutMs?: number; statusTimeoutMs?: number; checkpointEveryPages?: number };
  settleMs?: number;
};

export class Engine {
  status: Status = {
    connected: false, tried: false, computerMs: null, startedMs: null, resumeAtMs: null, wish: null,
    pendant: "idle", problem: null, received: 0, total: 0, battery: null, hoursFree: null,
    waiting: 0, computer: "unknown", lastSyncMs: null, ended: null, left: 0,
    stored: null, uncopied: null, missing: 0, erasing: false,
    pausedMs: null, changing: null, pauseProblem: null,
  };

  private listeners = new Set<(status: Status) => void>();
  private running: Promise<void> | null = null;
  private computerFailedAt = -Infinity;
  private sentSinceFinish = false;
  private current: Pendant | null = null; // the one connected to, during a pass and while held after it
  private control: Control;
  private turn = 0; // which pause or resume is being shown as under way
  private applying: Promise<void> | null = null;
  /** What a sync brought over: every page up to `seenTo` but for `missing`. True only on the connection it came by. */
  private copied: { link: Link; seenTo: number; missing: number } | null = null;
  private halt = false; // end the pass under way: the pendant is to be erased
  private reading: Reading | null = null; // not yet told to the computer
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private options: EngineOptions) {
    this.control = options.control ?? NO_CONTROL;
    this.status = { ...this.status, ...options.last, ...this.shown() };
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  subscribe(listener: (status: Status) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  private set(change: Partial<Status>): void {
    this.status = { ...this.status, ...change };
    for (const listener of this.listeners) listener(this.status);
  }

  /** One pass. A second call while one is running waits for that one instead. */
  cycle(): Promise<void> {
    return this.running ?? this.run(this.pass());
  }

  private run(work: Promise<void>): Promise<void> {
    const mine = work.finally(() => { if (this.running === mine) this.running = null; });
    this.running = mine;
    return mine;
  }

  private stopped = () => this.halt || !!this.options.stopped?.();

  private shown() {
    const { pausedMs, resumeAtMs, wish } = this.control;
    return { pausedMs, resumeAtMs, wish: wish ? (wish.on ? "resume" as const : "pause" as const) : null };
  }

  /** `also` goes out in the same breath, so that no listener sees one without the other. */
  private setControl(change: Partial<Control>, also: Partial<Status> = {}): void {
    this.control = { ...this.control, ...change };
    this.set({ ...this.shown(), ...also });
    this.options.onControl?.(this.control);
  }

  /** The pendant went out of reach between syncs. */
  dropped(): void {
    if (!this.current?.connected()) this.set({ connected: false });
  }

  /**
   * Have the pendant itself stop or start recording. "Paused" is only ever shown once the
   * pendant has said so. If it cannot be reached the wish stands, and the status says so, until
   * it comes back or the person takes it back.
   */
  async setRecording(on: boolean): Promise<void> {
    if (this.status.changing) return;
    const turn = ++this.turn;
    this.setControl({ wish: { on, sinceMs: this.now() }, ...(on ? { resumeAtMs: null } : {}) },
      { changing: on ? "resuming" : "pausing", pauseProblem: null });
    try {
      if (this.current?.connected()) await this.apply(this.current);
      else {
        await this.cycle();
        if (this.control.wish) await this.cycle(); // the first was already past the pendant
      }
    } finally {
      if (this.turn === turn) this.set({ changing: null });
    }
  }

  /** Take back a pause or a resume the pendant has not carried out. One it just did is undone. */
  async cancel(): Promise<void> {
    this.turn++;
    const wish = this.control.wish;
    if (wish) this.setControl({ wish: null, ...(wish.on ? {} : { resumeAtMs: null }) });
    this.set({ changing: null, pauseProblem: null });
    if (wish || !this.applying) return;
    const before = this.control.pausedMs;
    await this.applying;
    if (this.control.pausedMs !== before) await this.setRecording(this.control.pausedMs !== null);
  }

  /** When a pause is to end by itself. It ends at the first sync after this, so the pendant has to be in reach. */
  setResumeAt(ms: number | null): void {
    if (this.control.pausedMs !== null || (this.control.wish && !this.control.wish.on)) this.setControl({ resumeAtMs: ms });
  }

  /** How bright the pendant's light is, 0 (off) to 100. It cannot be asked what it was. */
  async light(percent: number): Promise<void> {
    if (!this.current?.connected()) throw new PendantError("The pendant is not connected.");
    await this.current.light(percent);
  }

  /** Pair with the pendant, and copy nothing yet. */
  async meet(): Promise<void> {
    const found = await this.options.radio.find(this.options.scanMs ?? 8000);
    if (!found) throw new PendantError("The pendant is out of reach. Bring it close to this phone.");
    const { connection } = await this.connect(found);
    await connection.rest?.();
  }

  /** Ask the pendant how much it holds, if it is connected and not already busy. */
  async check(): Promise<void> {
    const pendant = this.current;
    if (this.running || !pendant?.connected()) return;
    const state = await pendant.status(this.options.sync?.statusTimeoutMs);
    if (!this.running && this.current === pendant) this.set(this.tally(state, pendant));
  }

  private tally(state: StorageState, pendant: Pendant): Pick<Status, "stored" | "uncopied" | "missing" | "hoursFree"> {
    const stored = storedPages(state), had = this.had(state, pendant);
    return { stored, missing: had?.missing ?? 0, uncopied: had ? Math.min(stored, had.missing + Math.max(0, state.newestFlashPage - 1 - had.seenTo)) : stored,
      hoursFree: Math.round((state.freeCapturePages * PAGE_SECONDS) / 360) / 10 };
  }

  /** What is known to be on this phone, unless it was learned from another connection or the pendant has started counting again. */
  private had(state: StorageState, pendant: Pendant) {
    return this.copied?.link === pendant.link && state.newestFlashPage >= this.copied.seenTo ? this.copied : null;
  }

  private remember({ link }: Pendant, { reason, seenTo, missing }: SyncResult): void {
    if (reason === "dropped") return;
    // One cut short says less than the whole one before it on the same connection.
    if (this.copied?.link === link && !this.copied.missing && this.copied.seenTo >= seenTo) return;
    this.copied = { link, seenTo, missing };
  }

  /**
   * Delete the audio on the pendant. It returns only once the pendant has said that it is gone, and throws
   * otherwise, in words for the person. With `copyFirst` nothing goes that is not on this phone: what a
   * sync brought over is deleted, then the little recorded since is copied and deleted too.
   */
  async erase(copyFirst: boolean): Promise<void> {
    if (this.status.erasing) throw new PendantError("The pendant is already being erased.");
    const before = this.running;
    this.halt = true;
    this.set({ erasing: true });
    const work = (async () => {
      try {
        await before?.catch(() => {});
        this.halt = false;
        await this.wipe(copyFirst);
      } finally {
        this.halt = false;
        this.set({ erasing: false });
      }
    })();
    this.run(work.catch(() => {})); // a sync asked for meanwhile waits for this
    return work;
  }

  private async wipe(copyFirst: boolean): Promise<void> {
    const wait = { settleMs: this.options.settleMs, ...this.options.sync };
    await this.applying;
    const found = await this.options.radio.find(this.options.scanMs ?? 8000);
    if (!found) {
      this.set({ connected: false, pendant: "away" });
      throw new PendantError("The pendant is out of reach, so nothing was erased.");
    }
    const { connection, pendant } = await this.connect(found);
    pendant.onRecording = (recording) => { if (recording && !this.applying) this.startedAgain(); };
    this.current = pendant;
    this.set({ connected: true, tried: true });
    const confirmed = (state: StorageState | null) => {
      if (!state) throw new PendantError("The pendant did not confirm, so it may not be erased. Try again.");
      return state;
    };
    try {
      let state = await pendant.status(wait.statusTimeoutMs);
      if (copyFirst) {
        const had = this.had(state, pendant);
        if (had && !had.missing && had.seenTo >= state.oldestFlashPage) state = confirmed(await pendant.erase(had.seenTo, wait));
        if (storedPages(state)) {
          const result = await pendant.sync({
            ...this.options.sync, stopped: this.options.stopped,
            keep: (pages) => this.keep(pages), canFree: async (pages) => pages.map(() => true),
          });
          this.remember(pendant, result);
          if (result.reason !== "caught_up" || result.missing) {
            this.set(this.tally(result.state, pendant));
            throw new PendantError("Not everything could be copied, so some audio is still on the pendant. Try again.");
          }
          if (result.ackedUpTo !== null) state = confirmed(await pendant.gone(result.ackedUpTo, wait));
        }
        this.set({ lastSyncMs: this.now() });
      } else if (storedPages(state)) {
        const upTo = state.newestFlashPage - 1;
        state = confirmed(await pendant.erase(upTo, wait));
        this.copied = { link: pendant.link, seenTo: upTo, missing: 0 }; // nothing up to there is left to copy
      }
      this.set({ ...this.tally(state, pendant), pendant: "idle", problem: null, left: 0 });
      this.reading = { battery: this.status.battery, pages: pageCount(state), freePages: state.freeCapturePages, totalPages: state.totalCapturePages };
    } catch (err) {
      if (pendant.connected()) throw err;
      throw new PendantError("The pendant disconnected before it confirmed, so it may not be erased.");
    } finally {
      await this.leave(connection, pendant, pendant.connected());
    }
  }

  private apply(pendant: Pendant): Promise<void> {
    const { on, sinceMs } = this.control.wish!;
    this.setControl({ wish: null });
    this.applying = (async () => {
      let agreed = false;
      try {
        agreed = await pendant.setRecording(on, { settleMs: this.options.settleMs, ...this.options.sync });
      } catch { /* said below: not confirmed, whatever the reason */ }
      const now = this.now();
      if (agreed && on) this.setControl({ pausedMs: null, resumeAtMs: null });
      else if (agreed) {
        const late = now - sinceMs > AT_ONCE_MS;
        this.setControl({ pausedMs: now, skips: late ? [...this.control.skips, { fromMs: sinceMs, toMs: now }] : this.control.skips });
      } else if (!on) this.setControl({ resumeAtMs: null });
      this.set({ changing: null, pauseProblem: agreed ? null : on
        ? "The pendant has not said it is recording. Check its light."
        : "The pendant did not confirm, so it may still be recording." });
    })().finally(() => (this.applying = null));
    return this.applying;
  }

  /** The pendant is connected: see to whatever was waiting for that. */
  private async catchUp(pendant: Pendant): Promise<void> {
    const { wish, pausedMs, resumeAtMs, skips } = this.control;
    const now = this.now();
    const over = resumeAtMs !== null && now >= resumeAtMs;
    if (wish && !wish.on && over) {
      // The whole pause went by out of reach. The pendant is recording, as it now should be.
      this.setControl({ wish: null, resumeAtMs: null, skips: [...skips, { fromMs: wish.sinceMs, toMs: resumeAtMs }] });
    } else if (wish && !wish.on && now - wish.sinceMs > WISH_MS) {
      this.setControl({ wish: null, resumeAtMs: null });
      this.set({ pauseProblem: "The pendant was away for too long to pause, so everything it recorded is kept." });
    } else {
      if (!wish && pausedMs !== null && over) this.setControl({ wish: { on: true, sinceMs: now } });
      if (this.control.wish) await this.apply(pendant);
    }
  }

  /** The pendant is recording, whatever was asked for here. */
  private startedAgain(): void {
    if (this.control.pausedMs === null) return;
    this.setControl({ pausedMs: null, resumeAtMs: null }, { pauseProblem: null });
  }

  /** Keep what was meant to be recorded, and nothing from a pause that had to wait. */
  private async keep(pages: FlashPage[]): Promise<void> {
    const { pausedMs, skips } = this.control;
    if (pausedMs !== null && pages.some((page) => pageTimestampMs(page.data) > pausedMs + PAUSE_SLACK_MS)) this.startedAgain();
    const unwanted = pages.filter(({ data }) => {
      const at = pageTimestampMs(data);
      return skips.some(({ fromMs, toMs }) => at >= fromMs && at < toMs);
    });
    if (unwanted.length) await this.options.queue.skip(unwanted.map(pageId));
    await this.options.queue.save(pages.filter((page) => !unwanted.includes(page)));
  }

  private async pass(): Promise<void> {
    try {
      this.set({ waiting: await this.options.queue.waiting() });
      await this.pendantStep();
    } catch (err) {
      this.set({ pendant: "error", tried: true, connected: this.current?.connected() ?? false,
        problem: err instanceof Error ? err.message : String(err) });
    }
    if (!this.options.computer || this.stopped()) return;
    try {
      this.computerFailedAt = -Infinity; // the end of a pass always tries the computer
      await this.passOn();
      if (this.stopped()) return;
      if (this.sentSinceFinish || await this.options.queue.needsFinish?.()) {
        await this.options.computer.finish();
        await this.options.queue.finished?.();
        this.sentSinceFinish = false;
      }
      if (this.reading) {
        await this.options.computer.report(this.reading);
        this.reading = null;
      }
    } catch (err) {
      try {
        this.computerDown(err);
      } catch (other) {
        this.set({ pendant: "error", problem: other instanceof Error ? other.message : String(other) });
      }
    }
    this.set({ waiting: await this.options.queue.waiting() });
  }

  private async pendantStep(): Promise<void> {
    const { radio, queue } = this.options;
    if (!this.current?.connected()) this.set({ connected: false });
    this.current = null; // a pause asked for from here on waits for the new connection
    await this.applying;
    this.set({ pendant: "looking", problem: null });
    const found = await radio.find(this.options.scanMs ?? 8000);
    if (!found) return this.set({ pendant: "away", connected: false, tried: true });

    this.set({ pendant: "connecting", received: 0, total: 0, startedMs: null, ended: null });
    const { connection, pendant } = await this.connect(found);
    let well = false;
    // Someone held the pendant's button: it is recording, whatever was asked for here.
    pendant.onRecording = (recording) => { if (recording && !this.applying) this.startedAgain(); };
    this.current = pendant;
    this.set({ connected: true, tried: true, ...(this.copied?.link === pendant.link ? {} : { uncopied: null }) });
    try {
      await this.catchUp(pendant);
      this.set({ battery: await connection.battery() });
      const result = await pendant.sync({
        ...this.options.sync,
        stopped: this.stopped,
        keep: (pages) => this.keep(pages),
        canFree: async (pages) => {
          if (this.stopped()) return [];
          if (this.options.freeWhen() === "phone") return pages.map(() => true);
          if (!this.options.computer) return pages.map(() => false);
          await this.passOn().catch((err) => this.computerDown(err));
          return queue.uploaded(pages.map(pageId));
        },
        onProgress: (received, total) =>
          this.set({ pendant: "syncing", received, total, startedMs: this.status.startedMs ?? this.now() }),
      });
      // Pages just freed are space again, though the pendant has not said so yet.
      const { state, ackedUpTo } = result;
      this.remember(pendant, result);
      const freed = ackedUpTo === null ? 0 : Math.max(0, Math.min(pageCount(state), ackedUpTo - state.oldestFlashPage + 1));
      this.reading = {
        battery: this.status.battery, pages: pageCount(state) - freed,
        freePages: Math.min(state.totalCapturePages, state.freeCapturePages + freed), totalPages: state.totalCapturePages,
      };
      this.set({
        ...this.tally({ ...state, oldestFlashPage: Math.max(state.oldestFlashPage, (ackedUpTo ?? -1) + 1) }, pendant),
        pendant: "idle", lastSyncMs: this.now(), ended: result.reason,
        left: result.reason === "caught_up" ? 0 : Math.max(0, pageCount(state) - result.pagesReceived),
        hoursFree: Math.round((this.reading.freePages * PAGE_SECONDS) / 360) / 10,
      });
      well = result.reason !== "dropped";
      if (result.reason === "caught_up" && this.control.skips.length) this.setControl({ skips: [] });
    } finally {
      await this.leave(connection, pendant, well);
    }
  }

  private async leave(connection: Connection, pendant: Pendant, well: boolean): Promise<void> {
    await this.applying; // a pause asked for mid-download still needs this connection
    if (!well || !connection.rest) this.current = null; // about to be closed
    await this.settle(connection, pendant, well);
    this.set({ connected: this.current?.connected() ?? false, startedMs: null });
  }

  /** Leave the connection as it should be between syncs: held and listening, held, or closed. */
  private async settle(connection: Connection, pendant: Pendant, well: boolean): Promise<void> {
    if (!well || !connection.rest) return void (await connection.close().catch(() => {}));
    try {
      // Said every time: the pendant may still be listening from before the switch was turned off.
      await pendant.listen(this.options.live?.() ? () => this.options.onHeard?.() : null);
      await connection.rest();
    } catch {
      await connection.close().catch(() => {});
    }
  }


  /**
   * Connect and set the clock. The pendant refuses that write until the phone is paired,
   * and may drop the link while the phone asks to pair, so keep trying for a while.
   */
  private async connect(found: { open(): Promise<Connection> }) {
    const deadline = this.now() + (this.options.pairingMs ?? 60_000);
    while (true) {
      let connection: Connection | null = null;
      try {
        connection = await found.open();
        const pendant = new Pendant(connection.link);
        await pendant.setClock(this.now());
        return { connection, pendant };
      } catch (err) {
        const refused = this.options.radio.refused(err);
        const stillThere = connection?.link.connected() ?? false;
        await connection?.close().catch(() => {});
        if (!refused && stillThere) throw err;
        if (this.now() >= deadline) {
          throw new PendantError(
            refused
              ? "The pendant refused this phone: it is still paired with a computer or another phone. " +
                "It has to forget that one first; see the guide."
              : "The pendant kept dropping the connection. Check it is nearby and charged.",
          );
        }
        await this.sleep(2000);
      }
    }
  }

  /** Send the computer what is waiting, oldest first, until there is none or it cannot be reached. */
  private async passOn(): Promise<void> {
    if (!this.options.computer || this.now() - this.computerFailedAt < RETRY_COMPUTER_MS) return;
    while (true) {
      const pages = await this.options.queue.pending(UPLOAD_BYTES);
      if (this.stopped()) return;
      if (!pages.length) break;
      await this.options.computer.upload(pages);
      await this.options.queue.markUploaded(pages.map(pageId));
      this.sentSinceFinish = true;
      this.set({ waiting: await this.options.queue.waiting() });
    }
    this.set({ computer: "ok", computerMs: this.now() });
  }

  private computerDown(err: unknown): void {
    if (err instanceof SignedOut) return this.set({ computer: "signed_out" });
    if (!(err instanceof Unreachable)) throw err;
    this.computerFailedAt = this.now();
    this.set({ computer: "unreachable" });
  }
}
