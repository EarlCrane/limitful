/** The web app on the computer: linking to it, and handing it pages. */

import { type Computer, SignedOut, Unreachable } from "./engine";
import type { Said } from "./archive";
import { type FlashPage, concat, encodePages } from "./pendant/protocol";

const TIMEOUT_MS = 20_000;
const FIRST_TRY_MS = 6_000; // while there is another address to try

/** What the person typed, as an address: "192.168.1.20:4748" becomes "http://192.168.1.20:4748". */
export function tidyAddress(typed: string): string {
  const text = typed.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(text) ? text : `http://${text}`;
}

/** What a code to link this phone holds, from the QR code the web app shows. */
export type Offer = { addresses: string[]; code: string };

/** "limitful://link?code=12345678&address=http://…&address=http://…", or null if it is anything else. */
export function readOffer(url: string | null | undefined): Offer | null {
  const query = /^limitful:\/\/link\/?\?(.*)$/i.exec(url ?? "")?.[1];
  if (query === undefined) return null;
  const offer: Offer = { addresses: [], code: "" };
  try {
    for (const pair of query.split("&")) {
      const cut = pair.indexOf("=");
      const value = decodeURIComponent(pair.slice(cut + 1).replace(/\+/g, " ")).trim();
      if (pair.slice(0, cut) === "code") offer.code = value;
      if (pair.slice(0, cut) === "address" && value) offer.addresses.push(tidyAddress(value));
    }
  } catch {
    return null; // not text we wrote
  }
  return offer.addresses.length && /^\d+$/.test(offer.code) ? offer : null;
}

