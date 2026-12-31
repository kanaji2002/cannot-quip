import { Matcher } from './net.js';

const NPC_AFTER = 20000;  // この時間だれも来なければNPCが座る
const GRACE = 3000;       // 通知などで一瞬隠れただけなら許す
const WORK = 50 * 60000, BREAK = 5 * 60000; // 50分ごとに5分休戦
const WORDS = ['ごはん', '寝ます', 'トイレ', '電車に乗ります', '授業です', 'バイトです', '電池切れ', '参りました', 'また明日'];
const RANKS = [[0, '通りすがり'], [10, '席についた人'], [60, '集中見習い'], [180, '自習室の常連'], [300, '静かな努力家'],
  [600, 'ゆずらない人'], [1500, '席の主'], [3000, '机と一体化した者'], [6000, 'スマホを忘れた者'], [18000, '時間そのもの']];
const NPCS = ['締切前の大学生', '図書館の主', '朝型の受験生', '無口な院生', '資格勉強中の会社員'];

const LINES = {
  human: ['まだ、二人きりです。', 'お互い、ゆずりません。', '負けたくない。', '本当に作業している？', '相手もきっと、同じことを考えています。',
    'スマホを見たら、負け。', '相手は、まだ座っています。', 'どこかの誰かが、いま一緒にがんばっています。', '先に立つのは、どっち。',
    '名前も知らないのに、負けたくない。', '相手のペンの音が聞こえる気がする。', '通知は、あとで見ても消えません。'],
  any: ['この画面を見ている場合ですか。', '手、止まっていませんか。', 'あと1ページだけ。', 'あと5分だけ。を、もう一度。', '静かです。いい調子です。',
    '眠いのは、向こうも同じ。', '深呼吸。続けましょう。', '姿勢、くずれていませんか。', '水を飲むのは、負けに入りません。', 'いま立ったら、もったいない。',
    'わからないところほど、進んでいる証拠。', '……。', '集中している人は、これを読んでいません。', 'SNSは逃げません。席は逃げます。'],
  long: ['もう、意地です。', 'ここまで来たら、ゆずれない。', '今日のあなたは、手ごわい。', 'そろそろ、相手も限界のはず。', 'この時間は、ぜんぶあなたのもの。']
};
const MILES = [[5, '5分。まだ序の口です。'], [10, '10分。体が席になじんできました。'], [25, '25分。1ポモドーロ、突破。'], [50, '50分。授業ひとコマぶん。'],
  [60, '1時間。もう、ただ者ではない。'], [90, '90分。大学の講義、完走。'], [120, '2時間。相手がかわいそうになってきました。'], [180, '3時間。少し歩いても、誰も責めません。']];

