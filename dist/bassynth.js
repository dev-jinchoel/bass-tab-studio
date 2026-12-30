/* Electric/upright/synth bass voices rendered offline per note (additive model of a plucked string
   with pluck- and pickup-position combing, partial-dependent decay, slight stiffness, attack pitch
   glide, finger/pick transient and soft saturation). Pure function: usable in the page and in node. */
(function (root) {
  'use strict';
  const TONES = {
    finger: { n: '핑거 (재즈 베이스)', tilt: 0.95, pluck: 0.21, pickup: 0.16, d0: 0.55, dk: 0.32, dp: 1.15, noise: 0.025, nHz: 1800, att: 0.004, drive: 1.5, len: 3.0, glide: 0.004, B: 0.00008 },
    round: { n: '묵직하게 (프레시전)', tilt: 1.15, pluck: 0.24, pickup: 0.26, d0: 0.6, dk: 0.45, dp: 1.2, noise: 0.02, nHz: 1200, att: 0.004, drive: 2.3, len: 3.0, glide: 0.005, B: 0.0001 },
    pick: { n: '피크', tilt: 0.72, pluck: 0.07, pickup: 0.12, d0: 0.8, dk: 0.42, dp: 1.1, noise: 0.11, nHz: 3200, att: 0.0015, drive: 1.9, len: 2.8, glide: 0.006, B: 0.00012 },
    flat: { n: '부드럽게 (플랫운드)', tilt: 1.45, pluck: 0.26, pickup: 0.24, d0: 1.0, dk: 0.9, dp: 1.25, noise: 0.012, nHz: 900, att: 0.006, drive: 1.25, len: 2.6, glide: 0.003, B: 0.00006 },
    upright: { n: '업라이트 (콘트라베이스)', tilt: 1.55, pluck: 0.3, pickup: 0.3, d0: 2.0, dk: 1.1, dp: 1.2, noise: 0.06, nHz: 500, att: 0.008, drive: 1.15, len: 1.9, glide: 0.008, B: 0.00004 },
    synth: { n: '신스 베이스', synth: true, d0: 0.35, drive: 1.6, len: 2.6, att: 0.003, fcLo: 220, fcHi: 2600, fcT: 0.12 },
    classic: { n: '예전 소리', classic: true }
  };
  function lcg(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1; }
  function render(midi, tone, sr) {
    const P = TONES[tone] || TONES.finger;
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);
    // low notes ring longer, high notes shorter
    const len = Math.floor(sr * P.len * Math.max(0.6, Math.min(1.2, 1.15 - (midi - 28) * 0.012)));
    const out = new Float32Array(len);
    const nyq = sr / 2, maxHz = Math.min(nyq * 0.92, P.synth ? 9000 : 7000);
    const NP = Math.max(1, Math.min(36, Math.floor(maxHz / f0)));
    const rnd = lcg(midi * 7919 + tone.length * 104729);
    // partial setup
    const amp = new Float64Array(NP), dec = new Float64Array(NP), x = new Float64Array(NP), y = new Float64Array(NP), fr = new Float64Array(NP);
    for (let k = 0; k < NP; k++) {
      const n = k + 1;
      if (P.synth) { amp[k] = 1 / n; dec[k] = Math.exp(-P.d0 / sr); fr[k] = n; }
      else {
        const comb = Math.abs(Math.sin(Math.PI * n * P.pluck)) * 0.85 + 0.15;
        const pick = Math.abs(Math.sin(Math.PI * n * P.pickup)) * 0.8 + 0.2;
        amp[k] = Math.pow(n, -P.tilt) * comb * pick;
        dec[k] = Math.exp(-(P.d0 + P.dk * Math.pow(n, P.dp) * (f0 / 55) ** 0.35) / sr);
        fr[k] = n * Math.sqrt(1 + P.B * n * n);
      }
      const ph = (rnd() + 1) * Math.PI; x[k] = Math.cos(ph); y[k] = Math.sin(ph);
    }
    const BLK = 64;
    const c = new Float64Array(NP), s = new Float64Array(NP), g = new Float64Array(NP);
    for (let b0 = 0; b0 < len; b0 += BLK) {
      const t = b0 / sr;
      const det = P.glide ? 1 + P.glide * Math.exp(-t / 0.05) : 1;
      const fc = P.synth ? P.fcLo + P.fcHi * Math.exp(-t / P.fcT) : 0;
      for (let k = 0; k < NP; k++) {
        const hz = f0 * fr[k] * det;
        const w = 2 * Math.PI * hz / sr; c[k] = Math.cos(w); s[k] = Math.sin(w);
        g[k] = P.synth ? 1 / (1 + Math.pow(hz / fc, 4)) : 1;
        if (hz > maxHz) g[k] = 0;
      }
      const b1 = Math.min(len, b0 + BLK);
      for (let i = b0; i < b1; i++) {
        let v = 0;
        for (let k = 0; k < NP; k++) {
          const nx = x[k] * c[k] - y[k] * s[k]; y[k] = x[k] * s[k] + y[k] * c[k]; x[k] = nx;
          v += y[k] * amp[k] * g[k];
          amp[k] *= dec[k];
        }
        out[i] = v;
      }
    }
    // attack ramp and pluck transient (filtered noise)
    const att = Math.max(1, Math.floor(P.att * sr));
    for (let i = 0; i < att && i < len; i++) out[i] *= i / att;
    if (P.noise) {
      let lp = 0, hp = 0, prev = 0; const a = Math.exp(-2 * Math.PI * P.nHz / sr), nl = Math.floor(0.03 * sr);
      let pk = 0; for (let i = 0; i < Math.min(len, sr * 0.2); i++) pk = Math.max(pk, Math.abs(out[i]));
      for (let i = 0; i < nl && i < len; i++) {
        const r = rnd(); lp = a * lp + (1 - a) * r; hp = lp - prev; prev = lp;
        out[i] += (P.nHz > 1500 ? hp * 3 : lp) * P.noise * pk * 4 * Math.exp(-i / (0.006 * sr));
      }
    }
    // soft saturation, then level: same loudness for every note
    let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(out[i]));
    const pre = pk > 0 ? 1 / pk : 1, dr = P.drive, nd = Math.tanh(dr);
    for (let i = 0; i < len; i++) out[i] = Math.tanh(out[i] * pre * dr) / nd;
    let e = 0; const wl = Math.min(len, Math.floor(sr * 0.3)); for (let i = 0; i < wl; i++) e += out[i] * out[i];
    const rms = Math.sqrt(e / wl) || 1, k = Math.min(0.95, 0.32 / rms);
    // gentle fade at the very end of the buffer
    const fl = Math.floor(sr * 0.05);
    for (let i = 0; i < len; i++) { out[i] *= k; if (i > len - fl) out[i] *= (len - i) / fl; }
    return out;
  }
  root.BTS = { TONES, render };
})(typeof self !== 'undefined' ? self : globalThis);
