// C64 tracker engine: 6502 + SID emulation and readers for Dane, Rob Hubbard and Georg Feil.
// Works in the browser (globals) and in node (module.exports).

const PAL_CLOCK = 985248, NTSC_CLOCK = 1022727, FRAME_CYCLES = 19656;
// cycles between play calls: the video frame, or with a subtune's speed bit set the CIA timer
// the KERNAL leaves running ($4025 PAL, $4295 NTSC; it counts down through 0)
const callCycles = (sid, song) => (song < 32 ? sid.speed >>> song & 1 : sid.speed >>> 31 & 1)
  ? (sid.ntsc ? 0x4296 : 0x4026) : (sid.ntsc ? 263 * 65 : FRAME_CYCLES);
const SID_C0 = 16.3516 * 0x1000000;
const sidNote = (freq, clock) => Math.max(0, Math.round(12 * Math.log2(freq * clock / SID_C0)));

// ---------------------------------------------------------------- 6502
const OPS = (() => {
  const t = new Array(256).fill(null);
  const def = (mn, list) => { for (const [op, mode] of list) t[op] = [mn, mode]; };
  const alu = (mn, b) => def(mn, [[b + 9, "imm"], [b + 5, "zp"], [b + 0x15, "zpx"], [b + 0xD, "abs"], [b + 0x1D, "abx"], [b + 0x19, "aby"], [b + 1, "izx"], [b + 0x11, "izy"]]);
  alu("ORA", 0x00); alu("AND", 0x20); alu("EOR", 0x40); alu("ADC", 0x60); alu("LDA", 0xA0); alu("CMP", 0xC0); alu("SBC", 0xE0);
  def("STA", [[0x85, "zp"], [0x95, "zpx"], [0x8D, "abs"], [0x9D, "abx"], [0x99, "aby"], [0x81, "izx"], [0x91, "izy"]]);
  const sh = (mn, b) => def(mn, [[b + 0xA, "acc"], [b + 6, "zp"], [b + 0x16, "zpx"], [b + 0xE, "abs"], [b + 0x1E, "abx"]]);
  sh("ASL", 0x00); sh("ROL", 0x20); sh("LSR", 0x40); sh("ROR", 0x60);
  def("INC", [[0xE6, "zp"], [0xF6, "zpx"], [0xEE, "abs"], [0xFE, "abx"]]);
  def("DEC", [[0xC6, "zp"], [0xD6, "zpx"], [0xCE, "abs"], [0xDE, "abx"]]);
  def("LDX", [[0xA2, "imm"], [0xA6, "zp"], [0xB6, "zpy"], [0xAE, "abs"], [0xBE, "aby"]]);
  def("LDY", [[0xA0, "imm"], [0xA4, "zp"], [0xB4, "zpx"], [0xAC, "abs"], [0xBC, "abx"]]);
  def("STX", [[0x86, "zp"], [0x96, "zpy"], [0x8E, "abs"]]);
  def("STY", [[0x84, "zp"], [0x94, "zpx"], [0x8C, "abs"]]);
  def("CPX", [[0xE0, "imm"], [0xE4, "zp"], [0xEC, "abs"]]);
  def("CPY", [[0xC0, "imm"], [0xC4, "zp"], [0xCC, "abs"]]);
  def("BIT", [[0x24, "zp"], [0x2C, "abs"]]);
  def("JMP", [[0x4C, "abs"], [0x6C, "ind"]]);
  def("JSR", [[0x20, "abs"]]);
  const br = { BPL: 0x10, BMI: 0x30, BVC: 0x50, BVS: 0x70, BCC: 0x90, BCS: 0xB0, BNE: 0xD0, BEQ: 0xF0 };
  for (const k in br) def(k, [[br[k], "rel"]]);
  const imp = { BRK: 0, RTI: 0x40, RTS: 0x60, PHP: 8, PLP: 0x28, PHA: 0x48, PLA: 0x68, CLC: 0x18, SEC: 0x38, CLI: 0x58, SEI: 0x78,
    CLV: 0xB8, CLD: 0xD8, SED: 0xF8, DEY: 0x88, DEX: 0xCA, INY: 0xC8, INX: 0xE8, TAX: 0xAA, TXA: 0x8A, TAY: 0xA8, TYA: 0x98,
    TSX: 0xBA, TXS: 0x9A, NOP: 0xEA };
  for (const k in imp) def(k, [[imp[k], "imp"]]);
  // undocumented opcodes; plenty of scene players use the stable ones. The $x2 jams stay undefined.
  const rmw = (mn, b) => def(mn, [[b + 3, "izx"], [b + 7, "zp"], [b + 0xF, "abs"], [b + 0x13, "izy"], [b + 0x17, "zpx"], [b + 0x1B, "aby"], [b + 0x1F, "abx"]]);
  rmw("SLO", 0x00); rmw("RLA", 0x20); rmw("SRE", 0x40); rmw("RRA", 0x60); rmw("DCP", 0xC0); rmw("ISC", 0xE0);
  def("SAX", [[0x83, "izx"], [0x87, "zp"], [0x8F, "abs"], [0x97, "zpy"]]);
  def("LAX", [[0xA3, "izx"], [0xA7, "zp"], [0xAF, "abs"], [0xB3, "izy"], [0xB7, "zpy"], [0xBF, "aby"]]);
  def("LXA", [[0xAB, "imm"]]); def("ANC", [[0x0B, "imm"], [0x2B, "imm"]]); def("ALR", [[0x4B, "imm"]]); def("ARR", [[0x6B, "imm"]]);
  def("SBX", [[0xCB, "imm"]]); def("SBC", [[0xEB, "imm"]]); def("LAS", [[0xBB, "aby"]]);
  def("SHA", [[0x93, "izy"], [0x9F, "aby"]]); def("SHX", [[0x9E, "aby"]]); def("SHY", [[0x9C, "abx"]]); def("TAS", [[0x9B, "aby"]]);
  def("NOP", [[0x1A, "imp"], [0x3A, "imp"], [0x5A, "imp"], [0x7A, "imp"], [0xDA, "imp"], [0xFA, "imp"],
    [0x80, "imm"], [0x82, "imm"], [0x89, "imm"], [0xC2, "imm"], [0xE2, "imm"], [0x04, "zp"], [0x44, "zp"], [0x64, "zp"],
    [0x14, "zpx"], [0x34, "zpx"], [0x54, "zpx"], [0x74, "zpx"], [0xD4, "zpx"], [0xF4, "zpx"], [0x0C, "abs"],
    [0x1C, "abx"], [0x3C, "abx"], [0x5C, "abx"], [0x7C, "abx"], [0xDC, "abx"], [0xFC, "abx"]]);
  return t;
})();

