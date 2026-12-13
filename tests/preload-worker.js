const path = require("path"), here = f => path.join(__dirname, "..", f);
// The preload worker of the page, run under node: it scans the songs it is asked for, newest request first, stops while
// paused, and sends states that a jump can start from. The worker code is the WORKER string in src/page.html.
const hash = x => require("crypto").createHash("md5").update(x).digest("hex");
const { test, after } = require("node:test"), assert = require("node:assert"), fs = require("fs"), os = require("os");
const { Worker } = require("worker_threads");
const { openTune, SavedStates } = require(here("src/engine.js"));
const { RebuiltPlayer } = require(here("src/rebuild.js"));

const page = fs.readFileSync(here("src/page.html"), "utf8");
const body = page.match(/const WORKER = `([\s\S]*?)`;/)[1];
const engine = (fs.readFileSync(here("src/engine.js"), "utf8") + "\n" + fs.readFileSync(here("src/rebuild.js"), "utf8"))
  .replace('if (typeof module !== "undefined") Object.assign(globalThis, require("./engine.js"));', ""); // one file, as in the page
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sid-worker-")), file = path.join(dir, "worker.js");
fs.writeFileSync(file, `const { parentPort } = require("worker_threads");
globalThis.postMessage = (m, transfer) => parentPort.postMessage(m, transfer);
parentPort.on("message", data => globalThis.onmessage({ data }));
${engine}
${body}`);
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const bytes = new Uint8Array(fs.readFileSync(here("tunes/Commando.sid")));
// A worker sends a song as it goes: states and how far it got, then done. This gathers them for each song. Anything else
// that it sends (a failure) waits in `got`.
function open(tune = { bytes, rip: null }, options = {}) {
  const worker = new Worker(file), got = [], waiting = [], acc = new Map(), order = [], raw = []; // raw: every message about a song, as it came
  let count = 0;
  worker.on("message", m => {
    count++;
    if (m.states) {
      raw.push(m);
      const a = acc.get(m.part) || { states: [], upTo: -Infinity, done: false };
      a.states.push(...m.states); a.upTo = Math.max(a.upTo, m.upTo);
      if (m.done && !a.done) { a.done = true; order.push(m.part); }
      acc.set(m.part, a);
    } else got.push(m);
    waiting.splice(0).forEach(f => f());
  });
  worker.on("error", e => { throw e; });
  const next = async (ms = 60000) => { // the next message that is not a part, or null after ms
    if (!got.length) await new Promise(r => { const timer = setTimeout(r, ms); waiting.push(() => { clearTimeout(timer); r(); }); });
    return got.shift() || null;
  };
  const finished = async (part, ms = 60000) => { // a song that is all there, with its states
    const t0 = Date.now();
    for (;;) {
      const a = acc.get(part);
      if (a && a.done) return { part, states: a.states, upTo: a.upTo };
      if (Date.now() - t0 > ms) return null;
      await new Promise(r => setTimeout(r, 20));
    }
  };
  const quiet = async ms => { const before = count; await new Promise(r => setTimeout(r, ms)); return count === before; }; // nothing was sent
  worker.postMessage({ bytes: tune.bytes, sr: 48000, rip: tune.rip, ...options }); // postEvery: how often a piece goes out, in ms
  return { worker, post: m => worker.postMessage(m), next, finished, quiet, order, acc, raw };
}

test("the newest request goes first, and nothing runs while paused", async () => {
  const w = open();
  w.post({ paused: true }); w.post({ scan: 0 }); w.post({ scan: 2 });
  assert.ok(await w.quiet(1500), "paused: no work");
  w.post({ paused: false });
  await w.finished(0); await w.finished(2);
  assert.deepEqual(w.order, [2, 0], "the newest first");
  w.worker.terminate();
});

test("the states it sends start a jump that matches a run from the part start", async () => {
  const w = open();
  w.post({ paused: false }); w.post({ scan: 1 });
  const m = await w.finished(1);
  w.worker.terminate();
  assert.ok(m.states.length > 1 && m.states[0].mem && m.states.some(s => s.delta && !s.mem), "full and changed states");
  const t = openTune(Buffer.from(bytes), 48000), p = t.rip.parts[1], target = p.start + Math.floor(p.frames * 0.6);
  t.seek(p.start); t.runSilent(target); const exact = JSON.stringify(t.capture());
  t.saved = new SavedStates(t.rip.parts.length, 48000); t.saved.give(1, m.states);
  t.seekWarm(target);
  assert.equal(JSON.stringify(t.capture()), exact);
});

test("an unknown request is reported, and the worker goes on", async () => {
  const w = open();
  w.post({ paused: false }); w.post({ foo: 1 }); w.post({ scan: "1" }); w.post({ scan: 0 });
  assert.match((await w.next()).failed, /not known/);
  assert.match((await w.next()).failed, /not known/);
  assert.ok(await w.finished(0), "the next request still works");
  w.worker.terminate();
});

