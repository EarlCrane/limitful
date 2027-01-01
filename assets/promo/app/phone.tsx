import { createRoot } from "react-dom/client";
import App from "../../../mobile/App";
import { syncNow } from "../../../mobile/src/service";
import { radio } from "./shims/ble";
import { openQueue } from "../../../mobile/src/queue";

// The computer in the video is pretend: it takes the pages, after about as long as Wi-Fi would.
const fetched = window.fetch.bind(window);
window.fetch = async (url: any, init?: any) => {
  const path = new URL(String(url), location.href).pathname;
  const reply = (body: object) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  if (path === "/api/login") return reply({ token: "made-up" });
  if (path === "/api/pages" && init?.method === "POST") {
    await new Promise((done) => setTimeout(done, 1900));
    const waiting = await (await openQueue()).pending(2 << 20);
    return reply({ received: waiting.length });
  }
  if (path === "/api/pages") return reply({ after: 0, pages: [] });
  if (path === "/api/pages/finish" || path === "/api/pendant") return reply({});
  return fetched(url, init);
};
Object.assign(window, { syncNow, radio });
createRoot(document.getElementById("root")!).render(<App />);
