/**
 * One connection to a pendant: set its clock, read its storage, download its pages.
 *
 * A port of the Pendant class in src/limitful/client.py, with one difference. The caller
 * decides when a page is safe to free after the phone has stored it. The link and storage are injected.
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
  parseRecording,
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
  /** Highest page index that arrived and was kept. Everything the pendant had up to it did too, but for `missing`. */
  seenTo: number;
  missing: number;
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
const SETTLE_MS = 1000; // for the pendant to change state, and for anything it said before that to arrive
const LOOKS = 3;
const LOST = "The pendant disconnected before the download started.";

export class Pendant {
  private encoder = new CommandEncoder();
  private reassembler = new Reassembler();
  private statusWaiters = new Set<(state: StorageState) => void>();
  /** Whether the pendant was recording when it last said. See parseRecording. */
  recording: boolean | null = null;
  onRecording: ((recording: boolean) => void) | null = null;
  private pages: FlashPage[] | null = null;
  private wake: (() => void) | null = null;
  private heard: (() => void) | null = null;

  constructor(readonly link: Link) {
    link.onNotify = (data) => this.notified(data);
  }

  /** The first encrypted write, so this is what makes the phone ask to pair. */
  async setClock(nowMs: number = Date.now()): Promise<void> {
    await this.link.write(this.encoder.setTime(nowMs));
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

  async light(percent: number): Promise<void> {
    await this.link.write(this.encoder.setLedBrightness(percent));
  }

  connected(): boolean {
    return this.link.connected();
  }

  /**
   * Stop or start recording. True once the pendant's own status agrees.
   *
   * Stop is sent again if the pendant is still recording: it treats the command as its button
   * being held, so one sent while it was already stopped may have woken it. Start is not,
   * since a pendant that has woken to silence looks the same as one that has not.
   */
  async setRecording(on: boolean, options: { settleMs?: number; statusTimeoutMs?: number } = {}): Promise<boolean> {
    for (let sent = 0; sent < (on ? 1 : 2); sent++) {
      await this.link.write(on ? this.encoder.startRecording() : this.encoder.stopRecording());
      for (let look = 0; look < LOOKS; look++) {
        await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? SETTLE_MS));
        this.recording = null; // only what it says from here on counts
        await this.status(options.statusTimeoutMs);
        if (this.recording === on) return true;
      }
    }
    return false;
  }

  /**
   * Have the pendant delete every page up to this index. Returns its own status once that says
   * they are gone, or null if it never does. The pendant goes on recording and stays paired.
   *
   * This is the command every sync ends with, sent as a sync sends it: in download mode. The
   * pendant's "clear storage" and "factory reset" commands have never been tried, and are not used.
   */
  async erase(upTo: number, options: { settleMs?: number; statusTimeoutMs?: number } = {}): Promise<StorageState | null> {
    for (let sent = 0; sent < 2; sent++) {
      await this.link.write(this.encoder.setMode(true, false));
      try {
        await this.link.write(this.encoder.acknowledge(upTo));
      } finally {
        if (this.link.connected()) await this.link.write(this.encoder.setMode(false, false));
      }
      const state = await this.gone(upTo, options);
      if (state) return state;
    }
    return null;
  }

  /** The pendant's status once it no longer holds any page up to this index, or null if it still does. */
  async gone(upTo: number, options: { settleMs?: number; statusTimeoutMs?: number } = {}): Promise<StorageState | null> {
    for (let look = 0; look < LOOKS; look++) {
      await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? SETTLE_MS));
      const state = await this.status(options.statusTimeoutMs);
      if (state.oldestFlashPage > upTo) return state;
    }
    return null;
  }

  private notified(data: Uint8Array): void {
    if (!this.pages && !this.statusWaiters.size) this.heard?.();
    this.offerStatus(data);
    const packet = parseBlePacket(data);
    if (!packet) return;
    const payload = this.reassembler.add(packet);
    if (!payload) return;
    const recording = parseRecording(payload);
    if (recording !== null) {
      this.recording = recording;
      this.onRecording?.(recording);
    }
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
    if (!this.statusWaiters.size) return;
    const state = parseDeviceStatus(data);
    if (state) for (const waiter of this.statusWaiters) waiter(state);
  }

  async status(timeoutMs = 8000): Promise<StorageState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiter: ((state: StorageState) => void) | undefined;
    try {
      const answer = new Promise<StorageState>((resolve, reject) => {
        this.statusWaiters.add((waiter = resolve));
        timer = setTimeout(() => reject(new PendantError("The pendant did not report its storage.")), timeoutMs);
      });
      answer.catch(() => {}); // a failed write below must not leave this unhandled
      await this.link.write(this.encoder.getStatus());
      return await answer;
    } finally {
      clearTimeout(timer);
      if (waiter) this.statusWaiters.delete(waiter);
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
    if (pageCount(state) === 0) return { reason: "empty", pagesReceived: 0, ackedUpTo: null, seenTo: state.newestFlashPage, missing: 0, state };

    const endPage = state.newestFlashPage;
    const total = pageCount(state);
    let received = 0;
    let maxSeen = -1;
    let missing = 0;
    let reason: SyncReason = "stalled";
    let ackedTo: number | null = null;
    let unsaved: FlashPage[] = [];
    // Pages in an unbroken run from the oldest one reported. Only these can ever be freed:
    // telling the pendant "up to N" deletes everything before N, including a page that went missing.
    let run: FlashPage[] = [];
    let gap = false;

    const lost = () => !this.link.connected();

    const checkpoint = async () => {
      if (unsaved.length) {
        const batch = unsaved;
        unsaved = [];
        try {
          await options.keep(batch);
        } catch (error) {
          // Cleanup runs the checkpoint again. None of this batch may be acknowledged.
          run = [];
          throw error;
        }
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
    let lastIndex = state.oldestFlashPage - 1;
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
          if (page.index === lastIndex + 1) {
            run.push(page);
            lastIndex = page.index;
          } else if (page.index > lastIndex + 1) {
            gap = true; // a page went missing: never free past this point
          }
        }
        missing += Math.max(0, page.index - Math.max(maxSeen, state.oldestFlashPage - 1) - 1);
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
    return { reason, pagesReceived: received, ackedUpTo: ackedTo, seenTo: maxSeen, missing, state };
  }
}
