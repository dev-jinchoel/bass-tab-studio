// Controller regressions against the real generator.js, with browser boundaries
// stubbed in a Node VM. DSP quality and real browser media playback are separate
// checks; this file verifies user actions, project state, and async ownership.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {File} = require('node:buffer');
const BassInstruments=require('../dist/bass-instruments.js');
const RealAnalyzer=require('../dist/audio-analysis.js');
const CaptureAudio=require('../dist/tab-audio-capture.js');
const LinkAudio=require('../dist/link-audio-source.js');

const source = fs.readFileSync(path.join(__dirname, '../dist/generator.js'), 'utf8');
const workerSource=fs.readFileSync(path.join(__dirname,'../dist/audio-analysis-worker.js'),'utf8');
const levelNames = ['beginner', 'intermediate', 'advanced'];
const copy = value => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
};
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
async function until(predicate, message) {
  for (let i = 0; i < 50; i++) { if (predicate()) return; await flush(); }
  assert.fail(message);
}
function score(title = '연습곡', bpm = 120) {
  return {
    title, originalTitle: '', artist: '테스트 음원', videoId: '', bpm,
    firstDownbeat: 0, meter: [4, 4], tuning: [28, 33, 38, 43],
    kind: 'automatic_low_register_draft', referenceDuration: 8,
    levels: Object.fromEntries(levelNames.map(level => [level, {
      title: level, description: '자동 초안', goal: '음정 확인', facts: [],
      noteCount: 4, fretRange: [0, 0]
    }])),
    measures: Array.from({length: 4}, (_, i) => ({
      index: i + 1, chords: [], notes: Object.fromEntries(levelNames.map(level => [level, [
        {beat: 0, duration: 4, type: 'note', string: 0, fret: 0, midi: 28, velocity: .7, confidence: .95}
      ]]))
    })),
    sections: [{id: 'part-1', startBar: 1, endBar: 4, label: '전체', tip: ''}],provenance:{}
  };
}
function analysis() {
  return {duration: 8, bpm: 120, firstDownbeat: 0, meter: [4, 4], mode: 'mixed',
    events: [{start: 0, end: 1.8, midi: 28, confidence: .95, velocity: .7}]};
}
function project(title = '가져온 프로젝트') {
  return {format: 'bass-practice-project', version: 1, score: score(title), analysis: analysis(),
    settings: {mode: 'mixed', bpm: 120, firstDownbeat: 0, meter: [4, 4], title}, sourceName: '원곡.wav'};
}
function audioFile(name = '첫 곡.wav', duration = 8) {
  return {name, type: 'audio/wav', size: 1024, metadataDuration: duration,
    arrayBuffer: async () => new ArrayBuffer(16)};
}
function jsonFile(data, textPromise) {
  return {name: 'project.json', type: 'application/json', size: 4096,
    text: () => textPromise || Promise.resolve(JSON.stringify(data))};
}
function capturedAudio(stringCount=4,youtubeStart=125.75){
  const sampleRate=22050,duration=4,samples=new Float32Array(sampleRate*duration);
  const pitches=stringCount===6?[23,35,43,60]:stringCount===5?[23,28,35,43]:[28,33,38,43];
  pitches.forEach((midi,index)=>{
    const frequency=440*2**((midi-69)/12);
    for(let i=Math.round((index+.05)*sampleRate);i<Math.round((index+.85)*sampleRate);i++){
      const time=i/sampleRate-index-.05,envelope=Math.min(1,time/.01,(.8-time)/.03);
      samples[i]=.4*envelope*(Math.sin(2*Math.PI*frequency*time)+.2*Math.sin(4*Math.PI*frequency*time));
    }
  });
  return {samples,sampleRate,duration,youtubeStart,videoId:'ctAMLdnQUfI',title:'공유한 유튜브 곡',
    file:new File([CaptureAudio.encodeWav(samples,sampleRate)],'captured.wav',{type:'audio/wav'}),pitches};
}

class Element {
  constructor(id = '') {
    this.id = id; this._value = ''; this._html = ''; this.textContent = '';
    this.checked = false; this.disabled = false; this.hidden = false;
    this.dataset = {}; this.files = []; this.listeners = new Map(); this.rows = [];
    this.classList = {add() {}, remove() {}, toggle() {}};
  }
  set value(value) { this._value = String(value); }
  get value() { return this._value; }
  set innerHTML(html) {
    this._html = html;
    if (this.id === 'editorBar'||this.id==='savedTabSelect') this.value = html.match(/<option value="([^"]*)"/)?.[1] || '';
    if (this.id === 'editorNotes') {
      this.rows = [...html.matchAll(/<tr data-edit-note="(\d+)">([\s\S]*?)<\/tr>/g)].map(match => {
        const controls = new Map();
        for (const field of ['type', 'string', 'finger', 'technique']) {
          const select = match[2].match(new RegExp(`<select data-edit-${field}[^>]*>([\\s\\S]*?)<\\/select>`));
          const options = [...(select?.[1] || '').matchAll(/<option value="([^"]*)"([^>]*)>/g)];
          const control = new Element();
          control.value = (options.find(option => /\bselected\b/.test(option[2])) || options[0])?.[1] || '';
          controls.set(`[data-edit-${field}]`, control);
        }
        const fret = new Element();
        fret.value = match[2].match(/<input data-edit-fret[^>]*value="([^"]*)"/)?.[1] || '';
        controls.set('[data-edit-fret]', fret);
        return {dataset: {editNote: match[1]}, querySelector: selector => controls.get(selector)};
      });
    }
  }
  get innerHTML() { return this._html; }
  setAttribute(name,value) { this.attributes ??= {}; this.attributes[name]=String(value); }
  getAttribute(name) { return this.attributes?.[name] ?? null; }
  removeAttribute(name) { if(this.attributes)delete this.attributes[name];if(name==='value')this.indeterminate=true; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  querySelectorAll(selector) { return selector === 'tr' ? this.rows : []; }
  closest(selector) {return this.parentElement?.selector===selector?this.parentElement:null;}
  before(node) {node.nextElementSibling=this;}
  scrollIntoView() {}
  focus() {}
  click() { return this.dispatch('click'); }
  async dispatch(type, detail = {}) {
    const event = {target: this, preventDefault() {}, ...detail};
    // Intentionally invoke bound handlers even for disabled controls: a correct
    // lock needs an event-handler guard as well as a disabled visual affordance.
    await Promise.all((this.listeners.get(type) || []).map(fn => fn(event)));
  }
}

