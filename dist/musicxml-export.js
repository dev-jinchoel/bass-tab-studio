/* MusicXML export that keeps string and fret (Guitar Pro 8, MuseScore, TuxGuitar).
   Every difficulty level becomes its own track, the level on screen first. */
(() => {
  'use strict';
  const DIV = 24; // divisions per quarter note: 16ths (6) and 8th-note triplets (8) are whole numbers
  const LEVEL_NAMES = { starter: '입문', beginner: '초급', intermediate: '중급', advanced: '상급' };
  const STEPS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  const ALTER = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
  const esc = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  // note lengths MusicXML can write directly (in divisions)
  const PLAIN = [[96, 'whole', 0], [72, 'half', 1], [48, 'half', 0], [36, 'quarter', 1], [24, 'quarter', 0], [18, 'eighth', 1], [12, 'eighth', 0], [9, '16th', 1], [6, '16th', 0], [3, '32nd', 0]];
  const TRIPLET = { 32: 'half', 16: 'quarter', 8: 'eighth', 4: '16th' };
  function pieces(d, triplet) {
    if (triplet && TRIPLET[d]) return [{ d, type: TRIPLET[d], dot: 0, tuplet: true }];
    if (triplet) { // triplet lengths that are not a single value: split into triplet units
      const out = []; let left = d;
      for (const u of [32, 16, 8, 4]) while (left >= u) { out.push({ d: u, type: TRIPLET[u], dot: 0, tuplet: true }); left -= u; }
      if (left > 0) out.push(...pieces(left, false));
      return out;
    }
    const out = []; let left = d;
    while (left > 0) {
      const p = PLAIN.find(([v]) => v <= left) || [left, '32nd', 0];
      out.push({ d: p[0], type: p[1], dot: p[2] }); left -= p[0];
    }
    return out;
  }
  function harmonyXml(sym, offset) {
    const c = window.BTC && window.BTC.parseChord ? window.BTC.parseChord(sym) : null;
    if (!c) return `<direction placement="above"><direction-type><words>${esc(sym)}</words></direction-type>${offset ? `<offset>${offset}</offset>` : ''}</direction>`;
    const q = c.q;
    const kind = q.t == null ? 'power' : q.t === 5 ? (q.s === 10 ? 'dominant' : 'suspended-fourth') : q.t === 2 ? 'suspended-second'
      : q.f === 6 ? (q.s === 10 ? 'half-diminished' : q.s === 9 ? 'diminished-seventh' : 'diminished') : q.f === 8 ? 'augmented'
      : q.t === 3 ? (q.s === 10 ? 'minor-seventh' : q.s === 11 ? 'major-minor' : q.s === 9 ? 'minor-sixth' : 'minor')
      : (q.s === 10 ? 'dominant' : q.s === 11 ? 'major-seventh' : q.s === 9 ? 'major-sixth' : 'major');
    const sfx = sym.replace(/^[A-Ga-g][#♯b♭]?/, '').replace(/\/.*$/, '');
    const bass = c.bass !== c.pc ? `<bass><bass-step>${STEPS[c.bass]}</bass-step>${ALTER[c.bass] ? '<bass-alter>1</bass-alter>' : ''}</bass>` : '';
    return `<harmony print-frame="no"><root><root-step>${STEPS[c.pc]}</root-step>${ALTER[c.pc] ? '<root-alter>1</root-alter>' : ''}</root><kind text="${esc(sfx)}">${kind}</kind>${bass}${offset ? `<offset>${offset}</offset>` : ''}</harmony>`;
  }
  function partXml(score, level, id) {
    const meter = score.meter || [4, 4], tuning = score.tuning, count = tuning.length;
    const sectionAt = new Map((score.sections || []).map(s => [s.startBar, s.label]));
    // legato marks: a technique on a note describes how it is reached from the note before
    const flat = score.measures.flatMap(m => m.notes[level] || []);
    const legato = new Map();
    flat.forEach((n, i) => {
      if (n.type === 'note' && ['hammer', 'pull', 'slide'].includes(n.technique)) {
        const p = flat[i - 1];
        if (p && p.type === 'note') { legato.set(p, Object.assign(legato.get(p) || {}, { start: n.technique })); legato.set(n, Object.assign(legato.get(n) || {}, { stop: n.technique })); }
      }
    });
    const x = [`<part id="${id}">`];
    score.measures.forEach((m, mi) => {
      x.push(`<measure number="${mi + 1}">`);
      if (mi === 0) {
        x.push(`<attributes><divisions>${DIV}</divisions><key><fifths>0</fifths></key><time><beats>${meter[0]}</beats><beat-type>${meter[1]}</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>${count}</staff-lines>${tuning.map((t, i) => `<staff-tuning line="${i + 1}"><tuning-step>${STEPS[t % 12]}</tuning-step>${ALTER[t % 12] ? '<tuning-alter>1</tuning-alter>' : ''}<tuning-octave>${Math.floor(t / 12) - 1}</tuning-octave></staff-tuning>`).join('')}</staff-details></attributes>`);
        x.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(score.bpm)}</per-minute></metronome></direction-type><sound tempo="${+score.bpm.toFixed(2)}"/></direction>`);
      }
      if (sectionAt.has(mi + 1)) x.push(`<direction placement="above"><direction-type><rehearsal>${esc(sectionAt.get(mi + 1))}</rehearsal></direction-type></direction>`);
      for (const c of m.chords || []) if (c.symbol) x.push(harmonyXml(c.symbol, Math.round(c.beat * DIV)));
      for (const n of m.notes[level] || []) {
        const total = Math.round(n.duration * DIV), triplet = n.tuplet === 3 || total % 3 !== 0 && total % 4 === 0 && !PLAIN.some(([v]) => v === total);
        const parts = pieces(total, triplet);
        parts.forEach((p, k) => {
          const first = k === 0, last = k === parts.length - 1;
          let s = '<note>';
          if (n.type === 'rest') s += '<rest/>';
          else s += `<pitch><step>${STEPS[n.midi % 12]}</step>${ALTER[n.midi % 12] ? '<alter>1</alter>' : ''}<octave>${Math.floor(n.midi / 12) - 1}</octave></pitch>`;
          s += `<duration>${p.d}</duration>`;
          const tieStart = n.type === 'note' && (!last || n.tieToNext), tieStop = n.type === 'note' && (!first || n.tieFromPrevious);
          if (tieStop) s += '<tie type="stop"/>';
          if (tieStart) s += '<tie type="start"/>';
          s += `<voice>1</voice><type>${p.type}</type>${p.dot ? '<dot/>' : ''}`;
          if (p.tuplet) s += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
          if (n.type === 'ghost') s += '<notehead>x</notehead>';
          if (n.type !== 'rest') {
            const tech = [`<string>${count - n.string}</string>`, `<fret>${n.fret}</fret>`];
            const lg = legato.get(n) || {};
            if (first && lg.stop && lg.stop !== 'slide') tech.push(`<${lg.stop === 'hammer' ? 'hammer-on' : 'pull-off'} type="stop"/>`);
            if (last && lg.start && lg.start !== 'slide') tech.push(`<${lg.start === 'hammer' ? 'hammer-on' : 'pull-off'} type="start">${lg.start === 'hammer' ? 'H' : 'P'}</${lg.start === 'hammer' ? 'hammer-on' : 'pull-off'}>`);
            if (first && n.technique === 'slap') tech.push('<other-technical>T</other-technical>');
            if (first && n.technique === 'pop') tech.push('<other-technical>P</other-technical>');
            let nots = `<technical>${tech.join('')}</technical>`;
            if (tieStop) nots += '<tied type="stop"/>';
            if (tieStart) nots += '<tied type="start"/>';
            if (first && lg.stop === 'slide') nots += '<slide type="stop" line-type="solid"/>';
            if (last && lg.start === 'slide') nots += '<slide type="start" line-type="solid"/>';
            s += `<notations>${nots}</notations>`;
          }
          s += '</note>';
          x.push(s);
        });
      }
      x.push('</measure>');
    });
    x.push('</part>');
    return x.join('\n');
  }
  function build(score, firstLevel) {
    const levels = Object.keys(score.levels || {}).length ? Object.keys(score.levels) : ['beginner', 'intermediate', 'advanced'];
    const order = [firstLevel].concat(levels.filter(l => l !== firstLevel)).filter(l => score.measures[0] && score.measures[0].notes[l]);
    const x = ['<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
      '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
      '<score-partwise version="4.0">',
      `<work><work-title>${esc(score.title || '베이스 타브')}</work-title></work>`,
      `<identification>${score.artist ? `<creator type="composer">${esc(score.artist)}</creator>` : ''}<encoding><software>베이스 연습실</software></encoding></identification>`,
      '<part-list>' + order.map((l, i) => `<score-part id="P${i + 1}"><part-name>Bass (${LEVEL_NAMES[l] || l})</part-name><score-instrument id="P${i + 1}-I1"><instrument-name>Electric Bass</instrument-name></score-instrument><midi-instrument id="P${i + 1}-I1"><midi-channel>${i + 1}</midi-channel><midi-program>34</midi-program></midi-instrument></score-part>`).join('') + '</part-list>'];
    order.forEach((l, i) => x.push(partXml(score, l, `P${i + 1}`)));
    x.push('</score-partwise>');
    return x.join('\n');
  }
  function download() {
    const player = window.BassPractice;
    if (!player) return;
    const score = player.getScore(), level = player.getState().level;
    const xml = build(score, level);
    const blob = new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    const name = (score.title || 'bass-tab').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60) || 'bass-tab';
    a.href = url; a.download = `${name}-bass.musicxml`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    const msg = '기타프로8에서 파일 → 가져오기 → MusicXML로 여세요. 난이도마다 트랙이 하나씩 들어 있고, 줄·프렛이 그대로 유지돼요.';
    note(msg);
  }
  let timer = 0;
  function note(msg) {
    const t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false; t.classList.add('is-visible');
    clearTimeout(timer); timer = setTimeout(() => { t.classList.remove('is-visible'); t.hidden = true; }, 4200);
  }
  window.BassMusicXML = { build, download, note };
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.getElementById('musicxmlBtn');
    if (b) b.addEventListener('click', download);
  });
})();