/** The reply, all of it: `fetch` answers as soon as one begins, and its body may then never come. */
async function call(url: string, init: RequestInit, wait = TIMEOUT_MS): Promise<Pick<Response, "ok" | "status" | "text" | "json">> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), wait);
  try {
    const reply = await fetch(url, { ...init, signal: stop.signal });
    const body = await reply.text();
    return { ok: reply.ok, status: reply.status, text: async () => body, json: async () => JSON.parse(body) };
  } catch (err) {
    throw new Unreachable(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Swap the code on the computer's screen for a session, at the first address that answers: a computer
 * can have one for this Wi-Fi and one that works from anywhere. Throws with words for the person.
 */
export async function link(addresses: string[], code: string): Promise<{ address: string; token: string }> {
  let reply: Awaited<ReturnType<typeof call>> | null = null;
  let address = "";
  for (const [at, each] of addresses.entries()) {
    address = each;
    try {
      reply = await call(`${each}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.replace(/\s/g, ""), token: true }),
      }, at < addresses.length - 1 ? FIRST_TRY_MS : TIMEOUT_MS);
      break;
    } catch { /* not this one; try the next */ }
  }
  if (!reply) {
    throw new Error(
      "Could not reach the computer. Check that both are on the same Wi-Fi and that the code is still on its screen.",
    );
  }
  if (reply.status === 401) throw new Error("That code is not right, or has run out. Make a new one on the computer.");
  if (reply.status === 429) throw new Error("Too many wrong codes. Wait five minutes and try again.");
  const body = reply.ok ? await reply.json().catch(() => null) : null;
  if (!body || typeof body.token !== "string") {
    throw new Error("That address answered, but not like Limitful. Update Limitful on the computer and check the address.");
  }
  return { address, token: body.token };
}

export function computer(address: string, token: string): Computer {
  const send = async (path: string, type: string, body: ArrayBuffer | string) => {
    const reply = await call(`${address}${path}`, {
      method: "POST",
      headers: { "Content-Type": type, Authorization: `Bearer ${token}` },
      body,
    });
    if (reply.status === 401) throw new SignedOut("signed out");
    if (!reply.ok) throw new Unreachable(`the computer answered ${reply.status}`);
    return reply;
  };
  return {
    upload: (pages: FlashPage[]) => {
      const bytes = encodePages(pages);
      // Exactly these bytes as an ArrayBuffer, the one binary body every fetch here accepts.
      const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return send("/api/pages", "application/octet-stream", body).then(async reply => {
        const receipt = await reply.json().catch(() => null);
        if (receipt?.received !== pages.length) throw new Unreachable("Incomplete upload receipt.");
      });
    },
    finish: async () => { await send("/api/pages/finish", "application/json", "{}"); },
    report: async (reading) => {
      await send("/api/pendant", "application/json", JSON.stringify({
        action: "reading", battery: reading.battery, pages: reading.pages,
        free_pages: reading.freePages, total_pages: reading.totalPages,
      }));
    },
  };
}

export function client(address: string, token: string) {
  return async function request<T>(path: string, data?: object): Promise<T> {
    const reply = await call(address + path, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(data && { method: "POST", body: JSON.stringify(data) }),
    });
    if (reply.status === 401) throw new SignedOut("Link the web app again under Settings.");
    if (!reply.ok) throw new Error((await reply.text()).slice(0, 180) || "Could not reach your archive.");
    return reply.json();
  };
}

const REACH_MS = 10_000;
/** Longer than a model thinks without a word, or takes to load. */
const SILENCE_MS = 120_000;

/**
 * Have the computer answer a question, in a chat of its own if it has one. It says what it is doing as
 * it goes, a line at a time, so silence means it is gone: fall asleep, or out of reach.
 */
export async function askComputer(address: string, token: string, question: string, { chat = null, step = () => {}, signal }: {
  chat?: number | null; step?(what: string): void; signal?: AbortSignal;
} = {}): Promise<{ answer: string; lines?: Record<string, Said>; chat: number | null }> {
  const stop = new AbortController(), end = () => stop.abort();
  signal?.addEventListener("abort", end);
  if (signal?.aborted) end();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(end, ms); };
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  let there = false;
  try {
    // A computer that is asleep or elsewhere is found out in seconds, before it is given a question.
    wait(REACH_MS);
    step("Reaching your computer");
    const first = await fetch(`${address}/api/status`, { headers, signal: stop.signal });
    await first.text();
    if (first.status === 401) throw new SignedOut("Your computer no longer knows this phone. Link the web app again.");
    there = true;
    wait(SILENCE_MS);
    step("Your computer is on it");
    const reply = await fetch(`${address}/api/ask`, { method: "POST", headers, body: JSON.stringify({ question, chat }), signal: stop.signal });
    if (!reply.ok) throw new Refused((await reply.text()).slice(0, 180) || `Your computer answered with an error (${reply.status}).`);
    let result: { answer?: string; error?: string; lines?: Record<string, Said>; chat?: number } = {};
    const read = (line: string) => {
      if (!line.trim()) return;
      const item = JSON.parse(line);
      if (item.step) step(item.step);
      else if (typeof item.text === "string") step("Writing the answer");
      else if (item.answer || item.error) result = item;
    };
    if (reply.body) {
      const reader = reply.body.getReader();
      let held = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        wait(SILENCE_MS);
        held = concat(held, value) as typeof held;
        // Cut at the ends of lines, which are never in the middle of a letter.
        for (let cut = held.indexOf(10); cut >= 0; cut = held.indexOf(10)) {
          read(new TextDecoder().decode(held.subarray(0, cut)));
          held = held.slice(cut + 1);
        }
      }
      read(new TextDecoder().decode(held));
    } else for (const line of (await reply.text()).split("\n")) read(line);
    if (result.error) throw new Refused(result.error);
    if (!result.answer) throw new Refused("Your computer stopped before it had an answer.");
    return { answer: result.answer, lines: result.lines, chat: result.chat ?? null };
  } catch (error) {
    if (error instanceof SignedOut || error instanceof Refused) throw error;
    throw new Unreachable(there ? "Your computer stopped answering. It may have gone to sleep."
      : "Could not reach your computer. Check that it is awake, that Limitful is running on it, and that this phone is on the same network.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
  }
}
/** The computer was reached, and said why there is no answer. */
class Refused extends Error {}
