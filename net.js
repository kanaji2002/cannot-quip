// 見知らぬ誰かとのマッチング。
// サーバーを持たず、公開MQTTブローカーを中継に使う（相手にIPアドレスは渡らない）。
// 片方が落ちても出会えるよう、全員が両方につなぐ。重複は通し番号で捨てる。
export const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
// 手元での動作確認が、公開版の人とつながらないように分ける
const ROOT = 'cannot-quip/v2' + (globalThis.location?.hostname === 'localhost' ? '-dev' : '');
const SEEK_MS = 2500, OFFER_MS = 5000, BEAT_MS = 4000, GONE_MS = 30000, AWAY_MS = 5000;

const enc = new TextEncoder(), dec = new TextDecoder();
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => b.toString(16).padStart(2, '0')).join('');
const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const packet = (head, body) => {
  const len = []; let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); len.push(n ? d | 128 : d); } while (n);
  return new Uint8Array([head, ...len, ...body]);
};

// MQTT 3.1.1 の QoS 0 だけを話す最小クライアント
class Mqtt {
  constructor(url, topics, onMessage) {
    Object.assign(this, { url, topics, onMessage, ready: false, closed: false, retry: 1000 });
    this.open();
  }
  open() {
    if (this.closed) return;
    this.buf = new Uint8Array(0);
    let ws;
    try { ws = new WebSocket(this.url, 'mqtt'); } catch { return; }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('cq' + rid())]));
    ws.onmessage = e => { if (this.ws === ws) this.feed(new Uint8Array(e.data)); };
    ws.onerror = () => {};
    ws.onclose = () => {
      this.ready = false; clearInterval(this.ping);
      if (this.closed) return;
      setTimeout(() => this.open(), this.retry);
      this.retry = Math.min(this.retry * 2, 15000);
    };
  }
  feed(chunk) {
    const all = new Uint8Array(this.buf.length + chunk.length);
    all.set(this.buf); all.set(chunk, this.buf.length);
    let p = 0;
    while (p + 2 <= all.length) {
      let i = p + 1, len = 0, mul = 1, d;
      do { if (i >= all.length) { this.buf = all.slice(p); return; } d = all[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128 && mul <= 2097152);
      if (len > 65536) { this.ws.close(); return; }
      if (i + len > all.length) break;
      this.handle(all[p], all.subarray(i, i + len));
      p = i + len;
    }
    this.buf = all.slice(p);
  }
  handle(head, body) {
    if (head >> 4 === 2) {
      if (body[1] !== 0) { this.ws.close(); return; }
      this.ready = true; this.retry = 1000;
      this.ws.send(packet(0x82, [0, 1, ...this.topics.flatMap(t => [...str(t), 0])]));
      this.ping = setInterval(() => this.ready && this.ws.send(new Uint8Array([0xc0, 0])), 25000);
    } else if (head >> 4 === 3) {
      const n = body[0] << 8 | body[1], skip = head & 6 ? 2 : 0;
      this.onMessage(dec.decode(body.subarray(2, 2 + n)), body.subarray(2 + n + skip));
    }
  }
  publish(topic, bytes) {
    if (this.ready && this.ws.readyState === 1) this.ws.send(packet(0x30, [...str(topic), ...bytes]));
  }
  close() { this.closed = true; clearInterval(this.ping); this.ws?.close(); }
}

const num = (v, max) => Number.isFinite(v) ? Math.min(Math.max(0, Math.floor(v)), max) : 0;

