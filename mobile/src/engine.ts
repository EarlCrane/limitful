/**
 * The app's one job in the background: when the pendant is near, pull its audio onto the
 * phone. If linked, also send it to the computer. The release policy determines when
 * the pendant can clear its copy. Bluetooth, storage and the network are handed in, so this runs in tests.
 */

import { sha256 } from "@noble/hashes/sha2.js";

import { toHex } from "./pendant/bytes";
import { type FlashPage, PAGE_SECONDS, pageCount, pageTimestampMs } from "./pendant/protocol";
import { type Link, Pendant, PendantError, type SyncReason } from "./pendant/sync";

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

export type Status = {
  pendant: "idle" | "looking" | "away" | "connecting" | "syncing" | "error";
  /** What went wrong, in words for the person, when pendant is "error". */
  problem: string | null;
  received: number;
  total: number;
  battery: number | null;
  /** Hours of recording space left on the pendant, when last asked. */
  hoursFree: number | null;
  /** Pages on this phone the computer does not have yet. */
  waiting: number;
  computer: "ok" | "unreachable" | "signed_out" | "unknown";
  lastSyncMs: number | null;
  /** How the last download ended, and how much audio the pendant still held after it. */
  ended: SyncReason | null;
  left: number;
  /** When this phone paused the pendant, or null if it is not paused as far as the phone knows. */
  pausedMs: number | null;
  changing: "pausing" | "resuming" | null;
  /** Why the last pause or resume did not happen, in words for the person. */
  pauseProblem: string | null;
};

