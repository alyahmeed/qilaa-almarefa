"use strict";
/* node test.js — مباريات كاملة على المحرك، وبعدها غرفة حقيقية على السيرفر */
const assert = require("node:assert"), { spawn } = require("node:child_process");
const Match = require("./public/engine.js"), { CHOICE_QUESTIONS, NUMBER_QUESTIONS } = require("./public/questions.js");
const rand = n => Math.floor(Math.random() * n), sleep = ms => new Promise(r => setTimeout(r, ms));
const rightOf = e => e.kind === "choice" ? e.options.indexOf(CHOICE_QUESTIONS.find(q => q[0] === e.text)[1]) : NUMBER_QUESTIONS.find(q => q[0] === e.text)[1];

// لاعب آلي: بيرد على كل سؤال، وبيستخدم الأدوات، وبيبعت كمان حاجات غلط
function reply(e, send, skill) {
  if (!e.active) return;
  if (e.t === "pick") { send("answer", 999); send("answer", "x"); if (e.tools.length && rand(3) === 0) send("tool", e.tools[rand(e.tools.length)]); send("answer", e.options[rand(e.options.length)]); }
  if (e.t === "question") {
    send("tool", "constructor"); send("tool", "wings"); if (rand(2)) send("tool", e.kind === "choice" ? "hammer" : "scope");
    send("answer", -1); send("answer", Math.random() < skill ? rightOf(e) : e.kind === "choice" ? rand(4) : rand(2000));
  }
}
async function engine(humans, skill) {
  const last = {}, over = [];
  const seats = [0, 1, 2].map(i => ({ key: "k" + i, name: "ل" + i, human: i < humans }));
  const match = new Match({
    seats, pace: 0, draw: (_, bank) => bank[rand(bank.length)],
    emit(key, e) {
      if (e.t === "question") assert(!("right" in e) && !("answer" in e), "الإجابة اتسربت");
      if (e.t === "state") last[key] = e;
      if (e.t === "over") over.push(e);
      setImmediate(() => reply(e, (a, v) => match.input(key, a, v), skill));
    }
  });
  assert.equal(await match.play(), true);
  assert.equal(over.length, humans);
  const s = last.k0, outs = s.players.filter(p => p.out);
  assert(s.lands.every(l => l.owner !== null));
  assert.equal(outs.length + s.lands.filter(l => l.towers).length, 3);
  assert(outs.every(p => p.score === 0));
  assert(match.players.every(p => Object.values(p.tools).every(n => n >= 0)));
  assert.deepEqual(over[0].ranking.map(p => p.score), over[0].ranking.map(p => p.score).sort((a, b) => b - a));
}

async function online() {
  const base = process.env.BASE ?? "http://127.0.0.1:5199"; // BASE لاختبار سيرفر شغال، زي wrangler dev
  const server = process.env.BASE ? null : spawn(process.execPath, ["server.js", "--local"], { cwd: __dirname, env: { ...process.env, PORT: "5199", PACE: "0.001" }, stdio: ["ignore", "ignore", "inherit"] });
  const stops = [];
  try {
    for (let i = 0; ; i++) { try { await fetch(base + "/api/ping"); break; } catch { assert(i < 50, "السيرفر ما اشتغلش"); await sleep(100); } }
    const post = async (path, data) => { const r = await fetch(base + "/api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }); return { status: r.status, ...await r.json() }; };
    const listen = (me, on) => {
      const stop = new AbortController();
      stops.push(stop);
      (async () => {
        const r = await fetch(`${base}/api/events?code=${me.code}&key=${me.key}`, { signal: stop.signal });
        let buffer = "";
        for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk;
          const parts = buffer.split("\n\n"); buffer = parts.pop();
          for (const p of parts) if (p.startsWith("data: ")) on(JSON.parse(p.slice(6)));
        }
      })().catch(() => {});
      const beat = setInterval(() => post("act", { ...me, action: "here" }).catch(() => {}), 4000);
      stop.signal.addEventListener("abort", () => clearInterval(beat));
      return () => stop.abort();
    };
    assert.equal((await fetch(base + "/server.js")).status, 404);
    assert.equal((await fetch(base + "/../package.json")).status, 404);
    assert.equal((await post("join", { code: "ZZZZZ" })).status, 404);
    const a = await post("create", { name: "أحمد", level: "mid" }), b = await post("join", { code: a.code.toLowerCase(), name: "<b>سارة</b> طويل جدا جدا" });
    const seen = { a: [], b: [] };
    let answering = true;
    const player = (me, name) => e => { seen[name].push(e); if (answering) reply(e, (action, value) => { chain[name] = chain[name].then(() => post("act", { ...me, action, value })); }, .6); };
    const chain = { a: Promise.resolve(), b: Promise.resolve() };
    listen(a, player(a, "a")); let dropB = listen(b, player(b, "b"));
    await sleep(200);
    assert.equal((await post("act", { ...b, action: "start" })).status, 403);
    assert.equal((await post("act", { code: a.code, key: "غلط", action: "start" })).status, 403);
    await post("act", { ...a, action: "start" });
    assert.equal((await post("join", { code: a.code, name: "متأخر" })).status, 409);
    const until = async (test, what) => { for (let i = 0; !test(); i++) { assert(i < 600, what); await sleep(50); } };
    const count = (n, t) => seen[n].filter(e => e.t === t).length;
    await until(() => count("a", "over") && count("b", "over"), "المباراة ما خلصتش");
    assert(!JSON.stringify(seen.a).includes(b.key), "مفتاح لاعب اتسرب");
    // مباراة تانية: لاعب يقطع ويرجع في نص سؤال
    answering = false; seen.a.length = seen.b.length = 0;
    await sleep(100);
    await post("act", { ...a, action: "start" });
    await until(() => count("b", "question"), "مفيش سؤال");
    dropB();
    await until(() => seen.a.findLast(e => e.t === "lobby")?.members[1].online === false, "السيرفر ما لاحظش الانقطاع"); seen.b.length = 0; answering = true;
    dropB = listen(b, player(b, "b"));
    await until(() => count("b", "question"), "السؤال ما رجعش بعد الانقطاع");
    const back = seen.b.find(e => e.t === "question");
    assert(back.active && back.left < back.seconds);
    // وبعدين يخرج نهائي، والكمبيوتر يكمّل
    await post("act", { ...b, action: "leave" });
    await post("act", { ...a, action: "answer", value: 50 });
    await until(() => count("a", "over"), "المباراة وقفت بعد خروج لاعب");
  } finally { stops.forEach(s => s.abort()); server?.kill(); }
}

// PACE=0.001 على السيرفر اللي في BASE، وإلا المباراة هتاخد وقتها الحقيقي
// node test.js engine أو node test.js online لتشغيل جزء واحد
const only = process.argv[2];
const parts = {
  engine: () => Promise.all(Array.from({ length: 300 }, (_, i) => engine(1 + i % 3, [.2, .6, 1][rand(3)]))).then(() => console.log("المحرك: 300 مباراة سليمة")),
  online: () => online().then(() => console.log("السيرفر: غرفة، مباراتين، انقطاع ورجوع، خروج لاعب: سليم"))
};
Promise.all(Object.keys(parts).filter(k => !only || k === only).map(k => parts[k]())).catch(e => { console.error(e); process.exit(1); });