class CPU {
  constructor(bus) {
    this.bus = bus; this.a = 0; this.x = 0; this.y = 0; this.sp = 0xFF; this.pc = 0;
    this.c = 0; this.z = 0; this.i = 1; this.d = 0; this.v = 0; this.n = 0;
    this.hooks = new Int8Array(65536).fill(-1); this.onHook = null;
  }
  rd(a) { return this.bus.read(a); }
  wr(a, v) { this.bus.write(a, v); }
  push(v) { this.wr(0x100 | this.sp, v); this.sp = (this.sp - 1) & 0xFF; }
  pop() { this.sp = (this.sp + 1) & 0xFF; return this.rd(0x100 | this.sp); }
  nz(v) { this.z = v === 0 ? 1 : 0; this.n = v >> 7; return v; }
  getP() { return this.c | this.z << 1 | this.i << 2 | this.d << 3 | 0x30 | this.v << 6 | this.n << 7; }
  save() { return [this.a, this.x, this.y, this.sp, this.pc, this.c, this.z, this.i, this.d, this.v, this.n]; }
  load(s) { [this.a, this.x, this.y, this.sp, this.pc, this.c, this.z, this.i, this.d, this.v, this.n] = s; }
  setP(p) { this.c = p & 1; this.z = p >> 1 & 1; this.i = p >> 2 & 1; this.d = p >> 3 & 1; this.v = p >> 6 & 1; this.n = p >> 7 & 1; }
  // run a subroutine until it returns (to the sentinel address $0000), or reaches an address in stop
  call(addr, a = 0, limit = 2e6, stop = null) {
    this.a = a; this.x = 0; this.y = 0; this.sp = 0xFF; this.push(0xFF); this.push(0xFF); this.pc = addr;
    this.run(limit, stop);
  }
  // run an interrupt handler: its RTI returns to the sentinel
  irq(addr, limit = 2e6, stop = null) {
    this.sp = 0xFF; this.push(0); this.push(0); this.push(this.getP() & ~0x10); this.i = 1; this.pc = addr;
    this.run(limit, stop);
  }
  run(limit, stop) {
    let n = 0;
    while (this.pc !== 0 && !(stop && stop[this.pc])) { this.step(); if (++n > limit) throw new Error("runaway at $" + this.pc.toString(16)); }
  }
  addr(mode) {
    const r = this.bus.mem; let pc = this.pc, a;
    switch (mode) {
      case "imm": this.pc = pc + 1; return pc;
      case "zp": this.pc = pc + 1; return r[pc];
      case "zpx": this.pc = pc + 1; return (r[pc] + this.x) & 0xFF;
      case "zpy": this.pc = pc + 1; return (r[pc] + this.y) & 0xFF;
      case "abs": this.pc = pc + 2; return r[pc] | r[pc + 1] << 8;
      case "abx": this.pc = pc + 2; return ((r[pc] | r[pc + 1] << 8) + this.x) & 0xFFFF;
      case "aby": this.pc = pc + 2; return ((r[pc] | r[pc + 1] << 8) + this.y) & 0xFFFF;
      case "izx": this.pc = pc + 1; a = (r[pc] + this.x) & 0xFF; return r[a] | r[(a + 1) & 0xFF] << 8;
      case "izy": this.pc = pc + 1; a = r[pc]; return ((r[a] | r[(a + 1) & 0xFF] << 8) + this.y) & 0xFFFF;
      case "ind": this.pc = pc + 2; a = r[pc] | r[pc + 1] << 8; return r[a] | r[(a & 0xFF00) | ((a + 1) & 0xFF)] << 8;
      case "rel": this.pc = pc + 1; { const o = r[pc]; return (this.pc + (o < 128 ? o : o - 256)) & 0xFFFF; }
    }
    return -1;
  }
  adc(m) {
    if (this.d) {
      let lo = (this.a & 15) + (m & 15) + this.c, hi = (this.a >> 4) + (m >> 4);
      if (lo > 9) { lo += 6; hi++; }
      this.z = ((this.a + m + this.c) & 0xFF) === 0 ? 1 : 0;
      this.n = hi >> 3 & 1; this.v = (~(this.a ^ m) & (this.a ^ (hi << 4)) & 0x80) ? 1 : 0;
      if (hi > 9) hi += 6; this.c = hi > 15 ? 1 : 0; this.a = ((hi << 4) | (lo & 15)) & 0xFF;
    } else {
      const s = this.a + m + this.c;
      this.v = (~(this.a ^ m) & (this.a ^ s) & 0x80) ? 1 : 0; this.c = s > 0xFF ? 1 : 0; this.a = this.nz(s & 0xFF);
    }
  }
  sbc(m) {
    const s = this.a - m - (1 - this.c);
    this.v = ((this.a ^ m) & (this.a ^ s) & 0x80) ? 1 : 0;
    if (this.d) {
      let lo = (this.a & 15) - (m & 15) - (1 - this.c), hi = (this.a >> 4) - (m >> 4);
      if (lo < 0) { lo -= 6; hi--; } if (hi < 0) hi -= 6;
      this.c = s < 0 ? 0 : 1; this.nz(s & 0xFF); this.a = ((hi << 4) | (lo & 15)) & 0xFF;
    } else { this.c = s < 0 ? 0 : 1; this.a = this.nz(s & 0xFF); }
  }
  cmp(r, m) { const s = r - m; this.c = s >= 0 ? 1 : 0; this.nz(s & 0xFF); }
  step() {
    const pc = this.pc;
    if (this.hooks[pc] >= 0 && this.onHook) this.onHook(this.hooks[pc], pc);
    const op = this.bus.mem[pc], e = OPS[op];
    if (!e) throw new Error("illegal opcode $" + op.toString(16) + " at $" + pc.toString(16));
    this.pc = (pc + 1) & 0xFFFF;
    const [mn, mode] = e;
    let ad = mode === "imp" || mode === "acc" ? -1 : this.addr(mode), m, t;
    switch (mn) {
      case "LDA": this.a = this.nz(this.rd(ad)); break;
      case "LDX": this.x = this.nz(this.rd(ad)); break;
      case "LDY": this.y = this.nz(this.rd(ad)); break;
      case "STA": this.wr(ad, this.a); break;
      case "STX": this.wr(ad, this.x); break;
      case "STY": this.wr(ad, this.y); break;
      case "ORA": this.a = this.nz(this.a | this.rd(ad)); break;
      case "AND": this.a = this.nz(this.a & this.rd(ad)); break;
      case "EOR": this.a = this.nz(this.a ^ this.rd(ad)); break;
      case "ADC": this.adc(this.rd(ad)); break;
      case "SBC": this.sbc(this.rd(ad)); break;
      case "CMP": this.cmp(this.a, this.rd(ad)); break;
      case "CPX": this.cmp(this.x, this.rd(ad)); break;
      case "CPY": this.cmp(this.y, this.rd(ad)); break;
      case "BIT": m = this.rd(ad); this.z = (this.a & m) === 0 ? 1 : 0; this.n = m >> 7; this.v = m >> 6 & 1; break;
      case "INC": this.wr(ad, this.nz((this.rd(ad) + 1) & 0xFF)); break;
      case "DEC": this.wr(ad, this.nz((this.rd(ad) - 1) & 0xFF)); break;
      case "ASL": case "LSR": case "ROL": case "ROR":
        m = ad < 0 ? this.a : this.rd(ad);
        if (mn === "ASL") { t = m << 1; this.c = m >> 7; }
        else if (mn === "LSR") { t = m >> 1; this.c = m & 1; }
        else if (mn === "ROL") { t = m << 1 | this.c; this.c = m >> 7; }
        else { t = m >> 1 | this.c << 7; this.c = m & 1; }
        t = this.nz(t & 0xFF); if (ad < 0) this.a = t; else this.wr(ad, t); break;
      case "JMP": this.pc = ad; break;
      case "JSR": t = (this.pc - 1) & 0xFFFF; this.push(t >> 8); this.push(t & 0xFF); this.pc = ad; break;
      case "RTS": t = this.pop(); this.pc = ((this.pop() << 8 | t) + 1) & 0xFFFF; break;
      case "RTI": this.setP(this.pop()); t = this.pop(); this.pc = this.pop() << 8 | t; break;
      case "BRK": throw new Error("BRK at $" + pc.toString(16));
      case "BPL": if (!this.n) this.pc = ad; break;
      case "BMI": if (this.n) this.pc = ad; break;
      case "BVC": if (!this.v) this.pc = ad; break;
      case "BVS": if (this.v) this.pc = ad; break;
      case "BCC": if (!this.c) this.pc = ad; break;
      case "BCS": if (this.c) this.pc = ad; break;
      case "BNE": if (!this.z) this.pc = ad; break;
      case "BEQ": if (this.z) this.pc = ad; break;
      case "PHA": this.push(this.a); break;
      case "PHP": this.push(this.getP()); break;
      case "PLA": this.a = this.nz(this.pop()); break;
      case "PLP": this.setP(this.pop()); break;
      case "CLC": this.c = 0; break; case "SEC": this.c = 1; break;
      case "CLI": this.i = 0; break; case "SEI": this.i = 1; break;
      case "CLV": this.v = 0; break; case "CLD": this.d = 0; break; case "SED": this.d = 1; break;
      case "INX": this.x = this.nz((this.x + 1) & 0xFF); break;
      case "INY": this.y = this.nz((this.y + 1) & 0xFF); break;
      case "DEX": this.x = this.nz((this.x - 1) & 0xFF); break;
      case "DEY": this.y = this.nz((this.y - 1) & 0xFF); break;
      case "TAX": this.x = this.nz(this.a); break; case "TXA": this.a = this.nz(this.x); break;
      case "TAY": this.y = this.nz(this.a); break; case "TYA": this.a = this.nz(this.y); break;
      case "TSX": this.x = this.nz(this.sp); break; case "TXS": this.sp = this.x; break;
      case "NOP": break;
      case "SLO": m = this.rd(ad); this.c = m >> 7; m = (m << 1) & 0xFF; this.wr(ad, m); this.a = this.nz(this.a | m); break;
      case "RLA": m = this.rd(ad); t = (m << 1 | this.c) & 0xFF; this.c = m >> 7; this.wr(ad, t); this.a = this.nz(this.a & t); break;
      case "SRE": m = this.rd(ad); this.c = m & 1; m >>= 1; this.wr(ad, m); this.a = this.nz(this.a ^ m); break;
      case "RRA": m = this.rd(ad); t = m >> 1 | this.c << 7; this.c = m & 1; this.wr(ad, t); this.adc(t); break;
      case "DCP": m = (this.rd(ad) - 1) & 0xFF; this.wr(ad, m); this.cmp(this.a, m); break;
      case "ISC": m = (this.rd(ad) + 1) & 0xFF; this.wr(ad, m); this.sbc(m); break;
      case "SAX": this.wr(ad, this.a & this.x); break;
      case "LAX": this.a = this.x = this.nz(this.rd(ad)); break;
      case "LXA": this.a = this.x = this.nz((this.a | 0xEE) & this.rd(ad)); break;
      case "ANC": this.a = this.nz(this.a & this.rd(ad)); this.c = this.n; break;
      case "ALR": m = this.a & this.rd(ad); this.c = m & 1; this.a = this.nz(m >> 1); break;
      case "ARR": m = this.a & this.rd(ad); this.a = this.nz(m >> 1 | this.c << 7); this.c = this.a >> 6 & 1; this.v = (this.a >> 6 ^ this.a >> 5) & 1; break;
      case "SBX": m = (this.a & this.x) - this.rd(ad); this.c = m >= 0 ? 1 : 0; this.x = this.nz(m & 0xFF); break;
      case "LAS": this.a = this.x = this.sp = this.nz(this.rd(ad) & this.sp); break;
      case "SHA": this.wr(ad, this.a & this.x & ((ad >> 8) + 1)); break;
      case "SHX": this.wr(ad, this.x & ((ad >> 8) + 1)); break;
      case "SHY": this.wr(ad, this.y & ((ad >> 8) + 1)); break;
      case "TAS": this.sp = this.a & this.x; this.wr(ad, this.sp & ((ad >> 8) + 1)); break;
    }
  }
}

// ---------------------------------------------------------------- SID
const RATE = [9, 32, 63, 95, 149, 220, 267, 313, 392, 977, 1954, 3126, 3907, 11720, 19532, 31251];
const ATTACK = 0, DECAY = 1, RELEASE = 2;
const expPeriod = e => e >= 0x5D ? 1 : e >= 0x36 ? 2 : e >= 0x1A ? 4 : e >= 0x0E ? 8 : e >= 0x06 ? 16 : 30;

// Measured 6581 cutoff curve, sampled from Dag Lem's reSID measurements:
// https://github.com/LMMS/lmms/blob/v1.2.2/plugins/sid/filter.cc
const CUTOFF_6581 = [[0, 220], [512, 420], [768, 1600], [896, 3200], [1023, 6000],
  [1024, 4600], [1152, 7200], [1408, 12000], [1664, 16000], [2047, 18000]];

