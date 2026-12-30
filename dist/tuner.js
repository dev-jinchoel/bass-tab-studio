/* 베이스 튜너 — 오디오 인터페이스 입력으로 음높이를 잰다.
 * 감지: 저역 통과 → 12 kHz로 줄이기 → McLeod 피치(NSDF). 5현 저음 B(약 31 Hz)까지 잡는다.
 * 입력은 BassInput(저지연 설정)을 쓴다.
 */
(function () {
  'use strict';
  const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const STORE = 'bass-tuner-v1';

  // ---------- 감지 (화면과 분리해 테스트할 수 있게) ----------
  function lowpass(x, sr, fc) {
    const w = 2 * Math.PI * fc / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Math.SQRT1_2);
    const a0 = 1 + al, b0 = (1 - c) / 2 / a0, b1 = (1 - c) / a0, b2 = b0, a1 = -2 * c / a0, a2 = (1 - al) / a0;
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  }

  // 1차: 1 kHz 아래로 넓게 보고 기음을 찾는다.
  // 2차: 기음의 약 2배 위를 깎아 거의 사인파로 만든 뒤 다시 재서, 배음이 살짝 높게 울리는 현의 성질(비조화성) 때문에
  //      바늘이 샵 쪽으로 치우치는 걸 줄인다.
  function detect(buf, sr, opt = {}) {
    const minHz = opt.minHz || 26, maxHz = opt.maxHz || 450, gate = opt.gate == null ? 0.004 : opt.gate;
    let sum = 0, peak = 0;
    for (let i = 0; i < buf.length; i++) { const v = buf[i]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
    const rms = Math.sqrt(sum / buf.length);
    if (rms < gate) return { freq: 0, clarity: 0, rms, peak };
    const coarse = mpm(buf, sr, 1000, minHz, maxHz);
    if (!coarse.freq) return { freq: 0, clarity: 0, rms, peak };
    const fine = mpm(buf, sr, Math.max(70, coarse.freq * 1.8), coarse.freq / 1.25, coarse.freq * 1.25, 3);
    const use = fine.freq && Math.abs(1200 * Math.log2(fine.freq / coarse.freq)) < 60 ? fine : coarse;
    return { freq: use.freq, clarity: coarse.clarity, rms, peak };
  }

  function mpm(buf, sr, cutoff, minHz, maxHz, passes = 2) {
    let f = buf;
    for (let p = 0; p < passes; p++) f = lowpass(f, sr, cutoff);
    const d = Math.max(1, Math.floor(sr / 11000)), fs = sr / d;
    const N = Math.min(2048, Math.floor(f.length * 0.88 / d)); // 앞쪽 필터 과도 구간은 버린다
    const x = new Float32Array(N), off = f.length - N * d;
    let mean = 0;
    for (let i = 0; i < N; i++) { x[i] = f[off + i * d]; mean += x[i]; }
    mean /= N; for (let i = 0; i < N; i++) x[i] -= mean;
    const minLag = Math.max(2, Math.floor(fs / maxHz)), maxLag = Math.min(Math.floor(fs / minHz), Math.floor(N * 0.6));
    const nsdf = new Float32Array(maxLag + 2);
    let m = 0; for (let i = 0; i < N; i++) m += 2 * x[i] * x[i];
    for (let t = 0; t <= maxLag + 1; t++) {
      if (t > 0) m -= x[N - t] * x[N - t] + x[t - 1] * x[t - 1];
      let r = 0; const lim = N - t;
      for (let j = 0; j < lim; j++) r += x[j] * x[j + t];
      nsdf[t] = m > 1e-12 ? 2 * r / m : 0;
    }
    // 양수 구간마다 최댓값 → 가장 큰 값의 90%를 넘는 첫 봉우리
    const peaks = [];
    let t = 1;
    while (t <= maxLag && nsdf[t] > 0) t++;
    while (t <= maxLag) {
      while (t <= maxLag && nsdf[t] <= 0) t++;
      let best = -1, bt = -1;
      while (t <= maxLag && nsdf[t] > 0) { if (nsdf[t] > best) { best = nsdf[t]; bt = t; } t++; }
      if (bt >= minLag && bt < maxLag) peaks.push([bt, best]);
    }
    if (!peaks.length) return { freq: 0, clarity: 0 };
    const top = Math.max(...peaks.map(p => p[1]));
    const [bt, bv] = peaks.find(p => p[1] >= top * 0.9);
    const a = nsdf[bt - 1], b = nsdf[bt], c = nsdf[bt + 1], den = a - 2 * b + c;
    const shift = Math.abs(den) > 1e-9 ? 0.5 * (a - c) / den : 0;
    const clarity = Math.abs(den) > 1e-9 ? b - 0.25 * (a - c) * shift : bv;
    return { freq: fs / (bt + shift), clarity: Math.min(1, clarity) };
  }

  const midiOf = (hz, a4) => 69 + 12 * Math.log2(hz / a4);
  const hzOf = (midi, a4) => a4 * Math.pow(2, (midi - 69) / 12);
  const nameOf = midi => { const n = Math.round(midi); return { name: NAMES[((n % 12) + 12) % 12], octave: Math.floor(n / 12) - 1, midi: n }; };

  // ---------- 화면 ----------
  let saved = { a4: 440 };
  try { saved = Object.assign(saved, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (_) {}
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (_) {} };

  let dlg, el = {}, analyser = null, sink = null, raf = 0, lastRun = 0, buf = null;
  let lock = null;           // 고정한 줄의 MIDI (null이면 자동)
  let hist = [], shown = null, cand = null, candCount = 0, centsEma = null, lastHeard = 0, inTuneSince = 0;

  const $ = id => document.getElementById(id);
  const toast = msg => {
    const t = $('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false; t.classList.add('is-visible');
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.classList.remove('is-visible'); t.hidden = true; }, 2600);
  };
  const tuning = () => {
    try { const s = window.BassPractice && window.BassPractice.getScore(); if (s && Array.isArray(s.tuning) && s.tuning.length) return s.tuning.slice(); } catch (_) {}
    return [28, 33, 38, 43];
  };

  function gaugeSvg() {
    let ticks = '';
    for (let c = -50; c <= 50; c += 5) {
      const ang = c * 0.9 * Math.PI / 180, big = c % 25 === 0;
      const r1 = big ? 78 : 83, r2 = 90;
      ticks += `<line x1="${(100 + r1 * Math.sin(ang)).toFixed(1)}" y1="${(104 - r1 * Math.cos(ang)).toFixed(1)}" x2="${(100 + r2 * Math.sin(ang)).toFixed(1)}" y2="${(104 - r2 * Math.cos(ang)).toFixed(1)}" class="${big ? 'tk big' : 'tk'}"/>`;
    }
    return `<svg viewBox="0 0 200 112" class="tuner-gauge" aria-hidden="true">
      <path d="M ${100 - 90 * Math.sin(Math.PI / 40)} ${104 - 90 * Math.cos(Math.PI / 40)} A 90 90 0 0 1 ${100 + 90 * Math.sin(Math.PI / 40)} ${104 - 90 * Math.cos(Math.PI / 40)}" class="zone"/>
      ${ticks}
      <text x="22" y="108" class="lbl">−50</text><text x="178" y="108" class="lbl" text-anchor="end">+50</text>
      <g id="tunerNeedle" class="needle"><line x1="100" y1="104" x2="100" y2="22"/><circle cx="100" cy="104" r="5"/></g>
    </svg>`;
  }

  function build() {
    if (dlg) return;
    dlg = document.createElement('dialog');
    dlg.id = 'tunerDialog'; dlg.className = 'tuner-dialog';
    dlg.setAttribute('aria-labelledby', 'tunerTitle');
    dlg.innerHTML = `
      <div class="tuner-head">
        <div><h2 id="tunerTitle">튜너</h2><p>인터페이스의 악기(INST/Hi-Z) 입력에 베이스를 꽂고 줄을 하나씩 튕겨 주세요.</p></div>
        <button type="button" class="icon-button tuner-x" data-close aria-label="튜너 닫기">✕</button>
      </div>
      <div class="tuner-input">
        <label>입력 장치<select id="tunerDevice"><option value="">기본 입력</option></select></label>
        <label>입력 채널<select id="tunerChannel"><option value="mix">자동 (1·2 합침)</option><option value="0">입력 1</option><option value="1">입력 2</option></select></label>
        <button type="button" id="tunerConnect" class="button button-play">입력 연결</button>
      </div>
      <div class="tuner-meter" aria-hidden="true"><i id="tunerLevel"></i><b id="tunerClip">클립</b></div>
      <div class="tuner-display" id="tunerDisplay" data-state="idle">
        ${gaugeSvg()}
        <div class="tuner-note"><span id="tunerNote">–</span><small id="tunerOct"></small></div>
        <div class="tuner-cents" id="tunerCents" aria-live="polite">입력을 연결하면 시작해요</div>
        <div class="tuner-hz" id="tunerHz">&nbsp;</div>
      </div>
      <div class="tuner-strings" id="tunerStrings" role="group" aria-label="맞출 줄"></div>
      <div class="tuner-foot">
        <label class="tuner-a4">기준 A4 <input id="tunerA4" type="number" min="430" max="450" step="1" value="${saved.a4}"> Hz</label>
        <button type="button" id="tunerRef" class="button button-quiet">기준음 듣기</button>
      </div>
      <p class="tuner-status" id="tunerStatus">저지연 입력: 브라우저의 에코 제거·잡음 제거·자동 볼륨을 끄고 받아요.</p>`;
    document.body.appendChild(dlg);
    ['tunerDevice', 'tunerChannel', 'tunerConnect', 'tunerLevel', 'tunerClip', 'tunerDisplay', 'tunerNote', 'tunerOct', 'tunerCents', 'tunerHz', 'tunerStrings', 'tunerA4', 'tunerRef', 'tunerStatus', 'tunerNeedle']
      .forEach(id => { el[id] = $(id); });
    el.tunerChannel.value = window.BassInput.channel;
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) close(); });
    dlg.addEventListener('close', stop);
    dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(); } });
    el.tunerConnect.addEventListener('click', () => start(el.tunerDevice.value));
    el.tunerDevice.addEventListener('change', () => { if (window.BassInput.active) start(el.tunerDevice.value); });
    el.tunerChannel.addEventListener('change', () => window.BassInput.setChannel(el.tunerChannel.value));
    el.tunerA4.addEventListener('change', () => {
      const v = Math.round(Number(el.tunerA4.value));
      saved.a4 = Math.min(450, Math.max(430, isFinite(v) ? v : 440)); el.tunerA4.value = saved.a4; save(); renderStrings();
    });
    el.tunerRef.addEventListener('click', () => {
      const tg = lock != null ? lock : (shown != null ? Math.round(shown) : tuning()[0]);
      try { window.BassPractice.auditionPitch(tg); } catch (_) {}
    });
  }

  function renderStrings() {
    const tun = tuning();
    el.tunerStrings.innerHTML = `<button type="button" class="tuner-auto" aria-pressed="${lock == null}">자동</button>` +
      tun.map((m, i) => { const n = nameOf(m); return `<button type="button" data-midi="${m}" aria-pressed="${lock === m}" title="${tun.length - i}번 줄 · ${hzOf(m, saved.a4).toFixed(2)} Hz"><b>${n.name}</b><small>${n.octave}</small></button>`; }).join('');
    el.tunerStrings.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      lock = b.dataset.midi ? Number(b.dataset.midi) : null;
      if (lock != null) { try { window.BassPractice.auditionPitch(lock); } catch (_) {} }
      renderStrings();
    }));
  }

  async function fillDevices() {
    const list = await window.BassInput.listDevices();
    const cur = window.BassInput.active && window.BassInput.info() ? window.BassInput.info().deviceId : window.BassInput.deviceId;
    el.tunerDevice.innerHTML = list.length ? list.map(d => `<option value="${d.id}">${d.label.replace(/[<>&"]/g, '')}</option>`).join('') : '<option value="">기본 입력</option>';
    if (cur && list.some(d => d.id === cur)) el.tunerDevice.value = cur;
  }

  async function start(deviceId) {
    el.tunerConnect.disabled = true; el.tunerConnect.textContent = '연결 중…';
    try {
      const { ctx, node, info } = await window.BassInput.open({ deviceId: deviceId || undefined, channel: el.tunerChannel.value });
      analyser = ctx.createAnalyser();
      analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0;
      sink = ctx.createGain(); sink.gain.value = 0;
      node.connect(analyser); analyser.connect(sink); sink.connect(ctx.destination);
      buf = new Float32Array(analyser.fftSize);
      await fillDevices();
      showStatus(info);
      el.tunerDisplay.dataset.state = 'listening';
      el.tunerCents.textContent = '줄을 튕겨 주세요';
      el.tunerConnect.textContent = '다시 연결';
      hist = []; shown = null; centsEma = null;
      cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
    } catch (e) {
      el.tunerDisplay.dataset.state = 'idle';
      el.tunerCents.textContent = e.message || '입력을 열 수 없어요.';
      el.tunerConnect.textContent = '입력 연결';
    } finally { el.tunerConnect.disabled = false; }
  }

  function showStatus(info) {
    if (!info) return;
    const bits = [`${(info.sampleRate / 1000).toFixed(info.sampleRate % 1000 ? 1 : 0)} kHz`, `${info.channels}채널`];
    bits.push(info.processingOff ? '통화용 처리 꺼짐 ✓' : '통화용 처리가 켜져 있어요 (브라우저가 끄기를 거부)');
    if (info.estimateMs != null) bits.push(`모니터링 시 예상 지연 약 ${Math.round(info.estimateMs)} ms`);
    el.tunerStatus.textContent = `${info.label} · ${bits.join(' · ')}`;
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!analyser || now - lastRun < 40) return;
    lastRun = now;
    if (now - (loop.st || 0) > 2000) { loop.st = now; showStatus(window.BassInput.info()); }
    analyser.getFloatTimeDomainData(buf);
    const r = detect(buf, analyser.context.sampleRate);
    // 레벨
    const db = r.peak > 0 ? 20 * Math.log10(r.peak) : -90;
    el.tunerLevel.style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100)).toFixed(0)}%`;
    el.tunerClip.classList.toggle('on', r.peak > 0.98);
    if (r.freq && r.clarity > 0.86) update(midiOf(r.freq, saved.a4), r.freq, now);
    else if (shown != null && now - lastHeard > 1600) { el.tunerDisplay.dataset.state = 'listening'; el.tunerCents.textContent = '줄을 튕겨 주세요'; shown = null; centsEma = null; }
    else if (shown != null && now - lastHeard > 350) el.tunerDisplay.dataset.state = 'hold';
  }

  function update(m, hz, now) {
    // 튀는 값 거르기: 같은 음 근처가 두 번 연속 나와야 바꾼다
    if (shown != null && Math.abs(m - shown) < 0.6) { hist.push(m); }
    else if (cand != null && Math.abs(m - cand) < 0.6) { if (++candCount >= 2) { hist = [cand, m]; centsEma = null; cand = null; } else return; }
    else { cand = m; candCount = 1; return; }
    if (hist.length > 5) hist.shift();
    const sorted = hist.slice().sort((a, b) => a - b);
    shown = sorted[sorted.length >> 1];
    lastHeard = now;
    const target = lock != null ? lock : Math.round(shown);
    let cents = (shown - target) * 100;
    centsEma = centsEma == null ? cents : centsEma + (cents - centsEma) * 0.35;
    cents = centsEma;
    const n = nameOf(target);
    el.tunerNote.textContent = n.name; el.tunerOct.textContent = n.octave;
    const clamped = Math.max(-50, Math.min(50, cents));
    el.tunerNeedle.style.transform = `rotate(${(clamped * 0.9).toFixed(1)}deg)`;
    const ok = Math.abs(cents) < 3;
    if (ok && !inTuneSince) inTuneSince = now; if (!ok) inTuneSince = 0;
    el.tunerDisplay.dataset.state = ok ? 'in-tune' : 'off';
    const abs = Math.abs(cents);
    el.tunerCents.textContent = ok ? '정확해요' :
      abs >= 100 ? `${(cents / 100).toFixed(1)}반음 · ${cents < 0 ? '한참 낮아요, 줄을 조여 주세요' : '한참 높아요, 줄을 풀어 주세요'}` :
      `${cents > 0 ? '+' : '−'}${abs.toFixed(abs < 10 ? 1 : 0)} cent · ${cents < 0 ? '낮아요, 조여 주세요' : '높아요, 풀어 주세요'}`;
    el.tunerHz.textContent = `${hz.toFixed(2)} Hz · 목표 ${n.name}${n.octave} ${hzOf(target, saved.a4).toFixed(2)} Hz`;
    if (lock == null) el.tunerStrings.querySelectorAll('[data-midi]').forEach(b => b.classList.toggle('near', Number(b.dataset.midi) === target));
    else el.tunerStrings.querySelectorAll('[data-midi]').forEach(b => b.classList.remove('near'));
  }

  function open() {
    build();
    try { window.BassPractice && window.BassPractice.pause(); } catch (_) {}
    renderStrings();
    if (!dlg.open) dlg.showModal();
    if (!window.BassInput.supported()) { el.tunerCents.textContent = '이 브라우저는 오디오 입력을 지원하지 않아요. 크롬이나 엣지에서 열어 주세요.'; el.tunerConnect.disabled = true; return; }
    fillDevices().catch(() => {});
    // 권한을 이미 줬으면 바로 시작
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'microphone' }).then(p => { if (p.state === 'granted' && !window.BassInput.active) start(el.tunerDevice.value); }).catch(() => {});
    }
  }

  function stop() {
    cancelAnimationFrame(raf); raf = 0; analyser = null; sink = null;
    window.BassInput.close();
    if (el.tunerConnect) el.tunerConnect.textContent = '입력 연결';
    if (el.tunerDisplay) { el.tunerDisplay.dataset.state = 'idle'; el.tunerCents.textContent = '입력을 연결하면 시작해요'; el.tunerNote.textContent = '–'; el.tunerOct.textContent = ''; el.tunerHz.innerHTML = '&nbsp;'; }
    shown = null; hist = [];
  }
  function close() { if (dlg && dlg.open) dlg.close(); }

  function wire() {
    if (typeof document.querySelector !== 'function') return;
    const bar = document.querySelector('.top-actions');
    if (!bar || $('tunerBtn')) return;
    const b = document.createElement('button');
    b.id = 'tunerBtn'; b.type = 'button'; b.className = 'button button-quiet';
    b.setAttribute('aria-label', '튜너 열기'); b.title = '오디오 인터페이스로 베이스 튜닝';
    b.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><path d="M12 20V9"/><path d="M5.6 7.6A9 9 0 0 1 18.4 7.6"/><circle cx="12" cy="20" r="1.4"/></svg><span>튜너</span>';
    b.addEventListener('click', open);
    const anchor = $('musicxmlBtn') || bar.querySelector('button');
    bar.insertBefore(b, anchor);
  }

  window.BassTuner = { detect, midiOf, hzOf, nameOf, open, close };
  if (typeof document !== 'undefined' && document.addEventListener) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  }
})();
