import { Matcher } from './net.js';
import { LANGS } from './i18n.js';

const NPC_AFTER = 20000;  // この時間だれも来なければNPCが座る
const GRACE = 3000;       // 通知などで一瞬隠れただけなら許す
const WORK = 50 * 60000, BREAK = 5 * 60000; // 50分ごとに5分休戦
const RANKS = [0, 10, 60, 180, 300, 600, 1500, 3000, 6000, 18000]; // 称号が変わる累計時間（分）

const $ = id => document.getElementById(id);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clock = ms => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), pad = n => String(n).padStart(2, '0');
  return (h ? h + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
};
const words = ms => {
  const m = Math.floor(ms / 60000);
  return m < 1 ? T.sec(Math.floor(ms / 1000)) : m < 60 ? T.min(m) : T.hour(Math.floor(m / 60), m % 60);
};
const rankOf = ms => T.ranks[RANKS.filter(r => ms >= r * 60000).length - 1];

/* ---- 記録（このブラウザだけに保存） ---- */
const KEY = 'cannot-quip', LIVE = 'cannot-quip-live';
const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { v ? localStorage.setItem(k, JSON.stringify(v)) : localStorage.removeItem(k); } catch {} };
const rec = Object.assign({ wins: 0, npcWins: 0, losses: 0, total: 0, best: 0, goals: 0, goal: 0 }, load(KEY));
const settle = (ms, lost) => {
  rec.total += ms; rec.best = Math.max(rec.best, ms); if (lost) rec.losses++;
  save(KEY, rec); save(LIVE, null);
};
// 前回、終了処理ができないまま落ちた対局を締める
const crashed = load(LIVE);
if (crashed && Date.now() - crashed.at > 10000) settle(crashed.ms, crashed.lost);

/* ---- 言語 ---- */
const LANG = 'cannot-quip-lang';
let lang = [load(LANG), ...navigator.languages.map(l => l.slice(0, 2))].find(l => Object.hasOwn(LANGS, l)) || 'en', T = LANGS[lang];
let showResult = () => drawOpp(); // 結果画面に出たら、その内容を描き直す関数に替わる
function setLang(l) {
  lang = l; T = LANGS[l];
  document.documentElement.lang = l; document.title = T.title; $('lang').value = l; $('lang').ariaLabel = T.langLabel;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = T[el.dataset.t];
  for (const el of document.querySelectorAll('[data-min]')) el.textContent = T.min(+el.dataset.min);
  showResult(); stats();
}

/* ---- 対局 ---- */
let S = null, awayAt = 0, awayTimer, wake;
const focus = (now = Date.now()) => S?.start ? Math.max(0, (S.breakAt || now) - S.start - S.breakMs) : 0;