class SID {
  constructor(sampleRate, os = 4, model = 8580, clock = PAL_CLOCK) {
    this.model = model;
    this.clock = clock;
    this.os = os; this.cps = clock / (sampleRate * os); this.fs = sampleRate * os; this.frac = 0;
    this.mute = 0; // voices left out of the mix (bit per voice); they still run, so ring and sync still work
    this.reset();
  }
  reset() {
    this.v = [0, 1, 2].map(() => ({ acc: 0, freq: 0, pw: 0, ctrl: 0, ad: 0, sr: 0, lfsr: 0x7FFFF8, env: 0, state: RELEASE,
      rc: 0, ec: 0, hold: true, rise: false }));
    this.fc = 0; this.res = 0; this.route = 0; this.mode = 0; this.v3off = 0; this.vol = 0;
    this.lp = 0; this.bp = 0; this.dcx = 0; this.dcy = 0; this.reg = new Uint8Array(32); this.calcFilter();
  }
  // the state that the sound depends on, and putting it back. The mute bits and the sample rate stay as they are.
  save() {
    return { v: this.v.map(v => ({ ...v })), reg: this.reg.slice(), fc: this.fc, res: this.res, route: this.route, mode: this.mode,
      v3off: this.v3off, vol: this.vol, lp: this.lp, bp: this.bp, dcx: this.dcx, dcy: this.dcy, frac: this.frac };
  }
  load(s) {
    this.v = s.v.map(v => ({ ...v })); this.reg.set(s.reg);
    for (const f of ["fc", "res", "route", "mode", "v3off", "vol", "lp", "bp", "dcx", "dcy", "frac"]) this[f] = s[f];
    this.calcFilter(); // the filter keeps the sample rate of this chip
  }
  setRate(sampleRate) { this.cps = this.clock / (sampleRate * this.os); this.fs = sampleRate * this.os; this.calcFilter(); }
  calcFilter() {
    let cutoff = 300 + this.fc * 14; // fitted to VICE's 8580 output
    if (this.model === 6581) {
      const i = CUTOFF_6581.findIndex(([fc]) => fc >= this.fc);
      const [lo, a] = CUTOFF_6581[Math.max(0, i - 1)], [hi, b] = CUTOFF_6581[i];
      cutoff = hi === lo ? b : a + (b - a) * (this.fc - lo) / (hi - lo);
    }
    const hz = Math.min(cutoff, this.fs / 6);
    this.ff = 2 * Math.sin(Math.PI * hz / this.fs);
    this.damp = 1 / (0.707 + this.res / 15);
  }
  write(r, val) {
    this.reg[r] = val;
    if (r < 21) {
      const v = this.v[(r / 7) | 0];
      switch (r % 7) {
        case 0: v.freq = (v.freq & 0xFF00) | val; break;
        case 1: v.freq = (v.freq & 0xFF) | val << 8; break;
        case 2: v.pw = (v.pw & 0xF00) | val; break;
        case 3: v.pw = (v.pw & 0xFF) | (val & 15) << 8; break;
        case 4: {
          const old = v.ctrl; v.ctrl = val;
          if ((val & 1) && !(old & 1)) { v.state = ATTACK; v.hold = false; }
          else if (!(val & 1) && (old & 1)) v.state = RELEASE;
          if (val & 8) { v.acc = 0; v.lfsr = 0x7FFFF8; }
          break;
        }
        case 5: v.ad = val; break;
        case 6: v.sr = val; break;
      }
    } else if (r === 21) { this.fc = (this.fc & 0x7F8) | (val & 7); this.calcFilter(); }
    else if (r === 22) { this.fc = (this.fc & 7) | val << 3; this.calcFilter(); }
    else if (r === 23) { this.res = val >> 4; this.route = val & 15; this.calcFilter(); }
    else if (r === 24) { this.mode = val >> 4 & 7; this.v3off = val & 0x80; this.vol = val & 15; }
  }
  read(r) {
    if (r === 27) return this.wave(this.v[2], this.v[1]) >> 4;
    if (r === 28) return this.v[2].env;
    return 0;
  }
  adsr(v, c) {
    while (c > 0) {
      const period = RATE[v.state === ATTACK ? v.ad >> 4 : v.state === DECAY ? v.ad & 15 : v.sr & 15];
      const toHit = v.rc < period ? period - v.rc : 0x8000 - v.rc + period;
      if (toHit > c) { v.rc = (v.rc + c) & 0x7FFF; return; }
      c -= toHit; v.rc = 0;
      if (v.state === ATTACK) {
        v.ec = 0;
        if (v.env === 0xFF) { v.state = DECAY; continue; }
        if (++v.env === 0xFF) v.state = DECAY;
        continue;
      }
      if (++v.ec < expPeriod(v.env)) continue;
      v.ec = 0;
      if (v.hold) continue;
      if (v.state === DECAY) { if (v.env !== (v.sr >> 4) * 17) v.env--; }
      else v.env--;
      if (v.env <= 0) { v.env = 0; v.hold = true; }
    }
  }
  wave(v, src) {
    const w = v.ctrl >> 4;
    if (!w) return 0x800;
    const acc = v.acc; let out = 0xFFF;
    if (w & 1) { let msb = acc & 0x800000; if (v.ctrl & 4) msb ^= src.acc & 0x800000; out &= ((msb ? ~acc : acc) >> 11) & 0xFFF; }
    if (w & 2) out &= acc >> 12;
    if (w & 4) out &= ((v.ctrl & 8) || (acc >> 12) >= v.pw) ? 0xFFF : 0;
    if (w & 8) {
      const l = v.lfsr;
      out &= (l >> 20 & 1) << 11 | (l >> 18 & 1) << 10 | (l >> 14 & 1) << 9 | (l >> 11 & 1) << 8 |
             (l >> 9 & 1) << 7 | (l >> 5 & 1) << 6 | (l >> 2 & 1) << 5 | (l & 1) << 4;
    }
    return out;
  }
  // render n samples into out[offset..]
  render(out, offset, n) { this.run(n, out, offset); }
  // Let n samples of time pass and make no audio. This leaves out what only the sound needs (the voices that do not go
  // through the filter, and the output stage). The oscillators, the envelopes and the filter run as ever. Only dcx and
  // dcy, which follow the output, fall behind and catch up within a fraction of a second of normal rendering (a run
  // that keeps a state does that before it).
  advance(n) { this.run(n, null, 0); }
  run(n, out, offset) {
    const light = out === null, V = this.v, os = this.os, norm = 1 / (2048 * 255 * 4.2), mute = this.mute, route = this.route;
    let filt = 0, direct = 0, fresh = false; // the mix of the last step: it stays the same while no voice moves
    for (let s = 0; s < n; s++) {
      let sum = 0;
      for (let k = 0; k < os; k++) {
        this.frac += this.cps; const c = this.frac | 0; this.frac -= c;
        for (let i = 0; i < 3; i++) {
          const v = V[i];
          if (v.ctrl & 8) { v.acc = 0; v.rise = false; }
          else if (c) {
            const n0 = v.acc, n1 = n0 + v.freq * c;
            v.rise = n0 < 0x800000 && n1 >= 0x800000;
            if ((n1 - 0x80000) >> 20 > (n0 - 0x80000) >> 20) { // a bit of the noise register's clock goes up
              const l = v.lfsr; v.lfsr = ((l << 1) | ((l >> 22 ^ l >> 17) & 1)) & 0x7FFFFF;
            }
            v.acc = n1 & 0xFFFFFF;
          } else v.rise = false;
          if (c) this.adsr(v, c); // the envelope runs when the test bit holds the oscillator too
        }
        if (c) {
          for (let i = 0; i < 3; i++) if ((V[i].ctrl & 2) && V[(i + 2) % 3].rise) V[i].acc = 0;
        }
        if (c || !fresh) {
          filt = 0; direct = 0; fresh = true;
          for (let i = 0; i < 3; i++) {
            if (mute >> i & 1) continue;
            const filtered = route >> i & 1;
            if (light && !filtered) continue;
            const v = V[i], o = (this.wave(v, V[(i + 2) % 3]) - 0x800) * v.env;
            if (filtered) filt += o; else if (i < 2 || !this.v3off) direct += o;
          }
        }
        if (light && !filt && !this.lp && !this.bp) continue; // a filter at rest with nothing going in stays at rest
        const hp = filt - this.lp - this.damp * this.bp;
        this.bp += this.ff * hp; this.lp += this.ff * this.bp;
        if (!light) {
          const f = (this.mode & 1 ? this.lp : 0) + (this.mode & 2 ? this.bp : 0) + (this.mode & 4 ? hp : 0);
          sum += (f + direct) * this.vol / 15;
        }
      }
      if (light) continue;
      const x = sum / os * norm;
      const y = x - this.dcx + 0.9985 * this.dcy; this.dcx = x; this.dcy = y;
      out[offset + s] = Math.tanh(y);
    }
  }
}

// ---------------------------------------------------------------- the rip and Dane's player
function bin(mem) { let s = ""; for (let i = 0; i < mem.length; i++) s += String.fromCharCode(mem[i]); return s; }
const w16 = (s, i) => s.charCodeAt(i) | s.charCodeAt(i + 1) << 8;
const esc = a => "\\x" + (a & 0xFF).toString(16).padStart(2, "0") + "\\x" + (a >> 8).toString(16).padStart(2, "0");

function parseSid(bytes) {
  const b = bytes, be = i => b[i] << 8 | b[i + 1];
  if (String.fromCharCode(b[0], b[1], b[2], b[3]) !== "PSID" && String.fromCharCode(b[0], b[1], b[2], b[3]) !== "RSID") throw new Error("not a SID file");
  const off = be(6); let load = be(8), body = b.subarray(off);
  if (!load) { load = body[0] | body[1] << 8; body = body.subarray(2); }
  const str = i => { let s = ""; for (let k = 0; k < 32 && b[i + k]; k++) s += String.fromCharCode(b[i + k]); return s; };
  const mem = new Uint8Array(65536); mem.set(body, load);
  // v2+ flags: clock in bits 2-3 (2 = NTSC), chip in bits 4-5 (2 = 8580; 1, 3 and unknown play as 6581)
  const flags = be(4) >= 2 && off >= 0x7C ? be(0x76) : 0, speed = (be(0x12) << 16 | be(0x14)) >>> 0;
  const ntsc = (flags >> 2 & 3) === 2, model = (flags >> 4 & 3) === 2 ? 8580 : 6581;
  return { mem, load, end: load + body.length, init: be(10), play: be(12), songs: be(14), start: be(16), speed, flags, ntsc, model,
    rsid: b[0] === 0x52, title: str(0x16), author: str(0x36), released: str(0x56) };
}

// one voice of a Dane player: the trigger block, which is the same in every build of it
const VOICE_RE = /\xA9[\s\S]\x8D([\s\S]{2})\xEE([\s\S]{2})\xAC\2\xB9[\s\S]{2}\xC9\x7F\xD0[\s\S](?:\xA2\x00\x8E\2\x8E[\s\S]{2}|\xA9\x00\x8D\2\x8D[\s\S]{2})\xEE([\s\S]{2})(?:\xAC|\xAE)\3(?:\xB9|\xBD)([\s\S]{2})/g;

function analyzeTune(mem, s, play, lo, hi) {
  const code = s.slice(lo, hi), voices = [];
  let m; VOICE_RE.lastIndex = 0;
  while ((m = VOICE_RE.exec(code))) {
    const at = lo + m.index, ptrOp = at + 12;
    const v = { trigger: at + 5, durOp: at + 1, durCtr: w16(m[1], 0), pos: w16(m[2], 0), ordPos: w16(m[3], 0), order: w16(m[4], 0), ptrOp };
    // pattern pointer tables: LDA lo,X / STA ... / STA ptrOp
    const lt = new RegExp("\\xBD([\\s\\S]{2})\\x8D[\\s\\S]{2}\\x8D" + esc(ptrOp)).exec(code);
    const ht = new RegExp("\\xBD([\\s\\S]{2})\\x8D[\\s\\S]{2}\\x8D" + esc(ptrOp + 1)).exec(code);
    if (lt && ht) { v.ptrLo = w16(lt[1], 0); v.ptrHi = w16(ht[1], 0); }
    // transpose: LDA order,Y / BPL / AND #$7F / STA op
    const tr = new RegExp("\\xB9" + esc(v.order) + "\\x10[\\s\\S]\\x29\\x7F\\x8D([\\s\\S]{2})").exec(code);
    if (tr) v.transOp = w16(tr[1], 0);
    voices.push(v);
  }
  const sp = /\xCE([\s\S]{2})\x10[\s\S]\xA9[\s\S]\x8D\1\x49([\s\S])\x8D([\s\S]{2})/.exec(s.slice(play, play + 24));
  const t = { play, voices };
  if (sp) { t.counter = w16(sp[1], 0); t.speedOp = w16(sp[3], 0); t.swing = sp[2].charCodeAt(0); }
  if (voices[0] && voices[0].ptrLo) { const n = voices[0].ptrHi - voices[0].ptrLo; t.patterns = n > 0 && n < 128 ? n : 0; }
  return t;
}

function analyzeRip(sid) {
  const mem = sid.mem, s = bin(mem);
  const init = /\xA2\x00\x8E([\s\S]{2})\xBD([\s\S]{2})\x8D[\s\S]{2}\xBD([\s\S]{2})\x8D([\s\S]{2})/.exec(s.slice(sid.init, sid.init + 32));
  const ends = /\xBD([\s\S]{2})\xCD\x00\x01\xD0[\s\S]\xBD([\s\S]{2})\xCD\x01\x01/.exec(s.slice(sid.play, sid.play + 128));
  const cnt = /\xE0([\s\S])\xD0[\s\S]\x4C/.exec(s.slice(sid.play, sid.play + 64));
  const parts = [];
  if (init && ends && cnt) {
    const idx = w16(init[1], 0), hiT = w16(init[2], 0), loT = w16(init[3], 0), jsrLo = w16(init[4], 0);
    const eLo = w16(ends[1], 0), eHi = w16(ends[2], 0), n = cnt[1].charCodeAt(0);
    const plays = [...Array(n)].map((_, k) => mem[loT + k] | mem[hiT + k] << 8);
    const bases = plays.map(p => p & 0xFF00);
    let start = 0;
    for (let k = 0; k < n; k++) {
      const next = bases.filter(b => b > bases[k]).reduce((a, b) => Math.min(a, b), sid.end);
      const t = analyzeTune(mem, s, plays[k], bases[k], Math.min(next, bases[k] + 0x1000));
      t.frames = mem[eLo + k] | mem[eHi + k] << 8; t.start = start; start += t.frames;
      parts.push(t);
    }
    return { parts, total: start, wrap: { idx, jsrLo, hiT, loT } };
  }
  const t = analyzeTune(mem, s, sid.play, sid.play & 0xFF00, Math.min(sid.end, (sid.play & 0xFF00) + 0x1000));
  t.frames = 50 * 60 * 5; t.start = 0;
  return { parts: [t], total: t.frames, wrap: null };
}