/** Audio stamped this long after a pause was not already on its way to storage: the pendant was turned back on. */
const PAUSE_SLACK_MS = 10_000;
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
  /** A pause made before the app was last closed. */
  pausedMs?: number | null;
  /** Paused at this time, or not any more: keep it for next time. */
  onPaused?(ms: number | null): void;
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
    pendant: "idle", problem: null, received: 0, total: 0, battery: null, hoursFree: null,
    waiting: 0, computer: "unknown", lastSyncMs: null, ended: null, left: 0,
    pausedMs: null, changing: null, pauseProblem: null,
  };

  private listeners = new Set<(status: Status) => void>();
  private running: Promise<void> | null = null;
  private computerFailedAt = -Infinity;
  private sentSinceFinish = false;
  private current: Pendant | null = null; // the one connected to, during a pass and while held after it
  private wanted: boolean | null = null; // recording on or off, to be asked for once connected
  private applying: Promise<void> | null = null;
  private reading: Reading | null = null; // not yet told to the computer
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private options: EngineOptions) {
    this.status.pausedMs = options.pausedMs ?? null;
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
    this.running ??= this.pass().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * Have the pendant itself stop or start recording. "Paused" is only ever shown once the
   * pendant has said so; if it cannot be reached, nothing changes and the status says why.
   */
  async setRecording(on: boolean): Promise<void> {
    if (this.status.changing) return;
    this.set({ changing: on ? "resuming" : "pausing", pauseProblem: null });
    this.wanted = on;
    try {
      if (this.current?.connected()) await this.apply(this.current);
      else {
        await this.cycle();
        if (this.wanted !== null) await this.cycle(); // the first was already past the pendant
      }
      if (this.wanted === null) return;
      this.set({ pauseProblem: this.status.pendant === "away"
        ? `The pendant is out of reach, so it was not ${on ? "resumed" : "paused"}.`
        : this.status.problem ?? "The pendant could not be reached." });
    } finally {
      this.wanted = null;
      this.set({ changing: null });
    }
  }

  private apply(pendant: Pendant): Promise<void> {
    const on = this.wanted!;
    this.wanted = null;
    this.applying = (async () => {
      let agreed = false;
      try {
        agreed = await pendant.setRecording(on, { settleMs: this.options.settleMs, ...this.options.sync });
      } catch { /* said below: not confirmed, whatever the reason */ }
      if (agreed) this.setPaused(on ? null : this.now());
      this.set({ changing: null, pauseProblem: agreed ? null : on
        ? "The pendant has not said it is recording. Check its light."
        : "The pendant did not confirm, so it may still be recording." });
    })().finally(() => (this.applying = null));
    return this.applying;
  }

  private setPaused(ms: number | null): void {
    if (this.status.pausedMs === ms) return;
    this.set({ pausedMs: ms, pauseProblem: null });
    this.options.onPaused?.(ms);
  }

  private async pass(): Promise<void> {
    try {
      this.set({ waiting: await this.options.queue.waiting() });
      await this.pendantStep();
    } catch (err) {
      this.set({ pendant: "error", problem: err instanceof Error ? err.message : String(err) });
    }
    if (!this.options.computer || this.options.stopped?.()) return;
    try {
      this.computerFailedAt = -Infinity; // the end of a pass always tries the computer
      await this.passOn();
      if (this.options.stopped?.()) return;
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
    this.current = null; // a pause asked for from here on waits for the new connection
    await this.applying;
    this.set({ pendant: "looking", problem: null });
    const found = await radio.find(this.options.scanMs ?? 8000);
    if (!found) return this.set({ pendant: "away" });

    this.set({ pendant: "connecting", received: 0, total: 0, ended: null });
    const { connection, pendant } = await this.connect(found);
    let well = false;
    // Someone held the pendant's button: it is recording, whatever was asked for here.
    pendant.onRecording = (recording) => { if (recording && !this.applying) this.setPaused(null); };
    this.current = pendant;
    try {
      if (this.wanted !== null) await this.apply(pendant);
      this.set({ battery: await connection.battery() });
      const result = await pendant.sync({
        ...this.options.sync,
        stopped: this.options.stopped,
        keep: (pages) => {
          const since = this.status.pausedMs;
          if (since !== null && pages.some((page) => pageTimestampMs(page.data) > since + PAUSE_SLACK_MS)) this.setPaused(null);
          return queue.save(pages);
        },
        canFree: async (pages) => {
          if (this.options.stopped?.()) return [];
          if (this.options.freeWhen() === "phone") return pages.map(() => true);
          if (!this.options.computer) return pages.map(() => false);
          await this.passOn().catch((err) => this.computerDown(err));
          return queue.uploaded(pages.map(pageId));
        },
        onProgress: (received, total) => this.set({ pendant: "syncing", received, total }),
      });
      // Pages just freed are space again, though the pendant has not said so yet.
      const { state, ackedUpTo } = result;
      const freed = ackedUpTo === null ? 0 : Math.max(0, Math.min(pageCount(state), ackedUpTo - state.oldestFlashPage + 1));
      this.reading = {
        battery: this.status.battery, pages: pageCount(state) - freed,
        freePages: Math.min(state.totalCapturePages, state.freeCapturePages + freed), totalPages: state.totalCapturePages,
      };
      this.set({
        pendant: "idle", lastSyncMs: this.now(), ended: result.reason,
        left: result.reason === "caught_up" ? 0 : Math.max(0, pageCount(state) - result.pagesReceived),
        hoursFree: Math.round((this.reading.freePages * PAGE_SECONDS) / 360) / 10,
      });
      well = result.reason !== "dropped";
    } finally {
      await this.applying; // a pause asked for mid-download still needs this connection
      if (!well || !connection.rest) this.current = null; // about to be closed
      await this.settle(connection, pendant, well);
    }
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
      if (this.options.stopped?.()) return;
      if (!pages.length) break;
      await this.options.computer.upload(pages);
      await this.options.queue.markUploaded(pages.map(pageId));
      this.sentSinceFinish = true;
      this.set({ waiting: await this.options.queue.waiting() });
    }
    this.set({ computer: "ok" });
  }

  private computerDown(err: unknown): void {
    if (err instanceof SignedOut) return this.set({ computer: "signed_out" });
    if (!(err instanceof Unreachable)) throw err;
    this.computerFailedAt = this.now();
    this.set({ computer: "unreachable" });
  }
}
