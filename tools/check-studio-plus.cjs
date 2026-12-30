// Checks the merged studio additions: MusicXML export (string/fret kept, bar lengths exact),
// chord parsing and solo-bass generation (playable, monophonic styles), and the guide bass voices.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const dist = path.join(__dirname, '..', 'dist');
global.window = global;
global.document = { addEventListener() {}, readyState: 'complete' };
require(path.join(dist, 'chordsolo.js'));
require(path.join(dist, 'bassynth.js'));
require(path.join(dist, 'musicxml-export.js'));

let checks = 0;
// 1. MusicXML for the bundled songs
for (const file of ['sanpo.json', 'seeu.json']) {
  const score = JSON.parse(fs.readFileSync(path.join(dist, 'scores', file))).score;
  score.levels = score.levels || { beginner: {}, intermediate: {}, advanced: {} };
  const xml = window.BassMusicXML.build(score, 'advanced');
  const bar = score.meter[0] * 4 / score.meter[1] * 24;
  const parts = xml.split('<part id=').slice(1);
  assert.strictEqual(parts.length, 3, `${file}: one track per level`);
  for (const part of parts) {
    const measures = part.split('<measure ').slice(1);
    assert.strictEqual(measures.length, score.measures.length, `${file}: measure count`);
    measures.forEach((m, i) => {
      const total = [...m.matchAll(/<duration>(\d+)<\/duration>/g)].reduce((a, x) => a + Number(x[1]), 0);
      assert.strictEqual(total, bar, `${file}: bar ${i + 1} adds up to the meter`);
    });
  }
  // string/fret survive: the first fretted note of the advanced level
  const first = score.measures.flatMap(m => m.notes.advanced).find(n => n.type === 'note');
  const count = score.tuning.length;
  assert.ok(xml.includes(`<string>${count - first.string}</string><fret>${first.fret}</fret>`), `${file}: string and fret written`);
  assert.ok(/<sign>TAB<\/sign>/.test(xml) && xml.includes(`<staff-lines>${count}</staff-lines>`), `${file}: TAB staff`);
  checks += 4;
}

// 2. chords
const P = window.BTC.parseProgression('Am7 | Dm7 G7 | Cmaj7 | F/A E7sus4', 4, 48);
assert.deepStrictEqual(P.bad, []);
assert.strictEqual(P.items.length, 6);
assert.strictEqual(window.BTC.parseChord('F#m7b5').pc, 6);
checks += 3;

// 3. single-note solo styles are monophonic and playable on 4 and 5 strings
for (const tuning of [[43, 38, 33, 28], [43, 38, 33, 28, 23]]) {
  for (const style of ['arp8', 'arp16', 'walk', 'root58']) {
    const r = window.BTC.generate(P.items, style, { tuning, maxFret: 12, beatT: 48, beatsPerBar: 4, T: 192 });
    const byTime = new Map();
    for (const n of r.notes) {
      assert.ok(n.f >= 0 && n.f <= 15, `${style}: fret range`);
      assert.ok(n.t >= 0 && n.t + n.d <= 192, `${style}: inside the bar`);
      const k = n.m * 192 + n.t; assert.ok(!byTime.has(k), `${style}: one note at a time`); byTime.set(k, n);
    }
    assert.ok(r.notes.length >= 4, `${style}: notes generated`);
    checks += 1;
  }
}

// 4. guide voices render finite audio at a sane level
for (const tone of Object.keys(window.BTS.TONES)) {
  if (window.BTS.TONES[tone].classic) continue;
  const a = window.BTS.render(33, tone, 24000);
  let peak = 0; for (const v of a) { assert.ok(Number.isFinite(v)); peak = Math.max(peak, Math.abs(v)); }
  assert.ok(peak > 0.05 && peak <= 1, `${tone}: level`);
  checks += 1;
}
console.log(`${checks} studio-plus checks passed`);