function enter() {
  if (S) return;
  const now = Date.now();
  S = { since: now, start: 0, opp: null, wins: 0, npcWins: 0, nextLine: 0, mile: 0, last: '', tick: now, saved: 0,
    goal: rec.goal, done: false, out: false, breakAt: 0, breakEnd: 0, breakMs: 0, mark: 0 };
  awayAt = 0;
  S.net = new Matcher({
    profile: () => ({ w: rec.wins, t: Math.floor((rec.total + focus()) / 1000), f: Math.floor(focus() / 1000), b: S?.breakEnd ? Math.max(0, Math.round((S.breakEnd - Date.now()) / 1000)) : 0 }),
    onMatch: p => seat({ ...p, name: T.stranger }),
    onUpdate: p => {
      Object.assign(S.opp, p); drawOpp();
      // 相手が休戦に入ったら、こちらも入る。同じ相手とは40分に1回まで
      if (p.b > 5 && !S.breakEnd && !(Date.now() - S.opp.breakAt < 2400000)) startBreak(p.b * 1000);
    },
    onWord: k => T.words[k] && say(T.sayWord(T.words[k])),
    onLeave: () => win(false),
    onCancel: () => { S.opp = null; S.since = Date.now(); say(T.sayCancel); drawOpp(); }
  });
  view('room'); sky(0); say(T.sayWait); drawOpp(); keepAwake(); tick();
}
function seat(opp) {
  const swap = S.opp?.npc, now = Date.now();
  S.opp = opp; S.start ||= now;
  say(opp.npc ? T.sayNpc(opp.name) : swap ? T.saySwap : T.sayJoin);
  drawOpp();
}
function win(npc) {
  npc ? (S.npcWins++, rec.npcWins++) : (S.wins++, rec.wins++);
  save(KEY, rec);
  S.opp = null; S.since = Date.now();
  say(npc ? T.sayNpcWin(pick(T.words)) : T.sayWin); drawOpp(); stats();
}
function startBreak(ms) {
  const now = Date.now();
  S.breakAt = now; S.breakEnd = S.net.truce = now + ms;
  if (S.opp) { S.opp.breakAt = now; if (S.opp.npc) S.opp.until += ms; }
  S.net.tell('beat');
  say(T.sayTruce);
}
function endBreak(now = Date.now()) {
  const end = S.breakEnd, late = now - end;
  if (late >= GRACE && (S.out || now - S.tick > 15000)) return finish('late', end);
  S.breakMs += end - S.breakAt; S.breakAt = S.breakEnd = 0; S.mark = focus(now); S.tick = now;
  if (!S.opp) S.since = now;
  say(T.sayTruceEnd);
  if (S.out) leaveView(end);
}
function finish(why, at = Date.now()) {
  if (!S) return;
  const s = S, ms = focus(at), lost = !!s.opp && !s.done, human = !!s.opp && !s.opp.npc;
  s.net.stop(human ? 60000 : 300); S = null; awayAt = 0; clearTimeout(awayTimer);
  settle(ms, lost);
  wake?.release().catch(() => {}); wake = null;
  $('away').hidden = true;
  if (s.done) { rec.goals++; save(KEY, rec); }
  const goals = rec.goals;
  showResult = () => {
    $('r-title').textContent = s.done ? T.rDone : !s.start ? T.rLeft : !lost ? T.rUnbeaten : why !== 'button' ? T.rForced : T.rLost;
    $('r-why').textContent = s.done ? T.whyDone(s.goal) : why === 'late' ? T.whyLate : why === 'away' ? T.whyAway
      : !s.start ? T.whyEarly : lost ? T.whyLost : T.whyUnbeaten;
    $('r-wins').textContent = T.rWins(s.wins + s.npcWins, s.npcWins) + (s.done ? ` · ${T.rGoals(goals)}` : '');
    $('opp').textContent = !s.opp ? T.empty : s.opp.npc ? T.npcs[s.opp.who] : T.stranger;
    $('opp-sub').textContent = oppSub(s.opp);
    drawWords();
  };
  $('r-time').textContent = clock(ms);
  farewell(human ? s.net : null);
  showResult();
  document.title = T.title;
  $('scene').classList.toggle('met', !!s.opp); stats(); view('result');
}
function tick() {
  if (!S) return;
  const now = Date.now();
  if (awayAt) { $('away-n').textContent = Math.max(1, Math.ceil((GRACE - (now - awayAt)) / 1000)); return; }
  if (S.breakEnd) {
    if (now >= S.breakEnd) { endBreak(now); return; }
    S.tick = now;
    $('clock').textContent = clock(S.breakEnd - now + 999);
    $('clock-label').textContent = T.truce;
    $('sub').textContent = T.soFar(words(focus()));
    document.title = `${T.truceTitle} ${clock(S.breakEnd - now + 999)} ${T.title}`;
    if (now > S.nextLine) say(pick(T.lines.truce));
    return;
  }
  // スリープなどで時計が飛んだら、飛ぶ前の時刻で退室
  if (now - S.tick > 15000) return finish('away', S.tick);
  S.tick = now;
  if (!S.opp && now - S.since > NPC_AFTER) {
    const who = Math.floor(Math.random() * T.npcs.length);
    seat({ npc: true, who, name: T.npcs[who], until: now + (8 + 50 * Math.random() ** 2) * 60000, f: 0 });
  }
  if (S.opp?.npc && now > S.opp.until) win(true);

  const waiting = !S.start;
  $('clock').textContent = clock(waiting ? now - S.since : focus(now));
  $('clock-label').textContent = waiting ? T.waiting : S.opp ? T.together : T.working;
  $('sub').textContent = !waiting && !S.opp ? T.nextWait(clock(now - S.since)) : !S.net.online ? T.connecting
    : !S.goal ? '' : S.done ? T.goalDone(S.goal) : waiting ? T.goal(S.goal) : T.goalLeft(S.goal, clock(S.goal * 60000 - focus(now) + 999));
  document.title = `${clock(waiting ? now - S.since : focus(now))} ${T.title}`;
  if (S.start) {
    const min = focus(now) / 60000, m = Object.keys(T.miles).map(Number).filter(x => min >= x).at(-1);
    if (m > S.mile) { S.mile = m; say(T.miles[m]); }
    if (now - S.saved > 2000) { S.saved = now; save(LIVE, { ms: focus(now), lost: !!S.opp && !S.done, at: now }); stats(); sky(min); }
    if (S.goal && !S.done && min >= S.goal) { S.done = true; say(T.sayGoal(S.goal)); }
    if (focus(now) - S.mark >= WORK) return startBreak(BREAK);
  }
  if (now > S.nextLine) {
    if (!S.opp) say(pick(S.start ? T.lines.alone : T.lines.before));
    else {
      const pool = [...T.lines.any, ...(S.opp.npc ? T.lines.human.slice(0, 4) : T.lines.human), ...(focus(now) > 1500000 ? T.lines.long : [])];
      say(pick(pool.filter(l => l !== S.last)));
    }
  }
}
setInterval(tick, 250);

