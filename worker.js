/* نسخة Cloudflare: كل غرفة Durable Object لوحدها، اسمه كود الغرفة. الملفات في public بتتخدم لوحدها. */
import { DurableObject } from "cloudflare:workers";
import { Room, newCode, cleanCode, fail, noRoom, parseBody } from "./rooms.js";

const json = (status, data) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const guard = async work => {
  try { return await work(); } catch (e) {
    if (!e.status) console.error(e);
    return json(e.status ?? 500, { error: e.status ? e.message : "حصلت مشكلة في السيرفر" });
  }
};

export class GameRoom extends DurableObject {
  room = null;
  fetch(request) {
    return guard(async () => {
      const url = new URL(request.url);
      if (url.pathname === "/api/events") return this.events(this.find(), url.searchParams.get("key"), request.signal);
      const data = await request.json();
      if (url.pathname === "/api/create") {
        if (this.room) return new Response(null, { status: 409 }); // الكود محجوز
        this.room = new Room(data.code, data.level, { pace: Number(this.env.PACE) || 1, onClose: () => { this.room = null; } });
        return json(200, this.room.add(data.name));
      }
      if (url.pathname === "/api/join") return json(200, this.find().add(data.name));
      this.find().act(data.key, data.action, data.value);
      return json(200, { ok: true });
    });
  }
  find() { if (!this.room) throw noRoom(); return this.room; }
  events(room, key, signal) {
    const member = room.find(key), encoder = new TextEncoder();
    let controller, gone = () => {}, open = true;
    const shut = end => { if (!open) return; open = false; try { end(); } catch { /* مقفول أصلًا */ } gone(); };
    const body = new ReadableStream({ start(c) { controller = c; }, cancel() { shut(() => {}); } });
    gone = room.connect(member, {
      send(text) {
        if (!open) return;
        if (controller.desiredSize < -200) return shut(() => controller.error(new Error("stalled"))); // اللاعب مش بيستلم
        try { controller.enqueue(encoder.encode(text)); } catch { shut(() => {}); }
      },
      close: () => shut(() => controller.close())
    });
    signal.addEventListener("abort", () => shut(() => controller.close())); // اللاعب قفل أو النت قطع
    return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
  }
}

export default {
  fetch(request, env) {
    return guard(async () => {
      const url = new URL(request.url), { pathname } = url;
      const send = (code, body) => {
        const id = cleanCode(code);
        if (!id) throw noRoom();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(id));
        return body ? stub.fetch("https://room" + pathname, { method: "POST", body: JSON.stringify(body) }) : stub.fetch(request);
      };
      if (request.method === "GET") {
        if (pathname === "/api/ping") return json(200, { ok: true });
        if (pathname === "/api/events") return send(url.searchParams.get("code"));
        return new Response(null, { status: 404 });
      }
      if (request.method !== "POST" || !["/api/create", "/api/join", "/api/act"].includes(pathname)) return new Response(null, { status: 404 });
      if (!request.headers.get("content-type")?.startsWith("application/json")) throw fail(415, "JSON مطلوب");
      if (Number(request.headers.get("content-length") ?? Infinity) > 8000) throw fail(413, "طلب كبير");
      const data = parseBody(await request.text());
      if (pathname !== "/api/create") return send(data.code, data);
      for (let i = 0; i < 5; i++) {
        const code = newCode(), res = await send(code, { ...data, code });
        if (res.status !== 409) return res;
      }
      throw fail(503, "السيرفر زحمة، جرّب بعد شوية");
    });
  }
};
