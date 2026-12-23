"use strict";
/* سيرفر للعب على نفس الشبكة، من غير أي مكتبات. الرسايل للاعب بـ SSE، ومنه بـ POST.
   التشغيل: node server.js  (PORT لتغيير البورت، --local لقصره على الجهاز ده) */
const http = require("node:http"), fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { Room, newCode, cleanCode, fail, noRoom, parseBody } = require("./rooms.js");

const PORT = Number(process.env.PORT) || 5190;
const HOST = process.argv.includes("--local") ? "127.0.0.1" : "0.0.0.0";
const PACE = Number(process.env.PACE) || 1; // للاختبار بس
const MAX_ROOMS = 500;
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const FILES = new Map(fs.readdirSync(path.join(__dirname, "public")).map(f => ["/" + f, f]));
FILES.set("/", "index.html");

const rooms = new Map();
function create(level) {
  if (rooms.size >= MAX_ROOMS) throw fail(503, "السيرفر زحمة، جرّب بعد شوية");
  let code;
  do code = newCode(); while (rooms.has(code));
  const room = new Room(code, level, { pace: PACE, onClose: () => rooms.delete(code) });
  rooms.set(code, room);
  return room;
}
function find(code) {
  const room = rooms.get(cleanCode(code));
  if (!room) throw noRoom();
  return room;
}

async function readJson(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw fail(415, "JSON مطلوب");
  let body = "";
  for await (const chunk of req.setEncoding("utf8")) { body += chunk; if (body.length > 2000) throw fail(413, "طلب كبير"); }
  return parseBody(body);
}
const json = (res, status, data) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(data));

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method === "GET") {
    if (url.pathname === "/api/ping") return json(res, 200, { ok: true });
    if (url.pathname === "/api/events") {
      const room = find(url.searchParams.get("code")), member = room.find(url.searchParams.get("key"));
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" });
      res.on("close", room.connect(member, { send: text => res.write(text), close: () => res.end() }));
      return;
    }
    const file = FILES.get(url.pathname);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] + "; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(await fs.promises.readFile(path.join(__dirname, "public", file)));
  }
  if (req.method !== "POST") return res.writeHead(405).end();
  const data = await readJson(req);
  if (url.pathname === "/api/create") return json(res, 200, create(data.level).add(data.name));
  if (url.pathname === "/api/join") return json(res, 200, find(data.code).add(data.name));
  if (url.pathname === "/api/act") { find(data.code).act(data.key, data.action, data.value); return json(res, 200, { ok: true }); }
  res.writeHead(404).end();
}

http.createServer((req, res) => handle(req, res).catch(e => {
  if (!e.status) console.error(e);
  if (res.headersSent) res.end(); else json(res, e.status ?? 500, { error: e.status ? e.message : "حصلت مشكلة في السيرفر" });
})).listen(PORT, HOST, () => {
  console.log(`قلاع المعرفة: http://localhost:${PORT}`);
  if (HOST === "0.0.0.0") for (const list of Object.values(os.networkInterfaces())) for (const n of list) if (n.family === "IPv4" && !n.internal) console.log(`على نفس الشبكة: http://${n.address}:${PORT}`);
});
