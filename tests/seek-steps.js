const path = require("path"), here = f => path.join(__dirname, "..", f);
// The parts of a jump that tests/seek-warm.js does not reach: the steps and a stop halfway, the ends of a part, the
// saved states as changes, the light run, and the edges of sameChip.
const { test } = require("node:test"), assert = require("node:assert"), fs = require("fs");
const { openTune, chipTrace, sameChip, SavedStates, trimSaved } = require(here("src/engine.js"));
const { RebuiltPlayer } = require(here("src/rebuild.js"));
const hash = x => require("crypto").createHash("md5").update(x).digest("hex");
const open = name => openTune(fs.readFileSync(here("tunes/" + name)), 48000);
// the output filter (dcx, dcy) is compared to 12 places: a light run leaves it about 1e-64 from a full run (see seek-warm.js)
const state = t => { const c = t.capture(); for (const f of ["dcx", "dcy"]) c.chip[f] = +c.chip[f].toFixed(12); return hash(JSON.stringify({ ...c, mem: hash(t.mem) })); };

test("a jump gives up the thread in steps, and a stop halfway puts the player back", () => {
  const t = open("Commando.sid"), p = t.rip.parts[0], target = p.start + Math.floor(p.frames * 0.9);
  t.seek(p.start + 300); t.runSilent(p.start + 400);
  t.sliceMs = 0; // give up the thread at every step, so that the count of steps does not depend on the speed of the machine
  const before = t.capture(), at = state(t);
  const it = t.seekWarmSteps(target); let steps = 0;
  while (steps < 3 && !it.next().done) steps++;
  assert.equal(steps, 3, "the jump has more than three steps");
  assert.notEqual(state(t), at, "it is on its way");
  t.restore(before); // what the page does when you stop it
  assert.equal(state(t), at, "back where it was");
  assert.deepEqual(t.chip.save(), before.chip, "the chip too");
});

test("a jump to the first and the last call of a part", () => {
  const t = open("Commando.sid"), p = t.rip.parts[1], last = p.start + p.frames - 1;
  // the player (memory, cpu, frame) and the sound of the chip: a lead-in does not keep the phase of a silent voice
  const sound = () => { const c = t.capture(); return [hash(JSON.stringify({ f: c.frame, k: c.k, cpu: c.cpu, mem: hash(t.mem) })), chipTrace(t.chip)]; };
  for (const target of [p.start, last]) {
    t.saved = null; t.seek(p.start); t.runSilent(target); const [player, chip] = sound();
    t.seek(p.start + 50); t.seekWarm(target, 2, Infinity);
    assert.equal(t.frame, target);
    const [player2, chip2] = sound();
    assert.equal(player2, player, `player, frame ${target}`);
    assert.ok(sameChip(chip, chip2), `chip, frame ${target}`);
  }
  t.saved = null; t.seek(p.start); t.seekWarm(p.start); // the first call of the part: no lead at all
  assert.equal(t.seekWarm(p.start), 0);
});

test("saved states kept as changes give back the memory of a full run", () => {
  const t = open("Commando.sid"), k = 0, p = t.rip.parts[k];
  for (const _ of t.scanPart(k, 2)); // a state every 2 s: about 100 of them
  const list = t.saved.states(k);
  assert.ok(list.length > 8 && list.some(s => !s.mem), "full states and changes");
  for (const i of [1, 2, 3, 4, 5, 9]) {
    t.seek(p.start); t.runSilent(list[i].frame);
    assert.equal(hash(t.saved.state(k, i).mem), hash(t.mem), `state ${i}`);
  }
});

test("the light run keeps everything but the output filter, at other sample rates too", () => {
  // Tour De Force has voices through the filter. At 300 kHz the chip steps less than a cycle at a time, so some steps move nothing.
  for (const [name, rate, mute] of [["Commando.sid", 48000, 0], ["Tour_De_Force.sid", 48000, 0], ["Tour_De_Force.sid", 44100, 0], ["Commando.sid", 96000, 0],
    ["Tour_De_Force.sid", 300000, 0], ["Tour_De_Force.sid", 48000, 2]]) {
    const t = openTune(fs.readFileSync(here("tunes/" + name)), rate); t.chip.mute = mute;
    const k = t.rip.parts.length - 1, p = t.rip.parts[k], target = p.start + Math.min(1500, Math.floor(p.frames * 0.5));
    const run = fast => { t.seek(p.start); t.left = 0; t.chip.frac = 0; for (const _ of t.runSilentSteps(target, { keep: true, fast })); const c = t.capture(); delete c.chip.dcx; delete c.chip.dcy; return hash(JSON.stringify(c)); };
    assert.equal(run(true), run(false), `${name} at ${rate}, mute ${mute}`);
  }
});

