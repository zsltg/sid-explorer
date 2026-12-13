// Rebuilt rows: a tracker view of any SID, transcribed from what its player writes to the chip.
// Loads after engine.js (one <script> each in the page; required by node tests).
if (typeof module !== "undefined") Object.assign(globalThis, require("./engine.js"));

// How it reads a tune:
//   1. Run the tune's own init and play code, and log the SID registers after every play call
//      (a "call" is one 50/60 Hz frame, or less on multispeed tunes), plus any gate-off written
//      during the call, which is how players restart a note within one frame.
//   2. Notes: the gate opening (or reopening) starts a note, the gate closing releases it, and a
//      new pitch that settles while the gate stays open is a legato note.
//   3. Effects: per note, the pitch is checked for arpeggio, vibrato and slides.
//   4. Instruments: notes whose first frames have the same waveform steps and envelope share one.
//   5. Rows: the step that most note starts fall on becomes a row; notes snap to the nearest row.
//   6. Blocks: rows are cut into blocks; identical blocks share a number, like patterns.

const RB = {
  seconds: 720,       // longest stretch read per subtune, unless it is found to loop sooner
  manySongs: 720,     // ... when a file has more than twelve subtunes
  confirm: 45,        // seconds a loop must have repeated for before reading stops early
  quiet: 3,           // seconds with every gate closed that end a subtune
  ring: 1,            // seconds kept after the last note for its release
  sigSeconds: 0.16,   // the start of a note that identifies its instrument
  progSeconds: 3,     // how much of an instrument the bench replays
  maxStep: 48,        // longest row tried, in calls
  hit: 0.9,           // share of note starts a row length must fit
};
const GATE_OFF = 1, TEST = 2;
const KERNAL_EXITS = [0xEA31, 0xEA7E, 0xEA81, 0xFEBC];

class RebuiltPlayer extends Tune {
  // sliced: leave the reading to reading(), which a page steps through a subtune at a time
  constructor(bytes, sampleRate, sliced) {
    super(bytes, sampleRate);
    this.kind = "rebuilt"; this.partName = "Tune"; this.blockName = "Block"; this.rebuilt = true;
    this.playerName = "rows rebuilt from the SID chip";
    this.patterns = []; this.patternIds = new Map();
    this.installIo();
    if (!sliced) for (const _ of this.reading());
  }
  // reads every subtune, saying after each one how far it has got
  *reading() {
    const seconds = this.sid.songs > 12 ? RB.manySongs : RB.seconds, parts = [];
    let start = 0;
    for (let song = 0; song < this.sid.songs; song++) {
      const p = this.transcribe(song, start, seconds);
      parts.push(p); start += p.frames;
      yield { done: song + 1, songs: this.sid.songs };
    }
    this.rip = { parts, total: start };
    this.usesFilter = parts.some(p => p.filtered);
    this.seekPart(0);
  }
  // a compiled tune: what reading() found, kept by tools/compile.js so the page need not read it again.
  // The rows are laid out again from the notes, which takes a moment, not seconds
  load(c) {
    if (c.v !== COMPILED) throw new Error("compiled with another version of the rebuilder");
    const parts = c.parts.map(q => Object.assign(this.lay(unpackPart(q, this.chip.clock)), { loop: q.loop, frameCycles: q.frameCycles }));
    this.rip = { parts, total: c.total };
    this.usesFilter = parts.some(p => p.filtered);
    this.seekPart(0);
    return this;
  }
  compiled() { return { v: COMPILED, total: this.rip.total, parts: this.rip.parts.map(packPart) }; }

