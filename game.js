"use strict";
/* الشاشة بس: بتعرض اللي جاي من engine.js، سواء شغال هنا (فردي) أو على السيرفر (أونلاين). */

/* ---------- أدوات ---------- */
const $ = id => document.getElementById(id);
const esc = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`); // أسماء اللاعبين جاية من ناس تانية
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem("qilaa." + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem("qilaa." + key, JSON.stringify(value)); } catch { /* التخزين مقفول */ } }
};
// كل الأسئلة تظهر مرة قبل ما أي سؤال يتكرر، حتى بين المباريات الفردية
function draw(kind, bank) {
  let left = store.get(kind + "-v2", []).filter(i => i < bank.length);
  if (!left.length) left = Match.shuffle(bank.map((_, i) => i));
  const i = left.pop();
  store.set(kind + "-v2", left);
  return bank[i];
}

/* ---------- الصوت ---------- */
let muted = store.get("muted", false), audio;
function beep(...notes) {
  if (muted) return;
  try {
    audio ??= new AudioContext();
    notes.forEach((freq, i) => {
      const osc = audio.createOscillator(), gain = audio.createGain(), at = audio.currentTime + i * .11;
      osc.type = "triangle"; osc.frequency.value = freq;
      gain.gain.setValueAtTime(.16, at); gain.gain.exponentialRampToValueAtTime(.001, at + .22);
      osc.connect(gain).connect(audio.destination); osc.start(at); osc.stop(at + .24);
    });
  } catch { /* مفيش صوت في المتصفح ده */ }
}

/* ---------- الجلسة: فردي أو أونلاين ---------- */
let SOLO_PACE = 1;  // مضاعف سرعة الانتظار في الفردي
let session = null; // { send(action, value), close(), online }
let S = null;       // آخر حالة وصلت
let choices = null; // المناطق المتاحة للاختيار
let lobby = null;
let clock = null;

function show(screen) { for (const id of ["home", "lobby", "game"]) $(id).hidden = id !== screen; }

function startSolo() {
  endSession();
  const match = new Match({
    seats: [{ key: "me", name: myName(), human: true }, { key: null, name: "ليلى", human: false }, { key: null, name: "فارس", human: false }],
    level: level(), draw, pace: SOLO_PACE, emit: (_, e) => { if (session === mine) receive(e); }
  });
  const mine = session = { online: false, send: (a, v) => match.input("me", a, v), close: () => match.stop() };
  receive({ t: "begin" });
  match.play();
}

async function post(path, data) {
  let res;
  try { res = await fetch("/api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }); }
  catch { throw new Error("السيرفر مش متاح دلوقتي"); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? "حصلت مشكلة، جرّب تاني");
  return body;
}
function connect({ code, key }) {
  endSession();
  try { sessionStorage.setItem("qilaa.room", JSON.stringify({ code, key })); } catch { /* مش مهم */ }
  const events = new EventSource(`/api/events?code=${encodeURIComponent(code)}&key=${encodeURIComponent(key)}`);
  const mine = session = {
    online: true,
    send: (action, value) => post("act", { code, key, action, value }).catch(e => { if (session === mine) notice(e.message); }),
    close: () => { events.close(); try { sessionStorage.removeItem("qilaa.room"); } catch { /* مش مهم */ } }
  };
  events.onopen = () => { if (session === mine) $("offline").hidden = true; };
  events.onmessage = e => { if (session === mine) receive(JSON.parse(e.data)); };
  events.onerror = () => {
    if (session !== mine) return;
    if (events.readyState !== EventSource.CLOSED) { $("offline").hidden = false; return; } // المتصفح بيرجع يتصل لوحده
    // الاتصال بيتقفل كمان وقت تحديث الصفحة، فنستنى لحظة عشان بيانات الغرفة ما تتمسحش
    setTimeout(() => { if (session === mine) { goHome(); notice("الغرفة مش موجودة أو خرجت منها"); } }, 800);
  };
}
function endSession() {
  const old = session;
  session = null; S = lobby = null;
  old?.close();
  closePrompt(); $("sign").hidden = $("over").hidden = $("offline").hidden = true;
}
function goHome() {
  endSession(); notice(""); show("home");
  const s = store.get("stats", null);
  $("stats").textContent = s ? `كسبت ${s.wins} من ${s.games} · أعلى نتيجة ${s.best}` : "";
}
function notice(text) { $("notice").textContent = text; }

/* ---------- استقبال الأحداث ---------- */
const handlers = {
  begin() { closePrompt(); $("over").hidden = true; S = null; show("game"); },
  lobby(e) {
    lobby = e;
    renderLobby();
    if (!$("over").hidden) renderAgain();
    else if (!e.running) show("lobby");
  },
  state(e) {
    const before = S;
    S = e;
    show("game"); render();
    // صوت لما برج أو سور يقع
    if (before?.lands.some((l, i) => l.towers > e.lands[i].towers || (l.wall && !e.lands[i].wall))) beep(150, 110);
  },
  sign(e) {
    $("sign").textContent = e.text; $("sign").hidden = false;
    setTimeout(() => { $("sign").hidden = true; }, e.ms);
  },
  pick(e) {
    closePrompt();
    choices = e.options; render();
    $("msg").textContent = e.msg;
    $("tools").innerHTML = e.tools.map(toolButton).join("");
    $("pick-timer").hidden = false;
    runTimer($("pick-timer"), e);
    beep(440);
  },
  question: showQuestion,
  tool: showTool,
  reveal: showReveal,
  close() { closePrompt(); if (S) render(); },
  over: showOver
};
function receive(e) { handlers[e.t]?.(e); }

function runTimer(bar, { left, seconds }, ticking = false) {
  clearInterval(clock);
  const end = performance.now() + left * 1000, fill = bar.firstElementChild;
  let lastTick = 5;
  const tick = () => {
    const now = Math.max(0, (end - performance.now()) / 1000);
    fill.style.width = now / seconds * 100 + "%";
    bar.classList.toggle("low", now < 5);
    if (ticking && now > 0 && now < lastTick) { beep(300); lastTick--; }
    if (!now) clearInterval(clock);
  };
  clock = setInterval(tick, 100); tick();
}
function closePrompt() {
  clearInterval(clock); document.onkeydown = null; choices = null;
  $("sheet").hidden = true; $("pick-timer").hidden = true; $("tools").innerHTML = "";
}

/* ---------- الخريطة ---------- */
const color = id => `var(--p${id})`;
const wallSvg = `<path d="M-32 20V8h8v4h8V8h8v4h16V8h8v4h8V8h8v12Z" fill="#e9dcc0"/>`;
function castleSvg(m, l) {
  const tower = (x, top, up) => up
    ? `<path d="M${x - 7} 16V${top}h4v4h3v-4h4v4h3v-4h4V16Z" transform="translate(-2 0)"/>`
    : `<path d="M${x - 8} 16v-6l4 2 4-4 4 5 4-3v6Z" fill="#8d8375"/>`;
  return `<g transform="translate(${m.x} ${m.y - 12})" fill="${color(l.owner)}" stroke="#2f1b0c" stroke-width="2" stroke-linejoin="round">
    <path d="M-20 16V4H20V16Z" fill="#cdbfa6"/>${tower(-19, -12, l.towers > 0)}${tower(19, -12, l.towers > 1)}${tower(0, -22, l.towers > 2)}${l.wall ? wallSvg : ""}</g>`;
}
const soldierSvg = (m, l) => `<g transform="translate(${m.x} ${m.y - 12})" stroke="#2f1b0c" stroke-width="2" stroke-linejoin="round">
  <path d="M10 16V-22" stroke-width="3"/><path d="M10-22 28-16 10-9Z" fill="${color(l.owner)}"/>
  <path d="M-10 16 -7-2H7L10 16Z" fill="${color(l.owner)}"/><circle cy="-8" r="7" fill="#f0c79a"/><path d="M-9-9a9 9 0 0 1 18 0Z" fill="#b9b4ab"/>
  <path d="M-16 0h12v7q-6 9-12 0Z" fill="#fff3d2"/>${l.wall ? wallSvg : ""}</g>`;

function render() {
  $("phase").textContent = S.phase; $("msg").textContent = S.msg;
  $("players").innerHTML = S.players.map(p => `<div class="player ${p.id === S.turn ? "turn" : ""} ${p.out ? "out" : ""}" style="--c:${color(p.id)}">
    <b>${p.id === S.me ? "★ " : ""}${esc(p.name)}${p.away ? " 💤" : ""}</b><span class="score">${p.score}</span></div>`).join("");
  $("track").innerHTML = S.track.map((group, g) => `<span>${group.map((id, i) =>
    `<i class="${S.at?.[0] === g && S.at[1] === i ? "now" : ""}" style="--c:${id === null ? "#fff" : color(id)}"></i>`).join("")}</span>`).join("");

  // اللي عليه العين يترسم آخر حاجة عشان حدوده تبان
  const top = i => (i === S.fight || choices?.includes(i)) ? 1 : 0;
  const shapes = MAP.map((_, i) => i).sort((a, b) => top(a) - top(b)).map(i => {
    const l = S.lands[i], can = choices?.includes(i), owner = l.owner === null ? "فاضية" : S.players[l.owner].name;
    return `<path class="region ${can ? "can" : ""} ${i === S.fight ? "fight" : ""}" d="${MAP[i].path}" style="--c:${l.owner === null ? "var(--paper-land)" : color(l.owner)}" data-id="${i}"
      ${can ? `role="button" tabindex="0" aria-label="${MAP[i].name}، ${esc(owner)}${l.towers ? "، قلعة" : ""}"` : ""}><title>${MAP[i].name}</title></path>`;
  }).join("");
  $("map").innerHTML = `
    <path d="${ROUTES_PATH}" class="routes"/><path d="${LAND_PATH}" class="shore"/>${shapes}<path d="${CASPIAN_PATH}" class="lake"/>
    <g class="tokens">${MAP.map((m, i) => {
      const l = S.lands[i];
      return l.owner === null ? `<text class="name" x="${m.x}" y="${m.y}">${m.name}</text>`
        : (l.towers ? castleSvg(m, l) : soldierSvg(m, l)) + `<text class="value" x="${m.x}" y="${m.y + 24}">${l.value}</text>`;
    }).join("")}</g>`;
}
$("map").onclick = $("map").onkeydown = e => {
  if (!choices || (e.type === "keydown" && e.key !== "Enter" && e.key !== " ")) return;
  const id = Number(e.target.closest?.("[data-id]")?.dataset.id);
  if (!choices.includes(id)) return;
  e.preventDefault(); beep(520);
  choices = null; render();
  session.send("answer", id);
};

/* ---------- الأدوات ---------- */
const TOOLS_INFO = {
  hammer: ["🔨", "المطرقة", "تشيل إجابتين غلط"], crowd: ["👥", "الجمهور", "رأي الجمهور"], scope: ["🔭", "المقراب", "مدى الإجابة"],
  parrot: ["🦜", "الببغاء", "يقول رقم، وأحيانًا يخرّف"], wings: ["🦅", "الأجنحة", "هاجم أي منطقة بعيدة"], fort: ["🧱", "الحصن", "سور يصد أول هزيمة"]
};
const toolButton = t => `<button class="tool" data-tool="${t}" title="${TOOLS_INFO[t][2]}" ${S.tools[t] ? "" : "disabled"}><span aria-hidden="true">${TOOLS_INFO[t][0]}</span>${TOOLS_INFO[t][1]}<b>${S.tools[t]}</b></button>`;
$("tools").onclick = $("sheet").onclick = e => {
  const b = e.target.closest(".tool");
  if (!b || b.disabled) return;
  b.disabled = true; beep(440, 660);
  session.send("tool", b.dataset.tool);
};
const optionButtons = () => [...$("sheet").querySelectorAll(".option")];
const hideOptions = gone => gone?.forEach(i => optionButtons()[i].classList.add("gone"));
function showTool(e) {
  S.tools[e.tool] = e.left;
  const b = $("sheet").querySelector(`[data-tool="${e.tool}"]`);
  if (!b) return;
  b.disabled = true; b.querySelector("b").textContent = e.left;
  hideOptions(e.gone);
  e.votes?.forEach(([i, percent]) => optionButtons()[i].insertAdjacentHTML("beforeend", `<small>${percent}%</small>`));
  if (e.hint) $("sheet").querySelector(".hint").textContent = e.hint;
}

/* ---------- الأسئلة ---------- */
const tag = id => `<span class="tag" style="--c:${color(id)}">${esc(S.players[id].name)}</span>`;
const duelHead = duel => duel ? `<div class="duel">${tag(duel[0])}<span>ضد</span>${tag(duel[1])}</div>` : "";

function showQuestion(e) {
  closePrompt();
  const sheet = $("sheet"), choice = e.kind === "choice";
  const key = (k, label = k, extra = "") => `<button data-k="${k}" ${extra}>${label}</button>`;
  sheet.innerHTML = `${duelHead(e.duel)}<div class="timer"><i></i></div>
    <p class="cat"><span aria-hidden="true">${CATEGORIES[e.cat]}</span> ${e.cat}</p><p class="question">${e.text}</p>
    ${choice ? `<div class="options">${e.options.map(o => `<button class="option" ${e.active ? "" : "disabled"}>${o}</button>`).join("")}</div>`
      : e.active ? `<output class="entry" aria-label="إجابتك"></output><div class="keys">${[7, 8, 9, 0].map(n => key(n)).join("")}${key("del", "⌫", `aria-label="مسح"`)}
        ${[4, 5, 6].map(n => key(n)).join("")}${key("ok", "✓", `class="ok" aria-label="تأكيد" disabled`)}${[1, 2, 3].map(n => key(n)).join("")}</div>` : ""}
    ${e.active ? `<div class="tool-row">${(choice ? ["hammer", "crowd"] : ["scope", "parrot"]).map(toolButton).join("")}</div>` : ""}
    <p class="hint" aria-live="polite">${e.active ? "" : "مستنيين الإجابة"}</p>`;
  sheet.hidden = false;
  runTimer(sheet.querySelector(".timer"), e, e.active);
  if (!e.active) return;

  const answer = value => {
    document.onkeydown = null; beep(520);
    sheet.querySelectorAll(".options button, .keys button, .tool").forEach(b => { b.disabled = true; });
    if (choice) optionButtons()[value].classList.add("mine");
    sheet.querySelector(".hint").textContent = session.online ? "إجابتك اتسجلت، مستنيين الباقي" : "";
    session.send("answer", value);
  };
  if (choice) {
    optionButtons().forEach((b, i) => { b.onclick = () => answer(i); });
    hideOptions(e.gone);
    document.onkeydown = ev => { const b = optionButtons()[ev.key - 1]; if (b && !b.classList.contains("gone")) b.click(); };
    return;
  }
  let typed = "";
  const press = k => {
    if (k === "ok") { if (typed) answer(Number(typed)); return; }
    typed = (k === "del" ? typed.slice(0, -1) : (typed === "0" ? "" : typed) + k).slice(0, 7);
    sheet.querySelector(".entry").textContent = typed;
    sheet.querySelector(".ok").disabled = !typed;
  };
  sheet.querySelector(".keys").onclick = ev => { const k = ev.target.dataset.k; if (k) press(k); };
  document.onkeydown = ev => {
    const k = { Enter: "ok", Backspace: "del" }[ev.key] ?? (/^[0-9]$/.test(ev.key) ? ev.key : null);
    if (k) { ev.preventDefault(); press(k); }
  };
}

function showReveal(e) {
  clearInterval(clock); document.onkeydown = null;
  const sheet = $("sheet");
  if (e.kind === "choice") {
    if (sheet.hidden || !optionButtons().length) return; // رجع من انقطاع بعد السؤال
    const picks = new Map(e.picks);
    sheet.querySelectorAll(".tool").forEach(b => { b.disabled = true; });
    sheet.querySelector(".hint").textContent = "";
    optionButtons().forEach((b, i) => {
      const who = [...picks].filter(([, v]) => v === i).map(([id]) => id);
      b.disabled = true; b.classList.remove("gone");
      if (i === e.right) b.classList.add("right"); else if (who.length) b.classList.add("wrong");
      b.insertAdjacentHTML("beforeend", `<span class="tags">${who.map(tag).join("")}</span>`);
    });
    picks.get(S.me) === e.right ? beep(520, 660, 880) : beep(240, 170);
    return;
  }
  sheet.hidden = false;
  sheet.innerHTML = `<p class="answer">${e.text}<b>${e.answer}</b></p><ol class="ranks">${e.ranks.map(([id, value]) =>
    `<li>${tag(id)}<span>${value}</span><span>${value === e.answer ? "بالظبط!" : "فرق " + Math.abs(value - e.answer)}</span></li>`).join("")}
    ${e.late.map(id => `<li>${tag(id)}<span>الوقت خلص</span></li>`).join("")}</ol>`;
  e.ranks[0]?.[0] === S.me ? beep(520, 660, 880) : beep(330, 280);
}

/* ---------- النهاية ---------- */
function showOver({ ranking }) {
  closePrompt();
  const me = ranking.find(p => p.id === S.me), won = ranking[0] === me;
  const s = store.get("stats", { games: 0, wins: 0, best: 0 });
  store.set("stats", { games: s.games + 1, wins: s.wins + won, best: Math.max(s.best, me.score) });
  won ? beep(520, 660, 780, 1040) : beep(330, 260, 200);
  $("over").innerHTML = `<div class="over-card"><h2 id="over-title">${won ? "النصر ليك!" : me.out ? "قلعتك سقطت" : "الفوز من نصيب " + esc(ranking[0].name)}</h2>
    <ol class="ranks">${ranking.map(p => `<li>${tag(p.id)}<span>${p.out ? "خرج" : "المناطق: " + p.lands}</span><span>${p.score}</span></li>`).join("")}</ol>
    <button class="btn-gold" id="again">العب تاني</button><button class="btn-plain" id="to-home">${session.online ? "اخرج من الغرفة" : "الرئيسية"}</button></div>`;
  $("over").hidden = false;
  $("again").onclick = () => session.online ? session.send("start") : startSolo();
  $("to-home").onclick = leave;
  $("again").focus();
  if (session.online) renderAgain();
}
// بعد مباراة أونلاين: صاحب الغرفة بس اللي يعيد
function renderAgain() {
  const b = $("again");
  if (!b || !lobby) return;
  b.disabled = !lobby.host || lobby.running;
  b.textContent = lobby.host ? "العب تاني" : "مستنيين صاحب الغرفة";
}

/* ---------- الغرفة ---------- */
const inviteLink = () => `${location.origin}/?room=${lobby.code}`;
function renderLobby() {
  $("room-code").textContent = lobby.code;
  $("members").innerHTML = [0, 1, 2].map(i => {
    const m = lobby.members[i];
    return m ? `<li><b>${esc(m.name)}</b><span>${i === lobby.you ? "(أنت)" : ""}</span><span>${m.online ? (i === 0 ? "صاحب الغرفة" : "جاهز") : "بيتصل..."}</span></li>`
      : `<li class="empty"><span>مكان فاضي، الكمبيوتر هيلعب فيه</span></li>`;
  }).join("");
  $("room-start").disabled = !lobby.host;
  $("room-start").textContent = lobby.host ? "ابدأ المعركة" : "مستنيين صاحب الغرفة";
}
$("copy").onclick = async () => {
  const text = `تعالى نلعب قلاع المعرفة! الكود: ${lobby.code}\n${inviteLink()}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) return await navigator.share({ text });
    await navigator.clipboard.writeText(text);
    $("copy").textContent = "اتنسخت الدعوة ✓";
    setTimeout(() => { $("copy").textContent = "ابعت الدعوة"; }, 2000);
  } catch (e) { if (e.name !== "AbortError") prompt("انسخ الدعوة:", inviteLink()); }
};
$("room-start").onclick = () => session.send("start");