async function harness({youtube=true,realAnalysis=false,serviceUrl=''}={}) {
  const elements = new Map(), workers = [], loads = [], writes = [], compositions = [];
  const objectURLs = new Map(), revokedURLs = [], timers = new Map(), storage = new Map();
  const counts = {decoded: 0, metadata: 0, paused: 0};
  const youtubeInput={callbacks:null,opened:[],cancels:0,locks:[],locked:false};
  const serviceInput={requests:[]};
  const el = id => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
  for(const [id,selector] of [['audioDropZone','.builder-inputs'],['generatorYoutube','.lead-url']]){
    el(id).parentElement=new Element();el(id).parentElement.selector=selector;
  }

  el('generatorMeter').value = '4/4'; el('generatorMode').value = 'mixed';
  el('editorLevel').value = 'beginner'; el('rememberProject').checked = true;el('rememberAudio').checked=true;
  el('generatorStrings').value='4';el('generatorPlayStyle').value='fingerstyle';el('generatorHandSpan').value='compact';
  let currentScore = score('既存の例'), attachedFile = null;
  let state = {level: 'beginner', source: 'synth', offset: 0, tempo:120}, nextLoadGate = null;
  let nextURL = 0, nextTimer = 0;
  class TestURL extends URL {
    static createObjectURL(value) { const key = `blob:test-${++nextURL}`; objectURLs.set(key, value); return key; }
    static revokeObjectURL(key) { revokedURLs.push(key); objectURLs.delete(key); }
  }
  class Audio extends Element {
    constructor() { super('metadata-audio'); this.duration = NaN; this._src = ''; this.sent = false; }
    set src(value) {
      this._src = value;
      if (!value) return;
      this.duration = objectURLs.get(value)?.metadataDuration ?? 8;
      queueMicrotask(() => this.metadata());
    }
    get src() { return this._src; }
    metadata() {
      if (this.sent || !this._src) return;
      this.sent = true; counts.metadata++;
      this.onloadedmetadata?.({target: this});
      for (const fn of this.listeners.get('loadedmetadata') || []) fn({target: this});
    }
    load() { if (this._src) queueMicrotask(() => this.metadata()); }
    pause() {}
    removeAttribute(name) { if (name === 'src') this._src = ''; }
  }
  class OfflineAudioContext {
    async decodeAudioData() {
      counts.decoded++;
      return {duration: 8, sampleRate: 22050, length: 176400, numberOfChannels: 1,
        getChannelData: () => new Float32Array(176400)};
    }
    async close() {}
  }
  class Worker {
    constructor(url) { this.url = String(url); this.terminated = false; workers.push(this); }
    postMessage(message) { this.message = message; }
    terminate() { this.terminated = true; }
    deliver(data) { this.onmessage?.({data}); } // Also simulate an already queued late message.
    complete(title = this.message.options.title) {
      this.deliver({id: this.message.id, type: 'result', score: {...score(title),videoId:this.message.options.videoId||''}, analysis: analysis()});
    }
    completeReal(){
      const owner=this;
      const self={BassAnalyzer:RealAnalyzer,BassInstruments,postMessage:data=>owner.deliver(data)};
      const context=vm.createContext({self,Float32Array,importScripts(){}});
      vm.runInContext(workerSource,context,{filename:'audio-analysis-worker.js'});
      self.onmessage({data:this.message});
    }
  }
  const database = {
    createObjectStore() {},
    transaction() {
      const tx = {objectStore: () => ({
        get(key) {
          const request = {};
          queueMicrotask(() => { request.result = storage.get(key); request.onsuccess?.(); });
          return request;
        },
        put(data, key) {
          writes.push(data); storage.set(key, data);
          queueMicrotask(() => tx.oncomplete?.());
        }
      })};
      return tx;
    }
  };
  const indexedDB = {open() {
    const request = {result: database};
    queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
    return request;
  }};
  let loopProject=null;
  const BassPractice = {
    getLoopProject:()=>loopProject,setLoopProject:value=>{loopProject=value;},
    validatePlaybackSettings:value=>copy(value),validateScore:value=>copy(value),
    getScore: () => currentScore, getState: () => ({...state}), getAudioFile: () => attachedFile,
    getPlaybackSettings:()=>({source:state.source,offsets:{local:state.offset,youtube:0},tempo:state.tempo,level:state.level}),
    setInputCaptureActive(value){youtubeInput.locked=Boolean(value);youtubeInput.locks.push(Boolean(value));},
    pause() { counts.paused++; }, seekBar(bar) { state.bar = bar; },
    async loadScore(input, options = {}) {
      loads.push({score: copy(input), options: {...options}});
      currentScore = copy(input);
      if (options.audioFile) attachedFile = options.audioFile;
      else if (!options.keepAudio) attachedFile = null;
      if (options.source) state.source = options.source;
      else if (!options.keepAudio) state.source = attachedFile ? 'local' : 'synth';
      if (options.level) state.level = options.level;
      state.tempo=options.playback?.tempo??currentScore.bpm;
      if (!options.keepAudio) state.offset = options.playback?.offsets?.local||0;
      const gate = nextLoadGate; nextLoadGate = null;
      if (gate) await gate;
      return currentScore;
    }
  };
  const BassAnalyzer = {compose(a, options) {
    compositions.push({analysis: copy(a), options: copy(options)});
    if(realAnalysis)return RealAnalyzer.compose(a,options);
    const next = score(options.title, options.bpm || a.bpm);
    next.videoId = options.videoId || ''; next.firstDownbeat = options.firstDownbeat ?? a.firstDownbeat;
    return next;
  }};
  let libraryId=0;
  const libraryMeta=new Map();
  const BassTabLibrary={
    loopKey:require('../dist/tab-library.js').loopKey,
    readLoops:(_score,project)=>project?.savedLoops??[],
    async list({includeTrash=false}={}){return [...libraryMeta.values()].filter(row=>includeTrash||!row.trashedAt).reverse();},
    async get(id){return libraryMeta.get(id)?.trashedAt?null:storage.get(id)||null;},
    async save(data,{id=null,saveAudio=false}={}){
      id=id||`tab-${++libraryId}`;
      const saved={...data,id,audioFile:saveAudio?data.audioFile:null};writes.push(saved);storage.set(id,saved);
      const row={id,name:saved.name||saved.score.title,stringCount:saved.score.tuning.length,bars:saved.score.measures.length,hasAudio:!!saved.audioFile,savedAt:new Date().toISOString(),trashedAt:null};libraryMeta.set(id,row);return row;
    },
    async saveMany(projects){const rows=[];for(const p of projects)rows.push(await this.save(p));return rows;},
    async trash(id){libraryMeta.get(id).trashedAt=new Date().toISOString();},
    async restore(id){libraryMeta.get(id).trashedAt=null;},
    async exportAll(){return {format:'bass-tab-library',version:1,projects:[...storage.values()].map(({id,audioFile,...data})=>data)};}
  };
  const windowEvents=new Map(),eventLog=[];
  class CustomEvent{constructor(type,options={}){this.type=type;this.detail=options.detail;}}
  const window = {addEventListener(type,fn){if(!windowEvents.has(type))windowEvents.set(type,[]);windowEvents.get(type).push(fn);},dispatchEvent(event){eventLog.push(event);for(const fn of windowEvents.get(event.type)||[])fn(event);},BASS_SCORE: score('既存の例'), BassPractice, BassAnalyzer, BassTabLibrary, BassInstruments, Worker,
    OfflineAudioContext, Audio, indexedDB,BASS_SERVICE_CONFIG:{linkAudioBaseUrl:serviceUrl},BassLinkAudioSource:{
      configuration:LinkAudio.configuration,
      create(){return {fetchAudio(options,callbacks){const pending=deferred();serviceInput.requests.push({options:copy(options),...callbacks,...pending});callbacks.onProgress({status:'fetching',progress:null,message:'서버에서 소리를 준비하고 있어요.'});return pending.promise;}};}
    }};
  if(youtube)window.BassYouTubeSource={create(callbacks){
    youtubeInput.callbacks=callbacks;
    return {async open(options){youtubeInput.opened.push(copy(options));callbacks.onStatus('영상과 탭 소리 연결 준비 중');},cancel(){youtubeInput.cancels++;}};
  }};
  const context = vm.createContext({window, Worker, Audio, indexedDB,
    document: {getElementById: el, baseURI: 'https://test.invalid/', createElement: tag => tag === 'audio' ? new Audio() : new Element()},
    URL: TestURL, Blob, File, AbortController, CustomEvent, console, queueMicrotask,
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, {fn, ms}); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(source, context, {filename: 'generator.js'});
  await flush();
  return {el, window, workers, loads, writes, compositions, counts, revokedURLs, objectURLs, storage, libraryMeta,eventLog,youtube:youtubeInput,service:serviceInput,
    trigger: (id, type = 'click', detail) => el(id).dispatch(type, detail),
    async choose(file) { el('generatorAudioInput').files = [file]; await el('generatorAudioInput').dispatch('change'); },
    async import(file) { el('projectImportInput').files = [file]; await el('projectImportInput').dispatch('change'); },
    reconnect(file, source = 'local', offset = .2) { attachedFile = file; state.source = source; state.offset = offset; },
    setTempo(tempo){state.tempo=tempo;},
    holdNextLoad(promise) { nextLoadGate = promise; }
  };
}

async function youtubeHarness(options){const h=await harness(options);await h.trigger('youtubeSourceBtn');return h;}

async function generate(h, file) {
  const index = h.workers.length;
  await h.choose(file);
  const pending = h.trigger('generateTabBtn');
  await until(() => h.workers[index]?.message, 'Audio did not reach the analysis worker');
  h.workers[index].complete();
  await pending;
  assert.equal(h.el('generationStatus').dataset.state, 'success', h.el('generationStatus').textContent);
}

const checks = [];
async function check(name, fn) { await fn(); checks.push(name); }
function serviceResult(extra={}){return {videoId:'ctAMLdnQUfI',title:'링크로 준비한 곡',duration:8,youtubeStart:0,captureMode:'full',rangeStart:0,rangeEnd:8,contentType:'audio/wav',file:new Blob([new Uint8Array(44+8*44100)],{type:'audio/wav'}),...extra};}
(async () => {
  await check('A disconnected service starts with useful file input and never opens tab capture without an explicit source choice',async()=>{
    const h=await harness();
    assert.equal(h.el('fileSourceBtn').getAttribute('aria-pressed'),'true');
    assert.equal(h.el('youtubeSourceBtn').getAttribute('aria-pressed'),'false');
    assert.equal(h.el('audioDropZone').hidden,false);
    assert.equal(h.el('youtubeRangeSetup').hidden,true);
    h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';await h.trigger('generateTabBtn');
    assert.match(h.el('generationStatus').textContent,/음원 파일/);assert.equal(h.youtube.opened.length,0);
    await h.trigger('youtubeSourceBtn');await h.trigger('generateTabBtn');assert.equal(h.youtube.opened.length,1);h.youtube.callbacks.onCancel();
  });
  await check('Library subscribers receive stable snapshots and cards use the same saved-project switching path',async()=>{
    const h=await harness(),events=[],off=h.window.BassGenerator.subscribe(value=>events.push(copy(value)));
    await generate(h,audioFile('검색할 곡.wav'));
    const snapshot=h.window.BassGenerator.getLibraryState();assert.equal(snapshot.rows.length,1);assert.equal(snapshot.activeId,snapshot.rows[0].id);
    snapshot.rows[0].name='mutated';assert.notEqual(h.window.BassGenerator.getLibraryState().rows[0].name,'mutated');
    const id=snapshot.activeId;await h.trigger('sampleSongBtn');await h.window.BassGenerator.openSaved(id);
    assert.equal(h.window.BassPractice.getScore().title,'검색할 곡');
    assert.ok(events.some(event=>event.type==='library'&&event.busy));
    assert.equal(events.filter(event=>event.type==='library').at(-1).busy,false);
    off();const count=events.length;await h.trigger('saveTabBtn');assert.equal(events.length,count);
  });
  await check('Unchanged rows retain confidence and do not become manual edits or fill undo history',async()=>{
    const h=await harness();await h.import(jsonFile(project()));
    const before=copy(h.window.BassPractice.getScore()),loads=h.loads.length,writes=h.writes.length;
    await h.trigger('saveMeasureBtn');
    assert.deepEqual(copy(h.window.BassPractice.getScore()),before);
    assert.equal(h.loads.length,loads);assert.equal(h.writes.length,writes);
    assert.equal(h.window.BassGenerator.getEditorState().canUndo,false);assert.match(h.el('editorStatus').textContent,/바뀐 내용이 없어요/);
  });
  await check('Measure undo and redo preserve source timing, attached audio, playback speed and the saved score',async()=>{
    const h=await harness(),input=project('되돌리기');input.score.youtubeStart=45.25;input.score.provenance={source:{kind:'youtube-service',start:45.25}};
    await h.import(jsonFile(input));const attached=audioFile();h.reconnect(attached,'local',.35);h.setTempo(72);
    h.el('editorLevel').value='advanced';await h.trigger('editorLevel','change');
    const before=copy(h.window.BassPractice.getScore().measures),beforeLevels=copy(h.window.BassPractice.getScore().levels);h.el('editorNotes').rows[0].querySelector('[data-edit-fret]').value=3;
    await h.trigger('saveMeasureBtn');const after=copy(h.window.BassPractice.getScore().measures);
    assert.equal(h.window.BassGenerator.getEditorState().canUndo,true);assert.equal(h.window.BassPractice.getState().tempo,72);
    const navigationCount=h.eventLog.filter(event=>event.type==='bass-open-workspace').length;
    assert.equal(await h.window.BassGenerator.undoEdit(),true);
    assert.deepEqual(copy(h.window.BassPractice.getScore().measures),before);assert.deepEqual(copy(h.window.BassPractice.getScore().levels),beforeLevels);
    assert.equal(h.window.BassPractice.getScore().youtubeStart,45.25);assert.equal(h.window.BassPractice.getScore().provenance.source.start,45.25);
    assert.equal(h.window.BassPractice.getAudioFile(),attached);assert.equal(h.window.BassPractice.getState().offset,.35);assert.equal(h.window.BassPractice.getState().tempo,72);
    assert.equal(h.window.BassGenerator.getEditorState().canRedo,true);
    await h.window.BassGenerator.redoEdit();assert.deepEqual(copy(h.window.BassPractice.getScore().measures),after);
    assert.deepEqual(copy(h.writes.at(-1).score.measures),after);assert.equal(h.window.BassPractice.getState().tempo,72);
    assert.equal(h.eventLog.filter(event=>event.type==='bass-open-workspace').length,navigationCount,'Editing must not navigate away from the editor');
  });
  await check('New edits invalidate redo, undo is locked during async load, and switching songs resets history',async()=>{
    const h=await harness();await h.import(jsonFile(project()));
    h.el('editorNotes').rows[0].querySelector('[data-edit-fret]').value=2;await h.trigger('saveMeasureBtn');
    const gate=deferred();h.holdNextLoad(gate.promise);const undo=h.window.BassGenerator.undoEdit();await until(()=>h.loads.length===3,'Undo did not start');
    assert.equal(await h.window.BassGenerator.undoEdit(),false);assert.equal(h.window.BassGenerator.getEditorState().busy,true);
    gate.resolve();await undo;assert.equal(h.window.BassGenerator.getEditorState().canRedo,true);
    h.el('editorNotes').rows[0].querySelector('[data-edit-fret]').value=4;await h.trigger('saveMeasureBtn');
    assert.equal(h.window.BassGenerator.getEditorState().canRedo,false);
    await h.trigger('sampleSongBtn');assert.equal(h.window.BassGenerator.getEditorState().canUndo,false);assert.equal(h.window.BassGenerator.getEditorState().canRedo,false);
  });
  await check('Review navigation wraps only through flagged unedited bars and is never described as a probability of accuracy',async()=>{
    const h=await harness(),input=project();
    input.score.measures[1].notes.beginner[0].confidence=.3;
    input.score.measures[3].notes.beginner[0].confidence=.4;
    await h.import(jsonFile(input));assert.deepEqual([...h.window.BassGenerator.getEditorState().reviewBars],[2,4]);
    assert.equal(h.window.BassGenerator.nextReviewBar(),2);assert.equal(h.window.BassPractice.getState().bar,2);
    assert.equal(h.window.BassGenerator.nextReviewBar(),4);assert.equal(h.window.BassGenerator.nextReviewBar(),2);
    h.el('editorNotes').rows[0].querySelector('[data-edit-fret]').value=1;await h.trigger('saveMeasureBtn');
    assert.deepEqual([...h.window.BassGenerator.getEditorState().reviewBars],[4]);
    await h.window.BassGenerator.undoEdit();assert.deepEqual([...h.window.BassGenerator.getEditorState().reviewBars],[2,4]);
    assert.doesNotMatch(h.el('generationQuality').textContent,/정확도\s*\d+%/);
  });
  await check('Unconfigured or invalid link services cannot masquerade as active automatic analysis',async()=>{
    for(const serviceUrl of ['', 'http://unsafe.example.test', 'https://secret@service.example.test']){
      const h=await harness({serviceUrl});assert.equal(h.el('youtubeAutomaticBtn').disabled,true);assert.equal(h.el('youtubeTabBtn').getAttribute('aria-pressed'),'true');
      assert.match(h.el('youtubeServiceStatus').textContent,/아직 연결|서버|HTTPS/);
      await h.trigger('youtubeAutomaticBtn');assert.equal(h.el('generationStatus').dataset.state,'error');assert.equal(h.service.requests.length,0);assert.equal(h.youtube.opened.length,0);
    }
  });
  await check('Configured link analysis never opens tab capture and sends received audio through the existing worker and saved project flow',async()=>{
    const h=await harness({serviceUrl:'https://audio.example.test/api/'});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';
    assert.equal(h.el('youtubeAutomaticBtn').getAttribute('aria-pressed'),'true');assert.equal(h.el('generateTabBtn').textContent,'전체 곡 자동 분석');
    const pending=h.trigger('generateTabBtn');await until(()=>h.service.requests.length===1,'Server request was not started');
    assert.equal(h.youtube.opened.length,0);assert.equal(h.youtube.locked,false);assert.equal(h.counts.paused,1);assert.equal(h.loads.length,0);
    assert.equal(h.el('youtubeAutomaticBtn').disabled,true);assert.equal(h.el('youtubeTabBtn').disabled,true);
    await h.trigger('youtubeTabBtn');assert.equal(h.el('youtubeAutomaticBtn').getAttribute('aria-pressed'),'true');
    h.service.requests[0].resolve(serviceResult());await until(()=>h.workers[0]?.message,'Prepared server audio did not reach the worker');
    assert.equal(h.counts.decoded,1);assert.equal(h.workers[0].message.options.title,'링크로 준비한 곡');
    h.workers[0].complete();await pending;assert.equal(h.el('generationStatus').dataset.state,'success');assert.equal(h.youtube.opened.length,0);assert.equal(h.writes.length,1);
    const saved=h.writes[0];assert.equal(saved.score.videoId,'ctAMLdnQUfI');assert.equal(saved.score.provenance.source.kind,'youtube-service');assert.match(saved.score.provenance.capture,/베이스 분리 AI의 결과는 아닙니다/);assert.equal(saved.settings.acquisitionMethod,'server');assert.equal(h.el('youtubeAutomaticBtn').disabled,false);
    assert(!JSON.stringify(saved).includes('token'));
  });
  await check('Server partial requests preserve source times and manual titles through rebuild, save and reload',async()=>{
    const h=await harness({serviceUrl:'https://audio.example.test'});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';h.el('generatorTitle').value='내가 정한 제목';
    await h.trigger('youtubePartialBtn');h.el('youtubeRangeStart').value='0:45.25';h.el('youtubeRangeEnd').value='0:53.25';
    const pending=h.trigger('generateTabBtn');await until(()=>h.service.requests.length,'Server clip request was not started');const request=h.service.requests[0];
    assert.equal(request.options.captureMode,'range');assert.equal(request.options.rangeStart,45.25);assert.equal(request.options.rangeEnd,53.25);
    request.resolve(serviceResult({captureMode:'range',youtubeStart:45.25,rangeStart:45.25,rangeEnd:53.25}));await until(()=>h.workers[0]?.message,'Clip did not reach worker');h.workers[0].complete();await pending;
    assert.equal(h.window.BassPractice.getScore().title,'내가 정한 제목');const id=h.el('savedTabSelect').value;
    h.el('generatorBpm').value=132;await h.trigger('rebuildScoreBtn');assert.equal(h.window.BassPractice.getScore().youtubeStart,45.25);assert.equal(h.window.BassPractice.getScore().provenance.source.start,45.25);
    assert.equal(h.storage.get(id).settings.rangeEnd,53.25);await h.trigger('sampleSongBtn');h.el('savedTabSelect').value=id;await h.trigger('savedTabSelect','change');
    assert.equal(h.window.BassPractice.getScore().youtubeStart,45.25);assert.equal(h.window.BassPractice.getScore().provenance.source.kind,'youtube-service');
  });
  await check('Cancelling a server job aborts its signal and late results cannot replace the current score or start a worker',async()=>{
    const h=await harness({serviceUrl:'https://audio.example.test'});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';
    const pending=h.trigger('generateTabBtn');await until(()=>h.service.requests.length,'Server job was not started');const request=h.service.requests[0];
    await h.trigger('cancelGenerationBtn');assert(request.signal.aborted);assert.equal(h.el('generateTabBtn').disabled,false);assert.equal(h.el('scorePendingNotice').hidden,true);
    request.onProgress({progress:.9,message:'늦은 상태'});request.resolve(serviceResult());await pending;
    assert.equal(h.workers.length,0);assert.equal(h.loads.length,0);assert.equal(h.writes.length,0);assert(!h.el('generationStatus').textContent.includes('늦은 상태'));
  });
  await check('Service failure leaves the previous score and requires an explicit click before using tab capture',async()=>{
    const h=await harness({serviceUrl:'https://audio.example.test'});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';
    const pending=h.trigger('generateTabBtn');await until(()=>h.service.requests.length,'Server job was not started');h.service.requests[0].reject(new Error('원본 음원을 준비할 수 없어요.'));await pending;
    assert.equal(h.el('generationStatus').dataset.state,'error');assert.match(h.el('generationStatus').textContent,/준비할 수 없어요/);assert.equal(h.youtube.opened.length,0);assert.equal(h.loads.length,0);assert.equal(h.el('generateTabBtn').disabled,false);
    await h.trigger('youtubeTabBtn');await h.trigger('generateTabBtn');assert.equal(h.youtube.opened.length,1);assert.equal(h.service.requests.length,1);h.youtube.callbacks.onCancel();
  });
  await check('YouTube URLs accept supported hosts and reject lookalikes, credentials, invalid IDs, and non-HTTP schemes', async () => {
    const h = await harness(), parse = h.window.BassGenerator.parseVideoId, id = 'ctAMLdnQUfI';
    assert.equal(parse(''), '');
    for (const url of [`https://youtu.be/${id}?si=test`, `https://www.youtube.com/watch?v=${id}&t=30`,
      `https://music.youtube.com/watch?v=${id}`, `https://m.youtube.com/shorts/${id}`,
      `https://youtube.com/live/${id}`, `https://www.youtube-nocookie.com/embed/${id}`]) assert.equal(parse(url), id, url);
    for (const url of [`https://youtube.com.evil.invalid/watch?v=${id}`, `https://evil.invalid/youtube.com/watch?v=${id}`,
      `https://youtube.com@evil.invalid/watch?v=${id}`, `https://user:pass@youtube.com/watch?v=${id}`,
      `javascript:alert(1)`, `ftp://youtube.com/watch?v=${id}`, `https://youtube.com/playlist?list=${id}`,
      `https://youtu.be/short`, `https://www.youtube.com/watch?v=%22%3E%3Cscript%3E`]) assert.throws(() => parse(url), undefined, url);
  });

  await check('A YouTube link alone prepares tab input without requiring a file or prematurely replacing the score', async () => {
    const h = await youtubeHarness(); h.el('generatorYoutube').value = 'https://youtu.be/ctAMLdnQUfI';
    await h.trigger('generateTabBtn');
    assert.equal(h.workers.length, 0); assert.equal(h.counts.decoded, 0); assert.equal(h.loads.length, 0);
    assert.equal(h.youtube.opened.length,1);assert.equal(h.youtube.opened[0].videoId,'ctAMLdnQUfI');assert.equal(h.youtube.locked,true);
    assert.equal(h.youtube.opened[0].captureMode,'full');assert.equal(h.el('scorePendingNotice').hidden,false);
    assert.equal(h.el('generateTabBtn').disabled,true);assert.equal(h.window.BassPractice.getScore().title,'既存の例');
    h.youtube.callbacks.onTitle('영상에서 확인한 제목');assert.equal(h.el('generatorTitle').value,'영상에서 확인한 제목');
    h.youtube.callbacks.onCancel();assert.equal(h.youtube.locked,false);assert.equal(h.el('generateTabBtn').disabled,false);assert.equal(h.loads.length,0);assert.equal(h.el('scorePendingNotice').hidden,true);
    const missing=await youtubeHarness({youtube:false});missing.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';await missing.trigger('generateTabBtn');
    assert.equal(missing.el('generationStatus').dataset.state,'error');assert.match(missing.el('generationStatus').textContent,/새로고침|음원 파일/);
  });

  await check('Explicit partial ranges validate user times, lock during capture, and full mode ignores stale range fields',async()=>{
    const h=await youtubeHarness();h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';
    assert.equal(h.el('youtubeFullBtn').getAttribute('aria-pressed'),'true');assert.equal(h.el('youtubeRangeFields').hidden,true);
    await h.trigger('youtubePartialBtn');assert.equal(h.el('youtubeRangeFields').hidden,false);
    for(const [start,end] of [['0:45',''],['0:90','1:40'],['1:30','1:00'],['1:00','10:00'],['-1','10'],['0','0.5'],['1:00','NaN']]){
      h.el('youtubeRangeStart').value=start;h.el('youtubeRangeEnd').value=end;await h.trigger('generateTabBtn');
      assert.equal(h.youtube.opened.length,0,`${start} to ${end} must not open capture`);assert.equal(h.el('generationStatus').dataset.state,'error');assert.equal(h.youtube.locked,false);
    }
    h.el('youtubeRangeStart').value='1:15.25';h.el('youtubeRangeEnd').value='105.75';await h.trigger('generateTabBtn');
    assert.equal(h.youtube.opened[0].captureMode,'range');assert.equal(h.youtube.opened[0].rangeStart,75.25);assert.equal(h.youtube.opened[0].rangeEnd,105.75);
    for(const id of ['youtubeFullBtn','youtubePartialBtn','youtubeRangeStart','youtubeRangeEnd'])assert.equal(h.el(id).disabled,true);
    await h.trigger('youtubeFullBtn');assert.equal(h.el('youtubePartialBtn').getAttribute('aria-pressed'),'true','Busy handler must not change selected plan');
    h.youtube.callbacks.onCancel();await h.trigger('youtubeFullBtn');h.el('youtubeRangeEnd').value='bad';await h.trigger('generateTabBtn');
    assert.equal(h.youtube.opened[1].captureMode,'full');assert.equal(h.youtube.opened[1].rangeStart,undefined);assert.equal(h.youtube.opened[1].rangeEnd,undefined);h.youtube.callbacks.onCancel();
  });

  await check('File input is independent of unfinished YouTube range edits',async()=>{
    const h=await youtubeHarness();await h.trigger('youtubePartialBtn');h.el('youtubeRangeEnd').value='invalid';
    await generate(h,audioFile());assert.equal(h.el('youtubeRangeSetup').hidden,true);assert.equal(h.youtube.opened.length,0);
    await h.trigger('youtubeSourceBtn');assert.equal(h.el('youtubeRangeSetup').hidden,false);
  });

  await check('New sources and ranges discard inherited timing estimates while preserving deliberate user timing input',async()=>{
    const h=await harness();await generate(h,audioFile());assert.equal(h.el('generatorBpm').value,'120');
    await h.trigger('youtubeSourceBtn');h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';await h.trigger('generatorYoutube','input');
    assert.equal(h.el('generatorBpm').value,'');assert.equal(h.el('generatorStart').value,'');
    await h.trigger('generateTabBtn');assert.equal(h.youtube.opened[0].bpm,null);assert.equal(h.youtube.opened[0].firstDownbeat,null);h.youtube.callbacks.onCancel();
    await generate(h,audioFile());await h.trigger('youtubeSourceBtn');await h.trigger('youtubePartialBtn');assert.equal(h.el('generatorBpm').value,'');assert.equal(h.el('generatorStart').value,'');
    h.el('generatorBpm').value='92';await h.trigger('generatorBpm','input');h.el('generatorStart').value='0.25';await h.trigger('generatorStart','input');
    h.el('youtubeRangeStart').value='1:00';h.el('youtubeRangeEnd').value='1:30';await h.trigger('youtubeRangeEnd','input');
    h.el('generatorYoutube').value='https://youtu.be/P155LYory5g';await h.trigger('generatorYoutube','input');await h.trigger('generateTabBtn');
    assert.equal(h.youtube.opened.at(-1).bpm,92);assert.equal(h.youtube.opened.at(-1).firstDownbeat,.25);h.youtube.callbacks.onCancel();
  });

  await check('Early completion is saved and rebuilt as a partial capture, not a complete song',async()=>{
    const h=await youtubeHarness({realAnalysis:true});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';h.el('generatorBpm').value='120';h.el('generatorStart').value='0';h.el('generatorMode').value='bass';
    await h.trigger('generateTabBtn');const captured={...capturedAudio(4,0),captureMode:'full',requestedStart:0,requestedEnd:90,completeRange:false,endedEarly:true};
    const pending=h.youtube.callbacks.onResult(captured);await until(()=>h.workers[0]?.message,'Early captured audio should still be analyzed');h.workers[0].completeReal();await pending;
    assert.match(h.el('generationStatus').textContent,/전체 곡이 아닌 부분/);assert.equal(h.el('scorePendingNotice').hidden,true);
    assert.equal(h.writes.at(-1).settings.captureMode,'range');assert.equal(h.writes.at(-1).settings.rangeStart,0);assert.equal(h.writes.at(-1).settings.rangeEnd,4);
    assert.match(h.window.BassPractice.getScore().provenance.capture,/받은 부분만/);
    h.el('generatorBpm').value='110';await h.trigger('rebuildScoreBtn');assert.equal(h.el('generationStatus').dataset.state,'success',h.el('generationStatus').textContent);assert.equal(h.writes.at(-1).settings.captureMode,'range');assert.equal(h.writes.at(-1).settings.rangeEnd,4);assert.match(h.writes.at(-1).score.provenance.capture,/받은 부분만/);
  });

  await check('YouTube PCM runs through the real worker into three difficulty levels, 4/5/6 strings, local playback and saved projects',async()=>{
    for(const count of [4,5,6]){
      const h=await youtubeHarness({realAnalysis:true}),captured=capturedAudio(count);
      h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';h.el('generatorStrings').value=count;
      h.el('generatorBpm').value=120;h.el('generatorStart').value=0;h.el('generatorMode').value='bass';
      if(count===6)h.el('generatorPlayStyle').value='slap';
      await h.trigger('generateTabBtn');h.youtube.callbacks.onTitle(`${count}현 유튜브 입력`);
      const pending=h.youtube.callbacks.onResult(captured);
      await until(()=>h.workers[0]?.message,'Captured PCM was not sent to the actual worker boundary');
      assert.equal(h.workers[0].message.samples,captured.samples);assert.equal(h.workers[0].message.options.stringCount,count);
      assert.equal(h.counts.decoded,0,'Captured PCM should not need a file decode');assert.equal(h.counts.metadata,0);
      h.workers[0].completeReal();await pending;
      assert.equal(h.el('generationStatus').dataset.state,'success',h.el('generationStatus').textContent);
      const output=h.window.BassPractice.getScore();assert.equal(output.tuning.length,count);assert.equal(output.title,`${count}현 유튜브 입력`);
      assert.equal(output.videoId,captured.videoId);assert.equal(output.youtubeStart,captured.youtubeStart);assert.equal(output.sourceCapture.kind,'youtube-tab');
      for(const level of levelNames)assert.ok(output.measures.some(m=>m.notes[level].some(n=>n.type==='note')),`${count}-string ${level} should contain real notes`);
      const detected=new Set(output.measures.flatMap(m=>m.notes.advanced.filter(n=>n.type==='note').map(n=>n.midi)));
      for(const midi of captured.pitches)assert.ok(detected.has(midi),`captured MIDI ${midi} missing on ${count} strings`);
      assert.equal(h.window.BassPractice.getState().source,'local');assert.equal(h.window.BassPractice.getAudioFile().type,'audio/wav');
      assert.equal(h.window.BassPractice.getAudioFile().name,`${count}현 유튜브 입력.wav`);
      assert.equal(h.window.BassPractice.getAudioFile().size,captured.file.size);assert.equal(h.youtube.locked,false);assert.equal(h.el('generateTabBtn').disabled,false);
      assert.equal(h.storage.size,1);assert.equal(h.writes.at(-1).score.youtubeStart,125.75);assert.equal(h.writes.at(-1).settings.youtubeStart,125.75);
      assert.equal(h.writes.at(-1).audioFile,h.window.BassPractice.getAudioFile());
    }
  });

  await check('YouTube mode ignores an older selected file and keeps an explicitly entered title',async()=>{
    const h=await harness({realAnalysis:true});await h.choose(audioFile('이전에 선택한 파일.wav'));
    await h.trigger('youtubeSourceBtn');assert.equal(h.el('generatorTitle').value,'','An old automatic filename must not override the new video title');
    h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';h.el('generatorTitle').value='직접 정한 곡 제목';
    await h.trigger('generateTabBtn');h.youtube.callbacks.onTitle('유튜브의 원래 제목');
    assert.equal(h.youtube.opened.length,1);assert.equal(h.counts.decoded,0);assert.equal(h.counts.metadata,0);assert.equal(h.workers.length,0);
    assert.equal(h.el('generatorTitle').value,'직접 정한 곡 제목');
    const pending=h.youtube.callbacks.onResult(capturedAudio(4));await until(()=>h.workers[0]?.message,'New captured audio did not reach the worker');
    assert.equal(h.workers[0].message.options.title,'직접 정한 곡 제목');h.workers[0].completeReal();await pending;
    assert.equal(h.window.BassPractice.getScore().title,'직접 정한 곡 제목');assert.equal(h.window.BassPractice.getAudioFile().name,'직접 정한 곡 제목.wav');
    assert.equal(h.counts.decoded,0);assert.equal(h.counts.metadata,0);
  });

  await check('YouTube cancellation, permission errors and analysis cancellation release playback locks while preserving the previous score',async()=>{
    const h=await youtubeHarness({realAnalysis:true});h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';
    await h.trigger('generateTabBtn');h.youtube.callbacks.onCancel();
    await h.youtube.callbacks.onResult(capturedAudio());assert.equal(h.workers.length,0);assert.equal(h.loads.length,0);assert.equal(h.youtube.locked,false);
    await h.trigger('generateTabBtn');h.window.dispatchEvent({type:'pagehide'});assert.equal(h.youtube.locked,false);assert.equal(h.el('generateTabBtn').disabled,false);assert.equal(h.loads.length,0);
    await h.trigger('generateTabBtn');h.youtube.callbacks.onError(new Error('탭 오디오 공유를 켜 주세요.'));
    assert.equal(h.el('generateTabBtn').disabled,false);assert.equal(h.youtube.locked,false);assert.equal(h.loads.length,0);assert.match(h.el('generationStatus').textContent,/탭 오디오 공유/);
    await h.trigger('generateTabBtn');const pending=h.youtube.callbacks.onResult(capturedAudio());
    await until(()=>h.workers[0]?.message,'YouTube analysis did not start');const worker=h.workers[0];
    await h.trigger('cancelGenerationBtn');await pending;worker.completeReal();await flush();
    assert.equal(worker.terminated,true);assert.equal(h.loads.length,0);assert.equal(h.window.BassPractice.getScore().title,'既存の例');
    assert.equal(h.youtube.locked,false);assert.equal(h.el('generateTabBtn').disabled,false);assert.match(h.el('generationStatus').textContent,/취소/);
    await h.trigger('generateTabBtn');const silent=capturedAudio();silent.samples.fill(0);
    const failed=h.youtube.callbacks.onResult(silent);await until(()=>h.workers[1]?.message,'Silent capture did not reach analysis');h.workers[1].completeReal();await failed;
    assert.equal(h.el('generationStatus').dataset.state,'error');assert.equal(h.loads.length,0);assert.equal(h.youtube.locked,false);assert.equal(h.el('generateTabBtn').disabled,false);
  });

  await check('Captured source position survives rebuilding, JSON backup/import and saved-project switching',async()=>{
    const h=await youtubeHarness({realAnalysis:true}),captured=capturedAudio(6,321.25);
    h.el('generatorYoutube').value='https://youtu.be/ctAMLdnQUfI';h.el('generatorStrings').value=6;h.el('generatorMode').value='bass';h.el('generatorBpm').value=120;
    await h.trigger('generateTabBtn');const pending=h.youtube.callbacks.onResult(captured);await until(()=>h.workers[0]?.message,'Capture analysis did not start');h.workers[0].completeReal();await pending;
    const savedId=h.el('savedTabSelect').value,capturedFile=h.window.BassPractice.getAudioFile();
    h.el('generatorBpm').value=132;await h.trigger('rebuildScoreBtn');
    assert.equal(h.compositions.length,1);assert.equal(h.window.BassPractice.getScore().youtubeStart,321.25);assert.equal(h.window.BassPractice.getScore().bpm,132);
    assert.equal(h.window.BassPractice.getAudioFile(),capturedFile);assert.equal(h.storage.get(savedId).score.youtubeStart,321.25);
    await h.trigger('exportProjectBtn');const backupBlob=[...h.objectURLs.values()].find(value=>value instanceof Blob&&value.type==='application/json');
    assert.ok(backupBlob,'Project export did not create a JSON artifact');const backup=JSON.parse(await backupBlob.text());
    assert.equal(backup.score.youtubeStart,321.25);assert.equal(backup.audioFile,undefined);
    await h.trigger('sampleSongBtn');h.el('savedTabSelect').value=savedId;await h.trigger('savedTabSelect','change');
    assert.equal(h.window.BassPractice.getScore().youtubeStart,321.25);assert.equal(h.window.BassPractice.getAudioFile(),capturedFile);
    const fresh=await youtubeHarness({realAnalysis:true});await fresh.import(jsonFile(backup));
    assert.equal(fresh.window.BassPractice.getScore().youtubeStart,321.25);assert.equal(fresh.window.BassPractice.getScore().tuning.length,6);
    assert.equal(fresh.window.BassPractice.getAudioFile(),null);assert.equal(fresh.writes.at(-1).score.youtubeStart,321.25);
    fresh.el('generatorBpm').value=144;await fresh.trigger('rebuildScoreBtn');assert.equal(fresh.window.BassPractice.getScore().youtubeStart,321.25);
  });

  await check('Selecting another file cannot rebuild the old analysis under the new title', async () => {
    const h = await harness(), original = audioFile(); await generate(h, original);
    const loadedTitle = h.window.BassPractice.getScore().title, loadCount = h.loads.length;
    await h.choose(audioFile('다른 곡.wav'));
    assert.equal(h.el('rebuildScoreBtn').disabled, true);
    await h.trigger('rebuildScoreBtn');
    assert.equal(h.compositions.length, 0); assert.equal(h.loads.length, loadCount);
    assert.equal(h.window.BassPractice.getScore().title, loadedTitle);
    assert.equal(h.window.BassPractice.getAudioFile(), original);
    assert.match(h.el('generationStatus').textContent, /새로 선택한 음원|먼저 분석/);
  });

  await check('Project import locks competing actions until read/load finish and autosaves the imported project', async () => {
    const h = await harness(), read = deferred(), load = deferred(), data = project();
    await h.choose(audioFile()); h.holdNextLoad(load.promise);
    const importing = h.import(jsonFile(data, read.promise));
    assert.equal(h.el('generateTabBtn').disabled, true, 'Import did not disable competing actions before file.text completed');
    await h.trigger('generateTabBtn'); await h.trigger('sampleSongBtn');
    let competingRead = false;
    await h.import({size: 10, text: () => { competingRead = true; return Promise.resolve(JSON.stringify(project('경쟁 프로젝트'))); }});
    assert.equal(competingRead, false); assert.equal(h.workers.length, 0); assert.equal(h.loads.length, 0);
    read.resolve(JSON.stringify(data));
    await until(() => h.loads.length === 1, 'Imported score was not loaded');
    assert.equal(h.el('generateTabBtn').disabled, true, 'Import unlocked before asynchronous player load finished');
    await h.trigger('sampleSongBtn'); assert.equal(h.loads.length, 1);
    load.resolve(); await importing;
    assert.equal(h.window.BassPractice.getScore().title, data.score.title);
    assert.equal(h.writes.at(-1)?.score.title, data.score.title, 'Successful import was not persisted');
    assert.equal(h.el('generateTabBtn').disabled, false);
    assert.equal(h.el('generationResult').hidden, false);
  });

  await check('Editing and rebuilding an imported score retain reattached audio, source and sync; only the selected level is edited', async () => {
    const h = await harness(); await h.import(jsonFile(project()));
    h.el('rememberAudio').checked=true;
    const reattached = audioFile('다시 연결한 원곡.wav'); h.reconnect(reattached, 'local', .25);
    await h.trigger('localAudioInput', 'change'); await flush();
    assert.equal(h.writes.at(-1).audioFile, reattached, 'Reconnected audio was not persisted');
    h.el('editorLevel').value = 'advanced'; await h.trigger('editorLevel', 'change');
    assert.equal(h.el('editorNotes').rows.length, 1, 'Editor did not render the selected measure');
    h.el('editorNotes').rows[0].querySelector('[data-edit-fret]').value = '3';
    await h.trigger('saveMeasureBtn');
    assert.equal(h.window.BassPractice.getScore().measures[0].notes.advanced[0].midi, 31);
    assert.equal(h.window.BassPractice.getScore().measures[0].notes.beginner[0].midi, 28);
    assert.equal(h.window.BassPractice.getAudioFile(), reattached);
    assert.equal(h.window.BassPractice.getState().source, 'local');
    assert.equal(h.window.BassPractice.getState().offset, .25);
    assert.equal(h.writes.at(-1).audioFile, reattached);
    h.el('generatorBpm').value = '144'; await h.trigger('rebuildScoreBtn');
    assert.equal(h.compositions.length, 1); assert.equal(h.window.BassPractice.getScore().bpm, 144);
    assert.equal(h.window.BassPractice.getAudioFile(), reattached);
    assert.equal(h.window.BassPractice.getState().source, 'local');
    assert.equal(h.window.BassPractice.getState().offset, .25);
    assert.equal(h.writes.at(-1).audioFile, reattached);
  });

  await check('Cancellation terminates the worker and ignores delayed progress/results even during the next generation', async () => {
    const h = await harness(); await h.choose(audioFile('취소한 곡.wav'));
    const cancelled = h.trigger('generateTabBtn');
    await until(() => h.workers[0]?.message, 'First worker was not started');
    const old = h.workers[0]; await h.trigger('cancelGenerationBtn'); await cancelled;
    assert.equal(old.terminated, true); assert.equal(h.loads.length, 0);
    assert.equal(h.el('generateTabBtn').disabled, false); assert.match(h.el('generationStatus').textContent, /취소/);
    const nextFile = audioFile('계속할 곡.wav'); await h.choose(nextFile);
    const next = h.trigger('generateTabBtn');
    await until(() => h.workers[1]?.message, 'Cancellation prevented a new job from starting');
    old.deliver({id: old.message.id, type: 'progress', progress: 1, stage: 'STALE'});
    old.complete('취소된 결과'); await flush();
    assert.equal(h.loads.length, 0); assert.notEqual(h.el('generationProgressText').textContent, 'STALE');
    assert.equal(h.el('generateTabBtn').disabled, true, 'Old completion unlocked the new job');
    h.workers[1].complete(); await next;
    old.complete('늦은 결과'); await flush();
    assert.equal(h.window.BassPractice.getScore().title, '계속할 곡');
    assert.equal(h.window.BassPractice.getAudioFile(), nextFile);
    assert.equal(h.loads.length, 1); assert.equal(h.el('generationStatus').dataset.state, 'success');
  });

  await check('Oversized duration is rejected from metadata before PCM decode or analysis', async () => {
    const h = await harness(); await h.choose(audioFile('한 시간.mp3', 3600));
    await h.trigger('generateTabBtn');
    assert.equal(h.counts.metadata, 1); assert.equal(h.counts.decoded, 0);
    assert.equal(h.workers.length, 0); assert.equal(h.loads.length, 0);
    assert.equal(h.el('generationStatus').dataset.state, 'error');
    assert.match(h.el('generationStatus').textContent, /8분/);
    assert.equal(h.objectURLs.size, 0, 'Metadata object URL was not released');
  });

  await check('Fresh generations create separate saved projects and picker switching restores the selected score and optional audio',async()=>{
    const h=await harness(),first=audioFile('첫 번째.wav'),second=audioFile('두 번째.wav');
    await generate(h,first);const firstId=h.el('savedTabSelect').value;
    await generate(h,second);const secondId=h.el('savedTabSelect').value;
    assert.notEqual(firstId,secondId);assert.equal(h.storage.size,2);
    h.el('savedTabSelect').value=firstId;await h.trigger('savedTabSelect','change');
    assert.equal(h.window.BassPractice.getScore().title,'첫 번째');assert.equal(h.window.BassPractice.getAudioFile(),first);assert.equal(h.el('rememberAudio').checked,true);
    await h.trigger('saveTabBtn');assert.equal(h.storage.size,2,'Overwriting active project accidentally created another entry');
    await h.trigger('saveTabCopyBtn');assert.equal(h.storage.size,3,'Copy did not receive its own identity');
  });
  await check('Demo retains chosen strings/style/hand span and transmits them to the analysis worker',async()=>{
    const h=await harness();h.el('generatorStrings').value='6';h.el('generatorPlayStyle').value='slap';h.el('generatorHandSpan').value='standard';
    await h.trigger('demoAudioBtn');await until(()=>h.workers[0]?.message,'Demo did not reach the worker');
    assert.equal(h.workers[0].message.options.stringCount,6);assert.equal(h.workers[0].message.options.playStyle,'slap');assert.equal(h.workers[0].message.options.handSpan,'standard');
    h.workers[0].complete();await until(()=>!h.el('generateTabBtn').disabled,'Demo did not finish');
  });
  await check('Manual fingers and connecting techniques remain editable, and open-to-fretted changes get coherent automatic fingering',async()=>{
    const h=await harness();await h.import(jsonFile(project()));
    h.el('editorLevel').value='advanced';await h.trigger('editorLevel','change');
    let row=h.el('editorNotes').rows[0];row.querySelector('[data-edit-fret]').value='2';row.querySelector('[data-edit-finger]').value='0';
    await h.trigger('saveMeasureBtn');assert.equal(h.window.BassPractice.getScore().measures[0].notes.advanced[0].fret,2);
    row=h.el('editorNotes').rows[0];row.querySelector('[data-edit-finger]').value='4';row.querySelector('[data-edit-technique]').value='slide';
    await h.trigger('saveMeasureBtn');const note=h.window.BassPractice.getScore().measures[0].notes.advanced[0];
    assert.equal(note.leftFinger,4);assert.equal(note.technique,'slide');assert.equal(note.techniqueSource,'manual');
    assert.equal(h.window.BassPractice.getScore().measures[0].notes.beginner[0].midi,28);
  });
  await check('Cached rebuilding rejects newly requested pitch ranges and soft hide/undo preserves stored data',async()=>{
    const h=await harness();await generate(h,audioFile());const id=h.el('savedTabSelect').value;
    h.el('generatorStrings').value='5';await h.trigger('rebuildScoreBtn');assert.equal(h.compositions.length,0);assert.match(h.el('generationStatus').textContent,/다시 분석/);
    await h.trigger('deleteSavedTabBtn');assert.equal(h.storage.size,1);assert(h.libraryMeta.get(id).trashedAt);assert.equal(h.el('undoDeleteTabBtn').hidden,false);
    await h.trigger('undoDeleteTabBtn');assert.equal(h.libraryMeta.get(id).trashedAt,null);assert.equal(h.storage.size,1);assert.equal(h.el('undoDeleteTabBtn').hidden,true);
  });
  await check('Playback settings are included in each project and supplied to the player when switching',async()=>{
    const h=await harness();await generate(h,audioFile());h.reconnect(h.window.BassPractice.getAudioFile(),'local',.35);
    const id=h.el('savedTabSelect').value;await h.trigger('sampleSongBtn');assert.equal(h.storage.get(id).playback.offsets.local,.35);h.el('savedTabSelect').value=id;await h.trigger('savedTabSelect','change');
    assert.equal(h.loads.at(-1).options.playback.offsets.local,.35);assert.equal(h.window.BassPractice.getState().offset,.35);
  });

  console.log(JSON.stringify({passed: checks.length, checks}, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
