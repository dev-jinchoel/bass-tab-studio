/* Studio additions: keyboard tab editing (Guitar Pro style) and chord tools (chord names, solo-bass arrangements).
   Works through window.BassPractice (player) and window.BassGenerator.applyScoreEdit (undoable edits). */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const noteName = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);
  const player = () => window.BassPractice, gen = () => window.BassGenerator;
  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false; t.classList.add('is-visible');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.classList.remove('is-visible'); t.hidden = true; }, 4200);
  }
  const barBeatsOf = s => s.meter[0] * 4 / s.meter[1];

  /* ---------------- keyboard editing ---------------- */
  const kb = { on: false, bar: 1, idx: 0, string: 0, digits: '', digitTimer: 0, busy: false };
  const levelNotes = (s, bar) => s.measures[bar - 1].notes[player().getState().level];
  function current() {
    const s = player().getScore(); if (!s.measures[kb.bar - 1]) return null;
    const notes = levelNotes(s, kb.bar); if (!notes) return null;
    kb.idx = Math.max(0, Math.min(kb.idx, notes.length - 1));
    return { s, notes, n: notes[kb.idx] };
  }
  function panel() {
    let p = $('kbPanel');
    if (!p) {
      p = document.createElement('div'); p.id = 'kbPanel'; p.className = 'kb-panel'; p.hidden = true;
      p.setAttribute('role', 'status'); p.setAttribute('aria-live', 'polite');
      document.body.appendChild(p);
    }
    return p;
  }
  function describe() {
    const c = current(); const p = panel();
    if (!kb.on) { p.hidden = true; return; }
    p.hidden = false;
    if (!c) { p.innerHTML = '<b>키보드 편집</b> 악보에서 음이나 쉼표를 눌러 고르세요.'; return; }
    const s = c.s, n = c.n, names = s.tuning.map(m => NAMES[m % 12].replace('♯', '#'));
    const what = n.type === 'rest' ? `쉼표 · 입력할 줄 ${names[kb.string]}` : n.type === 'ghost' ? `${names[n.string]}줄 뮤트음` : `${names[n.string]}줄 ${n.fret}프렛 · ${noteName(n.midi)}${n.technique && n.technique !== 'finger' ? ' · ' + ({ hammer: '해머온', pull: '풀오프', slide: '슬라이드', slap: '슬랩', pop: '팝', ghost: '뮤트' }[n.technique] || '') : ''}`;
    p.innerHTML = `<div class="kb-head"><b>키보드 편집</b> <span>${kb.bar}마디 ${+(n.beat + 1).toFixed(2)}박 · ${what}${kb.digits ? ` · 입력 중 ${kb.digits}` : ''}</span><button type="button" class="kb-close" aria-label="키보드 편집 끝내기">끝내기</button></div>
      <div class="kb-keys"><span><kbd>0</kbd>–<kbd>9</kbd> 프렛</span><span><kbd>↑</kbd><kbd>↓</kbd> 줄 옮기기</span><span><kbd>←</kbd><kbd>→</kbd> 이동</span><span><kbd>Shift</kbd>+<kbd>↑↓</kbd> 반음</span><span><kbd>Alt</kbd>+<kbd>↑↓</kbd> 옥타브</span><span><kbd>Del</kbd> 쉼표로</span><span><kbd>X</kbd> 뮤트</span><span><kbd>H</kbd><kbd>P</kbd><kbd>S</kbd> 해머·풀·슬라이드</span><span><kbd>T</kbd><kbd>O</kbd> 슬랩·팝</span><span><kbd>Enter</kbd> 듣기</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> 되돌리기</span></div>`;
    p.querySelector('.kb-close').onclick = () => setMode(false);
  }
  function highlight() {
    document.querySelectorAll('.kb-selected').forEach(el => el.classList.remove('kb-selected'));
    if (!kb.on) return;
    const sel = [`#note-${kb.bar}-${kb.idx}`, `.full-score-measure[data-full-bar="${kb.bar}"] .fs-event[data-note-index="${kb.idx}"]`, `#deskBars button[data-bar="${kb.bar}"] [data-note-index="${kb.idx}"]`];
    sel.forEach(q => document.querySelectorAll(q).forEach(el => el.classList.add('kb-selected')));
  }
  function setMode(on) {
    kb.on = on;
    const b = $('kbEditBtn'); if (b) b.setAttribute('aria-pressed', String(on));
    document.body.classList.toggle('kb-editing', on);
    if (on) {
      const st = player().getState(), s = player().getScore();
      kb.bar = st.currentBar || 1;
      const notes = levelNotes(s, kb.bar), bt = barBeatsOf(s);
      const first = notes.findIndex(n => n.type !== 'rest'); kb.idx = first >= 0 ? first : 0;
      if (notes[kb.idx] && notes[kb.idx].type !== 'rest') kb.string = notes[kb.idx].string;
      void bt;
      toast('키보드 편집을 켰어요. 악보에서 음을 눌러 고른 뒤 숫자 키로 프렛을 바꿔요.');
    }
    describe(); highlight();
  }
  function select(bar, idx) {
    kb.bar = bar; kb.idx = idx; kb.digits = '';
    const c = current(); if (c && c.n.type !== 'rest') kb.string = c.n.string;
    describe(); highlight();
  }
  function tieChain(flat, i) {
    let a = i, b = i;
    while (a > 0 && flat[a].tieFromPrevious && flat[a - 1].tieToNext) a--;
    while (b + 1 < flat.length && flat[b].tieToNext && flat[b + 1].tieFromPrevious) b++;
    return [a, b];
  }
  // apply a change to the selected event (and its tie chain) as one undoable edit
  async function edit(fn, msg) {
    if (kb.busy) return;
    const st = player().getState();
    if (st.level === 'starter') { toast('입문은 초급에서 자동으로 만들어져요. 초급 악보를 고치면 입문도 바뀌어요.'); return; }
    if (!gen() || !gen().applyScoreEdit) { toast('편집 기능을 불러오지 못했어요.'); return; }
    const bar = kb.bar, idx = kb.idx, level = st.level;
    let beat = 0;
    kb.busy = true;
    try {
      const ok = await gen().applyScoreEdit(score => {
        const notes = score.measures[bar - 1].notes[level], n = notes[idx]; if (!n) return false;
        beat = n.beat;
        const flat = score.measures.flatMap(m => m.notes[level]), fi = flat.indexOf(n);
        const [a, b] = tieChain(flat, fi);
        const r = fn(n, score, flat.slice(a, b + 1), flat, fi);
        if (r === false) return false;
        for (const x of flat.slice(a, b + 1)) { if (x.type !== 'rest') { x.edited = true; delete x.confidence; delete x.reviewReason; delete x.leftFinger; delete x.handPosition; delete x.playabilityWarnings; } }
        return true;
      }, { level, bar, beat: 0, seek: false });
      if (ok !== false) { if (msg) toast(msg); }
    } catch (e) { toast(e.message || '고치지 못했어요.'); }
    finally { kb.busy = false; kb.idx = idx; kb.bar = bar; describe(); highlight(); player().seekNote && player().seekNote(bar, beat); }
  }
  const place = (n, score, string, fret) => { n.string = string; n.fret = fret; n.midi = score.tuning[string] + fret; n.name = noteName(n.midi); };
  function setFret(fret) {
    const c = current(); if (!c) return;
    const s = c.s, max = s.maxFrets || 24;
    if (fret > max) { toast(`${max}프렛까지만 쓸 수 있어요.`); return; }
    edit((n, score, chain) => {
      if (n.type === 'rest') { n.type = 'note'; place(n, score, kb.string, fret); n.velocity = .72; return; }
      for (const x of chain) { if (x.type === 'ghost') x.type = 'note'; place(x, score, x.string, fret); }
    }, null);
  }
  function moveString(dir) {
    const c = current(); if (!c) return;
    const s = c.s, count = s.tuning.length;
    if (c.n.type === 'rest') { kb.string = Math.max(0, Math.min(count - 1, kb.string + dir)); describe(); return; }
    const ns = c.n.string + dir; if (ns < 0 || ns >= count) return;
    const fret = c.n.midi - s.tuning[ns];
    if (fret < 0 || fret > (s.maxFrets || 24)) { toast('그 줄에서는 이 음을 낼 수 없어요.'); return; }
    kb.string = ns;
    edit((n, score, chain) => { for (const x of chain) place(x, score, ns, x.midi - score.tuning[ns]); }, null);
  }
  function shiftPitch(delta) {
    const c = current(); if (!c || c.n.type === 'rest') return;
    const s = c.s, midi = c.n.midi + delta;
    const choices = s.tuning.map((open, string) => ({ string, fret: midi - open })).filter(p => p.fret >= 0 && p.fret <= (s.maxFrets || 24))
      .sort((a, b) => Math.abs(a.string - c.n.string) - Math.abs(b.string - c.n.string) || a.fret - b.fret);
    if (!choices.length) { toast('이 베이스의 음역을 벗어나요.'); return; }
    edit((n, score, chain) => { for (const x of chain) place(x, score, choices[0].string, choices[0].fret); }, `${noteName(midi)}로 바꿨어요`);
  }
  function toRest() {
    const c = current(); if (!c || c.n.type === 'rest') return;
    edit((n, score, chain, flat) => {
      for (const x of chain) {
        const i = flat.indexOf(x);
        for (const k of ['string', 'fret', 'midi', 'name', 'velocity', 'technique', 'techniqueSource', 'rightHand', 'shift', 'tieToNext', 'tieFromPrevious', 'reviewed', 'edited']) delete x[k];
        x.type = 'rest';
        if (flat[i - 1]) delete flat[i - 1].tieToNext;
        if (flat[i + 1]) delete flat[i + 1].tieFromPrevious;
      }
    }, '쉼표로 바꿨어요');
  }
  function toggleGhost() {
    const c = current(); if (!c || c.n.type === 'rest') return;
    edit(n => { n.type = n.type === 'ghost' ? 'note' : 'ghost'; if (n.type === 'ghost') { delete n.tieToNext; delete n.tieFromPrevious; } }, null);
  }
  function toggleTech(t) {
    const c = current(); if (!c || c.n.type === 'rest') return;
    edit(n => { if (n.technique === t) { delete n.technique; delete n.techniqueSource; } else { n.technique = t; n.techniqueSource = 'manual'; } }, null);
  }
  function step(dir) {
    const s = player().getScore(); let bar = kb.bar, idx = kb.idx + dir;
    while (true) {
      const notes = levelNotes(s, bar);
      if (idx >= 0 && idx < notes.length) break;
      bar += dir; if (bar < 1 || bar > s.measures.length) return;
      idx = dir > 0 ? 0 : levelNotes(s, bar).length - 1;
    }
    select(bar, idx);
    const n = levelNotes(s, bar)[idx];
    if (bar !== player().getState().currentBar) player().seekNote(bar, n.beat);
  }
  function onKey(e) {
    if (!kb.on || e.defaultPrevented) return;
    const t = e.target; if (t && (t.isContentEditable || t.closest?.('input, select, textarea, [contenteditable="true"]'))) return;
    if (document.querySelector('dialog[open]')) return;
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); (e.shiftKey ? gen().redoEdit : gen().undoEdit)?.(); return; }
    if (mod && (k === 'y' || k === 'Y')) { e.preventDefault(); gen().redoEdit?.(); return; }
    if (mod || e.repeat && /^[0-9]$/.test(k)) return;
    if (/^[0-9]$/.test(k)) {
      e.preventDefault();
      kb.digits = (kb.digits + k).slice(-2);
      clearTimeout(kb.digitTimer);
      const v = +kb.digits;
      if (kb.digits.length === 2 || v > 2) { const f = v; kb.digits = ''; setFret(f); }
      else { describe(); kb.digitTimer = setTimeout(() => { const f = +kb.digits; kb.digits = ''; if (!Number.isNaN(f)) setFret(f); }, 650); }
      return;
    }
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    switch (k) {
      case 'ArrowUp': handled(); e.altKey ? shiftPitch(12) : e.shiftKey ? shiftPitch(1) : moveString(1); break;
      case 'ArrowDown': handled(); e.altKey ? shiftPitch(-12) : e.shiftKey ? shiftPitch(-1) : moveString(-1); break;
      case 'ArrowLeft': handled(); step(-1); break;
      case 'ArrowRight': handled(); step(1); break;
      case 'Delete': case 'Backspace': handled(); toRest(); break;
      case 'x': case 'X': handled(); toggleGhost(); break;
      case 'h': case 'H': handled(); toggleTech('hammer'); break;
      case 'p': case 'P': handled(); toggleTech('pull'); break;
      case 's': case 'S': handled(); toggleTech('slide'); break;
      case 't': case 'T': handled(); toggleTech('slap'); break;
      case 'o': case 'O': handled(); toggleTech('pop'); break;
      case 'Enter': { const c = current(); if (c && c.n.type !== 'rest') { handled(); player().auditionPitch(c.n.midi); } break; }
      case 'Escape': handled(); setMode(false); break;
      default: break;
    }
  }
  // clicking a note (or a spot on a bar) picks what the keys edit
  function onClick(e) {
    if (!kb.on) return;
    const g = e.target.closest?.('[data-note-index]');
    let bar = null;
    const card = e.target.closest?.('.measure-card[data-bar]'), full = e.target.closest?.('.full-score-measure[data-full-bar]'), desk = e.target.closest?.('#deskBars button[data-bar]');
    if (card) bar = +card.dataset.bar; else if (full) bar = +full.dataset.fullBar; else if (desk) bar = +desk.dataset.bar;
    if (!bar) return;
    if (g) { select(bar, +g.dataset.noteIndex); return; }
    // empty spot on a measure card: choose the event under the pointer, and the string from its height
    const svg = card && card.querySelector('svg');
    if (svg) {
      const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      const s = player().getScore(), notes = levelNotes(s, bar), beat = (p.x - 56) / 600 * barBeatsOf(s);
      let idx = notes.findIndex(n => beat >= n.beat - 1e-6 && beat < n.beat + n.duration);
      if (idx < 0) idx = beat < 0 ? 0 : notes.length - 1;
      const count = s.tuning.length, bottom = 70 + (count - 1) * 28;
      kb.string = Math.max(0, Math.min(count - 1, Math.round((bottom - p.y) / 28)));
      select(bar, idx);
    }
  }

  /* ---------------- chord tools ---------------- */
  const STYLES = [
    ['arp8', '아르페지오 (8분음표)', '루트 → 5도 → 7도·옥타브 → 10도를 8분음표로 펼쳐요'],
    ['arp16', '아르페지오 (16분음표)', '같은 음들을 16분음표로 오르내려요. 느린 곡에 좋아요'],
    ['walk', '워킹 베이스', '박마다 코드 톤을 걷다가 다음 코드 근음으로 반음 접근해요'],
    ['root58', '루트-5도-옥타브', '한 음씩 루트 → 5도 → 옥타브 → 5도. 가장 쉬워요']
  ];
  // GPT score ⇄ chordsolo.js (ticks of 48 per quarter, string 0 = highest)
  function toLegacy(s, level) {
    const T = barBeatsOf(s) * 48, count = s.tuning.length, out = [];
    s.measures.forEach((m, mi) => (m.notes[level] || []).forEach(n => { if (n.type === 'rest') return; out.push({ m: mi, t: Math.round(n.beat * 48), d: Math.round(n.duration * 48), s: count - 1 - n.string, f: n.fret, x: n.type === 'ghost' ? 1 : 0, l: n.tieFromPrevious ? 1 : 0 }); }));
    return { notes: out, T, tuningHL: s.tuning.slice().reverse() };
  }
  // Krumhansl-Schmuckler key estimate from note durations
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const PC = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  function estimateKey(notes) {
    const h = new Array(12).fill(0); let tot = 0;
    for (const n of notes) { h[((n.midi % 12) + 12) % 12] += n.dur; tot += n.dur; }
    if (!tot) return null;
    const corr = (prof, r) => { const mx = h.reduce((a, b) => a + b) / 12, my = prof.reduce((a, b) => a + b) / 12; let a = 0, b = 0, c = 0; for (let i = 0; i < 12; i++) { const x = h[(i + r) % 12] - mx, y = prof[i] - my; a += x * y; b += x * x; c += y * y; } return a / Math.sqrt(b * c || 1); };
    let best = { score: -2 };
    for (let r = 0; r < 12; r++) { const a = corr(MAJ, r), b = corr(MIN, r); if (a > best.score) best = { score: a, tonic: r, minor: false }; if (b > best.score) best = { score: b, tonic: r, minor: true }; }
    best.scale = (best.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map(x => (x + best.tonic) % 12);
    best.name = PC[best.tonic] + (best.minor ? ' 단조 (minor)' : ' 장조 (major)');
    return best;
  }
  function guessProgression() {
    const s = player().getScore(), lv = s.measures[0].notes.advanced ? 'advanced' : player().getState().level;
    const L = toLegacy(s, lv);
    if (!L.notes.length) return '';
    let key = null;
    try { key = estimateKey(L.notes.map(n => ({ midi: L.tuningHL[n.s] + n.f, dur: n.d }))); } catch (_) { key = null; }
    return window.BTC.guessFromNotes(L.notes, { T: L.T, beatT: 48, tuning: L.tuningHL, key });
  }
  function currentProgression() {
    const s = player().getScore(), bb = barBeatsOf(s);
    if (!s.measures.some(m => m.chords && m.chords.length)) return '';
    let prev = '';
    return s.measures.map(m => {
      const cs = (m.chords || []).slice().sort((a, b) => a.beat - b.beat);
      if (!cs.length) return '%';
      // evenly split bars read back as "A B"; uneven splits keep the order
      const txt = cs.map(c => c.symbol).join(' ');
      const r = txt === prev ? '%' : txt; prev = txt; void bb; return r;
    }).join(' | ');
  }
  function chordsFromText(txt, s) {
    const bb = barBeatsOf(s), P = window.BTC.parseProgression(txt, s.meter[0], 48 * 4 / s.meter[1]);
    return P;
  }
  async function applyChordNames(txt) {
    const s = player().getScore(), bb = barBeatsOf(s);
    const P = txt.trim() ? chordsFromText(txt, s) : { items: [], bad: [], bars: 0 };
    const ok = await gen().applyScoreEdit(score => {
      score.measures.forEach(m => { m.chords = []; });
      for (const it of P.items) {
        const m = score.measures[it.bar]; if (!m) continue;
        const beat = it.start / 48, dur = Math.min(it.dur / 48, bb - beat);
        if (it.cont && m.chords.length) { m.chords[m.chords.length - 1].duration += dur; continue; }
        m.chords.push({ beat, duration: dur, symbol: it.chord.name.slice(0, 40) });
      }
    }, { seek: false });
    if (ok !== false) toast(P.items.length ? `코드 이름을 ${P.items.length}개 달았어요${P.bad.length ? ` · 읽지 못한 코드: ${P.bad.join(', ')}` : ''}` : '코드 이름을 지웠어요');
  }
  // build a monophonic level from legacy notes for measure count bars
  function levelFromLegacy(notes, bars, bb, tuning) {
    const count = tuning.length, per = Array.from({ length: bars }, () => []);
    for (const n of notes) if (per[n.m]) per[n.m].push(n);
    return per.map(list => {
      list.sort((a, b) => a.t - b.t);
      const out = []; let cur = 0;
      for (const n of list) {
        const beat = n.t / 48; let dur = n.d / 48;
        if (beat < cur - 1e-6) continue; // monophonic: drop overlaps
        if (beat > cur + 1e-6) out.push({ beat: cur, duration: beat - cur, type: 'rest' });
        dur = Math.min(dur, bb - beat); if (dur < .25) continue;
        const string = count - 1 - n.s, midi = tuning[string] + n.f;
        out.push({ beat, duration: dur, type: 'note', string, fret: n.f, midi, velocity: .72, name: noteName(midi) });
        cur = beat + dur;
      }
      if (cur < bb - 1e-6) out.push({ beat: cur, duration: bb - cur, type: 'rest' });
      // rests shorter than a 16th are absorbed into the previous note
      for (let i = out.length - 1; i > 0; i--) if (out[i].type === 'rest' && out[i].duration < .25) { out[i - 1].duration += out[i].duration; out.splice(i, 1); }
      if (out[0] && out[0].duration < .25) { out[0].type = 'rest'; }
      return out;
    });
  }
  async function makeSolo(txt, style) {
    const s = player().getScore(), bb = barBeatsOf(s), beatT = 48 * 4 / s.meter[1];
    const P = chordsFromText(txt, s);
    if (!P.items.length) { toast('코드를 읽지 못했어요. 예: Am7 | Dm7 G7 | Cmaj7'); return; }
    const opts = { tuning: s.tuning.slice().reverse(), maxFret: 12, beatT, beatsPerBar: s.meter[0], T: bb * 48 };
    const adv = window.BTC.generate(P.items, style, opts).notes;
    const mid = window.BTC.generate(P.items, style === 'root58' ? 'arp8' : 'root58', opts).notes;
    // 초급: the root held for each chord
    const beg = window.BTC.generate(P.items, 'root58', opts).notes.filter(n => P.items.some(it => it.bar === n.m && it.start === n.t)).map(n => {
      const it = P.items.find(x => x.bar === n.m && x.start === n.t); return Object.assign({}, n, { d: it.dur });
    });
    const bars = P.bars;
    const levels = { beginner: levelFromLegacy(beg, bars, bb, s.tuning), intermediate: levelFromLegacy(mid, bars, bb, s.tuning), advanced: levelFromLegacy(adv, bars, bb, s.tuning) };
    const measures = Array.from({ length: bars }, (_, i) => ({ index: i + 1, chords: [], notes: { beginner: levels.beginner[i], intermediate: levels.intermediate[i], advanced: levels.advanced[i] } }));
    for (const it of P.items) { const m = measures[it.bar]; if (m && !it.cont) m.chords.push({ beat: it.start / 48, duration: Math.min(it.dur / 48, bb - it.start / 48), symbol: it.chord.name.slice(0, 40) }); }
    const keep = bars === s.measures.length;
    const score = {
      title: `${(s.title || '내 곡').replace(/\s*\(코드 솔로\)$/, '').slice(0, 66)} (코드 솔로)`, originalTitle: s.originalTitle || '', artist: s.artist || '',
      videoId: keep ? s.videoId : null, youtubeStart: keep ? s.youtubeStart || 0 : 0, bpm: s.bpm, firstDownbeat: keep ? s.firstDownbeat : 0, meter: s.meter.slice(), tuning: s.tuning.slice(), stringCount: s.tuning.length,
      playStyle: 'fingerstyle', handSpan: s.handSpan || 'compact', kind: 'original_practice_accompaniment_not_recorded_bass_transcription',
      sections: keep && s.sections ? s.sections.map(x => ({ startBar: x.startBar, endBar: x.endBar, label: x.label, tip: x.tip || '' })) : [{ startBar: 1, endBar: bars, label: '전체 곡', tip: '' }],
      levels: { beginner: { title: '초급 · 코드마다 근음', description: '코드가 바뀔 때 근음 하나를 길게 쳐요.' }, intermediate: { title: '중급 · 루트와 5도', description: '루트·5도·옥타브로 리듬을 만들어요.' }, advanced: { title: `상급 · ${STYLES.find(x => x[0] === style)[1]}`, description: '코드 진행만으로 만든 솔로 베이스 편곡이에요.' } },
      measures
    };
    try {
      const row = await gen().openAsCopy(score, { keepAudio: keep, level: 'advanced' });
      toast(`${STYLES.find(x => x[0] === style)[1]} 방식으로 ${bars}마디를 만들어 새 악보로 저장했어요${row ? '' : ' (보관함 저장은 하지 못했어요)'}. 원래 곡은 악보 보관함에 그대로 있어요.`);
    } catch (e) { toast(e.message || '편곡을 만들지 못했어요.'); }
  }
  function chordDialog() {
    let d = $('chordDialog');
    if (!d) {
      d = document.createElement('dialog'); d.id = 'chordDialog'; d.className = 'chord-dialog';
      document.body.appendChild(d);
    }
    const prog = currentProgression() || guessProgression() || 'Am7 | Dm7 G7 | Cmaj7 | Fmaj7';
    d.innerHTML = `<form method="dialog" class="chord-form">
      <div class="cd-head"><h2>코드 · 솔로 베이스</h2><button value="cancel" class="cd-x" aria-label="닫기">×</button></div>
      <p class="cd-help">코드를 마디마다 <b>|</b>로 나눠 적어요. 한 마디에 여러 개를 적으면 박을 똑같이 나눠요. <b>%</b>는 앞 코드를 한 마디 더 쳐요. 예: <code>Am7 | Dm7 G7 | Cmaj7</code></p>
      <textarea id="cdProg" rows="4" spellcheck="false" aria-label="코드 진행">${esc(prog)}</textarea>
      <div class="cd-row"><button type="button" class="button button-quiet" id="cdGuess">베이스 라인에서 코드 추정</button><button type="button" class="button button-outline" id="cdLabel">타브 위에 코드 이름 달기</button></div>
      <p class="cd-note">추정은 상급 베이스 라인과 조성으로 짐작해요. 원곡을 들으며 틀린 코드를 고쳐 주세요. 칸을 비우고 "코드 이름 달기"를 누르면 지워져요.</p>
      <h3>코드 진행으로 솔로 베이스 편곡</h3>
      <div class="cd-styles" role="radiogroup">${STYLES.map(([k, n, h], i) => `<label class="cd-style"><input type="radio" name="cdStyle" value="${k}"${i === 0 ? ' checked' : ''}><span><b>${n}</b><small>${h}</small></span></label>`).join('')}</div>
      <p class="cd-note">상급은 고른 방식, 중급은 루트·5도, 초급은 코드마다 근음으로 만들어 <b>새 악보</b>로 저장해요. 지금 곡과 마디 수가 같으면 원곡 싱크도 이어져요.</p>
      <div class="cd-row end"><button value="cancel" class="button button-quiet">닫기</button><button type="button" class="button" id="cdSolo">솔로 베이스 만들기</button></div>
    </form>`;
    d.querySelector('#cdGuess').onclick = () => { const g = guessProgression(); if (g) d.querySelector('#cdProg').value = g; else toast('추정할 베이스 음이 없어요.'); };
    d.querySelector('#cdLabel').onclick = async () => { const v = d.querySelector('#cdProg').value; d.close(); await applyChordNames(v); };
    d.querySelector('#cdSolo').onclick = async () => { const v = d.querySelector('#cdProg').value, st = (d.querySelector('input[name=cdStyle]:checked') || {}).value || 'arp8'; d.close(); await makeSolo(v, st); };
    d.showModal();
  }

  /* ---------------- wiring ---------------- */
  function addButtons() {
    const bar = document.querySelector('.score-view-switch');
    if (!bar || $('kbEditBtn')) return;
    const kbBtn = document.createElement('button');
    kbBtn.id = 'kbEditBtn'; kbBtn.type = 'button'; kbBtn.className = 'button button-quiet'; kbBtn.setAttribute('aria-pressed', 'false');
    kbBtn.title = '음을 눌러 고르고 숫자 키로 프렛, 화살표로 줄과 위치를 바꿔요'; kbBtn.textContent = '키보드 편집';
    kbBtn.onclick = () => setMode(!kb.on);
    const chBtn = document.createElement('button');
    chBtn.id = 'chordToolsBtn'; chBtn.type = 'button'; chBtn.className = 'button button-quiet'; chBtn.textContent = '코드 · 솔로';
    chBtn.title = '코드 이름 추정·표시, 코드 진행으로 솔로 베이스 편곡';
    chBtn.onclick = chordDialog;
    bar.appendChild(kbBtn); bar.appendChild(chBtn);
  }
  function init() {
    if (!window.BassPractice) return;
    addButtons();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('bass-score-loaded', () => { requestAnimationFrame(() => { describe(); highlight(); }); });
    const sc = $('score'); if (sc) new MutationObserver(() => { if (kb.on) highlight(); }).observe(sc, { childList: true, subtree: true });
    const fs = document.querySelector('.full-score-pages, #fullScore'); if (fs) new MutationObserver(() => { if (kb.on) highlight(); }).observe(fs, { childList: true, subtree: true });
  }
  window.BassStudioPlus = { setKeyboardEditing: setMode, select, openChordTools: chordDialog, guessProgression, applyChordNames, makeSolo };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