// decode a Dane pattern into tick rows: $00 off, $01-$7D note, $7E tie, $7F end,
// $80-$9F duration (+$10 legato), $A0-$BF instrument, $C0-$FF command
function decodePattern(mem, ptr) {
  const events = []; let i = 0, d = 0, ins = -1, cmd = -1, leg = false, tick = 0;
  while (i < 256) {
    const b = mem[(ptr + i) & 0xFFFF];
    if (b === 0x7F) break;
    if (b >= 0x80) {
      const k = b & 0xE0;
      if (k === 0xA0) ins = b & 0x1F; else if (k === 0x80) { d = b & 15; leg = !!(b & 0x10); } else cmd = b & 0x3F;
    } else {
      const kind = b === 0 ? "off" : b === 0x7E ? "hold" : "note";
      events.push({ off: i, kind, note: b, ins, cmd, leg, d, tick }); tick += d + 1;
      ins = -1; cmd = -1; leg = false;
    }
    i++;
  }
  return rowsOf(ptr, events, tick);
}
function rowsOf(ptr, events, len) {
  const rows = new Array(len).fill(null);
  for (const e of events) rows[e.tick] = e;
  return { ptr, events, rows, len };
}
// the row a voice is on: its event's first tick plus the ticks it has already played
const rowIn = (e, left) => e.tick + Math.max(0, Math.min(e.d, e.d - (left > 127 ? -1 : left)));

