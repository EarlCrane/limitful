/**
 * One connection to a pendant: set its clock, read its storage, download its pages.
 *
 * A port of the Pendant class in src/limitful/client.py, with one difference. The computer
 * frees pages on the pendant as soon as they are on its own disk. A phone is a stop on the
 * way, so the caller decides when a page is safe (`canFree`): by default only once the
 * computer has it. Nothing here touches Bluetooth or storage directly, so it runs in tests.
 */

import {
  CommandEncoder,
  type FlashPage,
  Reassembler,
  type StorageState,
  pageCount,
  parseBlePacket,
  parseDeviceStatus,
  parsePendantMessage,
} from "./protocol";

/** An open Bluetooth connection, as little of one as the protocol needs. */
export interface Link {
  write(packet: Uint8Array): Promise<void>;
  /** Called for every notification from the pendant. Set before the first write. */
  onNotify: ((data: Uint8Array) => void) | null;
  connected(): boolean;
}

export class PendantError extends Error {}

export type SyncReason = "caught_up" | "stalled" | "dropped" | "empty";

export type SyncResult = {
  reason: SyncReason;
  pagesReceived: number;
  /** Highest page index the pendant was told it may delete, if any. */
  ackedUpTo: number | null;
  state: StorageState;
};

export type SyncOptions = {
  /** Put these pages somewhere that survives the app being closed. Called before any are freed. */
  keep(pages: FlashPage[]): Promise<void>;
  /** For each page, whether the pendant may now delete it. Called after `keep`. */
  canFree(pages: FlashPage[]): Promise<boolean[]>;
  onProgress?(received: number, total: number): void;
  /** Stop early, at the next page. What arrived is kept. */
  stopped?(): boolean;
  statusTimeoutMs?: number;
  stallTimeoutMs?: number;
  checkpointEveryPages?: number;
};

const TAIL_MS = 1500;
const LOST = "The pendant disconnected before the download started.";

export class Pendant {
  private encoder = new CommandEncoder();
  private reassembler = new Reassembler();
  private statusWaiter: ((state: StorageState) => void) | null = null;
  private pages: FlashPage[] | null = null;
  private wake: (() => void) | null = null;
  private heard: (() => void) | null = null;

  constructor(private link: Link) {
    link.onNotify = (data) => this.notified(data);
  }

  /** The first encrypted write, so this is what makes the phone ask to pair. */
  async setClock(nowMs: number = Date.now()): Promise<void> {
    await this.link.write(this.encoder.setTime(nowMs));
  }

  /** Set how bright the light is, 0 (off) to 100. */
  async light(percent: number): Promise<void> {
    await this.link.write(this.encoder.setLedBrightness(percent));
  }

  /**
   * Have the pendant send audio as it hears it, or stop. The audio is not kept: it is on
   * the pendant's storage all the same. It is asked for only as a sign that there is
   * something new to download. `heard` is called for each thing the pendant sends.
   */
  async listen(heard: (() => void) | null): Promise<void> {
    this.heard = heard;
    await this.link.write(this.encoder.setMode(false, heard !== null));
  }

  private notified(data: Uint8Array): void {
    if (!this.pages && !this.statusWaiter) this.heard?.();
    this.offerStatus(data);
    const packet = parseBlePacket(data);
    if (!packet) return;
    const payload = this.reassembler.add(packet);
    if (!payload) return;
    this.offerStatus(payload);
    if (this.pages) {
      // The pendant says other things mid-download, such as that it started recording.
      // Only a page may wake the download: an empty wake would read as the pendant going quiet.
      const pages = parsePendantMessage(payload);
      if (!pages.length) return;
      this.pages.push(...pages);
      this.wake?.();
    }
  }

  private offerStatus(data: Uint8Array): void {
    if (!this.statusWaiter) return;
    const state = parseDeviceStatus(data);
    if (state) this.statusWaiter(state);
  }

