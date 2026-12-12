const path = require("path"), here = f => path.join(__dirname, "..", f);
// capture() keeps everything that the player, the 6502 and the chip carry from one call to the next, and restore()
// puts it back: a run from a restored state goes on exactly as the run that was captured.
const { test } = require("node:test"), assert = require("node:assert"), fs = require("fs");
const { openTune } = require(here("src/engine.js"));
const { RebuiltPlayer } = require(here("src/rebuild.js"));
const bytes = name => fs.readFileSync(here("tunes/" + name));
const state = t => JSON.stringify(t.capture());
// play to a frame, and throw the audio away; the time left over from the last call goes on to the next run
function run(t, frame) {
  const buf = new Float32Array(1024); let left = t.left || 0;
  while (t.frame < frame) {
    t.step(); left += 48000 * (t.nextCycles || t.frameCycles) / t.chip.clock;
    while (left > 0) { const m = Math.min(buf.length, Math.max(1, Math.ceil(left))); t.chip.render(buf, 0, m); left -= m; }
  }
  t.left = left;
}

for (const [name, open] of [["Commando.sid", b => openTune(b, 48000)], ["Tour_De_Force.sid", b => openTune(b, 48000)],
  ["Synth_Sample.sid", b => openTune(b, 48000)], // Feil's player
  ["Galway_Martin-Wizball.sid", b => new RebuiltPlayer(b, 48000)]]) { // Wizball sets its own timer; it is rebuilt from the chip
  test(`a run from a restored state matches the run that was captured: ${name}`, () => {
    const t = open(bytes(name)), p = t.rip.parts[t.rip.parts.length - 1], mid = p.start + 120, end = p.start + 260;
    t.seek(p.start + 40); run(t, mid);
    const saved = t.capture();
    run(t, end); const direct = state(t);
    t.seek(p.start); run(t, mid + 7); // somewhere else
    t.restore(saved);
    assert.equal(JSON.stringify({ ...t.capture(), mem: null }), JSON.stringify({ ...saved, mem: null }), "the state is back");
    run(t, end);
    assert.equal(state(t), direct, "and the run goes on the same");
  });
}

test("a captured state is a copy: running on does not change it", () => {
  const t = openTune(bytes("Commando.sid"), 48000), p = t.rip.parts[0];
  t.seek(p.start + 100);
  const saved = t.capture(), before = JSON.stringify(saved);
  run(t, p.start + 300);
  assert.equal(JSON.stringify(saved), before);
});
