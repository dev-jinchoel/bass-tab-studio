/* Solo-bass chord arrangements: chord progression text -> chordal bass tab (arpeggios, 10ths, 3-note chords).
   Pure functions; used by the page and node tests. */
(function (root) {
  'use strict';
  const PCS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  // quality -> intervals [third, fifth, seventh|null, extra|null]
  const Q = [
    [/^(maj7|M7|Δ7?|ma7)$/, { t: 4, f: 7, s: 11 }],
    [/^(m7b5|ø7?|min7b5|-7b5)$/, { t: 3, f: 6, s: 10 }],
    [/^(dim7|o7)$/, { t: 3, f: 6, s: 9 }],
    [/^(dim|o)$/, { t: 3, f: 6, s: null }],
    [/^(m7|min7|-7|mi7)$/, { t: 3, f: 7, s: 10 }],
    [/^(mmaj7|mM7|m\(maj7\))$/, { t: 3, f: 7, s: 11 }],
    [/^(m6|min6|-6)$/, { t: 3, f: 7, s: 9 }],
    [/^(m9|min9|-9)$/, { t: 3, f: 7, s: 10, x: 14 }],
    [/^(m|min|-|mi)$/, { t: 3, f: 7, s: null }],
    [/^(m\(?add9\)?|madd9)$/, { t: 3, f: 7, s: null, x: 14 }],
    [/^(7sus4|7sus)$/, { t: 5, f: 7, s: 10 }],
    [/^(sus4|sus)$/, { t: 5, f: 7, s: null }],
    [/^sus2$/, { t: 2, f: 7, s: null }],
    [/^(aug|\+)$/, { t: 4, f: 8, s: null }],
    [/^(maj9|M9)$/, { t: 4, f: 7, s: 11, x: 14 }],
    [/^(9|7\(9\))$/, { t: 4, f: 7, s: 10, x: 14 }],
    [/^7$/, { t: 4, f: 7, s: 10 }],
    [/^6$/, { t: 4, f: 7, s: 9 }],
    [/^(add9|\(add9\)|2)$/, { t: 4, f: 7, s: null, x: 14 }],
    [/^5$/, { t: null, f: 7, s: null }],
    [/^$/, { t: 4, f: 7, s: null }]
  ];
  function parseChord(txt) {
    const m = /^([A-Ga-g])([#♯b♭]?)(.*?)(?:\/([A-Ga-g])([#♯b♭]?))?$/.exec(txt.trim());
    if (!m) return null;
    const acc = a => (a === '#' || a === '♯' ? 1 : a === 'b' || a === '♭' ? -1 : 0);
    const pc = (PCS[m[1].toUpperCase()] + acc(m[2]) + 12) % 12;
    let q = null;
    const qs = m[3].replace(/\s+/g, '');
    for (const [re, v] of Q) if (re.test(qs)) { q = v; break; }
    if (!q) { // unknown extension: fall back on its family
      q = /^m(?!aj)/.test(qs) ? { t: 3, f: 7, s: /7/.test(qs) ? 10 : null } : { t: 4, f: 7, s: /maj7|M7/.test(qs) ? 11 : /7/.test(qs) ? 10 : null };
    }
    const bass = m[4] ? (PCS[m[4].toUpperCase()] + acc(m[5]) + 12) % 12 : pc;
    return { name: txt.trim(), pc, bass, q };
  }
  /* "Am7 | Dm7 G7 | Cmaj7 | %" -> [{bar, start, dur, chord}] ; '%' or '-' repeats the previous chord, '.' holds it */
  function parseProgression(text, beatsPerBar, beatT) {
    const bars = text.replace(/\n/g, '|').split('|').map(b => b.trim()).filter((b, i, a) => b.length || (i > 0 && i < a.length - 1));
    const out = []; let prev = null; const bad = [];
    bars.forEach((b, bi) => {
      const toks = b.split(/\s+/).filter(Boolean);
      if (!toks.length) return;
      const each = beatsPerBar * beatT / toks.length;
      toks.forEach((tk, k) => {
        let ch;
        if (tk === '%' || tk === '-' || tk === '.') ch = prev;
        else { ch = parseChord(tk); if (!ch) bad.push(tk); }
        if (!ch) return;
        out.push({ bar: bi, start: Math.round(k * each), dur: Math.round(each), chord: ch, cont: tk === '.' });
        prev = ch;
      });
    });
    return { items: out, bad, bars: bars.length };
  }
  // put a set of simultaneous pitches on distinct strings with the smallest hand span, near a preferred position
  function voice(pitches, tuning, maxFret, pref) {
    const cands = pitches.map(p => tuning.map((o, s) => ({ s, f: p - o })).filter(c => c.f >= 0 && c.f <= maxFret));
    let best = null;
    const rec = (i, used, acc) => {
      if (i === pitches.length) {
        const fr = acc.filter(c => c.f > 0).map(c => c.f);
        const span = fr.length ? Math.max(...fr) - Math.min(...fr) : 0;
        if (span > 5) return;
        const pos = fr.length ? Math.min(...fr) : 0;
        const cost = span * 1.0 + Math.abs(pos - pref) * 0.35 + acc.reduce((a, c) => a + (c.f === 0 ? -0.2 : 0), 0);
        if (!best || cost < best.cost) best = { cost, v: acc.slice() };
        return;
      }
      for (const c of cands[i]) if (!used.has(c.s)) { used.add(c.s); acc.push(c); rec(i + 1, used, acc); acc.pop(); used.delete(c.s); }
    };
    rec(0, new Set(), []);
    return best ? best.v : null;
  }
  /* style: 'arp8' | 'arp16' | 'tenth' | 'chord' | 'finger' | 'root58'
     opts: { tuning (high->low midi), maxFret, beatT, beatsPerBar, T } */
  function generate(items, style, opts) {
    const { tuning, beatT, T } = opts, maxFret = Math.min(opts.maxFret || 24, 15);
    const low = tuning[tuning.length - 1];
    const notes = [], chords = [];
    let pos = 3; // preferred hand position
    for (const it of items) {
      const c = it.chord, q = c.q;
      const m = it.bar, t0 = it.start, D = it.dur;
      if (!it.cont) chords.push({ m, t: t0, n: c.name });
      // bass note: lowest instance of the bass pitch class on the instrument, within the first 7 frets of the lowest string region
      let R = low + ((c.bass - low) % 12 + 12) % 12;
      if (R - low > 7 && R - 12 >= low) R -= 12;
      const r0 = low + ((c.pc - low) % 12 + 12) % 12; // chord root (for slash chords the upper structure follows the root)
      const rr = c.bass === c.pc ? R : (r0 < R ? r0 + 12 : r0);
      // the 10th; when the bass already plays the 3rd (F/A), the upper voice takes the root instead
      const third = q.t != null ? ((c.pc + q.t) % 12 === c.bass && c.bass !== c.pc ? rr + 12 : rr + q.t + 12) : null;
      const fifth = rr + q.f;
      const sev = q.s != null ? rr + q.s : null;
      const add = (tt, d, ps, flags) => {
        let v = voice(ps, tuning, maxFret, pos) || voice(ps.slice(0, 2), tuning, maxFret, pos) || voice(ps.slice(0, 1), tuning, maxFret, pos);
        // too high up the neck: bring the upper voices down an octave when they still sit above the bass
        if (v && Math.max(...v.map(x => x.f)) > 12) {
          const lower = ps.map((p, i) => (i > 0 && p - 12 > ps[0] ? p - 12 : p));
          const v2 = lower.length > 1 && !lower.every((p, i) => p === ps[i]) ? voice(lower, tuning, maxFret, pos) : null;
          if (v2 && Math.max(...v2.map(x => x.f)) < Math.max(...v.map(x => x.f))) v = v2;
        }
        if (!v) return;
        const fr = v.filter(x => x.f > 0).map(x => x.f); if (fr.length) pos = Math.round((Math.min(...fr) + pos) / 2);
        v.forEach(x => notes.push(Object.assign({ m, t: t0 + tt, d, s: x.s, f: x.f }, flags || {})));
      };
      const step8 = beatT / 2, step16 = beatT / 4;
      if (style === 'arp8' || style === 'arp16') {
        const st = style === 'arp8' ? step8 : step16;
        const ten = third != null ? third : fifth + 12, top3 = sev != null ? sev : rr + 12;
        const seq = style === 'arp8' ? [R, fifth, top3, ten] : [R, fifth, top3, ten, top3, fifth, top3, ten];
        for (let k = 0, tt = 0; tt < D; k++, tt += st) add(tt, Math.min(st, D - tt), [seq[k % seq.length]]);
      } else if (style === 'tenth') {
        // root + 10th double stop on each half of the chord, a passing 5th on the last 8th
        const halves = D >= 2 * beatT ? [0, Math.floor(D / 2 / beatT) * beatT] : [0];
        halves.forEach((h, i) => {
          const end = i + 1 < halves.length ? halves[i + 1] : D;
          add(h, end - h - (end - h > beatT ? step8 : 0), third != null ? [R, third] : [R, fifth + 12]);
          if (end - h > beatT) add(end - step8, step8, [fifth]);
        });
      } else if (style === 'chord') {
        // three-note chord (root + 7th/5th + 10th) on beat 1, upper pair re-struck on the other beats
        const top = third != null ? third : fifth + 12, mid = sev != null ? sev : fifth;
        add(0, Math.min(beatT, D), [R, mid, top], { a: 1 });
        for (let tt = beatT; tt < D; tt += beatT) add(tt, Math.min(beatT, D - tt), [mid, top]);
      } else if (style === 'finger') {
        // fingerstyle: bass on the beat, chord tones answer on the off-beats (root held under them)
        const top = third != null ? third : fifth + 12, mid = sev != null ? sev : fifth;
        for (let tt = 0; tt < D; tt += beatT) {
          const first = tt === 0;
          add(tt, Math.min(step8, D - tt), [first ? R : (tt / beatT) % 2 ? fifth : R]);
          if (tt + step8 < D) add(tt + step8, Math.min(step8, D - tt - step8), (tt / beatT) % 2 ? [top] : [mid, top]);
        }
      } else if (style === 'walk') {
        // walking bass: root on the downbeat, chord tones in between, a half-step approach into the next chord
        const nxt = items[items.indexOf(it) + 1];
        let nR = null;
        if (nxt) { const nc = nxt.chord; nR = low + ((nc.bass - low) % 12 + 12) % 12; if (nR - low > 7 && nR - 12 >= low) nR -= 12; }
        const tones = [R, third != null ? third - 12 : fifth, fifth, sev != null ? sev : R + 12];
        const beats = Math.max(1, Math.round(D / beatT));
        for (let k = 0; k < beats; k++) {
          let p = tones[k % tones.length];
          if (k === beats - 1 && beats > 1 && nR != null) { const below = nR - 1, above = nR + 1; p = Math.abs(below - tones[(k - 1) % tones.length]) <= Math.abs(above - tones[(k - 1) % tones.length]) ? below : above; if (p < low) p = above; }
          add(k * beatT, Math.min(beatT, D - k * beatT), [p]);
        }
      } else { // root58: root - fifth - octave - fifth, quarters
        const seq = [R, fifth, R + 12, fifth];
        for (let k = 0, tt = 0; tt < D; k++, tt += beatT) add(tt, Math.min(beatT, D - tt), [seq[k % 4]]);
      }
    }
    return { notes, chords };
  }
  /* keep the song's own bass line and add a chord tone above it at every chord change (a 10th, or the root/7th) */
  function harmonize(notes, items, opts) {
    const { tuning, T } = opts, maxFret = Math.min(opts.maxFret || 24, 15);
    const out = notes.map(n => Object.assign({}, n)), chords = [];
    const midi = n => tuning[n.s] + n.f;
    for (const it of items) {
      if (!it.cont) chords.push({ m: it.bar, t: it.start, n: it.chord.name });
      const at = it.bar * T + it.start;
      // the bass note sounding at the chord change (prefer one starting right there)
      let b = null;
      for (const n of out) { const a = n.m * T + n.t; if (n.x || n.g || n.add) continue; if (a <= at && a + n.d > at && (!b || a > b.m * T + b.t)) b = n; }
      if (!b) continue;
      const bm = midi(b), q = it.chord.q, pc = it.chord.pc;
      const rootAbove = m => { let r = bm + ((pc - bm) % 12 + 12) % 12; return r + m; };
      const cands = [];
      if (q.t != null) cands.push(rootAbove(q.t) + (rootAbove(q.t) - bm < 12 ? 12 : 0)); // 10th over the root
      if (q.s != null) cands.push(rootAbove(q.s));
      cands.push(rootAbove(7), rootAbove(12));
      const bAt = b.m * T + b.t, len = Math.min(b.d - (at - bAt), it.dur);
      if (len <= 0) continue;
      for (const p of cands) {
        if (p <= bm + 2 || ((p - pc) % 12 + 12) % 12 === ((bm - pc) % 12 + 12) % 12 && p - bm < 12) continue;
        let best = null;
        tuning.forEach((o, s2) => { if (s2 >= b.s) return; const f = p - o; if (f < 0 || f > maxFret) return; if (out.some(n => n.s === s2 && n.m === it.bar && n.t === it.start)) return; const span = b.f === 0 || f === 0 ? 0 : Math.abs(f - b.f); if (span > 4) return; if (!best || span < best.span) best = { s: s2, f, span }; });
        if (best) { out.push({ m: it.bar, t: it.start, d: Math.max(1, Math.min(len, T - it.start)), s: best.s, f: best.f, add: 1 }); break; }
      }
    }
    out.forEach(n => delete n.add);
    return { notes: out, chords };
  }
  /* guess a progression from a bass line: one chord per bar (or per half bar when the bass clearly changes) */
  function guessFromNotes(notes, opts) {
    const { T, beatT, tuning, key } = opts;
    const midi = n => tuning[n.s] + n.f;
    const nb = Math.max(...notes.map(n => n.m), 0) + 1;
    const scale = key ? key.scale : null, minorKey = key && /단조|minor/.test(key.name || '');
    // spell with flats only in flat keys
    const flatKey = key && /^(F|Bb|Eb|Ab|Db|Gb)\b|^(D|G|C|F|Bb|Eb)\s*(단조|minor)/.test(key.name || '') && !/#/.test(key.name || '');
    const NM = flatKey ? NAMES : ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    // whole-mix chroma available: pick the chord on this bass root that best matches the sound (key-aware)
    const tplLabel = (r, ch) => {
      const n = Math.hypot(...ch) || 1; let best = null;
      for (const [k, iv] of [['', [0, 4, 7]], ['m', [0, 3, 7]], ['m7', [0, 3, 7, 10]], ['maj7', [0, 4, 7, 11]], ['7', [0, 4, 7, 10]]]) {
        const v = new Array(12).fill(0); iv.forEach(i => { v[(r + i) % 12] = 1; }); v[r] = 1.3;
        let sc = v.reduce((a, x, i) => a + x * ch[i], 0) / (Math.hypot(...v) * n);
        if (scale && iv.every(i => scale.includes((r + i) % 12))) sc += 0.08;
        sc -= 0.07 * (iv.length - 3) + (k === '7' ? 0.03 : 0);
        if (!best || sc > best.sc) best = { sc, k };
      }
      return NM[r] + best.k;
    };
    const label = (pcRoot, pcsInBar, ch) => {
      if (ch && opts.chroma && opts.chroma.full) return tplLabel(pcRoot, ch);
      const has = i => pcsInBar.has((pcRoot + i) % 12);
      const c = i => ch[(pcRoot + i) % 12];
      let minor;
      const inS = i => scale && scale.includes((pcRoot + i) % 12);
      const diat = scale && inS(3) !== inS(4) ? inS(3) : null; // the key's own triad on this root
      if (diat != null) {
        minor = diat;
        // only a clear contradiction in the audio (borrowed chord) overrides the key
        if (ch) { const want = diat ? c(4) : c(3), have = diat ? c(3) : c(4); if (want > 3 * have && want > 0.5 * Math.max(...ch)) minor = !diat; }
      } else if (ch && Math.max(c(3), c(4)) > 0.25 * Math.max(...ch)) minor = c(3) > c(4);
      else if (has(3) && !has(4)) minor = true; else if (has(4) && !has(3)) minor = false;
      else minor = !!minorKey;
      const dim = scale && minor && !scale.includes((pcRoot + 7) % 12) && scale.includes((pcRoot + 6) % 12);
      const ref = ch ? Math.max(c(0), c(7)) : 0;
      const s10 = ch ? c(10) > 0.85 * ref && c(10) > 1.3 * c(11) : has(10), s11 = ch ? c(11) > 0.85 * ref && c(11) > 1.3 * c(10) && (!scale || inS(11)) : has(11);
      const sev = s10 ? (minor ? 'm7' : '7') : s11 && !minor ? 'maj7' : '';
      return NM[pcRoot] + (dim ? 'dim' : sev ? sev : minor ? 'm' : '');
    };
    const bars = [];
    for (let m = 0; m < nb; m++) {
      const ns = notes.filter(n => n.m === m && !n.x && !n.g);
      if (!ns.length) { bars.push(bars.length ? '%' : ''); continue; }
      const halves = T >= 4 * beatT ? [[0, T / 2], [T / 2, T]] : [[0, T]];
      const pick = (a, b) => {
        const w = new Map(); const pcs = new Set();
        for (const n of ns) {
          const o = Math.max(a, n.t), e = Math.min(b, n.t + n.d); if (e <= o && !(n.t >= a && n.t < b)) continue;
          const pc = ((midi(n) % 12) + 12) % 12; pcs.add(pc);
          const strong = n.t === a ? 2 : n.t % beatT === 0 ? 1.2 : 0.7;
          w.set(pc, (w.get(pc) || 0) + Math.max(1, e - o) / beatT * strong + (40 - Math.min(40, midi(n) - tuning[tuning.length - 1])) / 80);
        }
        let best = null, bw = -1; for (const [pc, v] of w) if (v > bw) { bw = v; best = pc; }
        return best == null ? null : { pc: best, pcs, w: bw };
      };
      const all = pick(0, T), ch = opts.chroma && opts.chroma[m];
      if (halves.length === 2) {
        const h1 = pick(0, T / 2), h2 = pick(T / 2, T);
        if (h1 && h2 && h1.pc !== h2.pc && h2.w > 1.5) { const c1 = ch && ch.halves ? ch.halves[0] : ch, c2 = ch && ch.halves ? ch.halves[1] : ch; bars.push(label(h1.pc, all.pcs, c1) + ' ' + label(h2.pc, all.pcs, c2)); continue; }
      }
      bars.push(all ? label(all.pc, all.pcs, ch) : '%');
    }
    // collapse repeats into %
    const out = bars.map((b, i) => (i > 0 && b === bars[i - 1] && b !== '%' ? '%' : b));
    return out.join(' | ');
  }
  root.BTC = { parseChord, parseProgression, generate, harmonize, guessFromNotes, voice, NAMES };
})(typeof self !== 'undefined' ? self : globalThis);
