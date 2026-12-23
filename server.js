"use strict";
/* سيرفر الأونلاين: غرف بكود، من غير أي مكتبات. الرسايل للاعب بـ SSE، ومنه بـ POST.
   التشغيل: node server.js  (PORT لتغيير البورت، --local لقصره على الجهاز ده) */
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const Match = require("./engine.js");

const PORT = Number(process.env.PORT) || 5190;
const HOST = process.argv.includes("--local") ? "127.0.0.1" : "0.0.0.0";
const PACE = Number(process.env.PACE) || 1; // للاختبار بس
const MAX_ROOMS = 500, AWAY_AFTER = 8e3, LOBBY_DROP = 30e3, EMPTY_DROP = 120e3;
const BOTS = ["ليلى", "فارس", "نور"];
const FILES = { "/": "index.html", "/index.html": "index.html", "/style.css": "style.css", "/map.js": "map.js", "/questions.js": "questions.js", "/engine.js": "engine.js", "/game.js": "game.js" };
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

/* ---------- الغرف ---------- */
const rooms = new Map();
const newCode = () => {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code;
  do code = Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join(""); while (rooms.has(code));
  return code;
};
const cleanName = name => String(name ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 14) || "لاعب";
const fail = (status, message) => Object.assign(new Error(message), { status });

class Room {
  constructor(level) {
    Object.assign(this, { code: newCode(), level: ["easy", "mid", "hard"].includes(level) ? level : "mid", members: [], match: null, decks: {} });
    rooms.set(this.code, this);
  }
  add(name) {
    if (this.match) throw fail(409, "المباراة بدأت خلاص، استنى تخلص");
    if (this.members.length >= 3) throw fail(409, "الغرفة مليانة");
    const member = { key: crypto.randomBytes(16).toString("hex"), name: cleanName(name), res: null, since: Date.now() };
    this.members.push(member);
    this.lobby();
    return member;
  }
  emit(key, event) { this.members.find(m => m.key === key)?.res?.write(`data: ${JSON.stringify(event)}\n\n`); }
  lobby() {
    this.members.forEach((m, i) => this.emit(m.key, {
      t: "lobby", code: this.code, level: this.level, running: !!this.match, host: i === 0, you: i,
      members: this.members.map(x => ({ name: x.name, online: !!x.res }))
    }));
  }
  connect(member, res) {
    member.res?.end();
    member.res = res;
    this.lobby();
    if (this.match) { this.match.setAuto(member.key, false); this.match.resync(member.key); }
    res.on("close", () => {
      if (member.res !== res) return; // اتبدل باتصال أحدث
      member.res = null; member.since = Date.now();
      this.lobby();
    });
  }
  remove(member) {
    this.members = this.members.filter(m => m !== member);
    member.res?.end(); member.res = null;
    this.match?.setAuto(member.key, true); // الكمبيوتر يكمّل مكانه
    if (this.members.length) this.lobby(); else this.destroy();
  }
  destroy() { this.match?.stop(); this.match = null; rooms.delete(this.code); }
  draw(kind, bank) { // ولا سؤال يتكرر في الغرفة قبل ما الباقي يخلص
    if (!this.decks[kind]?.length) this.decks[kind] = Match.shuffle(bank);
    return this.decks[kind].pop();
  }
  start(member) {
    if (member !== this.members[0]) throw fail(403, "صاحب الغرفة بس اللي يبدأ");
    if (this.match) return;
    const names = this.members.map(m => m.name), bots = BOTS.filter(b => !names.includes(b));
    const seats = this.members.map(m => ({ key: m.key, name: m.name, human: true }));
    while (seats.length < 3) seats.push({ key: null, name: bots.shift(), human: false });
    const match = this.match = new Match({ seats, level: this.level, pace: PACE, emit: (key, e) => this.emit(key, e), draw: (kind, bank) => this.draw(kind, bank) });
    this.members.forEach(m => { this.emit(m.key, { t: "begin" }); if (!m.res) match.setAuto(m.key, true); });
    match.play().catch(e => console.error("match failed", e)).finally(() => {
      if (this.match === match) { this.match = null; this.lobby(); }
    });
  }
  sweep(now) {
    for (const m of [...this.members]) if (!m.res) {
      if (this.match) { if (now - m.since > AWAY_AFTER) this.match.setAuto(m.key, true); }
      else if (now - m.since > LOBBY_DROP) this.remove(m);
    }
    if (this.members.length && this.members.every(m => !m.res && now - m.since > EMPTY_DROP)) this.destroy();
  }
}
setInterval(() => { const now = Date.now(); for (const r of [...rooms.values()]) r.sweep(now); }, 2000).unref();
setInterval(() => { for (const r of rooms.values()) for (const m of r.members) m.res?.write(": ping\n\n"); }, 20e3).unref();

const find = (code, key) => {
  const room = rooms.get(String(code ?? "").toUpperCase());
  if (!room) throw fail(404, "مفيش غرفة بالكود ده");
  if (key === undefined) return { room };
  const member = room.members.find(m => m.key === key);
  if (!member) throw fail(403, "مش في الغرفة دي");
  return { room, member };
};

/* ---------- HTTP ---------- */
async function readJson(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw fail(415, "JSON مطلوب");
  let body = "";
  for await (const chunk of req.setEncoding("utf8")) { body += chunk; if (body.length > 2000) throw fail(413, "طلب كبير"); }
  try {
    const data = JSON.parse(body);
    if (data && typeof data === "object") return data;
  } catch { /* تحت */ }
  throw fail(400, "طلب غير مفهوم");
}
const json = (res, status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(data));

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method === "GET") {
    if (url.pathname === "/api/ping") return json(res, 200, { ok: true });
    if (url.pathname === "/api/events") {
      const { room, member } = find(url.searchParams.get("code"), url.searchParams.get("key") ?? "");
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      res.write("retry: 1500\n\n");
      return room.connect(member, res);
    }
    const file = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] + "; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(await fs.promises.readFile(path.join(__dirname, file)));
  }
  if (req.method !== "POST") return res.writeHead(405).end();
  const data = await readJson(req);
  if (url.pathname === "/api/create") {
    if (rooms.size >= MAX_ROOMS) throw fail(503, "السيرفر زحمة، جرّب بعد شوية");
    const room = new Room(data.level);
    return json(res, 200, { code: room.code, key: room.add(data.name).key });
  }
  if (url.pathname === "/api/join") {
    const { room } = find(data.code);
    return json(res, 200, { code: room.code, key: room.add(data.name).key });
  }
  if (url.pathname === "/api/act") {
    const { room, member } = find(data.code, data.key ?? "");
    if (data.action === "start") room.start(member);
    else if (data.action === "leave") room.remove(member);
    else room.match?.input(member.key, data.action, data.value);
    return json(res, 200, { ok: true });
  }
  res.writeHead(404).end();
}

http.createServer((req, res) => handle(req, res).catch(e => {
  if (!e.status) console.error(e);
  if (res.headersSent) res.end(); else json(res, e.status ?? 500, { error: e.status ? e.message : "حصلت مشكلة في السيرفر" });
})).listen(PORT, HOST, () => {
  console.log(`قلاع المعرفة: http://localhost:${PORT}`);
  if (HOST === "0.0.0.0") for (const list of Object.values(os.networkInterfaces())) for (const n of list) if (n.family === "IPv4" && !n.internal) console.log(`على نفس الشبكة: http://${n.address}:${PORT}`);
});
