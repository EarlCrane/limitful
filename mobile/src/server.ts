/** The web app on the computer: linking to it, and handing it pages. */

import { type Computer, SignedOut, Unreachable } from "./engine";
import { type FlashPage, encodePages } from "./pendant/protocol";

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

async function call(url: string, init: RequestInit, wait = url.endsWith("/api/ask") ? 180_000 : TIMEOUT_MS): Promise<Response> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), wait);
  try {
    return await fetch(url, { ...init, signal: stop.signal });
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
  let reply: Response | null = null;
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
    if (path === "/api/ask") {
      const result = JSON.parse((await reply.text()).trim().split("\n").pop() || "{}");
      if (!result.answer) throw new Error(result.error || "No answer received.");
      return result;
    }
    return reply.json();
  };
}