/* ---- 離席の検知 ---- */
function leaveView(at = Date.now()) {
  if (!S || awayAt) return;
  S.out = true;
  if (S.breakEnd) return; // 休戦中は離れてよい
  awayAt = at; S.net.pause(); $('away').hidden = false; $('away-n').textContent = 3;
  awayTimer = setTimeout(() => finish('away', awayAt), Math.max(0, GRACE - (Date.now() - at)));
}
function backView() {
  if (!S || !S.out || document.hidden) return;
  if (S.breakEnd && Date.now() >= S.breakEnd) endBreak();
  if (!S) return;
  S.out = false;
  if (!awayAt) { keepAwake(); return; }
  if (Date.now() - awayAt >= GRACE) return finish('away', awayAt);
  clearTimeout(awayTimer); awayAt = 0; S.tick = Date.now(); S.net.resume();
  $('away').hidden = true; say(T.sayBack); keepAwake();
}
document.addEventListener('visibilitychange', () => document.hidden ? leaveView() : backView());
addEventListener('blur', () => leaveView());   // PCで別アプリに切り替えたとき（ウィンドウは見えたまま）
addEventListener('focus', backView);
addEventListener('pointerdown', backView);
addEventListener('pagehide', () => finish('closed', awayAt || Date.now()));

// 画面の自動消灯で負けないようにする
async function keepAwake() {
  try { const w = await navigator.wakeLock.request('screen'); S ? wake = w : w.release(); }
  catch { if (S) $('sleep').hidden = false; }
}

/* ---- 表示 ---- */
function view(name) { document.body.dataset.view = name; for (const v of ['home', 'room', 'result']) $(v).hidden = v !== name; }
function say(text) {
  const el = $('line'); el.textContent = text; el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
  S.last = text; S.nextLine = Date.now() + (focus() < 120000 ? 12000 : 30000) + Math.random() * 15000;
}
const oppSub = o => !o ? '' : o.npc ? 'NPC' : T.oppSub(rankOf(o.t * 1000), o.w, words(o.f * 1000));
function drawOpp() {
  const o = S?.opp;
  $('scene').classList.toggle('met', !!o);
  $('opp').textContent = o ? o.name : T.empty;
  $('opp-sub').textContent = oppSub(o);
}
// 負けた側が、定型文をひとつだけ残せる（自由入力はなし）
let bye = null;
function farewell(net) {
  const mine = bye = net && { net, sent: -1 };
  $('farewell').hidden = !net;
  if (net) setTimeout(() => { if (bye === mine && mine.sent < 0) $('farewell').hidden = true; }, 58000);
}
function drawWords() {
  if (!bye) return;
  $('fw-label').textContent = bye.sent < 0 ? T.fwAsk : T.fwSent(T.words[bye.sent]);
  $('words').replaceChildren(...(bye.sent < 0 ? T.words : []).map((w, k) => {
    const b = document.createElement('button');
    b.textContent = w;
    b.onclick = () => { bye.net.word(k); bye.sent = k; drawWords(); };
    return b;
  }));
}

// 窓の外。作業した分だけ、夕方から朝へ進む
const SKY = [[0, [226, 132, 92], [247, 201, 122]], [25, [92, 74, 122], [222, 133, 110]], [50, [24, 34, 74], [58, 62, 112]],
  [150, [10, 16, 42], [26, 36, 78]], [190, [64, 84, 140], [236, 160, 130]], [240, [120, 184, 216], [226, 238, 224]]];
function sky(min) {
  const i = Math.max(1, SKY.findIndex(s => s[0] > min)), j = min >= 240 ? SKY.length - 1 : i, a = SKY[j - 1], b = SKY[j];
  const k = Math.min(1, (min - a[0]) / (b[0] - a[0]));
  const mix = n => `rgb(${a[n].map((v, c) => Math.round(v + (b[n][c] - v) * k))})`;
  const ramp = (from, to) => Math.min(1, Math.max(0, (min - from) / (to - from)));
  $('sky-a').style.stopColor = mix(1); $('sky-b').style.stopColor = mix(2);
  $('stars').style.opacity = ramp(25, 60) * (1 - ramp(150, 190));
  $('sun').setAttribute('cy', min < 100 ? 2 + ramp(0, 30) * 40 : 42 - ramp(180, 240) * 62);
  $('sun').setAttribute('cx', min < 100 ? 170 : 226);
  $('moon').setAttribute('transform', `translate(${150 + ramp(40, 190) * 100} ${20 - Math.sin(ramp(40, 190) * Math.PI) * 48})`);
  $('moon').style.opacity = ramp(40, 55) * (1 - ramp(175, 190));
}

function stats() {
  const total = rec.total + focus(), next = RANKS.find(r => total < r * 60000);
  $('wins').textContent = T.wins(rec.wins);
  $('npc-wins').textContent = T.npcWins(rec.npcWins, rec.losses);
  $('total').textContent = words(total);
  $('best').textContent = T.best(words(Math.max(rec.best, focus())));
  $('rank').textContent = rankOf(total);
  $('next').textContent = next ? T.next(words(Math.ceil((next * 60000 - total) / 60000) * 60000)) : T.top;
}
for (const b of document.querySelectorAll('[data-enter]')) b.onclick = enter;
$('quit').onclick = () => finish('button');
for (const r of document.getElementsByName('goal')) {
  r.checked = +r.value === rec.goal;
  r.onchange = () => { rec.goal = +r.value; save(KEY, rec); };
}
$('lang').onchange = e => { save(LANG, e.target.value); setLang(e.target.value); };
setLang(lang); sky(0); view('home');