  // ---- a C64 just big enough for player code
  installIo() {
    const mem = this.mem, chip = this.chip;
    this.stop = new Uint8Array(65536);
    this.raster = 0; this.timer = 0; // counters that the busy-waits move on
    this.flags = [0, 0, 0];
    this.bus.read = a => {
      if ((a & 0xFC00) === 0xD400) return chip.read(a & 0x1F);
      // busy-waits on the raster line or a timer must end: both move on every read
      if (a === 0xD012) return (this.raster = (this.raster + 7) % 312) & 0xFF;
      if (a === 0xD011) return (mem[a] & 0x7F) | (this.raster > 255 ? 0x80 : 0);
      if (a === 0xDC04 || a === 0xDC06 || a === 0xDD04 || a === 0xDD06) return (this.timer = (this.timer + 37) & 0xFF);
      return mem[a];
    };
    this.bus.write = (a, v) => {
      if ((a & 0xFC00) === 0xD400) {
        const r = a & 0x1F;
        if (r === 4 || r === 11 || r === 18) {
          const j = (r - 4) / 7;
          if (!(v & 1)) this.flags[j] |= GATE_OFF;
          if (v & 8) this.flags[j] |= TEST;
        }
        chip.write(r, v);
      } else {
        if (a === 0xDC04) this.latch = (this.latch & 0xFF00) | v;
        else if (a === 0xDC05) this.latch = (this.latch & 0xFF) | v << 8;
        mem[a] = v;
      }
    };
  }
  // the PSID start-up: init with the subtune in A, then find what to call each frame
  boot(song, keepChip) {
    const m = this.mem;
    m.set(this.pristine);
    if (!keepChip) this.chip.reset();
    const free = a => a < this.sid.load || a >= this.sid.end;
    if (free(1)) m[1] = 0x37;
    if (free(0x314)) { m[0x314] = 0x31; m[0x315] = 0xEA; }
    if (free(0xFFFE)) { m[0xFFFE] = 0x48; m[0xFFFF] = 0xFF; }
    this.latch = 0; this.raster = 0; this.timer = 0;
    this.stop.fill(0);
    this.cpu.call(this.sid.init, song, 2e7);
    if (this.sid.play && !this.sid.rsid) this.playAt = { addr: this.sid.play, irq: false };
    else {
      // no play address: the tune installed its own interrupt
      const kernal = m[1] & 2, v314 = m[0x314] | m[0x315] << 8, vfffe = m[0xFFFE] | m[0xFFFF] << 8;
      if (kernal && v314 !== 0xEA31) { this.playAt = { addr: v314, irq: true }; for (const a of KERNAL_EXITS) this.stop[a] = 1; }
      else if (vfffe !== 0xFF48) this.playAt = { addr: vfffe, irq: true };
      else if (this.sid.play) this.playAt = { addr: this.sid.play, irq: false };
      else throw new Error("the tune sets up no play routine this player can call (it needs a full C64)");
    }
    // on the CIA timer (the subtune's speed bit, or an interrupt the tune set up) the player may
    // reprogram the timer as it plays: Galway's Wizball sets a new interval on every call
    this.cia = !!(this.sid.speed >>> Math.min(song, 31) & 1) || this.playAt.irq;
    this.vbl = callCycles(this.sid, song);
    this.frameCycles = this.interval();
  }
  // cycles until the next call: the timer as the player last set it, or the frame
  interval() { return this.cia && this.latch > 0x400 ? this.latch + 1 : this.vbl; }
  playCall() {
    this.flags[0] = this.flags[1] = this.flags[2] = 0;
    if (this.playAt.irq) this.cpu.irq(this.playAt.addr, 2e6, this.stop);
    else this.cpu.call(this.playAt.addr, 0, 2e6);
    this.nextCycles = this.interval();
  }

  // ---- 1. the register log
  transcribe(song, start, seconds) {
    // the call rate: a few calls first, since a player may set its own timer while it plays
    this.boot(song);
    let probe = 0;
    for (let i = 0; i < 64; i++) { this.playCall(); probe += this.nextCycles; }
    this.boot(song);
    const perSec = this.chip.clock / (probe / 64), max = Math.round(seconds * perSec);
    let cycles = 0;
    const quietCalls = Math.round(RB.quiet * perSec), reg = this.chip.reg;
    const log = { freq: [0, 1, 2].map(() => new Uint16Array(max)), pw: [0, 1, 2].map(() => new Uint16Array(max)),
      ctrl: [0, 1, 2].map(() => new Uint8Array(max)), ad: [0, 1, 2].map(() => new Uint8Array(max)),
      sr: [0, 1, 2].map(() => new Uint8Array(max)), flag: [0, 1, 2].map(() => new Uint8Array(max)),
      fc: new Uint16Array(max), filt: new Uint8Array(max), vol: new Uint8Array(max) };
    let n = 0, quiet = 0, heard = false, loop = null;
    const chunk = Math.round(30 * perSec), confirm = Math.round(RB.confirm * perSec);
    for (; n < max; n++) {
      // every 30 s, look for the song starting over; stop once it has clearly done so
      if (n >= 2 * chunk && n % chunk === 0) {
        const l = findLoop(log, n, perSec, false) || findLoop(log, n, perSec, true);
        if (l && n - (l.at + l.length) >= Math.max(confirm, l.length)) { loop = l; break; }
      }
      this.playCall(); cycles += this.nextCycles;
      let on = false;
      for (let j = 0; j < 3; j++) {
        const o = j * 7, c = reg[o + 4];
        log.freq[j][n] = reg[o] | reg[o + 1] << 8; log.pw[j][n] = reg[o + 2] | (reg[o + 3] & 15) << 8;
        log.ctrl[j][n] = c; log.ad[j][n] = reg[o + 5]; log.sr[j][n] = reg[o + 6]; log.flag[j][n] = this.flags[j];
        if (c & 1) on = true;
      }
      log.fc[n] = (reg[21] & 7) | reg[22] << 3; log.filt[n] = reg[23]; log.vol[n] = reg[24];
      if (!(reg[24] & 15)) on = false;
      if (on) { quiet = 0; heard = true; } else if (heard && ++quiet > quietCalls) { n++; break; }
    }
    let frames = quiet > quietCalls ? n - quiet + Math.round(RB.ring * perSec) : n;
    if (!loop && frames === n) loop = findLoop(log, n, perSec, false) || findLoop(log, n, perSec, true);
    if (loop && frames === n) frames = loop.at + loop.length;
    const part = this.analyse(song, start, Math.max(1, Math.min(n, frames)), log, perSec);
    part.loop = loop; part.frameCycles = n ? cycles / n : this.frameCycles; // the average call, for clock and lengths
    return part;
  }