test("a worker that is paused does not read the tune, and one that is not does", async () => {
  const w = open({ bytes: new Uint8Array(4), rip: null }); // a file that no reader takes: reading it fails
  w.post({ scan: 0 });
  assert.equal(await w.next(1500), null, "paused: the tune is not read, so nothing fails");
  w.post({ paused: false });
  assert.ok((await w.next()).failed, "unpaused: it reads the tune, and that fails");
  w.worker.terminate();
});

test("a compiled tune: the worker uses the compiled form, and its states start a matching jump", async () => {
  const wiz = new Uint8Array(fs.readFileSync(here("tunes/Galway_Martin-Wizball.sid")));
  const rip = new RebuiltPlayer(Buffer.from(wiz), 48000).compiled();
  const w = open({ bytes: wiz, rip: JSON.stringify(rip) });
  w.post({ paused: false }); w.post({ scan: 1 });
  const m = await w.finished(1);
  w.worker.terminate();
  assert.ok(m.states.length > 1);
  const t = new RebuiltPlayer(Buffer.from(wiz), 48000, true).load(rip), p = t.rip.parts[1], target = p.start + Math.floor(p.frames * 0.5);
  t.seek(p.start); t.runSilent(target); const exact = t.capture();
  t.saved = new SavedStates(t.rip.parts.length, 48000); t.saved.give(1, m.states);
  t.seekWarm(target); const got = t.capture();
  for (const f of ["frame", "k", "cpu", "rb"]) assert.deepEqual(got[f], exact[f], f); // rb holds the timer (latch) and the call routine
  for (const c of [got, exact]) { delete c.chip.dcx; delete c.chip.dcy; } // the output filter: see seek-warm.js
  assert.deepEqual(got.chip, exact.chip, "chip");
  assert.equal(hash(got.mem), hash(exact.mem));
});

test("a tune that no reader knows, with no found form, is reported at once and not read again", async () => {
  const wiz = new Uint8Array(fs.readFileSync(here("tunes/Galway_Martin-Wizball.sid"))); // reading it takes seconds
  const w = open({ bytes: wiz, rip: null }), t0 = Date.now();
  w.post({ paused: false }); w.post({ scan: 0 });
  assert.ok((await w.next(20000)).failed, "a failure message");
  assert.ok(Date.now() - t0 < 1500, "it did not read the tune");
  w.worker.terminate();
});

test("a song that does not exist is reported, and the worker goes on", async () => {
  const w = open();
  w.post({ paused: false }); w.post({ scan: 99 }); 
  assert.match((await w.next()).failed, /no song 99/);
  w.post({ scan: -1 });
  assert.match((await w.next()).failed, /no song -1/);
  w.post({ scan: 0 });
  assert.ok(await w.finished(0), "a real song still works");
  w.worker.terminate();
});

test("a worker paused in the middle of a song goes on from there when it is let go", async () => {
  const w = open(undefined, { postEvery: 0 }); // a piece after each slice of work, whatever the speed of the machine
  w.post({ paused: false }); w.post({ scan: 0, gen: 1 }); // the first song of Commando is long: 236 s
  for (let n = 0; n < 1000 && !w.raw.some(x => x.states.length > 0 && !x.done); n++) await new Promise(r => setTimeout(r, 5));
  assert.ok(w.raw.some(x => x.states.length > 0 && !x.done), "the song is under way, with states");
  w.post({ paused: true });
  let quiet = false;
  for (let n = 0; n < 50 && !quiet; n++) quiet = await w.quiet(100); // a slice that was under way when the pause came may still send its piece
  assert.ok(quiet, "paused: nothing more is sent");
  assert.ok(await w.quiet(1000), "and it stays quiet");
  const pieces = w.raw.length, states = w.acc.get(0).states.length;
  assert.ok(!w.acc.get(0).done, "the song is not finished: the pause was in the middle of it");
  w.post({ paused: false });
  const m = await w.finished(0);
  w.worker.terminate();
  assert.ok(m, "the song is finished");
  assert.ok(w.raw.length > pieces && m.states.length > states, "it went on from where it was paused");
  const frames = m.states.map(x => x.frame);
  assert.ok(frames.every((f, i) => i === 0 || f > frames[i - 1]), "the states go on in order across the pause: none missing, none twice");
  const t = openTune(Buffer.from(bytes), 48000), p = t.rip.parts[0];
  assert.equal(frames[0], p.start, "from the start of the song");
  assert.ok(frames.every((f, i) => i === 0 || f - frames[i - 1] === frames[1] - frames[0]), "one state every 10 s, with no gap at the pause");
});

