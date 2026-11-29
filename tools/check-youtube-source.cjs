// Runs the actual link-input controller with deterministic player/permission clocks.
// No browser permission is bypassed and no live YouTube capture is claimed.
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const source=fs.readFileSync(__dirname+'/../dist/youtube-source.js','utf8');
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function harness(settings={}){
  const elements=new Map(),scripts=[],timers=new Map(),sessions=[],players=[],results=[],errors=[],titles=[],events={};
  let now=0,nextTimer=1;
  class Element{
    constructor(id=''){Object.assign(this,{id,hidden:false,disabled:false,dataset:{},value:0,textContent:'',innerHTML:'',listeners:{}});}
    addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}
    click(){return Promise.all((this.listeners.click||[]).map(fn=>fn({target:this})));}
    scrollIntoView(){}remove(){this.removed=true;}
  }
  const el=id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);};
  const document={getElementById:el,createElement:()=>new Element(),querySelector:()=>scripts.find(s=>!s.removed)||null,head:{appendChild:s=>scripts.push(s)}};
  const later=(fn,delay,repeat=false)=>{const id=nextTimer++;timers.set(id,{fn,at:now+delay,delay,repeat});return id;};
  class Player{
    constructor(_id,options){players.push(this);this.options=options;this.time=0;this.state=5;this.rate=1;this.volume=70;this.muted=false;this.destroyed=false;this.playCalls=0;Promise.resolve().then(()=>{if(!settings.manualReady)this.event('onReady',{target:this});});}
    event(name,value){this.options.events[name]?.(value);}
    getVideoData(){return {title:'입력한 영상 제목'};}getCurrentTime(){return this.time;}getPlayerState(){return this.state;}getPlaybackRate(){return this.rate;}getVolume(){return this.volume;}isMuted(){return this.muted;}
    setState(value){this.state=value;this.event('onStateChange',{data:value});}
    playVideo(){this.playCalls++;if(!settings.autoplayBlocked)this.setState(1);else this.event('onAutoplayBlocked',{});}
    pauseVideo(){this.setState(2);}seekTo(value){this.time=value;}destroy(){this.destroyed=true;}
    setRate(value){this.rate=value;this.event('onPlaybackRateChange',{data:value});}
  }
  class Session{
    constructor(options){sessions.push(this);this.options=options;this.duration=0;this.recording=false;this.cancelled=false;this.cancelCalls=0;this.connected=false;this.rms=settings.rms??.1;}
    async connect(){this.connectCalls=(this.connectCalls||0)+1;if(settings.permissionError)throw new Error('탭 소리 공유를 허용하지 않았어요.');if(settings.deferPermission){this.permission=defer();await this.permission.promise;}if(!this.cancelled)this.connected=true;}
    async start(){this.recording=true;}
    pause(){this.recording=false;}
    async resume(){if(settings.deferResume){this.resumePending=defer();await this.resumePending.promise;}if(!this.cancelled)this.recording=true;}
    result(){return {samples:new Float32Array(Math.round(this.duration*20)),sampleRate:20,duration:this.duration,file:{name:'tab-audio.wav',type:'audio/wav'}};}
    async finish(){this.recording=false;if(settings.deferFinish){this.finishPending=defer();return this.finishPending.promise;}return this.result();}
    cancel(){this.cancelCalls++;this.cancelled=true;this.connected=false;this.recording=false;}
    end(){this.recording=false;this.options.onEnded(this.result());}
    advance(seconds){if(!this.recording||this.cancelled)return;this.duration=Math.min(this.options.maxSeconds,this.duration+seconds);this.options.onProgress({duration:this.duration,rms:this.rms,peak:this.rms});if(this.duration>=this.options.maxSeconds&&!this.cancelled)this.end();}
  }
  const context={document,isSecureContext:settings.supported!==false,navigator:{mediaDevices:{getDisplayMedia(){},setCaptureHandleConfig(){}}},location:{origin:'https://example.invalid'},AudioWorkletNode:function(){},AudioContext:function(){},crypto:{randomUUID:()=>`fixture-${sessions.length}`},performance:{now:()=>now},console,Math,Date,Float32Array,
    setTimeout:(fn,d)=>later(fn,d),clearTimeout:id=>timers.delete(id),setInterval:(fn,d)=>later(fn,d,true),clearInterval:id=>timers.delete(id),addEventListener:(name,fn)=>events[name]=fn,
    BassTabAudioCapture:{create:options=>new Session(options)}};
  if(settings.apiPresent!==false)context.YT={Player};
  vm.createContext(context);vm.runInContext(source,context,{filename:'youtube-source.js'});
  let controller;
  controller=context.BassYouTubeSource.create({onError:e=>errors.push(e),onTitle:t=>titles.push(t),onCancel:()=>controller.cancel(),onResult:(result,options)=>{results.push({result,options});if(settings.onResult)return settings.onResult(result,options);}});
  const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
  async function advance(seconds){const end=now+seconds*1000;while(now<end-.00001){const ms=Math.min(100,end-now);now+=ms;for(const player of players)if(player.state===1&&!player.destroyed)player.time+=ms/1000*player.rate;for(const session of sessions)session.advance(ms/1000);for(const [id,timer]of[...timers])if(timers.has(id)&&timer.at<=now+.00001){if(timer.repeat)timer.at+=timer.delay;else timers.delete(id);timer.fn();}await flush();}}
  async function open(){await controller.open({videoId:'ctAMLdnQUfI',title:'테스트 곡',stringCount:6,playStyle:'slap'});await flush();}
  async function recording(start=125){await open();await el('youtubeCaptureConnect').click();await flush();const player=players.at(-1);player.time=start;player.setState(1);await el('youtubeCaptureStart').click();await flush();return sessions.at(-1);}
  return {el,open,recording,advance,flush,controller,context,results,errors,titles,scripts,sessions,players,get player(){return players.at(-1);},get session(){return sessions.at(-1);}};
}

