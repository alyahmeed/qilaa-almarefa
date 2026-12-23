"use strict";
/* منطق الغرفة، مشترك بين server.js (على الجهاز) و worker.js (على Cloudflare).
   الاتصال بأي لاعب: { send(text), close() } */
const Match = require("./public/engine.js");

// SILENT_AFTER: صفحة اللاعب بتبعت "here" كل 5 ثواني، فلو سكتت يبقى الاتصال مات حتى لو لسه باين مفتوح
const SILENT_AFTER = 13e3, AWAY_AFTER = 8e3, LOBBY_DROP = 30e3, EMPTY_DROP = 120e3, IDLE_DROP = 30 * 60e3, PING_EVERY = 10e3;
const BOTS = ["ليلى", "فارس", "نور"];
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const newCode = () => [...crypto.getRandomValues(new Uint8Array(5))].map(n => LETTERS[n % LETTERS.length]).join("");
const cleanCode = code => { const c = String(code ?? "").toUpperCase(); return c.length === 5 && [...c].every(x => LETTERS.includes(x)) ? c : null; };
const cleanName = name => String(name ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 14) || "لاعب";
const fail = (status, message) => Object.assign(new Error(message), { status });
const noRoom = () => fail(404, "مفيش غرفة بالكود ده");

function parseBody(text) {
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object") return data;
  } catch { /* تحت */ }
  throw fail(400, "طلب غير مفهوم");
}

class Room {
  constructor(code, level, { pace = 1, onClose }) {
    Object.assign(this, { code, level: ["easy", "mid", "hard"].includes(level) ? level : "mid", pace, onClose, members: [], match: null, decks: {}, idleSince: Date.now(), pinged: Date.now() });
    this.timer = setInterval(() => this.sweep(Date.now()), 2000);
  }
  add(name) {
    if (this.match) throw fail(409, "المباراة بدأت خلاص، استنى تخلص");
    if (this.members.length >= 3) throw fail(409, "الغرفة مليانة");
    const member = { key: crypto.randomUUID(), name: cleanName(name), conn: null, since: Date.now(), seen: Date.now() };
    this.members.push(member);
    this.lobby();
    return { code: this.code, key: member.key };
  }
  find(key) {
    const member = this.members.find(m => m.key === key);
    if (!member) throw fail(403, "مش في الغرفة دي");
    return member;
  }
  emit(key, event) { this.members.find(m => m.key === key)?.conn?.send(`data: ${JSON.stringify(event)}\n\n`); }
  lobby() {
    this.members.forEach((m, i) => this.emit(m.key, {
      t: "lobby", code: this.code, level: this.level, running: !!this.match, host: i === 0, you: i,
      members: this.members.map(x => ({ name: x.name, online: !!x.conn }))
    }));
  }
  connect(member, conn) {
    member.conn?.close();
    member.conn = conn; member.seen = Date.now();
    conn.send("retry: 1500\n\n");
    this.lobby();
    if (this.match) { this.match.setAuto(member.key, false); this.match.resync(member.key); }
    return () => this.dropped(member, conn); // تتنادى لما الاتصال يقفل
  }
  dropped(member, conn) {
    if (!conn || member.conn !== conn) return; // اتبدل باتصال أحدث
    member.conn = null; member.since = Date.now();
    conn.close();
    this.lobby();
  }
  act(key, action, value) {
    const member = this.find(key);
    member.seen = Date.now();
    if (action === "start") this.start(member);
    else if (action === "leave") this.remove(member);
    else this.match?.input(key, action, value);
  }
  remove(member) {
    const { conn } = member;
    this.members = this.members.filter(m => m !== member);
    member.conn = null; conn?.close();
    this.match?.setAuto(member.key, true); // الكمبيوتر يكمّل مكانه
    if (this.members.length) this.lobby(); else this.destroy();
  }
  destroy() {
    clearInterval(this.timer);
    this.match?.stop(); this.match = null;
    for (const m of this.members) { const { conn } = m; m.conn = null; conn?.close(); }
    this.onClose();
  }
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
    const match = this.match = new Match({ seats, level: this.level, pace: this.pace, emit: (key, e) => this.emit(key, e), draw: (kind, bank) => this.draw(kind, bank) });
    this.members.forEach(m => { this.emit(m.key, { t: "begin" }); if (!m.conn) match.setAuto(m.key, true); });
    match.play().catch(e => console.error("match failed", e)).finally(() => {
      if (this.match === match) { this.match = null; this.idleSince = Date.now(); this.lobby(); }
    });
  }
  sweep(now) {
    if (now - this.pinged >= PING_EVERY) { this.pinged = now; for (const m of this.members) m.conn?.send(": ping\n\n"); }
    for (const m of this.members) if (now - m.seen > SILENT_AFTER) this.dropped(m, m.conn);
    for (const m of [...this.members]) if (!m.conn) {
      if (this.match) { if (now - m.since > AWAY_AFTER) this.match.setAuto(m.key, true); }
      else if (now - m.since > LOBBY_DROP) this.remove(m);
    }
    if (!this.members.length) return;
    const empty = this.members.every(m => !m.conn && now - m.since > EMPTY_DROP);
    if (empty || (!this.match && now - this.idleSince > IDLE_DROP)) this.destroy(); // غرفة منسية بتستهلك من الحد اليومي
  }
}
module.exports = { Room, newCode, cleanCode, fail, noRoom, parseBody };
