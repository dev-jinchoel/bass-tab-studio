// Captured YouTube clips retain relative score clocks and isolated source times.
// Deterministic media doubles; this does not claim live YouTube streaming or capture QA.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const dist=__dirname+'/../dist/';
function harness(options={}) {
  const elements=new Map(),timers=new Map(),sounds=[],saved=new Map();
  let clock=0,nextTimer=1,audio,yt,media,mediaSource; const documentListeners={};
  if(options.prefs)saved.set('sanpo-bass-preferences-v1',JSON.stringify(options.prefs));
  const later=(fn,delay=0,repeat=false)=>{const id=nextTimer++;timers.set(id,{fn,at:clock+delay/1000,repeat:repeat?delay/1000:0});return id;};
  class Element {
    constructor(id=''){this.id=id;this.value='';this.checked=true;this.dataset={};this.attrs={};this.hidden=false;this.disabled=false;this.textContent='';this.innerHTML='';this.style={setProperty(){}};this.listeners={};this.children=[];this.classList={add(){},remove(){},toggle(){},contains(){return false;}};}
    addEventListener(n,fn){(this.listeners[n]||=[]).push(fn);}
    removeEventListener(n,fn){this.listeners[n]=(this.listeners[n]||[]).filter(f=>f!==fn);}
    emit(n,event={}){return Promise.all((this.listeners[n]||[]).map(fn=>fn({target:this,...event})));}
    setAttribute(k,v){this.attrs[k]=String(v);}getAttribute(k){return this.attrs[k];}removeAttribute(k){delete this.attrs[k];}
    appendChild(child){this.children.push(child);return child;}replaceChildren(...children){this.children=children;}
    querySelector(){return null;}closest(){return this;}getBoundingClientRect(){return {top:220,bottom:420,left:20,right:600};}
    scrollIntoView(){}focus(){}remove(){}click(){return this.emit('click');}
  }
  class Media extends Element {
    constructor(){super();this.paused=true;this.ended=false;this.seeking=false;this.readyState=4;this.duration=200;this._time=0;this._rate=1;this._volume=1;this.muted=false;this.frozen=false;this.playCalls=0;}
    get currentTime(){return this._time;}set currentTime(v){this._time=Math.max(0,Math.min(this.duration,v));this.seeking=true;this.emit('seeking');later(()=>{this.seeking=false;this.emit('seeked');if(!this.paused)this.emit('playing');});}
    get playbackRate(){return this._rate;}set playbackRate(v){const changed=this._rate!==v;this._rate=v;if(changed)this.emit('ratechange');}
    get volume(){return this._volume;}set volume(v){this._volume=v;this.emit('volumechange');}
    async play(){this.playCalls++;this.paused=false;await this.emit('play');await this.emit('playing');}
    pause(){const playing=!this.paused;this.paused=true;if(playing)this.emit('pause');}load(){later(()=>this.emit('loadedmetadata'));}
  }
  const el=id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);};
  const tabs=['beginner','intermediate','advanced'].map(level=>{const e=new Element();e.dataset.level=level;return e;});
  const cards=Array.from({length:66},(_,i)=>{const e=new Element();e.dataset.bar=String(i+1);return e;});
  const document={getElementById:el,createElement:tag=>tag==='audio'?(media=new Media()):new Element(),querySelectorAll:s=>s==='[data-level]'?tabs:s==='.measure-card'?cards:[],querySelector:s=>{const m=s.match(/data-bar="(\d+)"/);return m?cards[+m[1]-1]:null;},body:new Element(),head:new Element(),documentElement:new Element(),addEventListener(name,fn){documentListeners[name]=fn;},hidden:false};
  const param=()=>({value:1,calls:[],setValueAtTime(v,t){this.value=v;this.calls.push({kind:'set',value:v,time:t});},linearRampToValueAtTime(v,t){this.calls.push({kind:'ramp',value:v,time:t});},exponentialRampToValueAtTime(v,t){this.calls.push({kind:'exponential',value:v,time:t});},setTargetAtTime(v,t){this.value=v;this.calls.push({kind:'target',value:v,time:t});},cancelScheduledValues(){}});
  const node=kind=>({kind,gain:param(),frequency:{...param(),value:0},connections:[],connect(other){this.connections.push(other);return other;},disconnect(){this.connections=[];},start(time){sounds.push({node:this,time,scheduledAt:clock,frequency:this.frequency.value});},stop(time){this.stoppedAt=time;}});
  class AudioContext {
    constructor(){audio=this;this.state='running';this.sampleRate=48000;this.destination=node('destination');}get currentTime(){return clock;}
    createGain(){return node('gain');}createOscillator(){return node('oscillator');}createBiquadFilter(){return node('filter');}createBufferSource(){return node('buffer');}
    createMediaElementSource(){if(options.noMediaGain)throw new Error('Media routing unavailable');return(mediaSource=node('media'));}
    createBuffer(_channels,length){return{getChannelData:()=>new Float32Array(length)};}resume(){this.state='running';return Promise.resolve();}
  }
  class YouTube {
    constructor(_id,settings){yt=this;this.events=settings.events;this.time=0;this.rate=1;this.volume=100;this.state=5;this.muted=true;this.playCalls=0;this.pauseCalls=0;this.frozen=false;if(!options.manualReady)Promise.resolve().then(()=>this.ready());}
    ready(){this.events.onReady?.({target:this});}getCurrentTime(){return this.time;}getPlayerState(){return this.state;}getPlaybackRate(){return this.rate;}getAvailablePlaybackRates(){return[.25,.5,.75,1,1.25,1.5,2];}
    setPlaybackRate(rate){this.rate=rate;Promise.resolve().then(()=>this.events.onPlaybackRateChange?.({data:rate,target:this}));}
    getVolume(){return this.volume;}setVolume(v){this.volume=v;}isMuted(){return this.muted;}unMute(){this.muted=false;}mute(){this.muted=true;}
    getIframe(){return el('youtubePlayer');}destroy(){this.destroyed=true;}seekTo(t){this.time=t;}setState(s){this.state=s;this.events.onStateChange?.({data:s,target:this});}
    playVideo(){this.playCalls++;if(!options.blockStart)this.setState(1);}pauseVideo(){this.pauseCalls++;this.setState(2);}
  }
  const window={AudioContext,innerHeight:900,YT:{Player:YouTube},addEventListener(){}};
  const context={window,document,YT:window.YT,localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)},setTimeout:(fn,d)=>later(fn,d),clearTimeout:id=>timers.delete(id),setInterval:(fn,d)=>later(fn,d,true),clearInterval:id=>timers.delete(id),URL:{createObjectURL:()=>'blob:test-local-audio',revokeObjectURL(){}},Blob,location:{origin:'https://practice.example.invalid'},console,Math,Uint8Array,Float32Array,performance:{now:()=>clock*1000}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(dist+'score-data.js','utf8'),context);vm.runInContext(fs.readFileSync(dist+'app.js','utf8'),context);
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  async function advance(seconds){const end=clock+seconds;while(clock<end-1e-8){const delta=Math.min(.025,end-clock);clock+=delta;if(yt?.state===1&&!yt.frozen)yt.time+=delta*yt.rate;if(media&&!media.paused&&!media.ended&&!media.seeking&&media.readyState>=3&&!media.frozen)media._time+=delta*media.playbackRate;for(const[id,t]of[...timers])if(timers.has(id)&&t.at<=clock+1e-8){if(t.repeat)t.at+=t.repeat;else timers.delete(id);t.fn();}await flush();}}
  const state=()=>window.BassPractice.getState(),input=(id,value)=>{el(id).value=String(value);return el(id).emit('input');},change=(id,value)=>{el(id).value=String(value);return el(id).emit('change');},bar=n=>el('score').emit('click',{target:{closest:()=>cards[n-1]}});
  // Structural mute stages only; note-envelope decay is not a DSP simulation.
  function routingGain(n,seen=new Set()){if(!n||seen.has(n))return 0;if(n.kind==='destination')return 1;seen.add(n);return(n.kind==='gain'?n.gain.value:1)*n.connections.reduce((sum,c)=>sum+routingGain(c,new Set(seen)),0);}
  const bass=()=>sounds.filter(s=>s.node.kind==='oscillator'&&s.frequency>25&&s.frequency<500);
  return{api:window.BassPractice,documentListeners,el,state,input,change,bar,advance,flush,sounds,bass,routingGain,saved,get yt(){return yt;},get media(){return media;},get clock(){return clock;},get audio(){return audio;},get mediaSource(){return mediaSource;},first:window.BASS_SCORE.firstDownbeat,start:n=>window.BASS_SCORE.firstDownbeat+(n-1)*240/92};
}