// ---------------------------------------------------------------- shared player interface
// what the chip remembers of the past, to tell when a longer silent run no longer changes the sound
const chipTrace = c => ({ v: c.v.map(v => ({ env: v.env, state: v.state, acc: v.acc, ctrl: v.ctrl })) });
function sameChip(a, b) {
  // The filter is not compared: lp and bp hold the wave as it is at that sample, so they differ with the phase,
  // and the filter forgets its past in a few milliseconds, far less than a lead-in.
  // The envelopes: the rate counters differ between runs, so one step is allowed.
  const phase = new Set(), silent = v => v.env === 0 && v.state === RELEASE;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.v[i].env - b.v[i].env) > 1 || a.v[i].state !== b.v[i].state) return false;
    if ((a.v[i].ctrl | b.v[i].ctrl) & 6 && !silent(b.v[i])) { phase.add(i); phase.add((i + 2) % 3); } // sync or ring: the voice and the one it follows
  }
  for (const i of phase) { // a 64th of a cycle apart is the same sound
    const d = (a.v[i].acc - b.v[i].acc) & 0xFFFFFF;
    if (Math.min(d, 0x1000000 - d) > 0x40000) return false;
  }
  return true;
}
// The states that a scan keeps along a tune, a list for each part. Of every four, one keeps all of the memory, and the
// other three only the bytes that changed since the state before. A part is used once its scan is done.
class SavedStates {
  // parts: how many parts the tune has. rate: the sample rate of the chip that made the states (a state is only good for that rate)
  constructor(parts, rate) { this.rate = rate; this.lists = Array.from({ length: parts }, () => this.empty()); }
  // upTo: how far along the part the scan is, in calls. A jump can use the states up to there, or any in a finished part.
  // gen: which scan of the part the states are from. Each begin() makes a new one (see isCurrent).
  // onChange: called when the states change, so that whatever shows them stays right.
  empty(gen = 0) { return { states: [], done: false, upTo: -Infinity, prev: null, count: 0, gen, fresh: false }; }
  get count() { return this.lists.length; }
  has(k) { return Number.isInteger(k) && k >= 0 && k < this.lists.length; }
  isDone(k) { return this.lists[k].done; }
  states(k) { return this.lists[k].states; }
  upTo(k) { return this.lists[k].upTo; }
  gen(k) { return this.lists[k].gen; }
  begin(k) { this.lists[k] = this.empty(this.lists[k].gen + 1); this.changed(); }
  // A new scan of the part starts: what is there stays good for a jump until the first piece of the new scan comes and takes its place.
  restart(k) { this.lists[k].gen++; this.lists[k].fresh = true; }
  changed() { if (this.onChange) this.onChange(); }
  // whether states that come with this scan number are from the scan that the part is on now, and not an older one
  isCurrent(k, gen) { return this.has(k) && Number.isInteger(gen) && gen === this.lists[k].gen; }
  add(k, state) { // a capture of the player
    const list = this.lists[k], full = state.mem;
    if (list.count++ % 4) {
      const at = []; for (let a = 0; a < 65536; a++) if (full[a] !== list.prev[a]) at.push(a);
      state.delta = { at: Uint16Array.from(at), to: Uint8Array.from(at, a => full[a]) }; state.mem = null;
      list.prev = full;
    } else list.prev = full.slice(); // the state itself may go to another thread, and the next changes are against this memory
    list.states.push(state);
  }
  reach(k, frame) { this.lists[k].upTo = frame; this.changed(); }
  finish(k) { this.lists[k].done = true; this.lists[k].prev = null; this.changed(); }
  // What a scan has made since the last time, to go to another thread (the buffers move with it), and the other side taking it in.
  takeNew(k) {
    const list = this.lists[k], states = list.states, buffers = [];
    for (const x of states) { if (x.mem) buffers.push(x.mem.buffer); if (x.delta) buffers.push(x.delta.at.buffer, x.delta.to.buffer); }
    const m = { states, upTo: list.upTo, done: list.done, buffers };
    if (list.done) this.lists[k] = this.empty(list.gen); // a finished part is with the other side now
    else list.states = [];
    return m;
  }
  // Take in what a scan has sent (check isCurrent first). The states must follow on: the list starts with a full state
  // (a change needs the memory before it), and the frames go up. It throws when they do not.
  append(k, states, upTo, done) {
    if (!Array.isArray(states) || !states.every(x => x && typeof x === "object" && Number.isFinite(x.frame) && (x.mem || x.delta)) || typeof upTo !== "number" || upTo !== upTo)
      throw new Error("saved states that are not states");
    let list = this.lists[k];
    const all = (list.fresh ? [] : list.states).concat(states); // the first piece of a new scan takes the place of what is there
    if (all.length && !all[0].mem) throw new Error("saved states that start with a change");
    if (all.some((x, i) => i && x.frame <= all[i - 1].frame)) throw new Error("saved states that are out of order");
    if (list.fresh) list = this.lists[k] = this.empty(list.gen);
    list.states = all; list.upTo = Math.max(list.upTo, upTo); if (done) list.done = true;
    this.changed();
  }
  // a whole part at once
  give(k, states) { this.begin(k); this.append(k, states, Infinity, true); }
  // the closest state at or before the frame that a jump can start from: its index, or -1
  nearest(k, frame) {
    const list = this.lists[k]; let at = -1;
    if (list.done || frame <= list.upTo) for (let i = 0; i < list.states.length && list.states[i].frame <= frame; i++) at = i;
    return at;
  }
  // how much of a part is there, from 0 to 1
  progress(k, start, frames) { const l = this.lists[k]; return l.done ? 1 : Math.max(0, Math.min(1, (l.upTo - start) / frames)); }
  // state i of a part, with all of its memory: the last full state before it, and the changes after that
  state(k, i) {
    const states = this.lists[k].states, x = states[i];
    if (x.mem) return x;
    let j = i; while (!states[j].mem) j--;
    const mem = states[j].mem.slice();
    for (let q = j + 1; q <= i; q++) {
      const d = states[q].delta;
      if (!d || d.at.length !== d.to.length) throw new Error("changes that do not fit");
      for (let t = 0; t < d.at.length; t++) mem[d.at[t]] = d.to[t];
    }
    return { ...x, mem };
  }
  bytes() { return this.lists.reduce((n, l) => n + l.states.reduce((m, x) => m + (x.mem ? x.mem.length : x.delta ? x.delta.at.length * 3 : 0) + 2000, 0), 0); }
}
// Whether a worker has to be asked for a scan of part k. asked (a Map) is what it has been asked for: the scan number of each part.
// A part is asked for once, and again when its states were let go since (it is on a new scan number).
function scanNeeded(saved, k, asked) {
  if (!saved || !saved.has(k) || saved.isDone(k)) return false;
  return !asked.has(k) || asked.get(k) !== saved.gen(k);
}
// Start a scan of part k for the worker: what is there of the part that this worker has not been asked for is from an earlier
// worker (you went to another tune and came back). It stays good for a jump until the new scan sends its first piece, and that
// piece takes its place, so that the new scan starts clean. It returns the scan number.
function startScan(saved, k, asked) {
  if (!asked.has(k)) saved.restart(k);
  asked.set(k, saved.gen(k));
  return saved.gen(k);
}
// The worker of the song that plays now is the one used last: its lastPlayed (a count) is set to tick. A worker that has
// part k is the one for that song. It returns whether there is one.
function playedNow(workers, k, tick) {
  const w = workers.find(w => w.pending.has(k));
  if (w) w.lastPlayed = tick;
  return !!w;
}
// Which worker takes a request for part k, when at most `limit` run. workers: { pending (a Set of the parts it has not finished),
// lastPlayed (a count: higher the later the song of the worker was the one that plays) }. A worker that already has the part is
// asked again (its new scan takes the place of the old one). Otherwise a worker with nothing left, then a new worker, and when
// the limit is reached the worker that was played longest ago: the one that plays and the one played just before it keep
// scanning, and the work of the other is dropped.
function planWorker(workers, k, limit = 2) {
  const own = workers.findIndex(w => w.pending.has(k));
  if (own >= 0) return { action: "use", index: own };
  const idle = workers.findIndex(w => w.pending.size === 0);
  if (idle >= 0) return { action: "use", index: idle };
  if (workers.length < limit) return { action: "spawn" };
  let oldest = 0;
  workers.forEach((w, i) => { if (w.lastPlayed < workers[oldest].lastPlayed) oldest = i; });
  return { action: "replace", index: oldest };
}
// The bookkeeping of the workers that scan a tune, apart from the workers themselves: spawn() makes one (an object with
// send(message) and stop()), or returns null when it cannot. At most `limit` run. See planWorker and playedNow.
class ScanPool {
  constructor(saved, spawn, limit = 2) { this.saved = saved; this.spawn = spawn; this.limit = limit; this.workers = []; this.asked = new Map(); this.count = 0; }
  // The song k plays or was asked for: ask a worker to scan it, unless it is done or asked for. It returns whether a worker was asked.
  want(k) {
    playedNow(this.workers, k, ++this.count); // the worker of the song that plays is used last, and the one of the song before it is next
    if (!scanNeeded(this.saved, k, this.asked)) return false;
    const plan = planWorker(this.workers, k, this.limit);
    let rec;
    if (plan.action === "use") rec = this.workers[plan.index];
    else {
      if (plan.action === "replace") this.drop(this.workers[plan.index]);
      rec = this.spawn();
      if (rec) { rec.pending = new Map(); rec.lastPlayed = 0; this.workers.push(rec); }
    }
    if (!rec) return false; // a worker could not start
    const gen = startScan(this.saved, k, this.asked);
    rec.pending.set(k, gen); rec.lastPlayed = this.count; // pending: the songs it has not finished, and the scan of each
    rec.send({ scan: k, gen });
    return true;
  }
  // The final piece of a scan that the worker was asked for (even when the scan was let go since: the worker has no song left
  // all the same). With no song left a worker stops.
  finished(rec, part, gen) {
    if (rec.pending.get(part) !== gen) return; // a piece of a scan that it was not asked for last
    rec.pending.delete(part);
    if (!rec.pending.size) this.retire(rec);
  }
  retire(rec) { rec.stop(); this.workers = this.workers.filter(w => w !== rec); }
  // a worker that is let go: the songs it had not finished are asked for again, from the start, when they are wanted
  drop(rec) { for (const k of rec.pending.keys()) this.asked.delete(k); this.retire(rec); }
  stopAll() { for (const w of this.workers) w.stop(); this.workers = []; }
}
// Let go of the saved states of the tunes seen longest ago until all fit in limit bytes. keep (the tune on screen) stays.
function trimSaved(owners, keep, limit) {
  const others = owners.filter(o => o && o !== keep && o.saved).sort((a, b) => a.savedUsed - b.savedUsed);
  let total = (keep.saved ? keep.saved.bytes() : 0) + others.reduce((n, o) => n + o.saved.bytes(), 0);
  while (total > limit && others.length) { const o = others.shift(); total -= o.saved.bytes(); o.saved = null; }
}
// run a stepped generator, with the progress that it yields (0 to 1) mapped into lo to hi
function* scaled(steps, lo, hi) { for (const f of steps) yield lo + (hi - lo) * f; }
class Tune {
  constructor(bytes, sampleRate = 48000, model, clock) {
    this.sid = parseSid(bytes);
    this.mem = this.sid.mem; this.pristine = this.mem.slice();
    // the chip and clock the header asks for, unless a reader knows better
    this.chip = new SID(sampleRate, 4, model || this.sid.model, clock || (this.sid.ntsc ? NTSC_CLOCK : PAL_CLOCK));
    this.frameCycles = callCycles(this.sid, Math.max(0, this.sid.start - 1));
    const chip = this.chip, mem = this.mem;
    this.bus = { mem, read: a => (a & 0xFC00) === 0xD400 ? chip.read(a & 0x1F) : mem[a],
      write: (a, v) => { if ((a & 0xFC00) === 0xD400) chip.write(a & 0x1F, v); else mem[a] = v; } };
    this.cpu = new CPU(this.bus);
    this.patCache = new Map(); this.live = [null, null, null]; this.frame = 0;
    this.blockName = "Pattern"; this.rebuilt = false;
  }
  isTranspose(b) { return false; } // an order-list entry that transposes instead of naming a pattern
  // an instrument as the player stores it: { source, rows: [[field, value, meaning]] }, or null when the reader does not know
  insSetup(k, ins) { return null; }
  seek(frame) { for (const _ of this.seekSteps(frame)); }
  // The same, as a generator that gives up the thread about every sliceMs (as runSilentSteps does)
  *seekSteps(frame) {
    const parts = this.rip.parts; let k = 0;
    while (k < parts.length - 1 && parts[k + 1].start <= frame) k++;
    this.seekPart(k);
    const from = this.frame; // each step gives up the thread with the share of the way that is done (0 to 1)
    for (let t0 = performance.now(); this.frame < frame;) {
      this.step();
      if (performance.now() - t0 >= this.sliceMs) { yield (this.frame - from) / Math.max(1, frame - from); t0 = performance.now(); }
    }
    const regs = this.chip.reg.slice(); this.chip.reset();
    for (let r = 0; r < 25; r++) this.chip.write(r, regs[r]);
  }
  // Like seek, but the chip also holds the sound of that point: a note that sounds there goes on
  // instead of starting again. The player and the chip run silently from a lead before the frame. The lead
  // doubles from about 2 s until the chip at the frame is the same as with the shorter lead (the same envelopes,
  // and the same phase on voices that use sync or ring modulation). It stops at a lead of `longest` seconds. A lead
  // that reaches the part start is exact. With a saved state it runs from that state. It returns the calls it ran.
  seekWarm(frame, seconds = 2, longest = 16) { let r; for (const it = this.seekWarmSteps(frame, seconds, longest); !(r = it.next()).done;); return r.value; }
  // The saved state to start a jump from, or null when there is none that can be trusted. A state that is not what
  // restore() needs (it came from another tune or sample rate, or it is damaged) is not used, and a damaged part is let go.
  savedState(k, frame) {
    const saved = this.saved, p = this.rip.parts[k];
    if (!saved || saved.count !== this.rip.parts.length || saved.rate !== this.chip.fs / this.chip.os) return null;
    let x = null;
    try {
      const at = saved.nearest(k, frame);
      if (at < 0) return null;
      x = saved.state(k, at);
      if (this.fits(x, k, frame)) return x;
    } catch (e) { /* damaged in a way that fits() could not look at */ }
    if (typeof console !== "undefined") console.warn("A saved state is not good for a jump: it is not used (part " + k + ")");
    saved.begin(k); // the part is scanned again when it is wanted
    return null;
  }
  // whether a saved state of part k is what restore() needs for a jump to the frame (a player can ask for more)
  fits(x, k, frame) {
    const p = this.rip.parts[k];
    return !!(x && x.mem && x.mem.length === 65536 && x.frame >= p.start && x.frame <= frame && x.frame < p.start + p.frames &&
      (x.k === k || x.k === undefined && this.k === undefined) && Number.isFinite(x.left) &&
      Array.isArray(x.cpu) && x.cpu.length === 11 && Array.isArray(x.live) &&
      x.chip && Array.isArray(x.chip.v) && x.chip.v.length === 3 && x.chip.reg && x.chip.reg.length === 32 && Number.isFinite(x.chip.frac));
  }
  // The same, as a generator that gives up the thread about every sliceMs, so a page can stop it between two steps
  *seekWarmSteps(frame, seconds = 2, longest = 16) {
    const parts = this.rip.parts; let k = 0;
    frame = Math.max(parts[0].start, Math.min(frame, this.rip.total - 1));
    while (k < parts.length - 1 && parts[k + 1].start <= frame) k++;
    const room = frame - parts[k].start, x = this.savedState(k, frame);
    if (x) { // the scan found the state near this frame: restore the closest one before it
      this.restore(x);
      yield* this.runSilentSteps(frame, { keep: true, fast: true });
      return frame - x.frame;
    }
    // The lead-in does not know how many passes it needs, and each pass fills half of what is left of the progress.
    let pass = 0, lead = Math.round(seconds * this.chip.clock / (parts[k].frameCycles || this.frameCycles)), prev = null; // the call rate of this part
    for (;;) {
      lead = Math.min(lead, room);
      const lo = 1 - 2 ** -pass, hi = 1 - 2 ** -(pass + 1), mid = lo + (hi - lo) * 0.1; // the way to the lead is a tenth of a pass
      yield* scaled(this.seekSteps(frame - lead), lo, mid);
      yield* scaled(this.runSilentSteps(frame, { fast: true }), mid, hi);
      pass++;
      const now = chipTrace(this.chip);
      if (lead >= room || prev && sameChip(prev, now) || lead >= longest * this.chip.clock / this.frameCycles) return lead; // a lead of 16 s is the most a jump waits for
      prev = now; lead *= 2;
    }
  }
  // everything that the player and the chip carry from one call to the next
  capture() {
    return { frame: this.frame, k: this.k, left: this.left || 0, mem: this.mem.slice(), live: this.live.map(l => l && { ...l }),
      cpu: this.cpu.save(), chip: this.chip.save() };
  }
  restore(s) {
    this.frame = s.frame; if (s.k !== undefined) this.k = s.k;
    this.mem.set(s.mem); this.live = s.live.map(l => l && { ...l });
    this.cpu.load(s.cpu); this.chip.load(s.chip); this.left = s.left;
  }
  // Run the tune silently from the start of each part, and keep its state every few seconds in this.saved
  // (a SavedStates). A jump then starts at the closest state before it. It gives up the thread after
  // each sliceMs of work, so a caller can run it in small steps: for (const _ of tune.scan()) ...
  // The parts go from `first` on, and then round to the ones before it
  *scan(seconds = 10, first = 0) {
    const n = this.rip.parts.length;
    for (let j = 0; j < n; j++) yield* this.scanPart((first + j) % n, seconds);
  }
  // One part
  *scanPart(k, seconds = 10) {
    const rate = this.chip.fs / this.chip.os, p = this.rip.parts[k], end = p.start + p.frames - 1;
    if (!this.saved || this.saved.rate !== rate) this.saved = new SavedStates(this.rip.parts.length, rate); // states of another rate are no use
    const saved = this.saved;
    saved.begin(k);
    this.seek(p.start); this.left = 0; this.chip.frac = 0;
    saved.reach(k, p.start);
    const every = Math.round(seconds * this.chip.clock / this.frameCycles); // calls, at the rate of this part
    let next = p.start;
    while (this.frame < end) {
      if (this.frame >= next) { saved.add(k, this.capture()); next += every; }
      if (next >= end) break; // no state is kept after the last one, and a run to the end would be for nothing
      for (const f of this.runSilentSteps(Math.min(next, end), { keep: true, fast: true })) { saved.reach(k, this.frame); yield f; }
      saved.reach(k, this.frame);
    }
    saved.finish(k); // from here on a jump can use any state of the part, and not only up to where the scan has got
  }
  // play until the frame, and throw the audio away
  // The time left over from the last call (a part of a sample) goes on to the next call, so
  // runs of any length give the same chip. A new run starts at zero, unless keep is true.
  runSilent(frame, options) { for (const _ of this.runSilentSteps(frame, options)); }
  // keep: go on from the time left over by the last run. fast: leave out the output stage, except for the last 0.6 s
  // before the frame (see SID.advance)
  *runSilentSteps(frame, { keep = false, fast = false } = {}) {
    let t0 = performance.now();
    const chip = this.chip, buf = new Float32Array(1024);
    if (!keep) { this.left = 0; chip.frac = 0; }
    let left = this.left || 0;
    const warm = Math.round(0.6 * chip.clock / this.frameCycles), from = this.frame; // calls
    while (this.frame < frame) {
      const light = fast && frame - this.frame > warm, sr = chip.fs / chip.os; // the rate can change while a page starts its audio
      this.step(); left += sr * (this.nextCycles || this.frameCycles) / chip.clock;
      while (left > 0) {
        const m = Math.min(buf.length, Math.max(1, Math.ceil(left)));
        if (light) chip.advance(m); else chip.render(buf, 0, m);
        left -= m;
      }
      if (performance.now() - t0 >= this.sliceMs) { this.left = left; yield (this.frame - from) / Math.max(1, frame - from); t0 = performance.now(); }
    }
    this.left = left;
  }
  pattern(ptr) {
    let p = this.patCache.get(ptr);
    if (!p) { p = this.decode(this.pristine, ptr); this.patCache.set(ptr, p); }
    return p;
  }
  patternNumber(k, j, ptr) {
    const v = this.rip.parts[k].voices[j], n = this.rip.parts[k].patterns || 0, m = this.pristine;
    for (let i = 0; i < n; i++) if ((m[v.ptrLo + i] | m[v.ptrHi + i] << 8) === ptr) return i;
    return -1;
  }
  patternPtr(k, j, num) {
    const v = this.rip.parts[k].voices[j], m = this.pristine;
    return m[v.ptrLo + num] | m[v.ptrHi + num] << 8;
  }
  chipState() {
    const c = this.chip;
    return { sid: c.v.map(v => ({ ctrl: v.ctrl, env: v.env, freq: v.freq, pw: v.pw, ad: v.ad, sr: v.sr })), fc: c.fc, res: c.res, route: c.route, mode: c.mode, vol: c.vol };
  }
  // instruments a part uses, with how often each voice plays them and the notes (transposed)
  usage(k) {
    const p = this.rip.parts[k], out = new Map();
    p.voices.forEach((v, j) => {
      let tr = 0, cur = this.firstIns ? this.firstIns(j) : -1;
      for (const b of v.list) {
        if (b >= 0x80) { tr = b & 0x7F; continue; }
        for (const e of this.pattern(this.patternPtr(k, j, b)).events) {
          if (e.ins >= 0) cur = e.ins;
          if (e.kind === "note" && cur >= 0) {
            let u = out.get(cur);
            if (!u) out.set(cur, u = { ins: cur, uses: [0, 0, 0], notes: [[], [], []] });
            u.uses[j]++; u.notes[j].push(e.note + tr);
          }
        }
      }
    });
    return [...out.values()].sort((a, b) => a.ins - b.ins);
  }
  // a newer key press for a voice replaces the ones still waiting
  jamPush(a) {
    const q = this.jam.queue;
    for (let i = q.length - 1; i >= 0; i--)
      if (q[i].j === a.j && !q[i].clean && (a.on || !q[i].on)) q.splice(i, 1);
    q.push(a);
  }
  jamSnapshot() { return { jam: true, part: this.jam.k, frame: this.frame, ...this.chipState(), speed: 0 }; }
}