export class Matcher {
  /** profile(): {w: 対人勝利数, t: 累計秒, f: 今回の秒, b: 休戦の残り秒} */
  constructor({ profile, onMatch, onUpdate, onLeave, onCancel, onWord }) {
    Object.assign(this, { profile, onMatch, onUpdate, onLeave, onCancel, onWord });
    this.truce = 0;   // この時刻までは休戦。離席を負けにせず、新しい相手も探さない
    this.gone = null; // 直前に出ていった相手（退室の一言を受け取るため）
    this.id = rid(); this.seq = 0; this.peer = null; this.offer = null; this.paused = false;
    this.lastSeek = this.lastBeat = 0;
    const inbox = `${ROOT}/p/${this.id}`;
    this.links = BROKERS.map(u => new Mqtt(u, [`${ROOT}/lobby`, inbox], (t, b) => this.receive(t === inbox, b)));
    this.timer = setInterval(() => this.tick(), 500);
  }
  get online() { return this.links.some(l => l.ready); }
  send(topic, msg) {
    const bytes = enc.encode(JSON.stringify({ ...msg, id: this.id, n: ++this.seq, p: this.profile() }));
    this.links.forEach(l => l.publish(`${ROOT}/${topic}`, bytes));
  }
  tell(t) { if (this.peer) this.send(`p/${this.peer.id}`, { t, room: this.peer.room }); }
  tick() {
    const now = Date.now();
    if (!this.online) { if (this.peer) this.peer.seen = now; return; } // 自分の回線断で勝たない
    if (this.paused) return;
    if (this.offer && now - this.offer.at > OFFER_MS) this.offer = null;
    if (!this.peer) {
      if (now < this.truce) return;
      if (now - this.lastSeek > SEEK_MS) { this.lastSeek = now; this.send('lobby', { t: 'seek' }); }
      return;
    }
    if (now - this.lastBeat > BEAT_MS) { this.lastBeat = now; this.tell('beat'); }
    if (now < this.truce) return;
    const since = t => now - Math.max(t, this.truce);
    if ((this.peer.away && since(this.peer.away) > AWAY_MS) || since(this.peer.seen) > GONE_MS) this.lost();
    else if (!this.peer.confirmed && now - this.peer.since > 12000) this.lost();
  }
  lost() {
    const ok = this.peer.confirmed;
    this.gone = this.peer;
    this.peer = null; this.offer = null;
    ok ? this.onLeave() : this.onCancel();
  }
  join(id, room, n, p, confirmed) {
    const now = Date.now();
    this.offer = null;
    this.peer = { id, room, n, seen: now, since: now, away: 0, confirmed };
    this.lastBeat = 0;
    this.onMatch(p);
  }
  receive(direct, bytes) {
    if (bytes.length > 600 || this.paused || this.stopped) return;
    let m; try { m = JSON.parse(dec.decode(bytes)); } catch { return; }
    if (!m || typeof m.id !== 'string' || !/^[0-9a-f]{20}$/.test(m.id) || m.id === this.id || !Number.isFinite(m.n)) return;
    const p = { w: num(m.p?.w, 99999), t: num(m.p?.t, 1e8), f: num(m.p?.f, 1e6), b: num(m.p?.b, 300) };
    if (!direct) {
      // idの小さい側だけが声をかける（同時に声をかけ合うのを防ぐ）
      if (m.t === 'seek' && Date.now() >= this.truce && !this.peer && !this.offer && this.id < m.id) {
        this.offer = { id: m.id, room: rid(), at: Date.now() };
        this.send(`p/${m.id}`, { t: 'offer', room: this.offer.room });
      }
      return;
    }
    if (typeof m.room !== 'string' || m.room.length > 20) return;
    if (m.t === 'word') {
      const from = [this.peer, this.gone].find(x => x?.id === m.id && x.room === m.room);
      if (from && !from.word && Number.isInteger(m.k)) { from.word = true; this.onWord(m.k); }
    } else if (m.t === 'offer') {
      if (this.peer || this.offer || Date.now() < this.truce) return;
      this.join(m.id, m.room, m.n, p, false);
      this.tell('accept');
    } else if (m.t === 'accept') {
      if (!this.peer && this.offer?.id === m.id && this.offer.room === m.room) this.join(m.id, m.room, m.n, p, true);
    } else if (this.peer?.id === m.id && this.peer.room === m.room && m.n > this.peer.n) {
      Object.assign(this.peer, { n: m.n, seen: Date.now(), away: 0, confirmed: true });
      if (m.t === 'leave') this.lost();
      else if (m.t === 'away') this.peer.away = Date.now();
      else this.onUpdate(p);
    }
  }
  pause() { this.tell('away'); this.paused = true; }
  resume() { this.paused = false; if (this.peer) this.peer.seen = Date.now(); this.lastBeat = Date.now(); this.tell('beat'); }
  // 退室。一言を残せるよう、linger ミリ秒だけ回線を保つ
  stop(linger = 300) {
    this.tell('leave'); this.last = this.peer; this.peer = null; this.stopped = true;
    clearInterval(this.timer);
    setTimeout(() => this.links.forEach(l => l.close()), linger);
  }
  word(k) {
    const { id, room } = this.last;
    const go = () => this.online ? this.send(`p/${id}`, { t: 'word', room, k }) : this.links.some(l => !l.closed) && setTimeout(go, 500);
    go();
  }
}