  // ---- 2-6. from register log to rows
  analyse(song, start, frames, log, perSec) {
    const clock = this.chip.clock;
    const semi = f => f ? 12 * Math.log2(f * clock / SID_C0) : -99;
    const noise = (j, f) => (log.ctrl[j][f] & 0xF0) === 0x80;
    const stable = Math.max(3, Math.round(0.06 * perSec));
    // 2. notes from the gate
    const voices = [0, 1, 2].map(j => {
      const notes = []; let cur = null;
      for (let f = 0; f < frames; f++) {
        const gate = log.ctrl[j][f] & 1, prev = f ? log.ctrl[j][f - 1] & 1 : 0;
        if (gate && (!prev || log.flag[j][f] & GATE_OFF)) {
          if (cur) cur.end = f;
          cur = { start: f, end: frames, leg: false }; notes.push(cur);
        } else if (!gate && cur) { cur.end = f; cur = null; }
      }
      return notes;
    });
    // a note's pitch: the first pitch it holds for two frames, skipping a noise attack
    const pitchOf = (j, a, b) => {
      const counts = new Map(); let first = -1;
      for (let f = a; f < Math.min(b, a + 8); f++) {
        if (!log.freq[j][f] || (noise(j, f) && f + 1 < b)) continue;
        const r = Math.round(semi(log.freq[j][f]));
        if (first < 0) first = r;
        counts.set(r, (counts.get(r) || 0) + 1);
        if (f > a && Math.round(semi(log.freq[j][f - 1])) === r && !noise(j, f - 1)) return r;
      }
      if (first < 0) { // no pitch in its first frames: the first it gets at all (a drum may start at 0)
        for (let f = a; f < b; f++) if (log.freq[j][f]) return Math.max(0, Math.round(semi(log.freq[j][f])));
        return 0;
      }
      return Math.max(0, [...counts].sort((x, y) => y[1] - x[1])[0][0]);
    };
    // 2b. legato: while the gate stays open, a new pitch that settles on a note for 60 ms. Settled means
    // within a third of a semitone of it, so a vibrato wobbling across the halfway mark does not count.
    voices.forEach((notes, j) => {
      const out = [];
      for (const n of notes) {
        n.pitch = pitchOf(j, n.start, n.end); out.push(n);
        const end = n.end, hold = stable;
        let cur = n, run = 0, val = null, from = 0;
        for (let f = n.start + 1; f < end; f++) {
          if (noise(j, f) || !log.freq[j][f]) { run = 0; continue; }
          const p = semi(log.freq[j][f]), r = Math.round(p);
          if (Math.abs(p - r) > 0.35) { run = 0; val = null; continue; }
          if (r === val) run++; else { val = r; run = 1; from = f; }
          if (run === hold && val !== cur.pitch && f - cur.start > hold) {
            cur.end = from;
            cur = { start: from, end, leg: true, pitch: val }; out.push(cur);
          }
        }
      }
      voices[j] = out;
    });
    // 5. the row length, from every note start (legato ones too); it may change from one section of the song to the next
    const secs = inferSections(voices.flat().map(n => n.start), frames, RB.maxStep);
    // 3. effects
    for (const [j, notes] of voices.entries()) for (const n of notes) {
      const ps = [];
      for (let f = n.start; f < Math.min(n.end, n.start + Math.round(perSec)); f++) if (!noise(j, f) && log.freq[j][f]) ps.push(semi(log.freq[j][f]));
      Object.assign(n, effectOf(ps, n.pitch));
    }
    // 4. instruments: the waveform steps and envelope at the start of each struck note
    const sigLen = Math.max(4, Math.round(RB.sigSeconds * perSec));
    const sig = (j, n) => {
      const w = [];
      for (let f = n.start; f < Math.min(n.end, n.start + sigLen); f++) w.push(log.ctrl[j][f] & 0xFE | (log.flag[j][f] & TEST ? 8 : 0));
      return { w, env: log.ad[j][n.start] << 8 | log.sr[j][n.start], full: w.length === sigLen };
    };
    const ins = [], byKey = new Map();
    const keyOf = s => s.env + ":" + s.w.join(",");
    const struck = [];
    voices.forEach((notes, j) => notes.forEach(n => { if (!n.leg) struck.push([j, n, sig(j, n)]); }));
    struck.sort((a, b) => a[1].start - b[1].start);
    for (const [j, n, s] of struck) if (s.full && !byKey.has(keyOf(s))) { byKey.set(keyOf(s), ins.length); ins.push({ ins: ins.length, sig: s, uses: [0, 0, 0], notes: [[], [], []], best: null }); }
    for (const [j, n, s] of struck) {
      let i = byKey.get(keyOf(s));
      if (i === undefined) { // a note too short to show its whole start: the first instrument that starts the same way
        const hit = ins.find(x => x.sig.env === s.env && s.w.every((v, k) => x.sig.w[k] === v));
        if (hit) i = hit.ins; else { i = ins.length; byKey.set(keyOf(s), i); ins.push({ ins: i, sig: s, uses: [0, 0, 0], notes: [[], [], []], best: null }); }
      }
      n.ins = i;
    }
    tally(voices, ins);
    // the bench replays each instrument's longest note
    const progLen = Math.round(RB.progSeconds * perSec);
    for (const u of ins) {
      const { j, start: a, end, pitch } = u.best, b = Math.min(end, a + progLen), base = SID_C0 / clock * 2 ** (pitch / 12);
      u.prog = { ratio: [], freq: [], pw: [], ctrl: [], ad: [], sr: [],
        filter: { fc: log.fc[a], res: log.filt[a] >> 4, routed: !!(log.filt[a] >> j & 1), mode: log.vol[a] & 0x70 } };
      for (let f = a; f < Math.max(a + 1, b); f++) {
        u.prog.ratio.push(log.freq[j][f] / base); u.prog.freq.push(log.freq[j][f]); u.prog.pw.push(log.pw[j][f]); u.prog.ctrl.push(log.ctrl[j][f]);
        u.prog.ad.push(log.ad[j][f]); u.prog.sr.push(log.sr[j][f]);
      }
    }
    const filtered = log.filt.subarray(0, frames).some(v => v & 7);
    return this.lay({ song, start, frames, perSec, notes: voices, secs, ins, filtered });
  }
  // ---- 5b-6. from notes to rows and blocks: quick, so a compiled tune does this as it opens
  lay({ song, start, frames, perSec, notes: voices, secs, ins, filtered }) {
    const secAt = f => { let lo = 0, hi = secs.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (secs[m].from <= f) lo = m; else hi = m - 1; } return secs[lo]; };
    const rowOf = t => { const s = secAt(t); return s.row0 + Math.min(s.rows - 1, Math.max(0, Math.round((t - s.origin) / s.step))); };
    const rowAt = f => { const s = secAt(f); return s.row0 + Math.min(s.rows - 1, Math.max(0, Math.floor((f + 1 - s.origin) / s.step))); };
    // 5b. rows: notes snap to the nearest row; a release gets its own row when it falls between notes
    const last = secs[secs.length - 1], count = last.row0 + last.rows;
    const rows = voices.map((notes, j) => {
      const r = new Array(count).fill(null);
      notes.forEach((n, i) => {
        const k = Math.min(count - 1, rowOf(n.start)), at = n.start / perSec;
        const details = [`${at.toFixed(2)} s · call ${n.start}${n.leg ? " · legato, the gate stays open" : ""}`, ...(n.fxText ? [n.fxText] : [])];
        if (r[k] && r[k].kind === "note") { r[k].extra++; r[k].details.push(...details); }
        else r[k] = { kind: "note", note: n.pitch, ins: n.leg ? -1 : n.ins, cmd: -1, fx: n.fx || "", leg: n.leg, extra: 0, details };
        const next = notes[i + 1], e = Math.min(count - 1, rowOf(n.end));
        if (n.end < frames && (!next || next.start > n.end) && e > k && !r[e] && (!next || rowOf(next.start) > e))
          r[e] = { kind: "off", note: 0, ins: -1, cmd: -1, leg: false, details: [`released at ${(n.end / perSec).toFixed(2)} s`] };
      });
      return r;
    });
    // 6. blocks: try a few lengths and keep the one that repeats best
    let best = null;
    for (const B of [16, 32, 64]) {
      const keys = new Set(); let total = 0;
      for (const r of rows) for (let i = 0; i < count; i += B) { keys.add(blockKey(r, i, B)); total++; }
      const score = keys.size * B / (total * B);
      if (!best || score < best.score * 0.95) best = { B, score };
    }
    const B = best.B;
    const parts = rows.map((r, j) => {
      const list = [];
      for (let i = 0; i < count; i += B) list.push(this.block(r, i, B));
      return { list, ptrLo: 0, ptrHi: 0 };
    });
    return { song, start, frames, perSec, play: this.sid.play, voices: parts, notes: voices, secs, rowOf, rowAt, rowsPerBlock: B,
      step: secs[0].step, ins, filtered, frameCycles: this.frameCycles, fit: secs.reduce((a, s) => a + s.score * s.notes, 0) / Math.max(1, secs.reduce((a, s) => a + s.notes, 0)) };
  }
  block(r, i, B) {
    const key = blockKey(r, i, B);
    let id = this.patternIds.get(key);
    if (id === undefined) {
      id = this.patterns.length; this.patternIds.set(key, id);
      const rows = new Array(B).fill(null), events = [];
      for (let k = 0; k < B; k++) { const e = r[i + k]; if (e) { rows[k] = { ...e, tick: k, off: k }; events.push(rows[k]); } }
      this.patterns.push({ ptr: id, num: id, rows, events, len: B });
    }
    return id;
  }
  pattern(ptr) { return this.patterns[ptr]; }
  patternNumber(k, j, ptr) { return ptr; }
  patternPtr(k, j, num) { return num; }
  usage(k) { return this.rip.parts[k].ins.filter(u => u.prog); }
  insSetup(k, ins) {
    const p = this.rip.parts[k], u = p.ins.find(u => u.ins === ins); if (!u || !u.best) return null;
    const b = u.best, sec = f => (f * p.frameCycles / this.chip.clock).toFixed(1) + " s";
    const names = "C-,C#,D-,D#,E-,F-,F#,G-,G#,A-,A#,B-".split(","), nn = n => names[n % 12] + Math.floor(n / 12);
    return { source: "No instrument data is known for this player: this is how the notes were grouped",
      rows: [["Grouped from", u.uses.reduce((a, n) => a + n, 0) + " notes", "notes that start with the same waveform steps and envelope over their first " + Math.round(RB.sigSeconds * 1000) + " ms"],
        ["Replayed note", `voice ${b.j + 1}, ${nn(b.pitch)} at ${sec(b.start)}`, `its longest note; the bench replays its first ${RB.progSeconds} s of register writes`]] };
  }
  part() { return this.k; }
  stopAt() { const at = []; for (let a = 0; a < 65536; a++) if (this.stop[a]) at.push(a); return at; } // a few addresses, not the table
  // what a saved state needs besides the memory, the cpu and the chip: the timer, the call routine and the counters
  capture() {
    return { ...super.capture(), rb: { latch: this.latch, nextCycles: this.nextCycles, frameCycles: this.frameCycles, playAt: { ...this.playAt },
      stop: this.stopAt(), cia: this.cia, vbl: this.vbl, callName: this.callName, flags: this.flags.slice(), raster: this.raster, timer: this.timer } };
  }
  restore(s) {
    super.restore(s);
    const r = s.rb; Object.assign(this, { latch: r.latch, nextCycles: r.nextCycles, frameCycles: r.frameCycles, playAt: { ...r.playAt },
      cia: r.cia, vbl: r.vbl, callName: r.callName, raster: r.raster, timer: r.timer });
    this.stop.fill(0); for (const a of r.stop) this.stop[a] = 1; this.flags = r.flags.slice();
  }
  // a rebuilt tune also needs its timer, call routine and counters
  fits(x, k, frame) {
    const r = x && x.rb;
    return super.fits(x, k, frame) && !!r && !!r.playAt && Number.isFinite(r.latch) && r.frameCycles > 0 && Number.isFinite(r.nextCycles) &&
      Array.isArray(r.stop) && r.stop.every(a => Number.isInteger(a) && a >= 0 && a < 65536) && Array.isArray(r.flags) && r.flags.length === 3;
  }
  seekPart(k, keepChip) {
    const p = this.rip.parts[k];
    this.boot(p.song, keepChip);
    this.frameCycles = p.frameCycles; this.nextCycles = this.interval();
    // rows are counted in calls to the player; on a multispeed tune those are not video frames
    this.callName = Math.abs(p.frameCycles - this.vbl) > this.vbl * 0.05 ? `player calls (${(this.chip.clock / p.frameCycles).toFixed(0)} a second)` : "frames";
    this.k = k; this.live = [null, null, null]; this.frame = p.start;
  }
  step() {
    this.playCall();
    const p = this.rip.parts[this.k];
    if (++this.frame >= p.start + p.frames) this.seekPart((this.k + 1) % this.rip.parts.length, true);
  }
  snapshot() {
    const p = this.rip.parts[this.k], inPart = this.frame - p.start;
    const row = p.rowAt(Math.max(0, inPart - 1)), sec = p.secs.find((s, i) => !p.secs[i + 1] || p.secs[i + 1].row0 > row);
    const voices = p.voices.map(v => {
      const bi = Math.min(v.list.length - 1, Math.floor(row / p.rowsPerBlock));
      return { ptr: v.list[bi], row: inPart ? row - bi * p.rowsPerBlock : -1, ordPos: bi, trans: 0 };
    });
    return { part: this.k, frame: this.frame, inPart, voices, ...this.chipState(), rowFrames: [+sec.step.toFixed(1)] };
  }

  // ---- the instrument bench: replay a rebuilt instrument's registers at the pitch played
  jamStart(k) {
    this.seekPart(k);
    this.nextCycles = 0; // the bench steps at the tune's average call rate
    this.chip.reset(); this.chip.write(24, 15);
    this.jam = { k, queue: [], on: [false, false, false], v: [null, null, null], busy: 0, bypass: false };
  }
  jamNoteOn(j, note, ins, legato) { this.jamPush({ j, on: true, note, ins, legato }); }
  jamNoteOff(j) { this.jamPush({ j, on: false }); }
  jamStep() {
    const J = this.jam, c = this.chip;
    if (!J.busy && J.queue.length) {
      const a = J.queue.shift(), V = J.v[a.j];
      if (!a.on) { if (V) V.on = false; }
      else if (V && V.on && a.legato && V.ins === a.ins) V.note = a.note;
      else if (V && V.on) { // the gate closes for a frame so the note strikes again
        V.on = false; c.write(a.j * 7 + 4, c.reg[a.j * 7 + 4] & 0xFE); J.queue.unshift(a); J.busy = 1;
      } else {
        const u = this.usage(J.k).find(u => u.ins === a.ins);
        if (u) {
          J.v[a.j] = { on: true, ins: a.ins, note: a.note, f: 0, prog: u.prog };
          const fl = u.prog.filter, o = a.j;
          c.write(21, fl.fc & 7); c.write(22, fl.fc >> 3);
          c.write(23, fl.res << 4 | (fl.routed ? 1 << o : 0)); c.write(24, fl.mode | 15);
        }
      }
      J.on[a.j] = !!(J.v[a.j] && J.v[a.j].on);
    } else if (J.busy) J.busy--;
    J.v.forEach((V, j) => {
      if (!V) return;
      const P = V.prog, i = Math.min(V.f, P.ctrl.length - 1), o = j * 7;
      const freq = Math.min(0xFFFF, Math.round(P.ratio[i] * SID_C0 / c.clock * 2 ** (V.note / 12)));
      c.write(o, freq & 0xFF); c.write(o + 1, freq >> 8);
      c.write(o + 2, P.pw[i] & 0xFF); c.write(o + 3, P.pw[i] >> 8);
      c.write(o + 5, P.ad[i]); c.write(o + 6, P.sr[i]);
      c.write(o + 4, V.on ? P.ctrl[i] : P.ctrl[i] & 0xFE);
      if (V.on) V.f++;
    });
    if (J.bypass) c.write(23, c.reg[23] & 0xF0);
    this.frame++;
  }
}