// ---------------------------------------------------------------- Dane's player (Tour De Force)
class DanePlayer extends Tune {
  constructor(bytes, sampleRate) {
    super(bytes, sampleRate);
    this.kind = "dane"; this.partName = "Part"; this.usesFilter = true; this.playerName = "Dane's own player";
    this.rip = analyzeRip(this.sid);
    const mem = this.mem;
    // order lists end at $00 (player) or $FF (editor end mark, the stripped player never reaches it)
    for (const p of this.rip.parts) for (const v of p.voices) { v.list = []; for (let i = 0; i < 256; i++) { const b = mem[v.order + i]; if (!b || b === 0xFF) break; v.list.push(b); } }
    this.rip.parts.forEach((p, k) => p.voices.forEach((v, j) => { this.cpu.hooks[v.trigger] = k * 3 + j; }));
    this.cpu.onHook = id => {
      const p = this.rip.parts[(id / 3) | 0], v = p.voices[id % 3];
      this.live[id % 3] = { ptr: mem[v.ptrOp] | mem[v.ptrOp + 1] << 8, off: mem[v.pos] };
    };
    this.seekPart(0);
  }
  decode(mem, ptr) { return decodePattern(mem, ptr); }
  isTranspose(b) { return b >= 0x80; }
  part() { return this.rip.wrap ? this.mem[this.rip.wrap.idx] % this.rip.parts.length : 0; }
  restart() {
    this.mem.set(this.pristine); this.chip.reset();
    this.cpu.call(this.sid.init, 0); this.live = [null, null, null]; this.frame = 0;
  }
  seekPart(k) {
    this.restart();
    const w = this.rip.wrap;
    if (w && k > 0) {
      const p = this.rip.parts[k];
      this.mem[w.idx] = k; this.mem[w.jsrLo] = p.play & 0xFF; this.mem[w.jsrLo + 1] = p.play >> 8;
      this.mem[0x100] = 0; this.mem[0x101] = 0;
    }
    this.frame = this.rip.parts[k].start;
  }
  step() {
    const before = this.part();
    this.cpu.call(this.sid.play);
    const after = this.part();
    if (after !== before) this.live = [null, null, null];
    this.frame = after === 0 && before !== 0 ? 0 : this.frame + 1;
  }
  // state of what was just played, for the view
  snapshot() {
    const mem = this.mem, k = this.part(), p = this.rip.parts[k];
    const voices = p.voices.map((v, j) => {
      const live = this.live[j];
      const ptr = live ? live.ptr : mem[v.ptrOp] | mem[v.ptrOp + 1] << 8;
      const pat = this.pattern(ptr);
      let row = -1;
      if (live) { const e = pat.events.find(e => e.off === live.off); if (e) row = rowIn(e, mem[v.durCtr]); }
      return { ptr, row, ordPos: mem[v.ordPos], trans: v.transOp ? mem[v.transOp] : 0 };
    });
    const sp = p.speedOp ? mem[p.speedOp] : 0;
    return { part: k, frame: this.frame, inPart: mem[0x100] | mem[0x101] << 8, voices, ...this.chipState(),
      rowFrames: p.speedOp ? [sp + 1, (sp ^ p.swing) + 1].sort((a, b) => b - a) : [] };
  }

  // ---- instrument mode: the tune's own player plays one-note scratch patterns.
  // Each voice's order list is pointed at its own scratch pattern at $0300; the tick counter is
  // held so the player only ticks when a note is sent: prefetch (hard restart) 2 frames before the trigger
  jamStart(k) {
    const p = this.rip.parts[k], m = this.mem;
    this.seek(p.start + (p.frames >> 1)); // filter programs mid-song
    p.voices.forEach((v, i) => {
      const at = 0x300 + i * 16, n = i + 1;
      m.set([0x80, 0x00, 0x7F], at);
      m[v.ptrLo + n] = at & 0xFF; m[v.ptrHi + n] = at >> 8;
      m[v.order] = n; m[v.order + 1] = n; // a second entry so no build ever wraps or loops the order list
      m[v.ordPos] = 0; m[v.pos] = 0; m[v.durCtr] = 0;
      if (v.transOp) m[v.transOp] = 0;
    });
    this.jam = { k, queue: [{ j: 0, on: false, clean: true, bytes: [0x80, 0x00, 0x7F] }], on: [false, false, false], busy: 0, bypass: false, cur: null };
  }
  jamNoteOn(j, note, ins, legato) { this.jamPush({ j, on: true, bytes: [0xA0 | ins, legato ? 0x90 : 0x80, note, 0x7F] }); }
  jamNoteOff(j) { this.jamPush({ j, on: false, bytes: [0x80, 0x00, 0x7F] }); }
  // every tick moves all three voices on by a row, so each one is sent back to the top of its
  // scratch pattern; otherwise the voices not being played run off its end into the song's patterns
  jamStep() {
    const J = this.jam, p = this.rip.parts[J.k], m = this.mem;
    if (!J.busy && J.queue.length) {
      const a = J.cur = J.queue.shift();
      J.on[a.j] = a.on;
      p.voices.forEach((v, i) => {
        // $7E holds a sounding voice; $00 keeps a silent one released ($7E would open its gate again)
        m.set(i === a.j ? a.bytes : [0x80, J.on[i] ? 0x7E : 0x00, 0x7F], 0x300 + i * 16);
        m[v.pos] = 0; m[v.durCtr] = 0; m[v.ordPos] = 0;
      });
      m[p.counter] = 3; J.busy = 3;
    } else if (!J.busy) m[p.counter] = 5;
    this.cpu.call(p.play);
    if (J.bypass) this.chip.write(23, this.chip.reg[23] & 0xF0);
    if (J.busy && --J.busy === 0 && J.cur.clean)
      for (const v of this.chip.v) { v.env = 0; v.hold = true; v.state = RELEASE; }
    this.frame++;
  }
}

// ---------------------------------------------------------------- Rob Hubbard's player (Commando, Monty on the Run...)
// Track lists of pattern numbers end in $FF (loop) or $FE (stop). A pattern is a run of notes:
//   byte 1  length in ticks - 1 (bits 0-4), $20 no release (tied into the next note), $40 rest (gate off,
//           nothing else follows), $80 an instrument (< $80) or portamento (>= $80) byte follows
//   then    the pitch, an index into the frequency table (C-0 = 0)
// and $FF ends it. Instruments are 8 bytes: pulse width lo/hi, waveform, AD, SR, vibrato, pulse speed, effects.
const HUB = {
  // play: the tick counter, then per voice the track pointer into zero page and the length left
  main: /\xCE([\s\S]{2})\x10[\s\S]\xAD([\s\S]{2})\x8D\1\xBD[\s\S]{2}\x8D[\s\S]{2}\xA8\xAD\1\xCD\2\xD0[\s\S]\xBD([\s\S]{2})\x85([\s\S])\xBD([\s\S]{2})\x85[\s\S]\xDE([\s\S]{2})\x30/,
  // new note: pattern pointer from the pattern tables, portamento cleared, then LDY pattern position (the hook)
  fetch: /\xA8\xB9([\s\S]{2})\x85([\s\S])\xB9([\s\S]{2})\x85[\s\S]\xA9\x00\x9D([\s\S]{2})\xBC([\s\S]{2})/,
  track: /\xBC([\s\S]{2})\xB1[\s\S]\xC9\xFF\xF0[\s\S]\xC9\xFE/,
  control: /\xEE[\s\S]{2}\x2C([\s\S]{2})\x30[\s\S]\x50/,
  ins: /\x0A\x0A\x0A\xAA\xBD([\s\S]{2})/,
  init: /\xBD([\s\S]{2})\x8D([\s\S]{2})[\s\S]{0,12}\xBD([\s\S]{2})\x99([\s\S]{2})/,
};
function analyzeHubbard(sid) {
  const mem = sid.mem, s = bin(mem), code = s.slice(0, sid.end);
  const at = re => { const m = re.exec(code); return m && m.slice(1).map(x => x.length === 2 ? w16(x, 0) : x.charCodeAt(0)); };
  const main = at(HUB.main), fetch = at(HUB.fetch), track = at(HUB.track), control = at(HUB.control), ins = at(HUB.ins), init = at(HUB.init);
  if (!main || !fetch || !track || !control || !ins || !init) return null;
  const [cnt, rs, trkLo, , trkHi, len] = main, [patLo, , patHi, porta, patPos] = fetch;
  if (init[1] !== rs || init[3] !== trkLo || trkHi !== trkLo + 3) return null;
  const h = { cnt, rs, trkLo, trkHi, len, patLo, patHi, porta, patPos, trkPos: track[0], ctl: control[0],
    insBase: ins[0] - 2, speeds: init[0], songTab: init[2], zp: fetch[1], hook: HUB.fetch.exec(code).index + 16 };
  // instrument number: STA porta,X / JMP / STA instr,X
  const im = new RegExp("\\x9D" + esc(porta) + "\\x4C[\\s\\S]{2}\\x9D([\\s\\S]{2})").exec(code);
  if (!im) return null;
  h.instr = w16(im[1], 0);
  // the HVSC wrapper sends subtunes below CMP #n to the music and the rest to the sound effects
  const wrap = /^\xC9([\s\S])\xB0/.exec(s.slice(sid.init, sid.init + 3));
  const songs = wrap ? wrap[1].charCodeAt(0) : sid.songs;
  const patterns = patHi > patLo && patHi - patLo < 128 ? patHi - patLo : 0;
  const parts = []; let start = 0;
  for (let song = 0; song < songs; song++) {
    const speed = mem[h.speeds + song], voices = [];
    let ticks = 0, stops = false;
    for (let j = 0; j < 3; j++) {
      const t = mem[h.songTab + song * 6 + j] | mem[h.songTab + song * 6 + 3 + j] << 8, list = [];
      for (let i = 0; i < 256; i++) { const b = mem[t + i]; if (b >= 0xFE) { stops = stops || b === 0xFE; break; } list.push(b); }
      const n = list.reduce((a, b) => a + decodeHubbard(mem, mem[patLo + b] | mem[patHi + b] << 8).len, 0);
      ticks = Math.max(ticks, n);
      voices.push({ list, track: t, ptrLo: patLo, ptrHi: patHi });
    }
    // one pass through the longest track; a song that stops gets 2 s for its last notes to ring out
    const frames = ticks * (speed + 1) + (stops ? 100 : 0);
    parts.push({ song, speed, voices, patterns, frames, start, stops, play: sid.play });
    start += frames;
  }
  return { kind: "hubbard", parts, total: start, h };
}
function decodeHubbard(mem, ptr) {
  const events = []; let i = 0, tick = 0, tie = false;
  const rd = () => mem[(ptr + i++) & 0xFFFF];
  while (i < 256) {
    const b = mem[(ptr + i) & 0xFFFF];
    if (b === 0xFF) break;
    const e = { off: i, d: b & 0x1F, ins: -1, cmd: -1, leg: false, tick, tie: !!(b & 0x20) };
    i++;
    if (b & 0x40) { e.kind = "off"; e.note = 0; tie = false; }
    else {
      if (b & 0x80) { const x = rd(); if (x & 0x80) e.cmd = x; else e.ins = x; }
      e.kind = "note"; e.note = rd(); e.leg = tie; tie = e.tie;
    }
    events.push(e); tick += e.d + 1;
  }
  return rowsOf(ptr, events, tick);
}