test("a jump without saved states stops at the longest lead", () => {
  const t = open("Commando.sid"), p = t.rip.parts[0], target = p.start + p.frames - 50, calls = seconds => Math.round(seconds * t.chip.clock / t.frameCycles);
  const lead = t.seekWarm(target, 2, 3); // a lead of 2 s, then 4 s: it stops there
  assert.ok(lead <= calls(4) && lead >= calls(2), `a lead of ${lead} calls`);
  const defaults = t.seekWarm(target); // the 16 s that a page waits for at the most
  assert.ok(defaults <= calls(16), `a lead of ${defaults} calls`);
  assert.equal(t.frame, target);
});

test("the sample rate can change while a run is on its way", () => {
  const t = open("Commando.sid"), p = t.rip.parts[0], target = p.start + 400;
  t.sliceMs = 0;
  t.seek(p.start); t.left = 0; t.chip.frac = 0;
  const it = t.runSilentSteps(target, { keep: true, fast: true }); let n = 0;
  for (let r = it.next(); !r.done; r = it.next()) if (++n === 2) t.chip.setRate(44100); // a page that starts its audio
  assert.equal(t.frame, target);
  for (const v of t.chip.v) assert.ok(Number.isFinite(v.acc) && v.env >= 0 && v.env <= 255);
  assert.ok(Number.isFinite(t.chip.lp) && Number.isFinite(t.chip.bp));
  assert.ok(Math.abs(t.chip.cps - t.chip.clock / (44100 * t.chip.os)) < 1e-9, "the chip steps at the new rate");
});

test("a stop halfway puts a rebuilt player back, with its timer and call routine", () => {
  const t = new RebuiltPlayer(fs.readFileSync(here("tunes/Galway_Martin-Wizball.sid")), 48000), p = t.rip.parts[1];
  t.sliceMs = 0;
  t.seek(p.start + 200); t.runSilent(p.start + 260);
  const before = t.capture(), at = JSON.stringify(before);
  const it = t.seekWarmSteps(p.start + Math.floor(p.frames * 0.9)); let n = 0;
  while (n < 3 && !it.next().done) n++;
  assert.equal(n, 3);
  t.restore(before);
  const after = t.capture();
  assert.equal(JSON.stringify(after), at, "the same state, rb included");
  assert.ok(before.rb.latch > 0 || before.rb.playAt, "the state holds the timer and the call routine");
});

test("a scan keeps no state after the last one, and does not run on to the end of the part", () => {
  const t = open("Commando.sid"), p = t.rip.parts[2];
  for (const _ of t.scanPart(2, 600)); // one state every 10 minutes: only the first
  assert.equal(t.saved.states(2).length, 1);
  assert.equal(t.frame, p.start, "it stopped at the state, with no run to the end");
  assert.ok(t.saved.isDone(2));
  // a spacing that ends exactly at the last call: no run to the end for a state that is never kept
  const every = (p.frames - 1) * t.frameCycles / t.chip.clock;
  t.saved = null; for (const _ of t.scanPart(2, every)); // the spacing, in seconds, is the length of the part less one call
  assert.equal(t.saved.states(2).length, 1);
  assert.equal(t.frame, p.start);
});

test("saved states: full and changed ones, their size, and giving a part to another thread", () => {
  const full = () => ({ frame: 0, mem: new Uint8Array(65536) });
  const saved = new SavedStates(2);
  assert.equal(saved.bytes(), 0);
  saved.begin(0);
  for (let i = 0; i < 5; i++) { const x = full(); x.frame = i * 10; x.mem[7] = i; saved.add(0, x); }
  const states = saved.states(0);
  assert.deepEqual(states.map(x => !!x.mem), [true, false, false, false, true], "every fourth is full");
  assert.equal(saved.nearest(0, 100), -1, "a part that is not finished is not used");
  saved.finish(0);
  assert.equal(saved.nearest(0, 25), 2, "the closest state at or before the frame");
  assert.equal(saved.nearest(0, 0), 0);
  assert.equal(saved.state(0, 3).mem[7], 3, "the memory put back together from the changes");
  assert.equal(saved.state(0, 4).mem[7], 4);
  assert.equal(saved.bytes(), 2 * (65536 + 2000) + 3 * (1 * 3 + 2000), "two full states, and three that changed one byte");
  const { states: out, buffers } = saved.take(0);
  assert.equal(out.length, 5); assert.equal(buffers.length, 2 + 3 * 2);
  assert.equal(saved.states(0).length, 0, "the part is let go");
  assert.equal(saved.isDone(0), false, "and it is no longer there to use");
  const other = new SavedStates(2); other.give(1, out);
  assert.ok(other.isDone(1)); assert.equal(other.nearest(1, 25), 2);
  assert.ok(other.has(1) && !other.has(2) && !other.has(-1));
  for (const k of [null, "", false, 0.5, undefined, NaN, "1"]) assert.equal(other.has(k), false, `has(${String(k)})`);
});