test("a song comes in pieces, with how far the scan has got, and the pieces make a part that a jump can start from", async () => {
  const w = open(undefined, { postEvery: 0 }); // a piece after each slice of work, whatever the speed of the machine
  w.post({ paused: false }); w.post({ scan: 0, gen: 7 }); // the first song of Commando is long: 236 s
  const m = await w.finished(0);
  w.worker.terminate();
  const parts = w.raw.filter(x => x.part === 0);
  assert.ok(parts.length >= 10, `the song came in ${parts.length} pieces`);
  assert.ok(parts.every(x => x.gen === 7), "each piece says which scan it is from");
  assert.ok(parts.slice(0, -1).every(x => x.done === false) && parts[parts.length - 1].done === true, "done only on the last");
  assert.ok(parts.every((x, i) => i === 0 || x.upTo >= parts[i - 1].upTo), "how far it has got only goes forward");
  assert.ok(parts.some(x => x.states.length > 0 && !x.done), "pieces with states before the song is done");
  assert.ok(parts.some(x => x.states.length === 0), "and pieces with only how far the scan has got");
  // the page's side: the pieces go into a SavedStates one by one
  const t = openTune(Buffer.from(bytes), 48000), p = t.rip.parts[0], page = new SavedStates(t.rip.parts.length, 48000);
  page.begin(0); const gen = page.gen(0);
  let sawPartial = false;
  for (const x of parts) {
    assert.ok(page.isCurrent(0, gen));
    page.append(0, x.states, x.upTo, x.done);
    if (!x.done && page.states(0).length >= 3) sawPartial = true;
  }
  assert.ok(sawPartial, "there was a time when 3 states were in and the part was not done");
  assert.ok(page.isDone(0)); assert.equal(page.states(0).length, m.states.length);
  // a part that is only partly there, cut from the states that came
  const cut = 3, partial = new SavedStates(t.rip.parts.length, 48000); partial.begin(0);
  partial.append(0, m.states.slice(0, cut), m.states[cut].frame - 30, false);
  const target = partial.upTo(0) - 2;
  t.seek(p.start); t.runSilent(target); const exact = JSON.stringify({ ...t.capture(), mem: 0, chip: null });
  t.saved = partial;
  const lead = t.seekWarm(target);
  assert.equal(JSON.stringify({ ...t.capture(), mem: 0, chip: null }), exact, "a jump in the part that is partly there matches a full run");
  assert.ok(lead < 10 * 50 + 50, "and it started from a saved state");
  assert.equal(partial.nearest(0, partial.upTo(0) + 5), -1, "beyond how far the scan has got there is no state to use");
});

test("a new scan of a song takes the place of the ones before it that were waiting", async () => {
  const w = open(undefined, { postEvery: 0 });
  w.post({ paused: true }); w.post({ scan: 2, gen: 1 }); w.post({ scan: 2, gen: 2 }); w.post({ paused: false });
  const m = await w.finished(2);
  w.worker.terminate();
  const gens = new Set(w.raw.filter(x => x.part === 2).map(x => x.gen));
  assert.deepEqual([...gens], [2], "the first request never ran: no pieces of it came");
  const frames = m.states.map(x => x.frame), start = openTune(Buffer.from(bytes), 48000).rip.parts[2].start;
  assert.equal(frames[0], start, "from the start of the song");
  assert.ok(frames.every((f, i) => i === 0 || f > frames[i - 1]), "one scan, in order");
});

test("a new scan of a song that is being scanned stops the old one", async () => {
  const w = open(undefined, { postEvery: 0 });
  w.post({ paused: false }); w.post({ scan: 0, gen: 1 }); // 236 s: a long scan
  for (let n = 0; n < 500 && !w.raw.some(x => x.gen === 1); n++) await new Promise(r => setTimeout(r, 10));
  assert.ok(w.raw.some(x => x.gen === 1), "the first scan is under way");
  w.post({ scan: 0, gen: 2 });
  const m = await w.finished(0);
  w.worker.terminate();
  const all = w.raw.filter(x => x.part === 0), firstNew = all.findIndex(x => x.gen === 2);
  assert.ok(firstNew > 0);
  assert.ok(all.slice(firstNew).every(x => x.gen === 2), "after the new scan began, no piece of the old one came");
  assert.ok(!all.some(x => x.gen === 1 && x.done), "the old scan did not run to its end");
  assert.ok(all[all.length - 1].gen === 2 && all[all.length - 1].done);
  // the page takes in only the new scan: from the start, in order, with nothing of the old one
  const page = new SavedStates(3, 48000); page.begin(0); page.begin(0); // two scans asked for: the page is on the second
  for (const x of all) if (page.isCurrent(0, x.gen === 2 ? page.gen(0) : 1)) page.append(0, x.states, x.upTo, x.done);
  assert.ok(page.isDone(0));
  const frames = page.states(0).map(x => x.frame);
  assert.equal(frames[0], openTune(Buffer.from(bytes), 48000).rip.parts[0].start, "the new scan began at the start of the song");
  assert.ok(frames.every((f, i) => i === 0 || f > frames[i - 1]), "in order, no state twice");
});

test("a request that fails does not strand the ones behind it", async () => {
  const w = open();
  w.post({ paused: true }); w.post({ scan: 0 }); w.post({ scan: 99 }); w.post({ scan: 1 });
  w.post({ paused: false }); // the newest first: 1, then 99 (fails), then 0
  assert.ok(await w.finished(1));
  assert.match((await w.next()).failed, /no song 99/);
  assert.ok(await w.finished(0), "the request behind the failed one is still done");
  w.worker.terminate();
});

test("a broken tune is reported, not thrown", async () => {
  const w = open({ bytes: new Uint8Array(4), rip: null });
  w.post({ paused: false }); w.post({ scan: 0 });
  assert.ok((await w.next()).failed, "a failure message");
  w.worker.terminate();
});
