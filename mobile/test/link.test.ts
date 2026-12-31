import { afterEach, expect, test, vi } from "vitest";

import { link, readOffer } from "../src/server";

afterEach(() => { vi.unstubAllGlobals(); });

/** What `limitful.phone.app_link` writes for two addresses. */
const scanned = "limitful://link?code=03064970&address=https%3A%2F%2Fmac.example.ts.net&address=http%3A%2F%2F192.168.1.20%3A4748";
const answer = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status });

test("the code on the computer's screen gives the phone every address, in order", () => {
  expect(readOffer(scanned)).toEqual({ code: "03064970", addresses: ["https://mac.example.ts.net", "http://192.168.1.20:4748"] });
});

test.each([null, undefined, "", "limitful://", "limitful://other?code=1&address=a", "limitful://link?code=12345678",
  "limitful://link?address=http%3A%2F%2Fa", "limitful://link?code=x&address=a", "limitful://link?code=1&address=%E0%A4%A",
  "https://example.com/link?code=1&address=a"])("anything else that opens the app is not a code: %s", (url) => {
  expect(readOffer(url)).toBeNull();
});

test("an address that does not answer is passed over for the next", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error("no route")).mockResolvedValueOnce(answer(200, { token: "t" }));
  vi.stubGlobal("fetch", fetch);
  expect(await link(["https://away", "http://home"], "0306 4970")).toEqual({ address: "http://home", token: "t" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://away/api/login", "http://home/api/login"]);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ code: "03064970", token: true });
});

test("a refused code is not tried at the other addresses", async () => {
  const fetch = vi.fn().mockResolvedValue(answer(401));
  vi.stubGlobal("fetch", fetch);
  await expect(link(["http://a", "http://b"], "1")).rejects.toThrow("not right, or has run out");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("each way linking can fail says what to do", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(429)));
  await expect(link(["http://a"], "1")).rejects.toThrow("Wait five minutes");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(200, {})));
  await expect(link(["http://a"], "1")).rejects.toThrow("not like Limitful");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
  await expect(link(["http://a"], "1")).rejects.toThrow("same Wi-Fi");
});
