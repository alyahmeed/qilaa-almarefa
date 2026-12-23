"use strict";
/* قواعد اللعبة بس، من غير أي شاشة. بيشتغل في المتصفح (فردي) وعلى السيرفر (أونلاين).
   بيكلم اللاعبين عن طريق emit(key, event) ويستقبل منهم عن طريق input(key, action, value). */
const Match = (() => {
  const deps = typeof require === "function"
    ? { ...require("./map.js"), ...require("./questions.js") }
    : { MAP, CHOICE_QUESTIONS, NUMBER_QUESTIONS };

  /* ---------- إعدادات ---------- */
  const POINTS = { castle: 1000, land: 200, conquered: 400, defence: 100 };
  const WAR_ROUNDS = 4, TOWERS = 3;
  const CHOICE_TIME = 15, NUMBER_TIME = 22, PICK_TIME = 20; // بالثواني
  const TOOLS = { hammer: 2, crowd: 1, scope: 2, parrot: 1, wings: 1, fort: 1 }; // لكل لاعب في المباراة
  // choice: احتمال إجابة صحيحة، years/ratio: مقدار الخطأ في التخمين
  const LEVELS = {
    easy: { choice: .42, exact: .03, years: 90, ratio: .4 },
    mid: { choice: .6, exact: .08, years: 40, ratio: .22 },
    hard: { choice: .78, exact: .2, years: 14, ratio: .09 }
  };

  const pick = list => list[Math.floor(Math.random() * list.length)];
  const shuffle = list => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

  class Stopped extends Error {}

  return class Match {
    // seats: 3 لاعبين { key, name, human }. draw(kind, bank) بيسحب سؤال
    constructor({ seats, level = "mid", emit, draw, pace = 1 }) {
      Object.assign(this, { level: LEVELS[level] ?? LEVELS.mid, emit, draw, pace, prompt: null, stopped: false, aborts: new Set() });
      this.players = shuffle(seats).map((s, id) => ({ id, key: s.key, name: s.name, human: s.human, auto: false, bonus: 0, tie: 0, out: false, tools: { ...TOOLS } }));
      this.lands = deps.MAP.map((m, id) => ({ id, name: m.name, near: m.near, owner: null, value: 0, towers: 0, wall: false }));
      Object.assign(this, { phase: "", msg: "", turn: null, at: null, track: [], fight: null });
      // 3 قلاع متباعدة في أماكن عشوائية
      let spots;
      do spots = shuffle(this.lands).slice(0, 3);
      while (spots.some(a => spots.some(b => a !== b && a.near.includes(b.id))));
      spots.forEach((land, i) => Object.assign(land, { owner: this.players[i], value: POINTS.castle, towers: TOWERS }));
    }

    /* ---------- الاتصال باللاعبين ---------- */
    send(event) { for (const p of this.players) if (p.human) this.emit(p.key, event); }
    stateFor(p) {
      return {
        t: "state", me: p.id, phase: this.phase, msg: this.msg, turn: this.turn?.id ?? null, at: this.at, fight: this.fight?.id ?? null,
        track: this.track.map(g => g.map(x => x?.id ?? null)),
        players: this.players.map(x => ({ id: x.id, name: x.name, score: this.score(x), out: x.out, away: x.human && x.auto })),
        lands: this.lands.map(l => ({ owner: l.owner?.id ?? null, value: l.value, towers: l.towers, wall: l.wall })),
        tools: p.tools
      };
    }
    update(msg, phase) {
      if (msg !== undefined) this.msg = msg;
      if (phase !== undefined) this.phase = phase;
      for (const p of this.players) if (p.human) this.emit(p.key, this.stateFor(p));
    }
    // للي بيرجع بعد انقطاع: الحالة كلها والسؤال المفتوح بالوقت الباقي
    resync(key) {
      const p = this.players.find(x => x.key === key);
      if (!p) return;
      this.emit(key, this.stateFor(p));
      const q = this.prompt;
      if (!q || (q.event.t === "pick" && !q.waiting.has(p.id))) return;
      this.emit(key, { ...q.event, active: q.waiting.has(p.id), left: Math.max(0, q.event.seconds - this.elapsed()), gone: q.gone.get(p.id) });
    }
    setAuto(key, auto) {
      const p = this.players.find(x => x.key === key);
      if (!p || p.auto === auto) return;
      p.auto = auto;
      if (auto && this.prompt?.waiting.has(p.id)) this.record(p.id, null);
      this.update();
    }
    controls(p) { return p.human && !p.auto; }

    stop() { this.stopped = true; for (const abort of [...this.aborts]) abort(); }
    pause(start) { // وعد بيتلغي لو المباراة وقفت
      return new Promise((resolve, reject) => {
        if (this.stopped) return reject(new Stopped());
        const abort = () => { clear(); reject(new Stopped()); };
        const clear = start(value => { this.aborts.delete(abort); resolve(value); });
        this.aborts.add(abort);
      });
    }
    wait(ms) { return this.pause(done => { const t = setTimeout(done, ms * this.pace); return () => clearTimeout(t); }); }
    elapsed() { return (Date.now() - this.prompt.started) / 1000; }

    // يسأل لاعبين ويستنى ردهم أو نهاية الوقت. بيرجع Map: رقم اللاعب ← { value, time }
    async request(event, players, accept, extra = {}) {
      const prompt = this.prompt = { event, waiting: new Set(players.map(p => p.id)), answers: new Map(), gone: new Map(), started: Date.now(), accept, ...extra };
      for (const p of this.players) if (p.human) {
        const active = prompt.waiting.has(p.id);
        if (active || event.t !== "pick") this.emit(p.key, { ...event, active, left: event.seconds });
      }
      await this.pause(done => {
        const timer = setTimeout(done, event.seconds * 1000);
        prompt.finish = () => { clearTimeout(timer); done(); };
        return () => clearTimeout(timer);
      });
      this.prompt = null;
      return prompt.answers;
    }
    record(id, value) {
      const q = this.prompt;
      q.waiting.delete(id);
      if (value !== null) q.answers.set(id, { value, time: this.elapsed() });
      if (!q.waiting.size) q.finish();
    }
    // كل حاجة جاية من اللاعب بتتراجع هنا
    input(key, action, value) {
      const p = this.players.find(x => x.key === key), q = this.prompt;
      if (!p || !q?.waiting.has(p.id)) return;
      if (action === "tool") this.useTool(p, q, value);
      else if (action === "answer" && q.accept(value)) this.record(p.id, value);
    }
    useTool(p, q, tool) {
      if (!Object.hasOwn(TOOLS, tool) || !q.tools?.includes(tool) || !p.tools[tool] || q.used?.has(p.id + tool)) return;
      (q.used ??= new Set()).add(p.id + tool); // مرة واحدة في السؤال
      p.tools[tool]--;
      if (tool === "wings" || tool === "fort") return this.record(p.id, { tool });
      const reply = data => this.emit(p.key, { t: "tool", tool, left: p.tools[tool], ...data });
      if (tool === "hammer") {
        const gone = shuffle([0, 1, 2, 3].filter(i => i !== q.right)).slice(0, 2);
        q.gone.set(p.id, gone);
        reply({ gone });
      } else if (tool === "crowd") {
        const open = [0, 1, 2, 3].filter(i => !q.gone.get(p.id)?.includes(i)), leader = Math.random() < .8 ? q.right : pick(open); // الجمهور بيغلط ساعات
        const votes = open.map(i => (i === leader ? 2.6 : .4) + Math.random()), total = votes.reduce((a, v) => a + v, 0);
        reply({ votes: open.map((i, k) => [i, Math.round(votes[k] / total * 100)]) });
      } else if (tool === "scope") {
        const span = q.year ? 60 : Math.max(6, Math.round(q.right * .4)), low = Math.max(1, q.right - Math.round(Math.random() * span));
        reply({ hint: `الإجابة بين ${low} و ${low + span}` });
      } else {
        const said = Math.random() < .75 ? q.right : Math.max(1, Math.round(q.right * (.6 + Math.random() * .8)));
        reply({ hint: `الببغاء بيقول: ${said}` });
      }
    }

    /* ---------- حسابات ---------- */
    landsOf(p) { return this.lands.filter(l => l.owner === p); }
    score(p) { return p.bonus + this.landsOf(p).reduce((sum, l) => sum + l.value, 0); }
    active() { return this.players.filter(p => !p.out); }
    touches(land, p) { return land.near.some(i => this.lands[i].owner === p); }
    targets(p) { return this.lands.filter(l => l.owner && l.owner !== p && this.touches(l, p)); }
    botTarget(options) {
      const best = Math.max(...this.active().map(p => this.score(p)));
      const weight = l => l.towers ? (l.towers === 1 ? 5 : .5) // القلعة المتكسرة مغرية
        : (l.value === POINTS.conquered ? 2 : 1) * (this.score(l.owner) >= best ? 1.5 : 1);
      let roll = Math.random() * options.reduce((s, l) => s + weight(l), 0);
      return options.find(l => (roll -= weight(l)) <= 0) ?? options[0];
    }
    botGuess(q) {
      if (Math.random() < this.level.exact) return q[1];
      return Math.max(1, Math.round(q[1] + gauss() * (q[2] === "y" ? this.level.years : Math.max(1, q[1] * this.level.ratio))));
    }

    /* ---------- الأسئلة ---------- */
    async choose(p, options, msg, tools = []) { // بيرجع منطقة أو { tool }
      const ids = options.map(l => l.id);
      const answers = await this.request({ t: "pick", options: ids, msg, tools, seconds: PICK_TIME }, [p], v => ids.includes(v), { tools });
      this.emit(p.key, { t: "close" });
      const value = answers.get(p.id)?.value;
      return value?.tool ? value : value === undefined ? pick(options) : this.lands[value];
    }

    async askChoice(attacker, defender) {
      const q = this.draw("choice", deps.CHOICE_QUESTIONS), options = shuffle(q.slice(1)), right = options.indexOf(q[1]);
      const fighters = [attacker, defender], live = fighters.filter(p => this.controls(p)), picks = new Map();
      for (const p of fighters) if (!live.includes(p)) picks.set(p.id, Math.random() < this.level.choice ? right : pick([0, 1, 2, 3].filter(i => i !== right)));
      if (live.length) {
        const answers = await this.request({ t: "question", kind: "choice", cat: q.cat, text: q[0], options, duel: [attacker.id, defender.id], seconds: CHOICE_TIME },
          live, v => Number.isInteger(v) && v >= 0 && v < 4, { right, tools: ["hammer", "crowd"] });
        for (const [id, a] of answers) picks.set(id, a.value);
        this.send({ t: "reveal", kind: "choice", right, picks: [...picks] });
        await this.wait(2300);
        this.send({ t: "close" });
      }
      return p => picks.get(p.id) === right;
    }

    // يرجع اللاعبين مرتبين من الأقرب للأبعد (اللي ما جاوبش مش بيدخل الترتيب)
    async askNumber(players, duel = null) {
      const q = this.draw("number", deps.NUMBER_QUESTIONS), [text, answer, kind] = q;
      const live = players.filter(p => this.controls(p));
      const results = players.filter(p => !live.includes(p)).map(p => ({ p, value: this.botGuess(q), time: 4 + Math.random() * 10 }));
      if (live.length) {
        const answers = await this.request({ t: "question", kind: "number", cat: q.cat, text, duel, seconds: NUMBER_TIME },
          live, v => Number.isInteger(v) && v >= 0 && v <= 9999999, { right: answer, year: kind === "y", tools: ["scope", "parrot"] });
        for (const [id, a] of answers) results.push({ p: this.players[id], ...a });
      }
      results.sort((a, b) => Math.abs(a.value - answer) - Math.abs(b.value - answer) || a.time - b.time);
      if (live.length) {
        this.send({ t: "reveal", kind: "number", text, answer, ranks: results.map(r => [r.p.id, r.value]), late: players.filter(p => !results.some(r => r.p === p)).map(p => p.id) });
        await this.wait(3000);
        this.send({ t: "close" });
      }
      return results.map(r => r.p);
    }

    async sign(text) { this.send({ t: "sign", text, ms: 1700 * this.pace }); await this.wait(1750); }

    /* ---------- مراحل اللعب ---------- */
    async expansion() {
      const free = () => this.lands.filter(l => !l.owner);
      this.track = Array.from({ length: 4 }, () => [null, null, null]);
      this.update("", "تقاسم العالم");
      await this.sign("تقاسم العالم");
      for (let round = 0; free().length; round++) {
        this.track[round] ??= [null, null, null];
        this.turn = null; this.at = [round, -1];
        this.update("الأقرب للإجابة ياخد منطقتين", `تقاسم العالم، جولة ${round + 1}`);
        await this.wait(900);
        const ranking = await this.askNumber(this.players);
        this.track[round] = [ranking[0] ?? null, ranking[0] ?? null, ranking[1] ?? null];
        let step = 0;
        for (const [place, p] of ranking.slice(0, 2).entries()) {
          for (let left = 2 - place; left && free().length; left--) {
            const near = free().filter(l => this.touches(l, p)), options = near.length ? near : free();
            this.turn = p; this.at = [round, step++];
            this.update(`دور ${p.name} في اختيار منطقة`);
            let land;
            if (this.controls(p)) land = await this.choose(p, options, left === 2 ? "اختار منطقتين ليك" : "اختار منطقة ليك");
            else { await this.wait(800); land = pick(options); }
            land.owner = p; land.value = POINTS.land; this.update();
            await this.wait(350);
          }
        }
      }
    }

    async battle(attacker, land) {
      const defender = land.owner;
      this.fight = land;
      this.update(`${attacker.name} ضد ${defender.name} على ${land.name}`);
      await this.wait(1100);
      for (;;) {
        const correct = await this.askChoice(attacker, defender);
        let winner = correct(attacker) ? attacker : correct(defender) ? defender : null;
        if (correct(attacker) && correct(defender)) {
          this.update("تعادل! سؤال تخمين يحسمها");
          await this.wait(500);
          winner = (await this.askNumber([attacker, defender], [attacker.id, defender.id]))[0];
        }
        if (winner !== attacker) {
          if (winner) defender.bonus += POINTS.defence;
          this.update(winner ? `دفاع ناجح من ${defender.name} عن ${land.name} (+${POINTS.defence})` : "ولا إجابة صح، الأرض زي ما هي");
          break;
        }
        // المهاجم يكمل طول ما هو بيكسب
        if (land.wall) {
          land.wall = false;
          this.update(`سور ${land.name} اتهدم! الهجوم مستمر`);
          await this.wait(1300);
          continue;
        }
        if (land.towers > 1) {
          land.towers--;
          this.update(`برج وقع! فاضل ${land.towers === 1 ? "برج واحد" : "برجين"}`);
          await this.wait(1300);
          continue;
        }
        if (land.towers) {
          this.landsOf(defender).forEach(l => { l.owner = attacker; });
          land.towers = 0; defender.out = true;
          attacker.bonus += defender.bonus; defender.bonus = 0; // كل نقاطه تروح للمهاجم
          this.update(`قلعة ${defender.name} سقطت! كل أراضيها بقت مع ${attacker.name}`);
          await this.wait(900);
        } else {
          land.owner = attacker; land.value = POINTS.conquered;
          this.update(`${land.name} بقت مع ${attacker.name}`);
        }
        break;
      }
      this.fight = null; this.update();
      await this.wait(1500);
    }

    async attackOf(p) {
      if (!this.controls(p)) { await this.wait(900); return this.botTarget(this.targets(p)); }
      let options = this.targets(p), msg = "دورك! حدد منطقة تهاجمها", tools = ["wings", "fort"];
      for (;;) {
        const got = await this.choose(p, options, msg, tools);
        if (!got.tool) return got;
        tools = tools.filter(t => t !== got.tool);
        if (got.tool === "wings") {
          options = this.lands.filter(l => l.owner !== p); msg = "الأجنحة جاهزة! هاجم أي منطقة";
        } else {
          (await this.choose(p, this.landsOf(p).filter(l => !l.wall), "اختار منطقة تبني فيها حصن")).wall = true;
          this.update();
        }
      }
    }

    async war() {
      const [red, green, blue] = this.players;
      this.track = [[red, green, blue], [green, blue, red], [blue, red, green], [null, null, null]];
      this.turn = this.at = null; this.update("", "المعركة");
      await this.sign("المعركة");
      for (let round = 0; round < WAR_ROUNDS; round++) {
        // الجولة الأخيرة بترتيب النقاط: الأول يهاجم الأول
        if (round === WAR_ROUNDS - 1) this.track[round] = [...this.players].sort((a, b) => a.out - b.out || this.score(b) - this.score(a));
        for (const [i, p] of this.track[round].entries()) {
          if (p.out) continue;
          if (this.active().length === 1 || !this.active().some(x => x.human)) return;
          this.turn = p; this.at = [round, i];
          this.update(`دور ${p.name}`, `المعركة، جولة ${round + 1} من ${WAR_ROUNDS}`);
          await this.battle(p, await this.attackOf(p));
        }
      }
    }

    // تعادل في النهاية: سؤال تخمين بين المتعادلين يحدد المراكز
    async tieBreak() {
      const tied = this.active().filter(p => this.active().some(o => o !== p && this.score(o) === this.score(p)));
      if (!tied.length) return;
      this.update("الأقرب ياخد المركز الأعلى", "مواجهة التعادل");
      await this.wait(1200);
      (await this.askNumber(tied)).forEach((p, i) => { p.tie = tied.length - i; });
    }

    // بترجع true لو خلصت، false لو اتوقفت
    async play() {
      try {
        await this.expansion();
        await this.war();
        this.turn = this.at = null; this.update();
        await this.tieBreak();
        const ranking = [...this.players].sort((a, b) => a.out - b.out || this.score(b) - this.score(a) || b.tie - a.tie);
        this.send({ t: "over", ranking: ranking.map(p => ({ id: p.id, name: p.name, out: p.out, score: this.score(p), lands: this.landsOf(p).length })) });
        return true;
      } catch (e) {
        if (e instanceof Stopped) return false;
        throw e;
      }
    }

    static shuffle = shuffle;
  };
})();
if (typeof module !== "undefined") module.exports = Match;
