/* 베이스 입력 (오디오 인터페이스) — 저지연 설정으로 받기
 * 튜너가 먼저 쓰고, 나중에 모니터링·녹음도 같은 입력을 쓰도록 따로 둔다.
 * 지연을 줄이는 설정:
 *  - 에코 제거·잡음 제거·자동 볼륨(통화용 처리)을 끈다. 켜 두면 수십 ms가 붙고 소리도 뭉개진다.
 *  - 오디오 엔진은 가장 짧은 버퍼(latencyHint 0)로, 입력과 같은 샘플레이트로 연다. 변환 단계를 없앤다.
 */
(function () {
  'use strict';
  const STORE = 'bass-input-v1';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (_) { saved = {}; }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (_) {} };

  let ctx = null, stream = null, src = null, splitter = null, out = null, track = null;
  let chGains = [];
  const listeners = new Set();

  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));

  function constraints(deviceId) {
    const a = {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: { ideal: 2 }, latency: { ideal: 0 }, sampleRate: { ideal: 48000 },
      // 예전 크롬 이름
      googEchoCancellation: false, googNoiseSuppression: false, googAutoGainControl: false, googHighpassFilter: false
    };
    if (deviceId) a.deviceId = { exact: deviceId };
    return { audio: a, video: false };
  }

  function makeContext(rate) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const tries = [{ latencyHint: 0, sampleRate: rate }, { latencyHint: 'interactive', sampleRate: rate }, { latencyHint: 'interactive' }, undefined];
    for (const opt of tries) {
      try { if (opt && !opt.sampleRate) delete opt.sampleRate; return opt ? new AC(opt) : new AC(); } catch (_) {}
    }
    throw new Error('오디오 엔진을 열 수 없어요.');
  }

  async function listDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `입력 장치 ${i + 1}` }));
  }

  function applyChannel(mode) {
    const m = mode === '0' || mode === '1' ? mode : 'mix';
    saved.channel = m; save();
    if (!chGains.length) return;
    // 모노 입력은 분배기에서 양쪽으로 복사되므로 '합침'도 .5+.5로 원래 크기가 된다.
    chGains[0].gain.value = m === '1' ? 0 : (m === 'mix' ? .5 : 1);
    chGains[1].gain.value = m === '0' ? 0 : (m === 'mix' ? .5 : 1);
  }

  async function open(opts = {}) {
    if (!supported()) throw new Error('이 브라우저는 오디오 입력을 지원하지 않아요. 크롬이나 엣지에서 열어 주세요.');
    const deviceId = opts.deviceId !== undefined ? opts.deviceId : saved.deviceId;
    close();
    try { stream = await navigator.mediaDevices.getUserMedia(constraints(deviceId)); }
    catch (e) {
      if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) stream = await navigator.mediaDevices.getUserMedia(constraints(''));
      else throw friendly(e);
    }
    track = stream.getAudioTracks()[0];
    const set = track && track.getSettings ? track.getSettings() : {};
    ctx = makeContext(set.sampleRate);
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (_) {} }
    src = ctx.createMediaStreamSource(stream);
    splitter = ctx.createChannelSplitter(2);
    out = ctx.createGain();
    out.channelCount = 1; out.channelCountMode = 'explicit';
    chGains = [ctx.createGain(), ctx.createGain()];
    src.connect(splitter);
    splitter.connect(chGains[0], 0); splitter.connect(chGains[1], 1);
    chGains[0].connect(out); chGains[1].connect(out);
    applyChannel(opts.channel || saved.channel || 'mix');
    if (set.deviceId) { saved.deviceId = set.deviceId; save(); }
    track.addEventListener('ended', () => { close(); emit('ended'); });
    emit('open');
    return { ctx, node: out, stream, info: info() };
  }

  function friendly(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return new Error('입력 권한이 막혀 있어요. 주소창 왼쪽 자물쇠에서 마이크를 허용해 주세요.');
    if (n === 'NotFoundError') return new Error('연결된 입력 장치를 찾지 못했어요. 인터페이스가 꽂혀 있는지 확인해 주세요.');
    if (n === 'NotReadableError') return new Error('다른 프로그램이 입력을 쓰고 있어요. DAW나 통화 앱을 닫고 다시 시도해 주세요.');
    return e instanceof Error ? e : new Error('입력을 열 수 없어요.');
  }

  function info() {
    if (!track || !ctx) return null;
    const s = track.getSettings ? track.getSettings() : {};
    const ms = v => (typeof v === 'number' && isFinite(v) ? v * 1000 : null);
    const inMs = ms(s.latency), baseMs = ms(ctx.baseLatency), outMs = ms(ctx.outputLatency);
    return {
      label: track.label || '입력 장치', deviceId: s.deviceId || '',
      sampleRate: ctx.sampleRate, channels: src ? src.channelCount : (s.channelCount || 1),
      processingOff: s.echoCancellation !== true && s.noiseSuppression !== true && s.autoGainControl !== true,
      echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl,
      inputLatencyMs: inMs, baseLatencyMs: baseMs, outputLatencyMs: outMs,
      // 모니터링 때 귀에 들릴 왕복 지연의 대략값 (브라우저가 알려 주는 값만 합친 것)
      estimateMs: [inMs, baseMs, outMs].every(v => v == null) ? null : (inMs || 0) + (baseMs || 0) + (outMs || 0)
    };
  }

  function close() {
    if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
    if (ctx) { try { ctx.close(); } catch (_) {} }
    const was = !!stream;
    ctx = stream = src = splitter = out = track = null; chGains = [];
    if (was) emit('close');
  }

  function emit(type) { listeners.forEach(fn => { try { fn(type); } catch (_) {} }); }

  window.BassInput = {
    supported, open, close, listDevices, info, setChannel: applyChannel,
    get channel() { return saved.channel || 'mix'; },
    get deviceId() { return saved.deviceId || ''; },
    get active() { return !!stream; },
    get context() { return ctx; },
    get node() { return out; },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  };
})();