// how often each instrument is played, at which pitches, and its longest note (the one the bench replays);
// a legato note keeps the instrument of the note it slides on from
function tally(voices, ins) {
  for (const u of ins) { u.uses = [0, 0, 0]; u.notes = [[], [], []]; u.best = null; }
  voices.forEach((notes, j) => {
    let last = 0;
    for (const n of notes) {
      if (n.leg) n.ins = last; else last = n.ins;
      const u = ins[n.ins]; if (!u) continue;
      u.uses[j]++; u.notes[j].push(n.pitch);
      if (!n.leg && (!u.best || n.end - n.start > u.best.end - u.best.start)) u.best = { j, start: n.start, end: n.end, pitch: n.pitch };
    }
  });
}

// ---- the compiled form: what lay() needs, in plain numbers. Per voice, five numbers a note: its start
// (from the previous note's), length, pitch, instrument, and its effect (an entry in fx, plus one; 0 for
// none) times two plus one if it is legato. An instrument's register steps are run-length coded, its
// pitch steps kept as frequencies (the ratios follow from its longest note).
const COMPILED = 1;
const rle = a => { const o = []; for (let i = 0; i < a.length; i++) if (i && a[i] === a[i - 1]) o[o.length - 1]++; else o.push(a[i], 1); return o; };
const unrle = o => { const a = []; for (let i = 0; i < o.length; i += 2) for (let k = 0; k < o[i + 1]; k++) a.push(o[i]); return a; };
function packPart(p) {
  const fx = [], fxAt = new Map();
  const notes = p.notes.map(list => {
    const o = []; let t = 0;
    for (const n of list) {
      let e = 0;
      if (n.fx) { const key = n.fx + "\n" + n.fxText; if (!fxAt.has(key)) { fxAt.set(key, fx.length); fx.push([n.fx, n.fxText]); } e = fxAt.get(key) + 1; }
      o.push(n.start - t, n.end - n.start, n.pitch, n.ins, e * 2 + (n.leg ? 1 : 0)); t = n.start;
    }
    return o;
  });
  const ins = p.ins.map(({ prog: P }) => ({ filter: P.filter, freq: rle(P.freq), pw: rle(P.pw), ctrl: rle(P.ctrl), ad: rle(P.ad), sr: rle(P.sr) }));
  return { song: p.song, start: p.start, frames: p.frames, perSec: p.perSec, frameCycles: p.frameCycles, loop: p.loop,
    filtered: p.filtered, secs: p.secs, fx, notes, ins };
}
function unpackPart(q, clock) {
  const notes = q.notes.map(o => {
    const list = []; let t = 0;
    for (let i = 0; i < o.length; i += 5) {
      t += o[i];
      const n = { start: t, end: t + o[i + 1], leg: !!(o[i + 4] & 1), pitch: o[i + 2] }, e = o[i + 4] >> 1;
      if (e) { n.fx = q.fx[e - 1][0]; n.fxText = q.fx[e - 1][1]; }
      n.ins = o[i + 3]; list.push(n);
    }
    return list;
  });
  const ins = q.ins.map((c, i) => ({ ins: i, prog: { freq: unrle(c.freq), pw: unrle(c.pw), ctrl: unrle(c.ctrl), ad: unrle(c.ad), sr: unrle(c.sr), filter: c.filter } }));
  tally(notes, ins);
  for (const u of ins) { const base = SID_C0 / clock * 2 ** (u.best.pitch / 12); u.prog.ratio = u.prog.freq.map(f => f / base); }
  return { song: q.song, start: q.start, frames: q.frames, perSec: q.perSec, notes, secs: q.secs, ins, filtered: q.filtered };
}