async function leave() {
  if (session?.online) await session.send("leave");
  goHome();
}
$("room-leave").onclick = leave;

/* ---------- الرئيسية ---------- */
const level = () => document.querySelector("[name=level]:checked").value;
const myName = () => $("name").value.trim() || "لاعب";
async function enter(path, data) {
  notice("");
  const buttons = document.querySelectorAll("#home button");
  buttons.forEach(b => { b.disabled = true; });
  try { connect(await post(path, { name: myName(), ...data })); } catch (e) { notice(e.message); }
  buttons.forEach(b => { b.disabled = false; });
}
$("name").value = store.get("name", "");
$("name").onchange = () => store.set("name", $("name").value.trim());
$("play").onclick = startSolo;
$("create").onclick = () => enter("create", { level: level() });
$("join").onsubmit = e => {
  e.preventDefault();
  const code = $("code").value.trim().toUpperCase();
  if (code.length === 5) enter("join", { code }); else notice("الكود 5 حروف وأرقام");
};
$("quit").onclick = () => { if (confirm("تخرج من المباراة؟")) leave(); };
function showMute() { $("mute").textContent = muted ? "🔇" : "🔊"; $("mute").setAttribute("aria-pressed", !muted); }
$("mute").onclick = () => { muted = !muted; store.set("muted", muted); showMute(); };

// الاستضافة المجانية بتنام بعد 15 دقيقة من غير طلبات، فنصحّيها طول ما حد في غرفة
setInterval(() => { if (session?.online) fetch("/api/ping").catch(() => {}); }, 5 * 60e3);

/* ---------- البداية ---------- */
showMute(); goHome();
(async () => {
  let online = false;
  if (location.protocol !== "file:") online = await fetch("/api/ping").then(r => r.ok, () => false);
  $("online").disabled = !online;
  $("online-off").hidden = online;
  if (!online || session) return;
  const invited = new URLSearchParams(location.search).get("room");
  if (invited) {
    $("code").value = invited.slice(0, 5).toUpperCase();
    history.replaceState(null, "", "/");
    notice("اكتب اسمك ودوس ادخل");
    return $("name").focus();
  }
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem("qilaa.room")); } catch { /* مفيش */ }
  if (saved) connect(saved); // رجوع للغرفة بعد تحديث الصفحة
})();