// a jump with a damaged saved state: the state is not used, the part is let go, and a lead-in does the jump
function damagedJump(t, k, target, hurt, what) {
  const p = t.rip.parts[k], plain = () => JSON.stringify({ ...t.capture(), mem: 0, chip: null });
  t.saved = null; t.seek(p.start); t.runSilent(target); const exact = [plain(), chipTrace(t.chip)];
  t.saved = null; for (const _ of t.scanPart(k, 2)); // a state every 2 s
  hurt(t.saved.states(k));
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  let lead; try { lead = t.seekWarm(target, 2, Infinity); } finally { console.warn = warn; }
  assert.equal(warned, 1, `${what}: a warning`);
  assert.equal(t.saved.isDone(k), false, `${what}: the part is let go`);
  assert.ok(lead > 0 && t.frame === target, `${what}: a jump from a lead-in`);
  assert.equal(plain(), exact[0], `${what}: the player is where a full run puts it`);
  assert.ok(sameChip(exact[1], chipTrace(t.chip)), `${what}: and the chip sounds the same`);
}

test("a saved state that cannot be trusted is not used, and the jump runs from a lead-in", () => {
  const t = open("Commando.sid"), k = 2, p = t.rip.parts[k];
  const full = p.start + 60, delta = p.start + 120; // before the second state: the first one is the closest, a full one. Then the second, a change
  const at = (states, target) => states.findLast(x => x.frame <= target);
  const cases = [
    ["memory of the wrong size", full, st => { at(st, full).mem = new Uint8Array(100); }],
    ["a frame from another part", full, st => { at(st, full).frame = t.rip.parts[0].start + 5; }],
    ["no cpu", full, st => { at(st, full).cpu = null; }],
    ["a chip without voices", full, st => { at(st, full).chip = {}; }],
    ["a chip that only looks like it has voices", full, st => { at(st, full).chip.v = { length: 3 }; }],
    ["another part", full, st => { at(st, full).k = k + 1; }],
    ["no part number on a player that has one", full, st => { at(st, full).k = undefined; }],
    ["time left over that is not a number", full, st => { at(st, full).left = Infinity; }],
    ["the part of a sample that is not a number", full, st => { at(st, full).chip.frac = NaN; }],
    ["a hole in the list", full, st => { st.splice(1, 0, null); }],
    ["changes that do not fit", delta, st => { const d = at(st, delta).delta; d.to = d.to.slice(0, Math.max(0, d.to.length - 1)); }],
    ["no changes in a state that has no memory", delta, st => { at(st, delta).delta = undefined; }],
    ["no full state to start from", delta, st => { st[0].mem = null; }],
  ];
  for (const [what, target, hurt] of cases) {
    damagedJump(t, k, target, hurt, what);
  }
});

test("a damaged saved state of a rebuilt tune is not used either", () => {
  const t = new RebuiltPlayer(fs.readFileSync(here("tunes/Galway_Martin-Wizball.sid")), 48000), k = 0, p = t.rip.parts[k], target = p.start + 30;
  const first = st => st[0];
  for (const [what, hurt] of [
    ["no timer state", st => { first(st).rb = undefined; }],
    ["no call routine", st => { first(st).rb.playAt = null; }],
    ["a call rate of zero", st => { first(st).rb.frameCycles = 0; }],
    ["a table that is not a list", st => { first(st).rb.stop = null; }],
    ["an address that is not one", st => { first(st).rb.stop = [70000]; }],
    ["flags of the wrong size", st => { first(st).rb.flags = [0]; }],
  ]) damagedJump(t, k, target, hurt, what);
});