  async status(timeoutMs = 8000): Promise<StorageState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = new Promise<StorageState>((resolve, reject) => {
        this.statusWaiter = resolve;
        timer = setTimeout(() => reject(new PendantError("The pendant did not report its storage.")), timeoutMs);
      });
      answer.catch(() => {}); // a failed write below must not leave this unhandled
      await this.link.write(this.encoder.getStatus());
      return await answer;
    } finally {
      clearTimeout(timer);
      this.statusWaiter = null;
    }
  }

  /** The next page, or null if none came in time. */
  private nextPage(timeoutMs: number): Promise<FlashPage | null> {
    const queued = this.pages?.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve(null);
      }, timeoutMs);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve(this.pages?.shift() ?? null);
      };
    });
  }

  /**
   * Download stored pages. If the link drops partway, what arrived is kept and the reason
   * is "dropped"; the next sync carries on, since the pendant sends again whatever it was
   * never told to delete.
   */
  async sync(options: SyncOptions): Promise<SyncResult> {
    const stallMs = options.stallTimeoutMs ?? 30000;
    const every = options.checkpointEveryPages ?? 25;
    let state: StorageState;
    try {
      state = await this.status(options.statusTimeoutMs);
    } catch (err) {
      if (this.link.connected()) throw err;
      throw new PendantError(LOST);
    }
    if (pageCount(state) === 0) return { reason: "empty", pagesReceived: 0, ackedUpTo: null, state };

    const endPage = state.newestFlashPage;
    const total = pageCount(state);
    let received = 0;
    let maxSeen = -1;
    let reason: SyncReason = "stalled";
    let ackedTo: number | null = null;
    let unsaved: FlashPage[] = [];
    // Pages in an unbroken run from the first one received. Only these can ever be freed:
    // telling the pendant "up to N" deletes everything before N, including a page that went missing.
    let run: FlashPage[] = [];
    let gap = false;

    const lost = () => !this.link.connected();

    const checkpoint = async () => {
      if (unsaved.length) {
        const batch = unsaved;
        unsaved = [];
        await options.keep(batch);
      }
      if (!run.length) return;
      const free = await options.canFree(run);
      let count = 0;
      while (count < run.length && free[count]) count += 1;
      if (!count) return;
      const upTo = run[count - 1].index;
      run = run.slice(count);
      if (upTo !== ackedTo && !lost()) {
        await this.link.write(this.encoder.acknowledge(upTo));
        ackedTo = upTo;
      }
    };

    this.reassembler.clear();
    this.pages = [];
    let lastIndex: number | null = null;
    try {
      await this.link.write(this.encoder.setMode(true, false));
    } catch (err) {
      this.pages = null;
      if (lost()) throw new PendantError(LOST);
      throw err;
    }
    try {
      while (true) {
        if (options.stopped?.()) break;
        // The newest page the pendant counts is often the one it is still writing, which it
        // does not send. With only that one to come, give it a moment, not the whole wait.
        const last = maxSeen >= endPage - 1 && received > 0;
        const page = await this.nextPage(last ? Math.min(stallMs, TAIL_MS) : stallMs);
        if (!page) {
          if (lost()) reason = "dropped";
          else if (last) reason = "caught_up";
          break;
        }
        received += 1;
        unsaved.push(page);
        if (!gap) {
          if (lastIndex === null || page.index === lastIndex + 1) {
            run.push(page);
            lastIndex = page.index;
          } else if (page.index > lastIndex + 1) {
            gap = true; // a page went missing: never free past this point
          }
        }
        maxSeen = Math.max(maxSeen, page.index);
        options.onProgress?.(received, total);
        if (unsaved.length >= every) await checkpoint();
        if (maxSeen >= endPage) {
          reason = "caught_up";
          break;
        }
      }
    } catch (err) {
      if (!lost()) throw err;
      reason = "dropped";
    } finally {
      this.pages = null;
      this.wake = null;
      const batch = unsaved; // whatever arrived is kept, even if the link is gone
      unsaved = [];
      if (batch.length) await options.keep(batch);
      try {
        try {
          await checkpoint();
        } finally {
          // Always hand the pendant back to recording to its own storage.
          if (!lost()) await this.link.write(this.encoder.setMode(false, false));
        }
      } catch (err) {
        if (!lost()) throw err;
        reason = "dropped";
      }
    }
    return { reason, pagesReceived: received, ackedUpTo: ackedTo, state };
  }
}