function clip(start=125.4){
  const levels=['beginner','intermediate','advanced'];
  return {title:'중간부터 들은 곡',videoId:'ctAMLdnQUfI',youtubeStart:start,bpm:120,firstDownbeat:.25,meter:[4,4],tuning:[28,33,38,43],stringCount:4,levels:{},
    measures:Array.from({length:4},(_,i)=>({index:i+1,chords:[],notes:Object.fromEntries(levels.map(level=>[level,[{type:'note',beat:0,duration:4,string:0,fret:0,midi:28,velocity:.7}]]))}))};
}
const close=(actual,expected,message)=>assert(Math.abs(actual-expected)<.03,`${message}: ${actual} vs ${expected}`);
(async()=>{
  const checks=[],h=harness(),settings={source:'youtube',offsets:{youtube:.35,local:-.15},tempo:120,level:'beginner'};
  await h.api.loadScore(clip(),{playback:settings});
  assert.equal(h.api.getScore().youtubeStart,125.4);assert.equal(h.state().offset,.35);assert(h.el('sourceHelp').textContent.includes('2:05'));
  await h.el('songPlayBtn').click();await h.advance(.2);
  assert.equal(h.state().phase,'playing');close(h.yt.time,h.state().pos+125.4+.35,'Start reads source base separately from fine sync');
  assert(h.yt.time>125.9&&h.yt.time<126.3);h.api.pause();
  checks.push('A clip beginning beyond the ±30-second correction range starts at its own absolute source position.');

  h.api.seekBar(3);close(h.yt.time,129.999999999,'Paused bar seek includes clip base and fine correction');
  await h.el('songPlayBtn').click();await h.advance(.2);close(h.state().pos,h.yt.time-125.4-.35,'Playing relative clock');
  await h.bar(2);await h.advance(.1);assert(h.state().pos>=2.25&&h.state().pos<2.5);
  h.yt.time=125.4+.35+3.3;h.yt.setState(1);await h.flush();close(h.state().pos,3.3,'Native video seek maps back to relative score');
  checks.push('Paused and playing seeks plus native video state events share the same absolute/relative mapping.');

  h.api.pause();h.el('loopStart').value='2';await h.el('loopStart').emit('change');h.el('loopEnd').value='2';await h.el('loopEnd').emit('change');h.el('loopToggle').checked=true;await h.el('loopToggle').emit('change');
  h.api.seekBar(2);await h.el('songPlayBtn').click();await h.advance(5.15);
  assert(h.state().pos>=2.25&&h.state().pos<4.25,'Loop remains on the requested relative bar');close(h.yt.time,h.state().pos+125.4+.35,'Loop video base');
  await h.input('tempoRange',90);await h.advance(.2);assert.equal(h.yt.rate,.75);close(h.yt.time,h.state().pos+125.4+.35,'Rate change video base');h.api.pause();
  checks.push('Loop wrap and tempo changes preserve clip alignment without shifting guide timestamps.');

  const savedScore=JSON.parse(JSON.stringify(h.api.getScore())),savedPlayback=JSON.parse(JSON.stringify(h.api.getPlaybackSettings()));
  await h.api.loadScore(clip(0),{source:'synth'});await h.api.loadScore(savedScore,{playback:savedPlayback});h.api.seekBar(2);close(h.yt.time,128,'Restored base plus saved correction');
  assert.equal(h.api.getScore().youtubeStart,125.4);assert.equal(h.state().offset,.35);
  const current=h.api.getScore();
  for(const start of [-1,86400.1,NaN,Infinity,null,'125']){const bad=clip(start);await assert.rejects(h.api.loadScore(bad),/유튜브 구간 시작/);assert.strictEqual(h.api.getScore(),current);}
  const legacy=clip();delete legacy.youtubeStart;assert.equal(h.api.validateScore(legacy).youtubeStart,0);assert.equal(h.api.validateScore(clip(86400)).youtubeStart,86400);
  checks.push('Backup-shaped reloads preserve clip start; invalid source times leave the current score intact and legacy scores start at zero.');

  const file=new Blob(['local fixture'],{type:'audio/wav'});await h.api.loadScore(clip(),{audioFile:file,playback:{...settings,source:'local'}});
  h.api.seekBar(2);close(h.media.currentTime,2.1,'Local time excludes YouTube clip base');await h.el('songPlayBtn').click();await h.advance(.2);close(h.media.currentTime,h.state().pos-.15,'Local media clock unaffected');h.api.pause();
  await h.change('sourceMode','synth');h.el('countInToggle').checked=false;await h.el('countInToggle').emit('change');h.api.seekBar(1);await h.el('playBtn').click();await h.advance(.2);assert(h.state().pos<1&&h.state().pos>=.25);h.api.pause();
  checks.push('Local captured audio and synthesized guide retain relative timelines with no absolute video offset.');

  await h.change('sourceMode','local');await h.el('songPlayBtn').click();await h.advance(.1);const before=h.api.getScore();h.api.setInputCaptureActive(true);
  assert(!h.state().playing);assert(h.media.paused);assert(h.el('playBtn').disabled&&h.el('songPlayBtn').disabled);assert(!h.media.controls);
  const sounds=h.sounds.length;await h.el('playBtn').click();await h.el('songPlayBtn').click();h.documentListeners.keydown({code:'Space',key:' ',target:{closest:()=>null},preventDefault(){}});await h.flush();await h.advance(.3);
  assert(!h.state().playing);assert.equal(h.sounds.length,sounds);assert.strictEqual(h.api.getScore(),before);
  await h.media.play();await h.flush();assert(h.media.paused);assert(!h.state().playing);
  checks.push('Capture lock stops existing sound and blocks buttons, keyboard playback, native local play, and new guide scheduling.');

  await h.change('sourceMode','youtube');h.yt.setState(1);await h.flush();assert.equal(h.yt.state,2);assert(!h.state().playing);
  h.api.setInputCaptureActive(false);assert(!h.el('playBtn').disabled&&!h.el('songPlayBtn').disabled);assert(h.media.controls);
  await h.el('songPlayBtn').click();await h.advance(.2);assert(h.state().playing);assert.equal(h.yt.state,1);h.api.pause();
  checks.push('The old YouTube iframe cannot resume during capture and ordinary playback returns when capture ends.');

  const pending=harness({manualReady:true});const start=pending.el('songPlayBtn').click();await pending.flush();assert(pending.yt);pending.api.setInputCaptureActive(true);pending.yt.ready();await start;await pending.advance(.1);assert(!pending.state().playing);assert.equal(pending.yt.playCalls,0);
  checks.push('Entering capture while a YouTube start is pending cancels that request and prevents delayed audio contamination.');
  console.log(JSON.stringify({passed:checks.length,environment:'Node VM with deterministic clocks; no live capture claim.',checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});

