// Behavioral contracts using deterministic media clocks and Web Audio graphs.
// This checks controller/routing behavior, not live YouTube or audible sound quality.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const dist=__dirname+'/../dist/';
function harness(options={}) {
  const elements=new Map(),timers=new Map(),sounds=[],saved=new Map();
  let clock=0,nextTimer=1,audio,yt,media,mediaSource;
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
  const document={getElementById:el,createElement:tag=>tag==='audio'?(media=new Media()):new Element(),querySelectorAll:s=>s==='[data-level]'?tabs:s==='.measure-card'?cards:[],querySelector:s=>{const m=s.match(/data-bar="(\d+)"/);return m?cards[+m[1]-1]:null;},body:new Element(),head:new Element(),documentElement:new Element(),addEventListener(){},hidden:false};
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
  return{el,state,input,change,bar,advance,flush,sounds,bass,routingGain,saved,get yt(){return yt;},get media(){return media;},get clock(){return clock;},get audio(){return audio;},get mediaSource(){return mediaSource;},first:window.BASS_SCORE.firstDownbeat,start:n=>window.BASS_SCORE.firstDownbeat+(n-1)*240/92};
}

(async()=>{
  const checks=[],h=harness();
  await h.bar(5);await h.el('songPlayBtn').click();await h.advance(.2);
  assert.equal(h.state().source,'youtube');assert(h.yt.playCalls>0,'Song action never requests video playback');assert.equal(h.state().phase,'playing');assert(h.state().playing);assert(!h.yt.muted);assert(h.bass().length>0,'No guide bass is scheduled alongside the song');
  checks.push('The prominent song action selects YouTube, requests unmuted playback, and schedules the guide against its advancing clock without a count-in.');
  const songVolume=h.yt.volume;await h.input('guideVolume',0);assert.equal(h.state().guideVolume,0);assert.equal(h.yt.volume,songVolume);assert.equal(h.routingGain(h.bass().at(-1).node),0,'Guide zero does not silence its audio route');
  await h.input('songVolume',17);assert.equal(h.yt.volume,17);assert.equal(h.state().guideVolume,0);await h.input('guideVolume',80);await h.input('songVolume',0);assert.equal(h.yt.volume,0);assert(h.routingGain(h.bass().at(-1).node)>0,'Song zero also silenced guide');
  await h.input('clickVolume',0);assert.equal(h.state().clickVolume,0);await h.advance(.6);
  const click=h.sounds.filter(s=>s.frequency>=1000).at(-1);assert(click&&h.routingGain(click.node)===0,'Click zero does not silence its audio route');assert(h.routingGain(h.bass().at(-1).node)>0,'Click zero also silenced guide');
  checks.push('Song, bass guide, and click volumes are independent; each accepts zero and the graph silences only the selected route.');
  h.yt.setState(3);await h.advance(.5);const frozenPosition=h.state().pos,bufferedNotes=h.bass().length;assert.equal(h.state().phase,'buffering');assert.equal(h.routingGain(h.bass().at(-1).node),0);await h.advance(.6);assert.equal(h.state().pos,frozenPosition);assert.equal(h.bass().length,bufferedNotes);h.yt.setState(1);await h.advance(.2);assert.equal(h.state().phase,'playing');assert(h.state().pos>frozenPosition);assert(h.bass().length>bufferedNotes);
  checks.push('YouTube buffering silences scheduled guide audio and freezes the score; recovery resumes the held note from the media clock.');
  h.yt.frozen=true;await h.advance(.9);assert.equal(h.state().phase,'buffering','A frozen PLAYING clock was not recognized');assert.equal(h.routingGain(h.bass().at(-1).node),0);h.yt.frozen=false;await h.advance(.2);assert.equal(h.state().phase,'playing');
  checks.push('A stalled media clock is detected even when the player continues reporting PLAYING.');
  await h.bar(9);await h.advance(.2);assert(Math.abs(h.state().pos-h.yt.time)<.03);assert(h.state().pos>=h.start(9)&&h.state().pos<h.start(9)+.4);await h.bar(5);await h.advance(.2);const beforeRate=h.bass().length;await h.input('tempoRange',69);await h.advance(.1);assert.equal(h.state().tempo,69);assert.equal(h.yt.rate,.75);assert(h.bass().length>beforeRate,'Rate change dropped the sustained guide note');await h.el('songPlayBtn').click();assert(!h.state().playing);assert.equal(h.yt.state,2);const paused=h.state().pos;await h.advance(.3);assert.equal(h.state().pos,paused);
  checks.push('Bar seeks follow the media clock, rate changes preserve held guide notes, and the song action pauses both transports.');
  const blocked=harness({blockStart:true});await blocked.el('songPlayBtn').click();await blocked.advance(17);assert(!blocked.state().playing,'Blocked YouTube playback remained in playing state after its deadline');assert.notEqual(blocked.el('mixStatus').dataset.state,'playing');
  checks.push('A start that never reaches PLAYING exits its pending state instead of leaving an indefinitely active pause button.');
  const cancel=harness({manualReady:true}),pending=cancel.el('songPlayBtn').click();await cancel.flush();assert(cancel.yt);await cancel.change('sourceMode','synth');cancel.yt.ready();await pending;await cancel.advance(.1);assert.equal(cancel.state().source,'synth');assert(!cancel.state().playing);assert.equal(cancel.yt.playCalls,0);
  checks.push('Changing source while YouTube is loading cancels the pending song-start action.');
  const local=harness();local.el('localAudioInput').files=[{name:'practice.wav'}];await local.el('localAudioInput').emit('change');await local.bar(5);await local.el('songPlayBtn').click();await local.advance(.2);assert.equal(local.state().source,'local');assert(local.media.playCalls>0);assert.equal(local.state().phase,'playing');assert(local.bass().length>0);await local.input('songVolume',0);assert.equal(local.routingGain(local.mediaSource),0);assert(local.routingGain(local.bass().at(-1).node)>0);await local.input('songVolume',37);assert.equal(local.routingGain(local.mediaSource),.37);
  local.media.readyState=2;await local.media.emit('waiting');await local.advance(.5);const localNotes=local.bass().length,localPosition=local.state().pos;assert.equal(local.state().phase,'buffering');assert.equal(local.routingGain(local.bass().at(-1).node),0);await local.advance(.5);assert.equal(local.bass().length,localNotes);assert.equal(local.state().pos,localPosition);local.media.readyState=4;await local.media.emit('canplay');await local.media.emit('playing');await local.advance(.2);assert.equal(local.state().phase,'playing');assert(local.state().pos>localPosition);local.media.playbackRate=.5;await local.flush();assert.equal(local.state().tempo,46);local.media.pause();await local.flush();assert(!local.state().playing);
  checks.push('A selected local audio file mixes with guide bass, has independent volume, waits silently during buffering, and follows native rate/pause controls.');
  const fallback=harness({noMediaGain:true});fallback.el('localAudioInput').files=[{name:'practice.wav'}];await fallback.el('localAudioInput').emit('change');await fallback.el('songPlayBtn').click();await fallback.advance(.1);await fallback.input('songVolume',0);assert.equal(fallback.media.volume,0);await fallback.input('songVolume',37);assert.equal(fallback.media.volume,.37);
  checks.push('Local recording volume uses its dedicated Web Audio path and falls back to media-element volume when that path is unavailable.');
  const zero=harness({prefs:{songVolume:0,guideVolume:0,clickVolume:0}});for(const name of['songVolume','guideVolume','clickVolume'])assert.equal(zero.state()[name],0,name+' zero preference was replaced by its default');checks.push('All three zero-volume preferences survive initialization.');
  const result={checkedAt:new Date().toISOString(),environment:'Deterministic Node VM with fake media clocks; no live streaming or listening claim.',passed:checks.length,checks};fs.writeFileSync(__dirname+'/../analysis/song-mix-validation.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