class HubbardPlayer extends Tune {
  constructor(bytes, sampleRate, rip) {
    super(bytes, sampleRate);
    this.kind = "hubbard"; this.partName = "Tune"; this.usesFilter = false; this.playerName = "Rob Hubbard's player";
    this.rip = rip || analyzeHubbard(this.sid);
    if (!this.rip) throw new Error("not a Rob Hubbard player");
    const h = this.rip.h, mem = this.mem;
    this.cpu.hooks[h.hook] = 0;
    this.cpu.onHook = () => {
      const x = this.cpu.x;
      this.live[x] = { ptr: mem[h.zp] | mem[h.zp + 1] << 8, off: mem[h.patPos + x], ord: mem[h.trkPos + x] };
    };
    this.seekPart(0);
  }
  decode(mem, ptr) { return decodeHubbard(mem, ptr); }
  firstIns(j) { return this.pristine[this.rip.h.instr + j]; }
  // 8 bytes: pulse width lo/hi, waveform, AD, SR, vibrato depth, pulse speed, effects. The effect bits are the
  // ones the play routine tests (Commando $52FA-$538F, the same code in Monty on the Run)
  insSetup(k, ins) {
    const a = this.rip.h.insBase + ins * 8, b = [...this.pristine.subarray(a, a + 8)], x = n => "$" + feilHex(n, 2);
    const fx = [[1, "drum: the pitch drops a step every frame and the gate goes off"], [2, "skydive: the pitch climbs every other frame"],
      [4, "octave: every other frame plays an octave up"], [8, "pulse sweep kept in the instrument: the speed is added to its own pulse width, so the sweep carries on into the next note"]];
    return { source: `Hubbard's instrument table, 8 bytes at $${feilHex(a, 4)}`, bytes: b, rows: [
      ["Pulse width", "$" + feilHex((b[1] << 8 | b[0]) & 0xFFF, 3), "where the pulse starts"],
      ["Waveform", x(b[2]), "written with the gate when the note starts"],
      ["Attack/decay", x(b[3]), ""], ["Sustain/release", x(b[4]), ""],
      ["Vibrato", x(b[5]), b[5] ? "depth" : "none"],
      ["Pulse speed", x(b[6]), b[6] ? "added to the pulse width as it sweeps" : "no sweep"],
      ["Effects", x(b[7]), fx.filter(([m]) => b[7] & m).map(([, t]) => t).join("; ") || "none"]] };
  }
  part() { return this.k; }
  seekPart(k, keepChip) {
    this.mem.set(this.pristine); if (!keepChip) this.chip.reset();
    this.cpu.call(this.sid.init, this.rip.parts[k].song);
    this.k = k; this.live = [null, null, null]; this.frame = this.rip.parts[k].start;
  }
  // the subtunes play one after another, like Tour De Force's parts
  step() {
    this.cpu.call(this.sid.play);
    this.frame++;
    const p = this.rip.parts[this.k];
    if (this.frame >= p.start + p.frames) {
      const k = (this.k + 1) % this.rip.parts.length;
      this.seekPart(k, true);
    }
  }
  snapshot() {
    const h = this.rip.h, m = this.mem, k = this.k, p = this.rip.parts[k];
    const voices = p.voices.map((v, j) => {
      const live = this.live[j];
      const ptr = live ? live.ptr : this.patternPtr(k, j, v.list[0]);
      let row = -1;
      if (live) { const e = this.pattern(ptr).events.find(e => e.off === live.off); if (e) row = rowIn(e, m[h.len + j]); }
      return { ptr, row, ordPos: live ? live.ord : 0, trans: 0 };
    });
    return { part: k, frame: this.frame, inPart: this.frame - p.start, voices, ...this.chipState(), rowFrames: [m[h.rs] + 1] };
  }

  // ---- instrument mode: patterns 0-2 become one scratch pattern per voice, each voice's track plays
  // only its own. Ticks run at the song's speed, so drums and the other effects that follow a note's
  // length play out as in the song; a held note is kept from running out, an idle voice from moving on.
  jamStart(k) {
    const p = this.rip.parts[k], h = this.rip.h, m = this.mem;
    this.seekPart(k);
    m[h.ctl] = 0; // already started: the player's own first call would fetch the song's first notes
    p.voices.forEach((v, i) => {
      const pat = 0x300 + i * 16, trk = 0x340 + i * 4;
      m.set([0x40, 0xFF], pat);
      m[h.patLo + i] = pat & 0xFF; m[h.patHi + i] = pat >> 8;
      m.set([i, 0xFF], trk);
      m[h.trkLo + i] = trk & 0xFF; m[h.trkHi + i] = trk >> 8;
      m[h.trkPos + i] = 0; m[h.patPos + i] = 0; m[h.len + i] = 0x40;
    });
    // hr: the calls since the last hard restart of each voice, or -1 while the voice has its instrument's envelope
    this.jam = { k, queue: [], on: [false, false, false], busy: 0, bypass: false, cur: null, hr: [-1, -1, -1] };
  }
  // The songs end a note with a hard restart: the player closes the gate and writes 0 to attack/decay and
  // sustain/release (Commando $517C-$5198). The SID can hold back an attack until its rate counter wraps
  // (the ADSR delay, up to 0x8000 cycles). With release 0, the counter stays low, so the next attack starts
  // at once. A drum opens the gate for one call only: without a hard restart, the attack can come too late.
  // The songs know when the next note comes. A key does not, so the hard restart starts when the release of
  // the last note ends. A drum key pressed before that gets its hard restart in the last call of the rest
  // that a held key plays first, or waits 1 call (2 on a fast player) for it: its gate opens in the call
  // after the note starts, and the counter wraps before the gate closes. Other instruments get no hard
  // restart before a note. Their gate stays open, so they sound after the ADSR delay, and the last note
  // goes on sounding until the new one starts.
  hardRestart(j) { this.chip.write(j * 7 + 5, 0); this.chip.write(j * 7 + 6, 0); this.jam.hr[j] = 0; }
  isDrum(a) { return a.on && this.pristine[this.rip.h.insBase + a.bytes[1] * 8 + 7] & 1; }
  // instrument follows, no release, the longest note; a new key that is not legato first rests for a
  // row, the way the songs release a note in its last tick before the next one. A drum is never legato:
  // it closes its own gate after one call, so each key opens the gate again.
  jamNoteOn(j, note, ins, legato) { this.jamPush({ j, on: true, legato, bytes: [0xBF, ins, note, 0xFF] }); }
  jamNoteOff(j) { this.jamPush({ j, on: false, bytes: [0x40, 0xFF] }); }
  jamStep() {
    const J = this.jam, h = this.rip.h, m = this.mem;
    for (let i = 0; i < 3; i++) {
      const left = m[h.len + i];
      if (!J.on[i]) m[h.len + i] = 0x40; else if (left < 2 || left > 0x7F) m[h.len + i] = 16;
      if (J.hr[i] >= 0) J.hr[i]++;
      else if (!J.on[i] && this.chip.v[i].env === 0) this.hardRestart(i); // the release has ended
    }
    if (!J.busy && J.queue.length) {
      const a = J.queue[0], drum = this.isDrum(a);
      let bytes = null;
      if (a.on && J.on[a.j] && (!a.legato || drum)) { bytes = [0x40, 0xFF]; J.on[a.j] = false; } // the rest; the note waits a row
      else if (drum && !J.on[a.j] && J.hr[a.j] < Math.ceil(0x8000 / this.frameCycles) - 1) { if (J.hr[a.j] < 0) this.hardRestart(a.j); } // the drum waits
      else { J.queue.shift(); J.cur = a; bytes = a.bytes; J.on[a.j] = a.on; if (a.on) J.hr[a.j] = -1; }
      if (bytes) {
        m.set(bytes, 0x300 + a.j * 16);
        m[h.trkPos + a.j] = 0; m[h.patPos + a.j] = 0; m[h.len + a.j] = 0;
        m[h.cnt] = 0; // tick in this frame
        J.busy = m[h.rs] + 1;
      }
    }
    this.cpu.call(this.sid.play);
    // the last call of a row before a drum: after the player, which writes the instrument's envelope for a rest
    const next = J.queue[0];
    if (J.busy === 1 && next && !J.on[next.j] && J.hr[next.j] < 0 && this.isDrum(next)) this.hardRestart(next.j);
    if (J.busy) J.busy--;
    this.frame++;
  }
}

// ---------------------------------------------------------------- Georg Feil's Synth player (Synth Sample)
// The HVSC wrapper unpacks the player to $E000 and the music to $A000. Each voice
// reads a byte stream with inline SID settings, counted jumps, phrase calls and returns.
// $00/$01 carry a little-endian SID frequency ($FFFE = wait) and a duration in CIA ticks.
const FEIL = {
  fetch: 0xE4BA, timed: 0xE523, position: 0xEA9C, state: 0xEA9E, advance: 0xEA9F, duration: 0xEAA2,
  active: 0x02DB, glide: 0xEB35, volume: 0xEB4A, scratch: 0x0300, blockRows: 32, tail: 60,
};
const FEIL_COMMANDS = [
  "", "", "Gap", "ADSR", "Waveform", "Pitch sweep", "Filter", "Pulse width", "Repeat",
  "Volume", "Phrase call", "Gate off", "Return / end", "Glide rate", "Vibrato", "Tune jump", "Oscillator reset",
];
const FEIL_SETTINGS = { 3: 3, 4: 2, 6: 8, 7: 10, 9: 6, 14: 5 };
// Display subdivisions measured from recurring note onsets in each subtune.
const FEIL_GRID_TICKS = [10.5, 6, 8, 12, 5, 10, 5, 8, 6.5];
const wordAt = (mem, addr) => mem[addr] | mem[addr + 1] << 8;
const feilHex = (value, width) => value.toString(16).toUpperCase().padStart(width, "0");

