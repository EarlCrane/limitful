/** The Lifelog on the computer: signing in, and handing it pages. */

import { type Computer, SignedOut, Unreachable } from "./engine";
import { type FlashPage, encodePages } from "./pendant/protocol";

const TIMEOUT_MS = 20_000;

/** What the person typed, as an address: "192.168.1.20:4748" becomes "http://192.168.1.20:4748". */
export function tidyAddress(typed: string): string {
  const text = typed.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(text) ? text : `http://${text}`;
}

async function call(url: string, init: RequestInit): Promise<Response> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), url.endsWith("/api/ask") ? 180000 : TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: stop.signal });
  } catch (err) {
    throw new Unreachable(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}

/** A session token for the passcode. Throws with words for the person if it is refused. */
export async function signIn(address: string, passcode: string): Promise<string> {
  let reply: Response;
  try {
    reply = await call(`${address}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode, token: true }),
    });
  } catch {
    throw new Error(
      "Could not reach that address. Check the phone is on the same network as the computer, " +
        "and that phone access is on under Settings, Phone.",
    );
  }
  if (reply.status === 401) throw new Error("That is not the passcode.");
  if (reply.status === 429) throw new Error("Too many wrong passcodes. Wait five minutes and try again.");
  const body = reply.ok ? await reply.json().catch(() => null) : null;
  if (!body || typeof body.token !== "string") {
    throw new Error("That address answered, but not like a Lifelog. Update Limitful on the computer and check the address.");
  }
  return body.token;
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
    if (reply.status === 401) throw new SignedOut("Reconnect your computer under Settings.");
    if (!reply.ok) throw new Error((await reply.text()).slice(0, 180) || "Could not reach your archive.");
    if (path === "/api/ask") {
      const result = JSON.parse((await reply.text()).trim().split("\n").pop() || "{}");
      if (!result.answer) throw new Error(result.error || "No answer received.");
      return result;
    }
    return reply.json();
  };
}