const $ = id => document.getElementById(id);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clock = ms => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), pad = n => String(n).padStart(2, '0');
  return (h ? h + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
};
const words = ms => {
  const m = Math.floor(ms / 60000);
  return m < 1 ? `${Math.floor(ms / 1000)}秒` : m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? m % 60 + '分' : ''}`;
};
const rankOf = ms => RANKS.filter(r => ms >= r[0] * 60000).at(-1)[1];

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
    onMatch: p => seat({ ...p, name: '見知らぬ誰か' }),
    onUpdate: p => {
      Object.assign(S.opp, p); drawOpp();
      // 相手が休戦に入ったら、こちらも入る。同じ相手とは40分に1回まで
      if (p.b > 5 && !S.breakEnd && !(Date.now() - S.opp.breakAt < 2400000)) startBreak(p.b * 1000);
    },
    onWord: k => WORDS[k] && say(`相手が「${WORDS[k]}」と言い残して席を立ちました。あなたの勝ち。`),
    onLeave: () => win(false),
    onCancel: () => { S.opp = null; S.since = Date.now(); say('相手は、座る前に帰りました。'); drawOpp(); }
  });
  view('room'); sky(0); say('誰かが来るのを待っています。'); drawOpp(); keepAwake(); tick();
}
function seat(opp) {
  const swap = S.opp?.npc, now = Date.now();
  S.opp = opp; S.start ||= now;
  say(opp.npc ? `${opp.name}（NPC）が入室しました。` : swap ? 'NPCが席をゆずり、見知らぬ誰かが入室しました。' : '見知らぬ誰かが入室しました。');
  drawOpp();
}
function win(npc) {
  npc ? (S.npcWins++, rec.npcWins++) : (S.wins++, rec.wins++);
  save(KEY, rec);
  S.opp = null; S.since = Date.now();
  say(npc ? `NPCが「${pick(WORDS)}」と言って席を立ちました。あなたの勝ち。` : '相手が席を立ちました。あなたの勝ち。'); drawOpp(); stats();
}
function startBreak(ms) {
  const now = Date.now();
  S.breakAt = now; S.breakEnd = S.net.truce = now + ms;
  if (S.opp) { S.opp.breakAt = now; if (S.opp.npc) S.opp.until += ms; }
  S.net.tell('beat');
  say('休戦です。いまだけは、スマホを見ても負けません。');
}
function endBreak(now = Date.now()) {
  const end = S.breakEnd, late = now - end;
  if (late >= GRACE && (S.out || now - S.tick > 15000)) return finish('late', end);
  S.breakMs += end - S.breakAt; S.breakAt = S.breakEnd = 0; S.mark = focus(now); S.tick = now;
  if (!S.opp) S.since = now;
  say('休戦、終わり。ここからまた、ゆずれません。');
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
  $('r-title').textContent = s.done ? 'やりきりました。' : !s.start ? '退室しました。' : !lost ? '勝ち逃げ。' : why !== 'button' ? '強制退室。' : 'ゆずりました。';
  $('r-why').textContent = s.done ? `目標の${s.goal}分を達成したので、負けはつきません。` : why === 'late' ? '休戦が終わっても戻りませんでした。' : why === 'away' ? '画面から離れたのを検知しました。' : !s.start ? '誰かが来る前に席を立ちました。'
    : lost ? '先に席を立ったので、あなたの負けです。' : '相手がいないうちに席を立ったので、負けはつきません。';
  $('r-time').textContent = clock(ms);
  $('r-wins').textContent = `今回 ${s.wins + s.npcWins}勝` + (s.npcWins ? `（うちNPC ${s.npcWins}勝）` : '') + (s.done ? `・目標達成 ${rec.goals}回目` : '');
  farewell(human ? s.net : null);
  document.title = 'ゆずれない。';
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
    $('clock-label').textContent = '休戦中。再開まで';
    $('sub').textContent = `ここまで ${words(focus())}`;
    document.title = `休戦 ${clock(S.breakEnd - now + 999)} ゆずれない。`;
    if (now > S.nextLine) say(pick(['水を飲みましょう。', '立って、伸びをしましょう。', '遠くを見て、目を休めましょう。', '相手も、いまは休んでいます。', '戻ってくるまでが休憩です。']));
    return;
  }
  // スリープなどで時計が飛んだら、飛ぶ前の時刻で退室
  if (now - S.tick > 15000) return finish('away', S.tick);
  S.tick = now;
  if (!S.opp && now - S.since > NPC_AFTER) seat({ npc: true, name: pick(NPCS), until: now + (8 + 50 * Math.random() ** 2) * 60000, f: 0, from: now });
  if (S.opp?.npc && now > S.opp.until) win(true);

  const waiting = !S.start;
  $('clock').textContent = clock(waiting ? now - S.since : focus(now));
  $('clock-label').textContent = waiting ? '待機している時間' : S.opp ? 'いっしょにいる時間' : '作業している時間';
  $('sub').textContent = !waiting && !S.opp ? `次の相手を待っています ${clock(now - S.since)}` : !S.net.online ? '接続しています…'
    : !S.goal ? '' : S.done ? `目標${S.goal}分、達成` : waiting ? `目標 ${S.goal}分` : `目標${S.goal}分まで あと ${clock(S.goal * 60000 - focus(now) + 999)}`;
  document.title = `${clock(waiting ? now - S.since : focus(now))} ゆずれない。`;
  if (S.start) {
    const min = focus(now) / 60000, m = MILES.filter(x => min >= x[0]).at(-1);
    if (m && m[0] > S.mile) { S.mile = m[0]; say(m[1]); }
    if (now - S.saved > 2000) { S.saved = now; save(LIVE, { ms: focus(now), lost: !!S.opp && !S.done, at: now }); stats(); sky(min); }
    if (S.goal && !S.done && min >= S.goal) { S.done = true; say(`目標の${S.goal}分を達成。もう、いつ退室しても負けません。`); }
    if (focus(now) - S.mark >= WORK) return startBreak(BREAK);
  }
  if (now > S.nextLine) {
    if (!S.opp) say(pick(S.start ? ['静かになりました。続けましょう。', '席は、あたためておきましょう。'] : ['まだ、誰もいません。', '椅子がひとつ、空いています。', '先に始めていても、いいんですよ。']));
    else {
      const pool = [...LINES.any, ...(S.opp.npc ? ['お互い、ゆずりません。', '負けたくない。', 'まだ、二人きりです。', '本当に作業している？'] : LINES.human), ...(focus(now) > 1500000 ? LINES.long : [])];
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
  $('away').hidden = true; say('いま、離れようとしましたね。'); keepAwake();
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
function drawOpp() {
  const o = S?.opp;
  $('scene').classList.toggle('met', !!o);
  $('opp').textContent = o ? o.name : '空席';
  $('opp-sub').textContent = !o ? '' : o.npc ? 'NPC' : `${rankOf(o.t * 1000)}・${o.w}勝\n今回 ${words(o.f * 1000)}`;
}
// 負けた側が、定型文をひとつだけ残せる（自由入力はなし）
function farewell(net) {
  $('farewell').hidden = !net;
  if (!net) return;
  $('fw-label').textContent = '相手に一言だけ残せます（1分以内）';
  $('words').replaceChildren(...WORDS.map((w, k) => {
    const b = document.createElement('button');
    b.textContent = w;
    b.onclick = () => { net.word(k); $('words').replaceChildren(); $('fw-label').textContent = `「${w}」と残しました。`; };
    return b;
  }));
  setTimeout(() => { if ($('words').childElementCount && !S) $('farewell').hidden = true; }, 58000);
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
  const total = rec.total + focus(), next = RANKS.find(r => total < r[0] * 60000);
  $('wins').textContent = `${rec.wins}勝`;
  $('npc-wins').textContent = `NPC ${rec.npcWins}勝・${rec.losses}敗`;
  $('total').textContent = words(total);
  $('best').textContent = `最長 ${words(Math.max(rec.best, focus()))}`;
  $('rank').textContent = rankOf(total);
  $('next').textContent = next ? `次まで ${words(Math.ceil((next[0] * 60000 - total) / 60000) * 60000)}` : '最高位';
}
for (const b of document.querySelectorAll('[data-enter]')) b.onclick = enter;
$('quit').onclick = () => finish('button');
for (const r of document.getElementsByName('goal')) {
  r.checked = +r.value === rec.goal;
  r.onchange = () => { rec.goal = +r.value; save(KEY, rec); };
}
stats(); sky(0); view('home');