(async()=>{
  const checks=[];
  {
    const h=harness({supported:false});await h.open();assert.equal(h.controller.phase,'error');assert.equal(h.sessions.length,0);assert.equal(h.players.length,0);assert.equal(h.results.length,0);assert.equal(h.errors.length,1);
    const video=harness();await video.open();video.player.event('onError',{data:101});assert.equal(video.controller.phase,'error');assert(video.player.destroyed);assert.equal(video.results.length,0);
    checks.push('Unsupported capture and blocked embeds report an error without starting analysis or leaving the player active.');
  }
  {
    const h=harness({apiPresent:false});let opening=h.open();await h.flush();assert.equal(h.scripts.length,1);h.scripts[0].onerror();await opening;assert.equal(h.controller.phase,'error');
    opening=h.open();await h.flush();assert.equal(h.scripts.length,2,'A failed IFrame API script must be retried instead of silently waiting on a dead script');h.context.YT={Player:class{constructor(_id,options){Promise.resolve().then(()=>options.events.onReady());}getVideoData(){return {title:'재연결'};}pauseVideo(){}destroy(){}}};h.context.onYouTubeIframeAPIReady();await opening;await h.flush();assert.equal(h.controller.phase,'preview');h.controller.cancel();
    checks.push('A failed YouTube API script can be loaded again successfully on the next attempt.');
  }
  {
    const h=harness({permissionError:true});await h.open();await h.el('youtubeCaptureConnect').click();assert.equal(h.controller.phase,'error');assert(h.session.cancelled);assert.equal(h.results.length,0);
    const waiting=harness({deferPermission:true});await waiting.open();const connecting=waiting.el('youtubeCaptureConnect').click();await waiting.flush();const old=waiting.session;waiting.controller.cancel();assert(old.cancelled);await waiting.open();old.permission.resolve();await connecting;assert.equal(waiting.controller.phase,'preview');assert.equal(waiting.results.length,0);waiting.controller.cancel();
    checks.push('Denied permission cleans up, and a permission result arriving after cancellation cannot overwrite a newer input.');
  }
  {
    const h=harness();const session=await h.recording(137.25);assert.equal(h.controller.phase,'recording');await h.advance(3);const recorded=session.duration;
    h.player.setState(2);assert.equal(h.controller.phase,'paused');await h.advance(2);assert.equal(session.duration,recorded,'Paused playback must not extend the captured duration');h.player.setState(1);await h.flush();await h.advance(1);
    h.player.setState(3);await h.advance(2);const afterBuffer=session.duration;h.player.setState(1);await h.flush();await h.advance(1);assert(Math.abs(session.duration-afterBuffer-1)<.001);
    await h.el('youtubeCaptureFinish').click();await h.flush();assert.equal(h.controller.phase,'complete');assert.equal(h.results.length,1);assert.equal(h.results[0].result.youtubeStart,137.25);assert.equal(h.results[0].result.videoId,'ctAMLdnQUfI');assert.equal(h.results[0].result.title,'입력한 영상 제목');assert.equal(h.results[0].options.stringCount,6);assert(Math.abs(h.results[0].result.duration-5)<.001);assert(session.cancelled&&h.player.destroyed);
    checks.push('A partial clip preserves the original video start and options, excludes pause/buffering time, and releases capture before analysis.');
  }
  {
    const h=harness({rms:0});await h.recording();await h.advance(21);assert.equal(h.controller.phase,'error');assert.equal(h.results.length,0);assert(h.session.cancelled);assert.equal(h.errors.length,1);
    const mute=harness();await mute.open();await mute.el('youtubeCaptureConnect').click();mute.player.muted=true;await mute.el('youtubeCaptureStart').click();assert.equal(mute.controller.phase,'connected');assert(!mute.session.recording);mute.controller.cancel();
    checks.push('Muted preview does not begin recording; prolonged silence cancels instead of silently producing an empty result.');
  }
  {
    const h=harness();await h.recording();await h.advance(2);h.player.time+=8;await h.advance(.4);assert.equal(h.controller.phase,'error');assert.equal(h.results.length,0);assert(h.session.cancelled);
    const rate=harness();await rate.recording();rate.player.setRate(1.25);assert.equal(rate.controller.phase,'error');assert(rate.session.cancelled);
    checks.push('Seeking or changing playback rate during capture fails clearly rather than exporting a falsely aligned clip.');
  }
  {
    const h=harness();const session=await h.recording(42.5);await h.advance(3);session.end();await h.flush();assert.equal(h.results.length,1);assert.equal(h.results[0].result.youtubeStart,42.5);assert.equal(h.controller.phase,'complete');assert(session.cancelled);
    const max=harness();await max.recording(8);await max.advance(480.1);assert.equal(max.controller.phase,'complete');assert.equal(max.results.length,1);assert.equal(max.results[0].result.duration,480);assert(max.session.cancelled);
    checks.push('User-ended sharing and the eight-minute automatic limit deliver one captured result and end permission lifetime.');
  }
  {
    const h=harness({deferFinish:true});const session=await h.recording();await h.advance(2);const finishing=h.el('youtubeCaptureFinish').click();await h.flush();const captured=session.result();session.options.onEnded(captured);session.finishPending.resolve(captured);await finishing;await h.flush();assert.equal(h.results.length,1,'The same completed recording must not be analyzed twice');assert.equal(h.controller.phase,'complete');
    checks.push('Concurrent manual finish and automatic completion callbacks are deduplicated.');
  }
  {
    const h=harness({deferResume:true});const old=await h.recording();await h.advance(2);h.player.setState(2);h.player.setState(1);await h.flush();assert(old.resumePending);h.controller.cancel();await h.open();old.resumePending.reject(new Error('오래된 재개 오류'));await h.flush();assert.equal(h.controller.phase,'preview','A late resume failure must not cancel a new video');assert.equal(h.errors.length,0);h.controller.cancel();
    const response=defer(),callback=harness({onResult:()=>response.promise});await callback.recording();await callback.advance(2);await callback.el('youtubeCaptureFinish').click();await callback.flush();await callback.open();response.reject(new Error('오래된 분석 오류'));await callback.flush();assert.equal(callback.controller.phase,'preview','A late result failure must not cancel a new video');assert.equal(callback.errors.length,0);callback.controller.cancel();
    checks.push('Old resume and result promises cannot change a newer link session after cancellation or replacement.');
  }
  console.log(JSON.stringify({passed:checks.length,environment:'Actual controller in a Node VM with deterministic permission, player and capture doubles; no live capture claim.',checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