class FeilPlayer extends Tune {
  constructor(bytes, sampleRate) {
    super(bytes, sampleRate); // the header: NTSC, 6581, every subtune on the CIA timer
    this.kind = "feil"; this.partName = "Tune"; this.usesFilter = true; this.playerName = "Georg Feil's Synth player"; this.blockName = "Block";
    this.blocks = [];
    const parts = [];
    let total = 0;
    for (let song = 0; song < this.sid.songs; song++) {
      const part = this.indexSong(song, total);
      parts.push(part);
      total += part.frames;
    }
    this.rip = { parts, total };
    this.seekPart(0);
  }
  initSong(song) {
    this.mem.set(this.pristine);
    this.chip.reset();
    this.cpu.call(this.sid.init, song);
  }
  indexSong(song, start) {
    this.initSong(song);
    const { mem, cpu } = this;
    const tracks = Array.from({ length: 3 }, () => ({ events: [], settings: [], notes: [], sounding: null }));
    const patches = new Map();
    let filter = [], frame = 0;
    cpu.hooks[FEIL.fetch] = 0;
    cpu.hooks[FEIL.timed] = 1;
    cpu.onHook = timed => {
      const addr = wordAt(mem, 0x9E), op = mem[addr];
      if (!timed && op < 2) return; // the doubling logic can defer this fetch
      const voice = cpu.x / 7, track = tracks[voice], { events } = track;
      let row = events[events.length - 1];
      if (!row || row.time !== frame) {
        row = { time: frame, kind: "command", note: 0, ins: -1, cmd: -1, leg: false, details: [] };
        events.push(row);
      }
      if (!timed) {
        row.cmd = op;
        const length = FEIL_SETTINGS[op];
        if (length) {
          const bytes = Array.from(mem.subarray(addr, addr + length));
          if (op === 6) filter = bytes; else track.settings[op] = bytes;
        }
        row.details.push(`$${feilHex(addr, 4)} · ${FEIL_COMMANDS[op] || "Command"} $${feilHex(op, 2)}`);
        return;
      }
      const freq = wordAt(mem, addr + 1), duration = mem[addr + 3];
      // Include the native frequency verbatim. The note name is its nearest semitone.
      if (freq === 0xFFFE) {
        const held = this.chip.v[voice].ctrl & 1;
        if (row.kind !== "note") row.kind = held ? "hold" : "off";
        row.details.push(`$${feilHex(addr, 4)} · ${held ? "Hold" : "Rest"} · ${duration} ticks`);
        return;
      }
      row.kind = "note";
      row.details.push(`$${feilHex(addr, 4)} · SID frequency $${feilHex(freq, 4)} · ${duration} ticks`);
      const commands = track.settings.filter(Boolean);
      const routed = !!(filter[2] & (1 << voice));
      const key = JSON.stringify([commands, filter, routed]);
      let patch = patches.get(key);
      if (!patch) {
        patch = { ins: patches.size, uses: [0, 0, 0], notes: [[], [], []], commands, filter, routed };
        patches.set(key, patch);
      }
      row.note = sidNote(freq, this.chip.clock);
      row.ins = patch.ins;
      row.leg = !!(mem[FEIL.glide + cpu.x] & 0x80);
      patch.uses[voice]++;
      patch.notes[voice].push(row.note);
    };
    // Let the original interpreter resolve nested calls, repeats and the first tune's
    // doubled voices. Every subtune in this rip stops by clearing $02DB.
    while (mem[FEIL.active] && frame < 36000) {
      cpu.call(this.sid.play);
      tracks.forEach((track, j) => {
        const event = track.events.at(-1);
        const onset = event?.time === frame && event.kind === "note";
        const gate = this.chip.v[j].ctrl & 1;
        if (track.sounding && (onset || !gate)) {
          track.sounding.end = frame;
          track.sounding = null;
        }
        if (onset) {
          const note = { event, end: frame };
          track.notes.push(note);
          if (gate) track.sounding = note;
        }
      });
      frame++;
    }
    cpu.hooks[FEIL.fetch] = cpu.hooks[FEIL.timed] = -1;
    cpu.onHook = null;
    if (mem[FEIL.active]) throw new Error("Synth Sample did not reach its stop command");
    const frames = frame + FEIL.tail;
    const voices = tracks.map(({ events, notes, sounding }) => {
      if (sounding) sounding.end = frames;
      const blocks = [];
      for (let i = 0; i < events.length; i += FEIL.blockRows) {
        const rows = events.slice(i, i + FEIL.blockRows);
        const ptr = this.blocks.length;
        this.blocks.push({ ptr, num: blocks.length, events: rows, rows, len: rows.length });
        blocks.push(ptr);
      }
      return { events, notes, blocks, list: blocks.map((_, i) => i) };
    });
    const grid = { origin: 60, step: FEIL_GRID_TICKS[song] };
    return { song, start, frames, play: this.sid.play, voices, grid, patches: [...patches.values()] };
  }
  timeGrid(k, snapped) {
    const part = this.rip.parts[k], { origin, step } = part.grid;
    const place = tick => snapped
      ? Math.min(part.frames, Math.max(0, origin + Math.round((tick - origin) / step) * step))
      : tick;
    return part.voices.map(v => v.notes.map(({ event, end }) => ({
      event, start: place(event.time), end: place(end), originalEnd: end,
    })));
  }
  timeRows(k, snapped) {
    const part = this.rip.parts[k], { origin, step } = part.grid;
    const notes = this.timeGrid(k, snapped);
    const boundaries = new Set([0, part.frames]);
    for (let t = origin + Math.ceil(-origin / step) * step; t < part.frames; t += step) {
      boundaries.add(snapped ? t : Math.round(t));
    }
    for (const voice of notes) for (const { start, end } of voice) {
      boundaries.add(start);
      boundaries.add(end);
    }
    const ticks = [...boundaries].sort((a, b) => a - b);
    const index = new Map(ticks.map((tick, row) => [tick, row]));
    const hold = { kind: "hold", leg: false, ins: -1, cmd: -1 };
    const release = { ...hold, kind: "off" };
    const voices = notes.map(voice => {
      const rows = new Array(ticks.length).fill(null);
      for (const { event, start, end, originalEnd } of voice) {
        const from = index.get(start), to = index.get(end);
        const original = `Tick ${event.time} → ${originalEnd}`;
        const placement = start === event.time && end === originalEnd ? "" : ` · shown at ${start} → ${end}`;
        const details = [original + placement, ...event.details];
        const onset = rows[from];
        if (onset?.kind === "note") {
          onset.extra++;
          onset.details.push(...details);
        } else {
          rows[from] = { ...event, cmd: -1, extra: 0, details };
        }
        rows.fill(hold, from + 1, to);
        if (to > from) rows[to] = release;
      }
      return { rows };
    });
    return { ticks, voices };
  }
  usage(k) { return this.rip.parts[k].patches; }
  // a patch is the inline settings in force when its notes start
  insSetup(k, ins) {
    const p = this.usage(k)[ins]; if (!p) return null;
    const row = b => [FEIL_COMMANDS[b[0]] || "Command", b.map(x => feilHex(x, 2)).join(" "), ""];
    return { source: "Settings in the voice's byte stream, in force when the note starts (command byte first)",
      rows: [...p.commands.map(row), ...(p.filter.length ? [[...row(p.filter).slice(0, 2), p.routed ? "this voice goes through the filter" : "this voice is not routed to it"]] : [])] };
  }
  pattern(ptr) { return this.blocks[ptr]; }
  patternNumber(k, j, ptr) { return this.blocks[ptr].num; }
  patternPtr(k, j, num) { return this.rip.parts[k].voices[j].blocks[num]; }
  part() { return this.k; }
  seekPart(k) {
    this.initSong(this.rip.parts[k].song);
    this.k = k; this.frame = this.rip.parts[k].start;
  }
  step() {
    this.cpu.call(this.sid.play);
    const part = this.rip.parts[this.k];
    if (++this.frame >= part.start + part.frames) this.seekPart((this.k + 1) % this.rip.parts.length);
  }
  snapshot() {
    const part = this.rip.parts[this.k], inPart = this.frame - part.start;
    const voices = part.voices.map(({ events, blocks }) => {
      // Find the last row processed by the player. Frame 1 is the state after the first call.
      let lo = 0, hi = events.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (events[mid].time < inPart) lo = mid + 1; else hi = mid;
      }
      const row = lo - 1, ordPos = Math.floor(Math.max(0, row) / FEIL.blockRows);
      return { ptr: blocks[ordPos], row: row < 0 ? -1 : row % FEIL.blockRows, ordPos, trans: 0 };
    });
    return { part: this.k, frame: this.frame, inPart, voices, ...this.chipState() };
  }

  // Audition inline settings by feeding the original player a one-note voice stream.
  jamStart(k) {
    this.seekPart(k);
    this.jam = { k, queue: [], on: [false, false, false], ins: [-1, -1, -1], bypass: false };
    for (let x = 0; x < 21; x += 7) this.mem[FEIL.state + x] = 0;
    this.mem[FEIL.volume] = 15;
    this.chip.write(24, 15);
  }
  jamNoteOn(j, note, ins, legato) { this.jamPush({ j, on: true, note, ins, legato }); }
  jamNoteOff(j) { this.jamPush({ j, on: false }); }
  jamStep() {
    const { jam, mem } = this;
    if (jam.queue.length) {
      const { j, on, note, ins, legato } = jam.queue[0];
      const tied = jam.on[j] && legato && jam.ins[j] === ins;
      const retrigger = on && jam.on[j] && !tied;
      const x = j * 7, addr = FEIL.scratch + j * 64;
      let bytes = [0x0B, 0x0C];
      if (!retrigger) jam.queue.shift();
      if (on && !retrigger) {
        const patch = this.usage(jam.k)[ins];
        const filter = patch.filter.slice();
        if (filter.length) filter[2] = (filter[2] & 0xF0) | (patch.routed ? 1 << j : 0);
        const freq = Math.min(0xFFFF, Math.round(SID_C0 / this.chip.clock * 2 ** (note / 12)));
        bytes = [1, freq & 0xFF, freq >> 8, 0xFF];
        if (!tied) {
          // A patch may have inherited the initial values for some settings.
          const settings = Object.fromEntries(patch.commands.map(command => [command[0], command]));
          settings[7] ||= [7, 0, 0, 0, 0, 0, 0, 0, 0, 0];
          settings[9] ||= [9, 15, 15, 0, 0, 0];
          settings[14] ||= [14, 0, 0, 0, 0];
          bytes = [0x10, ...filter, ...Object.values(settings).flat(), ...bytes];
        }
        jam.ins[j] = ins;
      }
      jam.on[j] = on && !retrigger;
      mem.set(bytes, addr);
      mem[FEIL.position + x] = (addr - 1) & 0xFF;
      mem[FEIL.position + x + 1] = (addr - 1) >> 8;
      mem[FEIL.advance + x] = 0;
      mem[FEIL.state + x] = 4;
    }
    for (let j = 0; j < 3; j++) if (jam.on[j]) mem[FEIL.duration + j * 7] = 0xFF;
    this.cpu.call(this.sid.play);
    this.chip.route = jam.bypass ? 0 : this.chip.reg[23] & 15;
    this.frame++;
  }
}

function readerFor(bytes, sampleRate) {
  const sid = parseSid(bytes);
  // This reader uses the exact zero-page and code addresses in the nine-tune HVSC rip.
  if (sid.init === 0x0BA0 && sid.play === 0x02E7 && sid.songs === 9 &&
      wordAt(sid.mem, sid.init + 10) === 0x49FE) return new FeilPlayer(bytes, sampleRate);
  const rip = analyzeHubbard(sid);
  if (rip) return new HubbardPlayer(bytes, sampleRate, rip);
  if (analyzeRip(sid).parts.some(p => p.voices.length)) return new DanePlayer(bytes, sampleRate);
  return null;
}
// rebuild.js defines RebuiltPlayer; it loads after this file
function openTune(bytes, sampleRate) {
  let reader = null;
  try { reader = readerFor(bytes, sampleRate); } catch (e) { reader = null; } // a variant the reader misreads
  if (reader) return reader;
  if (typeof RebuiltPlayer === "undefined") throw new Error("no reader knows this player");
  return new RebuiltPlayer(bytes, sampleRate);
}
Tune.prototype.sliceMs = 8; // how many ms a stepped run (seekSteps, runSilentSteps) works before it gives up the thread; tests set 0
const Player = DanePlayer;

if (typeof module !== "undefined") module.exports = { SavedStates, scanNeeded, startScan, playedNow, planWorker, ScanPool, trimSaved, chipTrace, sameChip, Player, DanePlayer, HubbardPlayer, FeilPlayer, Tune, openTune, readerFor, rowsOf, sidNote, callCycles, SID_C0, NTSC_CLOCK, SID, CPU, decodePattern, decodeHubbard, parseSid, analyzeRip, analyzeHubbard, FRAME_CYCLES, PAL_CLOCK };
