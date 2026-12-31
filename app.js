import { Matcher } from './net.js';

const NPC_AFTER = 20000;  // この時間だれも来なければNPCが座る
const GRACE = 3000;       // 通知などで一瞬隠れただけなら許す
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
const rec = Object.assign({ wins: 0, npcWins: 0, losses: 0, total: 0, best: 0 }, load(KEY));
const settle = (ms, lost) => {
  rec.total += ms; rec.best = Math.max(rec.best, ms); if (lost) rec.losses++;
  save(KEY, rec); save(LIVE, null);
};
// 前回、終了処理ができないまま落ちた対局を締める
const crashed = load(LIVE);
if (crashed && Date.now() - crashed.at > 10000) settle(crashed.ms, crashed.lost);

/* ---- 対局 ---- */
let S = null, awayAt = 0, awayTimer, wake;
const focus = (now = Date.now()) => S?.start ? now - S.start : 0;

function enter() {
  if (S) return;
  const now = Date.now();
  S = { since: now, start: 0, opp: null, wins: 0, npcWins: 0, nextLine: 0, mile: 0, last: '', tick: now, saved: 0 };
  awayAt = 0;
  S.net = new Matcher({
    profile: () => ({ w: rec.wins, t: Math.floor((rec.total + focus()) / 1000), f: Math.floor(focus() / 1000) }),
    onMatch: p => seat({ ...p, name: '見知らぬ誰か' }),
    onUpdate: p => { Object.assign(S.opp, p); drawOpp(); },
    onLeave: () => win(false),
    onCancel: () => { S.opp = null; S.since = Date.now(); say('相手は、座る前に帰りました。'); drawOpp(); }
  });
  view('room'); say('誰かが来るのを待っています。'); drawOpp(); keepAwake(); tick();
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
  say('相手が席を立ちました。あなたの勝ち。'); drawOpp(); stats();
}
function finish(why, at = Date.now()) {
  if (!S) return;
  const s = S, ms = focus(at), lost = !!s.opp;
  s.net.stop(); S = null; awayAt = 0; clearTimeout(awayTimer);
  settle(ms, lost);
  wake?.release().catch(() => {}); wake = null;
  $('away').hidden = true;
  $('r-title').textContent = !s.start ? '退室しました。' : !lost ? '勝ち逃げ。' : why === 'away' ? '強制退室。' : 'ゆずりました。';
  $('r-why').textContent = why === 'away' ? '画面から離れたのを検知しました。' : !s.start ? '誰かが来る前に席を立ちました。'
    : lost ? '先に席を立ったので、あなたの負けです。' : '相手がいないうちに席を立ったので、負けはつきません。';
  $('r-time').textContent = clock(ms);
  $('r-wins').textContent = `今回 ${s.wins + s.npcWins}勝` + (s.npcWins ? `（うちNPC ${s.npcWins}勝）` : '');
  document.title = 'ゆずれない。';
  $('scene').classList.toggle('met', lost); stats(); view('result');
}
function tick() {
  if (!S) return;
  const now = Date.now();
  if (awayAt) { $('away-n').textContent = Math.max(1, Math.ceil((GRACE - (now - awayAt)) / 1000)); return; }
  // スリープなどで時計が飛んだら、飛ぶ前の時刻で退室
  if (now - S.tick > 15000) return finish('away', S.tick);
  S.tick = now;
  if (!S.opp && now - S.since > NPC_AFTER) seat({ npc: true, name: pick(NPCS), until: now + (8 + 50 * Math.random() ** 2) * 60000, f: 0, from: now });
  if (S.opp?.npc && now > S.opp.until) win(true);

  const waiting = !S.start;
  $('clock').textContent = clock(waiting ? now - S.since : focus(now));
  $('clock-label').textContent = waiting ? '待機している時間' : S.opp ? 'いっしょにいる時間' : '作業している時間';
  $('sub').textContent = !waiting && !S.opp ? `次の相手を待っています ${clock(now - S.since)}` : S.net.online ? '' : '接続しています…';
  document.title = `${clock(waiting ? now - S.since : focus(now))} ゆずれない。`;
  if (S.start) {
    const min = focus(now) / 60000, m = MILES.filter(x => min >= x[0]).at(-1);
    if (m && m[0] > S.mile) { S.mile = m[0]; say(m[1]); }
    if (now - S.saved > 2000) { S.saved = now; save(LIVE, { ms: focus(now), lost: !!S.opp, at: now }); stats(); }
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
function leaveView() {
  if (!S || awayAt) return;
  awayAt = Date.now(); S.net.pause(); $('away').hidden = false; $('away-n').textContent = 3;
  awayTimer = setTimeout(() => finish('away', awayAt), GRACE);
}
function backView() {
  if (!S || !awayAt || document.hidden) return;
  if (Date.now() - awayAt >= GRACE) return finish('away', awayAt);
  clearTimeout(awayTimer); awayAt = 0; S.tick = Date.now(); S.net.resume();
  $('away').hidden = true; say('いま、離れようとしましたね。'); keepAwake();
}
document.addEventListener('visibilitychange', () => document.hidden ? leaveView() : backView());
addEventListener('blur', leaveView);   // PCで別アプリに切り替えたとき（ウィンドウは見えたまま）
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
stats(); view('home');