// the row length: the longest step (in half calls) that at least 90% of note starts fall on,
// within a call either side; its phase is where most of them line up. When no such step fits, a row
// of any length up to 24 calls: tempos counted in fractions of a call (Summer Games' anthems move
// every 12 1/4 or 12.31 calls)
function inferGrid(times, maxStep) {
  if (times.length < 4) return { step: 6, origin: times[0] || 0, score: 0 };
  const half = gridSearch(times, maxStep);
  return half.best || freeGrid(times, Math.min(maxStep, 24)) || half.fallback;
}
function gridSearch(times, maxStep) {
  let best = null, fallback = null;
  for (let s2 = 4; s2 <= maxStep * 2; s2++) {
    // note starts are whole calls: count them by their position within the grid's repeat
    const s = s2 / 2, P = s2 % 2 ? s2 : s, tol = tolOf(s), hist = new Float64Array(P);
    for (const t of times) hist[((t % P) + P) % P]++;
    let bestHits = -1, phase = 0, covered = 0;
    for (let ph2 = 0; ph2 < s2; ph2++) {
      let hits = 0, fit = 0;
      for (let u = 0; u < P; u++) { const d = (((u - ph2 / 2) % s) + s) % s; if (Math.min(d, s - d) <= tol + 1e-9) { hits += hist[u]; fit++; } }
      if (hits > bestHits) { bestHits = hits; phase = ph2 / 2; covered = fit; }
    }
    // a short row fits anything: weigh the fit against what scattered note starts would give
    const score = bestHits / times.length, chance = covered / P;
    const lift = chance >= 1 ? -1 : (score - chance) / (1 - chance), g = { step: s, origin: phase, score };
    if (score >= RB.hit && lift >= 0.75 && (!best || s > best.step)) best = g;
    if (!fallback || lift > fallback.lift) fallback = { ...g, lift };
  }
  return { best, fallback };
}
// any row length, in steps of 0.1%: each step's phase is the circular mean of the note starts, and a
// player that rounds each note's length to whole calls drifts off such a grid by up to a call and a bit
// before it catches up (36 or 37 calls for 3 rows of 12 1/4), so notes may be 1 1/2 calls off. Of the
// steps that fit, the longest wins, and among ones within 2% of it the one the notes line up on best
function freeGrid(times, maxStep) {
  const n = times.length, fits = [];
  for (let s = 2; s <= maxStep; s *= 1.001) {
    const w = 2 * Math.PI / s; let c = 0, si = 0;
    for (const t of times) { c += Math.cos(w * t); si += Math.sin(w * t); }
    const phase = (((Math.atan2(si, c) / w) % s) + s) % s, tol = Math.max(tolOf(s), Math.min(1.5, s / 8));
    let hits = 0;
    for (const t of times) { const d = (((t - phase) % s) + s) % s; if (Math.min(d, s - d) <= tol) hits++; }
    if (hits < RB.hit * n) continue;
    // what scattered note starts would give: the share of whole calls that fall on this grid
    let on = 0; const span = Math.min(2000, Math.ceil(s * 64));
    for (let t = 0; t < span; t++) { const d = (((t - phase) % s) + s) % s; if (Math.min(d, s - d) <= tol) on++; }
    const score = hits / n, chance = on / span, lift = chance >= 1 ? -1 : (score - chance) / (1 - chance);
    if (score >= RB.hit && lift >= 0.75) fits.push({ step: s, origin: phase, score, tol, line: Math.hypot(c, si) / n });
  }
  if (!fits.length) return null;
  const top = Math.max(...fits.map(g => g.step));
  const g = fits.filter(g => g.step >= top * 0.98).sort((a, b) => b.line - a.line)[0];
  delete g.line; return g;
}
// how far from its row a note may start: half a call on short rows, 10% of a longer row
const tolOf = s => s < 6 ? 0.5 : Math.max(1, s * 0.1);
// where a song starts over: from some point on, every call repeats a fixed number of calls later.
// First by pitch, waveform and gate in every call (pulse width and filter sweeps may drift, so they
// are left out); failing that by the note starts alone, for players whose vibrato runs off its own clock.
function findLoop(log, n, perSec, byNotes) {
  const W = Math.min(Math.round(20 * perSec), n >> 2), minLen = Math.round(5 * perSec);
  if (n < W * 2 + minLen) return null;
  const h = new Int32Array(n);
  for (let f = 0; f < n; f++) {
    let x = 0;
    for (let j = 0; j < 3; j++) {
      const c = log.ctrl[j][f];
      if (!byNotes) x = Math.imul(x ^ log.freq[j][f], 0x9E3779B1) ^ (c & 0xF1) * 0x85EBCA6B;
      else if (c & 1 && (!f || !(log.ctrl[j][f - 1] & 1) || log.flag[j][f] & GATE_OFF))
        x = Math.imul(x ^ (j + 1) ^ Math.round(Math.log2(log.freq[j][f] + 1) * 12) << 4, 0x9E3779B1) ^ (c & 0xF0) * 0x85EBCA6B;
    }
    h[f] = x;
  }
  const same = (a, b, len) => { for (let i = 0; i < len; i++) if (h[a + i] !== h[b + i]) return false; return true; };
  // the last stretch of calls, found again as close before it as possible: that distance is the loop
  const tail = n - W;
  for (let q = tail - minLen; q >= 0; q--) {
    if (h[q] !== h[tail] || !same(q, tail, W)) continue;
    const length = tail - q;
    // walk back to where the repeat begins, over the odd call that differs (a note a call early on
    // the first pass): it ends at the first stretch of 2 s with more than two differences
    let at = q, miss = [];
    for (let f = q - 1; f >= 0; f--) {
      if (h[f] === h[f + length]) { if (!miss.length) at = f; continue; }
      miss.push(f); while (miss[0] - f > 2 * perSec) miss.shift();
      if (miss.length > 2) break;
      if (h[f - 1] === h[f - 1 + length]) at = f - 1;
    }
    // it must hold all the way to the end of what was read
    if (!same(at, at + length, n - length - at)) continue;
    return { at, length };
  }
  return null;
}
// sections: where one row length and phase stops fitting the note starts, a new one begins
function inferSections(times, frames, maxStep) {
  times = [...new Set(times)].sort((a, b) => a - b);
  const fits = (t, g) => { const d = (((t - g.origin) % g.step) + g.step) % g.step; return Math.min(d, g.step - d) <= (g.tol ?? tolOf(g.step)) + 1e-9; };
  const whole = inferGrid(times, maxStep);
  let secs = [];
  if (whole.score >= RB.hit || times.length < 64) secs = [{ from: 0, ...whole, notes: times.length }];
  else {
    let i = 0;
    while (i < times.length) {
      const g = inferGrid(times.slice(i, i + 96), maxStep);
      let k = i, miss = 0, last = i;
      for (; k < times.length; k++) { if (fits(times[k], g)) { miss = 0; last = k; } else if (++miss >= 4) break; }
      const prev = secs[secs.length - 1], n = last + 1 - i;
      if (prev && prev.step === g.step && fits(times[i], prev)) prev.notes += n;
      else secs.push({ from: i ? times[i] : 0, ...g, notes: n });
      i = last + 1;
    }
  }
  // each section's rows start on its first grid line at or before where it starts
  let row0 = 0;
  secs.forEach((s, n) => {
    const to = n + 1 < secs.length ? secs[n + 1].from : frames;
    s.origin = s.from - ((((s.from - s.origin) % s.step) + s.step) % s.step);
    s.row0 = row0; s.rows = Math.max(1, Math.ceil((to - s.origin) / s.step)); row0 += s.rows;
  });
  return secs;
}
// arpeggio, vibrato or a slide, from the pitch of a note's first second (in semitones)
function effectOf(ps, pitch) {
  if (ps.length < 4) return {};
  const rs = ps.map(Math.round), runs = [];
  for (let i = 0; i < rs.length; i++) if (!i || rs[i] !== rs[i - 1]) runs.push(1); else runs[runs.length - 1]++;
  const distinct = [...new Set(rs)];
  if (runs.length >= 5 && distinct.length >= 2 && distinct.length <= 4 && runs.slice(0, -1).every(n => n <= 2)) {
    const steps = distinct.map(r => r - pitch).sort((a, b) => a - b);
    return { fx: "Ar", fxText: "arpeggio " + steps.map(d => (d >= 0 ? "+" : "") + d).join(" ") };
  }
  const span = Math.max(...ps) - Math.min(...ps), d = ps.slice(1).map((p, i) => p - ps[i]);
  let turns = 0; for (let i = 1; i < d.length; i++) if (d[i] * d[i - 1] < 0) turns++;
  const drift = ps[ps.length - 1] - ps[0];
  if (Math.abs(drift) >= 1 && turns <= 2) return { fx: drift > 0 ? "S+" : "S-", fxText: `slide ${drift > 0 ? "up" : "down"} ${Math.abs(drift).toFixed(1)} semitones` };
  if (turns >= 3 && span > 0.08 && span < 2.5) return { fx: "Vb", fxText: `vibrato ±${(span / 2).toFixed(2)} semitones` };
  return {};
}
function blockKey(r, i, B) {
  let s = "";
  for (let k = 0; k < B; k++) { const e = r[i + k]; s += e ? `${e.kind}${e.note}.${e.ins}.${e.fx || ""}${e.leg ? "~" : ""}|` : "|"; }
  return s;
}

if (typeof module !== "undefined") { module.exports = { RebuiltPlayer, COMPILED, inferGrid, inferSections, effectOf, RB }; globalThis.RebuiltPlayer = RebuiltPlayer; }