test("a scan after the sample rate changed makes states for the new rate", () => {
  const t = open("Commando.sid");
  for (const _ of t.scanPart(2, 2));
  assert.equal(t.saved.rate, 48000);
  t.chip.setRate(44100);
  for (const _ of t.scanPart(1, 20));
  assert.equal(t.saved.rate, 44100, "a new set, for the new rate");
  assert.ok(!t.saved.isDone(2), "the states of the old rate are gone");
  const p = t.rip.parts[1];
  assert.ok(t.savedState(1, p.start + 600), "and the new ones are used");
});

test("saved states of another sample rate or another tune are not used, and are kept", () => {
  const t = open("Commando.sid"), k = 2, p = t.rip.parts[k], target = p.start + 300;
  for (const _ of t.scanPart(k, 2));
  const mine = t.saved;
  assert.ok(t.savedState(k, target), "the states fit");
  t.saved = new SavedStates(t.rip.parts.length, 44100); t.saved.give(k, mine.states(k)); // the same states, said to be for another rate
  assert.equal(t.savedState(k, target), null, "another sample rate");
  assert.ok(t.saved.isDone(k), "it is not the states that are wrong, so they stay");
  t.saved = new SavedStates(t.rip.parts.length + 1, mine.rate); t.saved.give(k, mine.states(k)); // from a tune with more parts
  assert.equal(t.savedState(k, target), null, "another tune");
  t.saved = null; assert.equal(t.savedState(k, target), null, "no states at all");
});

test("the tunes seen longest ago go first when too much is kept", () => {
  const mk = (n, used) => { const saved = new SavedStates(1); saved.begin(0); for (let i = 0; i < n * 4; i += 4) saved.add(0, { frame: i, mem: new Uint8Array(65536) }); saved.finish(0); return { saved, savedUsed: used }; };
  const a = mk(1, 1), b = mk(1, 2), c = mk(1, 3), keep = mk(1, 4), one = a.saved.bytes();
  assert.equal(one, 65536 + 2000);
  trimSaved([a, b, c, keep], keep, one * 3); // room for three of the four
  assert.equal(a.saved, null, "the oldest goes");
  assert.ok(b.saved && c.saved && keep.saved);
  trimSaved([a, b, c, keep], keep, one); // room for the tune on screen only
  assert.equal(b.saved, null); assert.equal(c.saved, null); assert.ok(keep.saved, "the tune on screen stays");
  trimSaved([keep], keep, 1); assert.ok(keep.saved, "even when it is too big alone");
  trimSaved([undefined, { saved: null }, keep], keep, 1e9); // a tune that was never opened, or has no states
});

test("sameChip: envelopes one step apart are the same, two steps are not", () => {
  const voice = (env, over = {}) => ({ env, state: 1, acc: 0, ctrl: 0x41, ...over });
  const chip = (...v) => ({ v });
  const base = chip(voice(100), voice(50), voice(0));
  assert.ok(sameChip(base, chip(voice(101), voice(50), voice(0))), "one step");
  assert.ok(!sameChip(base, chip(voice(102), voice(50), voice(0))), "two steps");
  assert.ok(!sameChip(base, chip(voice(100), voice(50, { state: 2 }), voice(0))), "another state of the envelope");
});

test("sameChip: the phase counts for sync and ring voices, and not for silent ones", () => {
  const RELEASE = 2, v = (acc, over = {}) => ({ env: 100, state: 1, acc, ctrl: 0x43, ...over }); // sync bit
  const plain = (acc) => v(acc, { ctrl: 0x41 });
  const a = { v: [v(0), plain(0), plain(0)] };
  assert.ok(sameChip(a, { v: [v(0x10000), plain(0), plain(0)] }), "a small difference");
  assert.ok(!sameChip(a, { v: [v(0x800000), plain(0), plain(0)] }), "half a cycle apart");
  assert.ok(!sameChip(a, { v: [v(0), plain(0), plain(0x800000)] }), "the voice it follows (voice 3 for voice 1)");
  const silent = acc => v(acc, { env: 0, state: RELEASE });
  assert.ok(sameChip({ v: [silent(0), plain(0), plain(0)] }, { v: [silent(0x800000), plain(0), plain(0)] }), "a silent voice has no phase");
  assert.ok(sameChip({ v: [plain(0), plain(0), plain(0)] }, { v: [plain(0x800000), plain(0x400000), plain(0x123456)] }), "no sync or ring: no phase");
});
