// Tuner pitch detection: every open string of 4/5/6-string basses (B0..C3), the guide bass voices,
// harmonic-heavy tones with a weak fundamental (octave-error trap), detuned strings and silence.
const path = require('path');
const assert = require('assert');
const dist = path.join(__dirname, '..', 'dist');
global.window = global;
global.document = { addEventListener() {}, readyState: 'complete' };
require(path.join(dist, 'bassynth.js'));
require(path.join(dist, 'tuner.js'));
const { detect } = window.BassTuner;

const SR = 48000, WIN = 8192;
const cents = (f, ref) => 1200 * Math.log2(f / ref);
const hz = m => 440 * Math.pow(2, (m - 69) / 12);
let checks = 0, worst = 0;

function expectPitch(buf, ref, label, tol = 4) {
  const r = detect(buf, SR);
  assert.ok(r.freq > 0 && r.clarity > 0.86, `${label}: detected (clarity ${r.clarity.toFixed(2)})`);
  const c = cents(r.freq, ref);
  worst = Math.max(worst, Math.abs(c));
  assert.ok(Math.abs(c) < tol, `${label}: ${r.freq.toFixed(2)} Hz vs ${ref.toFixed(2)} Hz (${c.toFixed(1)} cent)`);
  checks++;
}

// 1. open strings with the guide voices, a window taken after the attack and later in the decay
const strings = [23, 28, 33, 38, 43, 48];
for (const tone of Object.keys(window.BTS.TONES)) {
  if (window.BTS.TONES[tone].classic) continue;
  for (const m of strings) {
    const a = window.BTS.render(m, tone, SR);
    for (const start of [Math.floor(SR * 0.08), Math.floor(SR * 0.35)]) {
      if (start + WIN > a.length) continue;
      expectPitch(a.subarray(start, start + WIN), hz(m), `${tone} midi ${m} @${start}`);
    }
  }
}

// 2. weak fundamental, strong 2nd/3rd harmonics (typical of bridge pickup / pick)
function harmonic(f, amps, n = WIN, noise = 0) {
  const b = new Float32Array(n);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    let v = 0;
    amps.forEach((a, k) => { v += a * Math.sin(2 * Math.PI * f * (k + 1) * i / SR + k * 0.7); });
    seed = (seed * 16807) % 2147483647;
    b[i] = 0.2 * v + noise * ((seed / 2147483647) - 0.5);
  }
  return b;
}
for (const m of strings) {
  expectPitch(harmonic(hz(m), [0.25, 1, 0.8, 0.5, 0.3, 0.2]), hz(m), `weak fundamental ${m}`);
  expectPitch(harmonic(hz(m), [1, 0.6, 0.4, 0.3], WIN, 0.02), hz(m), `noisy ${m}`);
}

// 3. detuned strings read the true pitch (needle must show the real offset)
for (const [m, off] of [[28, -30], [33, 18], [23, -45], [43, 7], [38, -2]]) {
  const f = hz(m) * Math.pow(2, off / 1200);
  expectPitch(harmonic(f, [1, 0.7, 0.4, 0.2]), f, `detuned ${m} ${off}c`, 2);
}

// 4. 44.1 kHz interfaces too
{
  const sr = 44100, f = hz(28), n = 8192, b = new Float32Array(n);
  for (let i = 0; i < n; i++) b[i] = 0.2 * (Math.sin(2 * Math.PI * f * i / sr) + 0.6 * Math.sin(4 * Math.PI * f * i / sr));
  const r = detect(b, sr);
  assert.ok(Math.abs(cents(r.freq, f)) < 2, '44.1 kHz E1');
  checks++;
}

// 5. silence / hum below the gate is ignored
assert.strictEqual(detect(new Float32Array(WIN), SR).freq, 0, 'silence');
assert.strictEqual(detect(harmonic(60, [1], WIN).map(v => v * 0.01), SR).freq, 0, 'quiet hum');
checks += 2;

console.log(`${checks} tuner checks passed (worst ${worst.toFixed(2)} cent)`);
