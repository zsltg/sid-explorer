const path = require("path"), here = f => path.join(__dirname, "..", f);
// A jump inside a part: the chip must hold the sound of that point, the same as a run from the part start.
// This checks it with the scanned states (the scan keeps one every 10 s) and with the lead-in alone.
const { test } = require("node:test"), assert = require("node:assert"), fs = require("fs");
const { openTune, chipTrace, sameChip } = require(here("src/engine.js"));
const { RebuiltPlayer } = require(here("src/rebuild.js"));
const hash = x => require("crypto").createHash("md5").update(x).digest("hex");
// the player and the chip, all of it
// The output filter (dcx, dcy) is the one thing that a light run does not keep to the last bit: after the jump it
// differs by about 1e-64 from a full run (the full run's has not died away yet), so it is compared to 12 places.
const state = t => { const c = t.capture(); for (const f of ["dcx", "dcy"]) c.chip[f] = +c.chip[f].toFixed(12); return hash(JSON.stringify({ ...c, mem: hash(t.mem), snap: t.snapshot() })); };
// the player, and the parts of the chip that the sound depends on (the lead-in alone cannot match the rest)
const sound = t => { const c = t.capture(); return { player: hash(JSON.stringify({ f: c.frame, k: c.k, mem: hash(t.mem), cpu: c.cpu })), chip: chipTrace(t.chip) }; };

// one tune of each kind of reader: Hubbard, Dane (filtered), Feil, and two rebuilt ones (Wizball sets its own timer)
const TUNES = [["Commando.sid", b => openTune(b, 48000)], ["Tour_De_Force.sid", b => openTune(b, 48000)], ["Synth_Sample.sid", b => openTune(b, 48000), true],
  ["Galway_Martin-Wizball.sid", b => new RebuiltPlayer(b, 48000)], ["Daglish_Ben-Last_Ninja.sid", b => new RebuiltPlayer(b, 48000)]];
// The third entry: a known limit. On Synth_Sample a long envelope at frame 74139 (voice 2: 42 in the exact run, 91 in every
// lead-in of 200 calls or more) is not found by the lead-in, so only the saved states are exact there.
for (const [name, open, leadInChipLimit] of TUNES) test(`a jump matches a run from the part start: ${name}`, { timeout: 600000 }, () => {
  const t = open(fs.readFileSync(here("tunes/" + name)));
  const k = t.rip.parts.length - 1, p = t.rip.parts[k]; // the last part: also a jump from another part's state
  const targets = [0.1, 0.37, 0.8].map(f => p.start + Math.floor(p.frames * f));
  const run = target => { t.saved = null; t.seek(p.start); t.runSilent(target); return [state(t), sound(t)]; };
  const exact = targets.map(run);
  targets.forEach((target, i) => {
    t.saved = null; const lead = t.seekWarm(target, 2, Infinity); const s = sound(t);
    assert.ok(lead > 0, "a lead");
    assert.equal(s.player, exact[i][1].player, `lead-in alone, player, frame ${target}`);
    if (!leadInChipLimit) assert.ok(sameChip(exact[i][1].chip, s.chip), `lead-in alone, chip, frame ${target}`);
  });
  // a part that the scan has not finished must not be used: the jump runs from a lead-in
  t.sliceMs = 0; // a step at a time, so the speed of the machine does not matter
  const it = t.scanPart(k, 2); for (let n = 0; n < 3; n++) it.next(); // a state every 2 s: a 10 s part is not done after three steps
  assert.ok(!t.saved.isDone(k));
  targets.forEach((target, i) => { t.seekWarm(target, 2, Infinity); assert.equal(sound(t).player, exact[i][1].player, `part scan, frame ${target}`); });
  for (const _ of t.scan()); // a new scan of every part
  assert.ok(t.rip.parts.every((_, j) => t.saved.isDone(j)), "every part done");
  assert.ok(t.rip.parts.some((_, j) => t.saved.states(j).length > 1 && t.saved.states(j)[1].delta && !t.saved.states(j)[1].mem), "states kept as changes");
  // jumping from the state of another part: the call rate and the timer come from the saved state
  t.seek(t.rip.parts[0].start); t.runSilent(t.rip.parts[0].start + 50);
  targets.forEach((target, i) => { t.seekWarm(target); assert.equal(state(t), exact[i][0], `saved state, frame ${target}`); });
  // out of range frames stay inside the tune
  t.seekWarm(-5); assert.equal(t.frame, t.rip.parts[0].start);
  t.seekWarm(t.rip.total + 100); assert.equal(t.frame, t.rip.total - 1);
});
