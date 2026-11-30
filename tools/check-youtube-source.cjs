// Runs the actual full-song/range controller with deterministic player/permission clocks.
// This does not bypass browser permission or claim live YouTube/audio verification.
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const {File,Blob}=require('node:buffer');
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
    constructor(_id,options){players.push(this);this.options=options;this.time=settings.previewPosition||0;this.duration=settings.duration??8;this.state=settings.previewState??5;this.rate=1;this.volume=70;this.muted=Boolean(settings.muted);this.destroyed=false;this.playCalls=0;this.seeks=[];Promise.resolve().then(()=>{if(!settings.manualReady)this.event('onReady',{target:this});});}
    event(name,value){this.options.events[name]?.(value);}
    getVideoData(){return {title:'입력한 영상 제목'};}getDuration(){return this.duration;}getCurrentTime(){return this.time;}getPlayerState(){return this.state;}getPlaybackRate(){return this.rate;}getVolume(){return this.volume;}isMuted(){return this.muted;}
    setState(value){this.state=value;this.event('onStateChange',{data:value});}
    playVideo(){this.playCalls++;if(settings.autoplayBlocked)this.event('onAutoplayBlocked',{});else if(settings.playEventDelay){this.state=1;later(()=>this.event('onStateChange',{data:1}),settings.playEventDelay);}else this.setState(1);}
    pauseVideo(){if(settings.pauseDelay)later(()=>this.setState(2),settings.pauseDelay);else this.setState(2);}seekTo(value){this.seeks.push(value);if(settings.seekNever)return;if(settings.seekDelay)later(()=>{this.time=value+(settings.seekOffset||0);},settings.seekDelay);else this.time=value+(settings.seekOffset||0);}destroy(){this.destroyed=true;}
    setRate(value){this.rate=value;this.event('onPlaybackRateChange',{data:value});}
  }
  class Session{
    constructor(options){sessions.push(this);this.options=options;this.duration=0;this.recording=false;this.cancelled=false;this.cancelCalls=0;this.connected=false;this.rms=settings.rms??.1;this.startCalls=0;}
    async connect(){this.connectCalls=(this.connectCalls||0)+1;if(settings.permissionError)throw new Error('탭 소리 공유를 허용하지 않았어요.');if(settings.deferPermission){this.permission=defer();await this.permission.promise;}if(!this.cancelled)this.connected=true;}
    async prepare(){this.prepared=true;if(settings.deferPrepare){this.preparePending=defer();await this.preparePending.promise;}}
    async start(){assert(this.prepared,'The audio graph must be ready before playback starts');this.startCalls++;this.recording=true;if(settings.deferStart){this.startPending=defer();await this.startPending.promise;}}
    pause(){this.recording=false;}
    async resume(){if(settings.deferResume){this.resumePending=defer();await this.resumePending.promise;}if(!this.cancelled)this.recording=true;}
    result(){const samples=new Float32Array(Math.round(this.duration*1000));samples.fill(.1);return {samples,sampleRate:1000,duration:samples.length/1000,file:new File([new Uint8Array(samples.length*2+44)],'tab-audio.wav',{type:'audio/wav'})};}
    async finish(){this.recording=false;if(settings.deferFinish){this.finishPending=defer();return this.finishPending.promise;}return this.result();}
    cancel(){this.cancelCalls++;this.cancelled=true;this.connected=false;this.recording=false;}
    end(){this.recording=false;this.options.onEnded(this.result());}
    advance(seconds){if(!this.recording||this.cancelled)return;this.duration=Math.min(this.options.maxSeconds,this.duration+seconds);this.options.onProgress({duration:this.duration,rms:this.rms,peak:this.rms});if(this.duration>=this.options.maxSeconds-1e-8&&!this.cancelled)this.end();}
  }
  const context={document,isSecureContext:settings.supported!==false,navigator:{mediaDevices:{getDisplayMedia(){},setCaptureHandleConfig(){}}},location:{origin:'https://example.invalid'},AudioWorkletNode:function(){},AudioContext:function(){},crypto:{randomUUID:()=>`fixture-${sessions.length}`},performance:{now:()=>now},console,Math,Date,Float32Array,File,Blob,
    setTimeout:(fn,d)=>later(fn,d),clearTimeout:id=>timers.delete(id),setInterval:(fn,d)=>later(fn,d,true),clearInterval:id=>timers.delete(id),addEventListener:(name,fn)=>events[name]=fn,
    BassTabAudioCapture:{create:options=>new Session(options),encodeWav:samples=>new ArrayBuffer(44+samples.length*2)}};
  if(settings.apiPresent!==false)context.YT={Player};
  vm.createContext(context);vm.runInContext(source,context,{filename:'youtube-source.js'});
  let controller;
  controller=context.BassYouTubeSource.create({onError:e=>errors.push(e),onTitle:t=>titles.push(t),onCancel:()=>controller.cancel(),onResult:(result,options)=>{results.push({result,options});if(settings.onResult)return settings.onResult(result,options);}});
  const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
  async function advance(seconds){const end=now+seconds*1000;while(now<end-.00001){const ms=Math.min(100,end-now);now+=ms;for(const player of players)if(player.state===1&&!player.destroyed)player.time+=ms/1000*player.rate;for(const session of sessions)session.advance(ms/1000);for(const player of players)if(player.state===1&&!player.destroyed&&player.time>=player.duration){player.time=player.duration;player.setState(0);}for(const [id,timer]of[...timers])if(timers.has(id)&&timer.at<=now+.00001){if(timer.repeat)timer.at+=timer.delay;else timers.delete(id);timer.fn();}await flush();}}
  async function open(options={}){await controller.open({videoId:'ctAMLdnQUfI',title:'테스트 곡',stringCount:6,playStyle:'slap',...options});await flush();}
  async function recording(options={}){await open(options);await el('youtubeCaptureConnect').click();await flush();await advance(.2);return sessions.at(-1);}
  return {el,open,recording,advance,flush,controller,context,results,errors,titles,scripts,sessions,players,settings,get player(){return players.at(-1);},get session(){return sessions.at(-1);}};
}
(async()=>{
  const checks=[];
  {
    const h=harness({duration:8,previewPosition:6});const session=await h.recording();assert.equal(h.controller.phase,'recording');assert.equal(session.startCalls,1);assert.deepEqual(h.player.seeks,[0]);assert.equal(h.el('youtubeCaptureStart').hidden,true);
    await h.advance(8.2);assert.equal(h.results.length,1);const result=h.results[0].result;assert.equal(result.youtubeStart,0);assert.equal(result.duration,8);assert.equal(result.captureMode,'full');assert.equal(result.requestedEnd,8);assert.equal(result.completeRange,true);assert.equal(result.endedEarly,false);assert.equal(h.controller.phase,'complete');assert(session.cancelled&&h.player.destroyed);
    checks.push('Default full-song input rewinds a nonzero preview to zero, starts after permission without another click, and automatically produces exactly one full result at the end.');
  }
  {
    const h=harness({duration:300,previewPosition:80});const session=await h.recording({captureMode:'range',rangeStart:137.25,rangeEnd:142.75});assert.equal(h.controller.phase,'recording');assert.deepEqual(h.player.seeks,[137.25]);assert.equal(session.options.maxSeconds,5.5);
    await h.advance(5.6);const result=h.results[0].result;assert.equal(result.youtubeStart,137.25);assert.equal(result.duration,5.5);assert.equal(result.requestedStart,137.25);assert.equal(result.requestedEnd,142.75);assert.equal(result.completeRange,true);assert.equal(h.results[0].options.stringCount,6);assert.equal(h.results[0].options.playStyle,'slap');
    checks.push('An explicit fractional start/end range is sought automatically, capped to its selected length, and retains its original-video offset and instrument options.');
  }
  {
    const h=harness({duration:300,playEventDelay:200});await h.recording({captureMode:'range',rangeStart:30,rangeEnd:32.35});await h.advance(2.6);const result=h.results[0].result;
    assert(Math.abs(result.youtubeStart-30.2)<1e-9);assert(result.youtubeStart+result.duration<=32.35+1e-9);assert.equal(result.samples.length,Math.floor((32.35-result.youtubeStart)*1000));assert.equal(result.file.size,44+result.samples.length*2);assert.equal(result.completeRange,false);assert.equal(result.endedEarly,true);assert(result.missedStartSeconds>.19);
    checks.push('Delayed PLAYING acknowledgement preserves the actual offset and explicitly marks a missing opening as partial; PCM and WAV stop at the requested end.');
  }
  {
    for(const options of [{captureMode:'range',rangeStart:20,rangeEnd:10},{captureMode:'range',rangeStart:-1,rangeEnd:8},{captureMode:'range',rangeStart:0,rangeEnd:.5},{captureMode:'range',rangeStart:0,rangeEnd:481},{captureMode:'range',rangeStart:0,rangeEnd:NaN}]){
      const h=harness();await h.open(options);assert.equal(h.controller.phase,'error');assert.equal(h.sessions.length,0);assert.equal(h.results.length,0);
    }
    const long=harness({duration:481});await long.open();assert.equal(long.controller.phase,'error');assert.equal(long.sessions.length,0);assert(/8분/.test(long.errors[0].message));
    const outside=harness({duration:8});await outside.open({captureMode:'range',rangeStart:7,rangeEnd:10});assert.equal(outside.controller.phase,'error');assert.equal(outside.sessions.length,0);
    const unknown=harness({duration:0});await unknown.open();await unknown.el('youtubeCaptureConnect').click();assert.equal(unknown.sessions.length,0);assert.equal(unknown.controller.phase,'preview');assert(/영상 길이/.test(unknown.el('youtubeCaptureStatus').textContent));unknown.player.duration=4;await unknown.el('youtubeCaptureConnect').click();await unknown.flush();await unknown.advance(.2);assert.equal(unknown.controller.phase,'recording');unknown.controller.cancel();
    checks.push('Invalid, too short, over-eight-minute, out-of-video and unknown-duration requests never capture a misleading whole song; later available metadata can be retried.');
  }
  {
    const h=harness({duration:30,previewPosition:20,seekDelay:300});await h.recording();assert.equal(h.controller.phase,'waiting');assert.equal(h.session.startCalls,0);await h.advance(.4);assert.equal(h.controller.phase,'recording');assert.equal(h.session.startCalls,1);assert(h.player.time<1);h.controller.cancel();
    const wrong=harness({duration:100,previewPosition:20,seekNever:true});await wrong.recording();await wrong.advance(45.2);assert.equal(wrong.session.startCalls,0);assert.equal(wrong.controller.phase,'error');assert.equal(wrong.results.length,0);
    const blocked=harness({autoplayBlocked:true});await blocked.recording();assert.equal(blocked.controller.phase,'waiting');assert.equal(blocked.session.startCalls,0);assert.equal(blocked.el('youtubeCaptureStart').hidden,false);blocked.settings.autoplayBlocked=false;await blocked.el('youtubeCaptureStart').click();await blocked.flush();await blocked.advance(.2);assert.equal(blocked.controller.phase,'recording');assert.deepEqual(blocked.player.seeks,[0,0]);blocked.controller.cancel();
    const near=harness({duration:8,previewPosition:.3,previewState:1,pauseDelay:200,seekDelay:300});await near.recording();assert.equal(near.session.startCalls,0,'Cached PLAYING near zero must not count as a seek acknowledgement');await near.advance(.3);assert.equal(near.session.startCalls,0,'No PCM before the delayed seek settles');near.player.event('onStateChange',{data:1});await near.advance(.3);assert.equal(near.controller.phase,'recording');assert.equal(near.session.startCalls,1);await near.advance(8);assert.equal(near.results[0].result.youtubeStart,0);assert.equal(near.results[0].result.duration,8);assert.equal(near.results[0].result.completeRange,true);assert.equal(near.errors.length,0);
    const nearRange=harness({duration:100,previewPosition:30.3,previewState:1,pauseDelay:100,seekDelay:300});await nearRange.recording({captureMode:'range',rangeStart:30,rangeEnd:34});assert.equal(nearRange.session.startCalls,0);await nearRange.advance(.5);assert.equal(nearRange.session.startCalls,1);await nearRange.advance(4);assert.equal(nearRange.results[0].result.youtubeStart,30);assert.equal(nearRange.results[0].result.duration,4);
    checks.push('Paused seek settling and a fresh PLAYING event are required, including stale near-target preview state, asynchronous pause/seek, delayed events, failed seeks, and autoplay retry.');
  }
  {
    const h=harness({duration:12});const session=await h.recording();await h.advance(3);h.player.setState(2);const paused=session.duration;await h.advance(2);assert.equal(session.duration,paused);h.player.setState(1);await h.flush();await h.advance(2);h.player.setState(3);const buffered=session.duration;await h.advance(2);assert.equal(session.duration,buffered);h.player.setState(1);await h.flush();await h.advance(7.1);assert.equal(h.results.length,1);assert.equal(h.results[0].result.duration,12);assert.equal(h.results[0].result.completeRange,true);
    checks.push('Pause and buffering do not extend the recorded score; playback resumes and still finishes the originally planned whole-song boundary.');
  }
  {
    const h=harness({duration:20});await h.recording();await h.advance(3);await h.el('youtubeCaptureFinish').click();await h.flush();assert.equal(h.results[0].result.endedEarly,true);assert.equal(h.results[0].result.completeRange,false);assert.equal(h.results[0].result.completionReason,'manual');assert.equal(h.results[0].result.duration,3);assert(/일부 구간/.test(h.el('youtubeCaptureStatus').textContent));
    const shared=harness({duration:20});const session=await shared.recording({captureMode:'range',rangeStart:5,rangeEnd:15});await shared.advance(2);session.end();await shared.flush();assert.equal(shared.results[0].result.endedEarly,true);assert.equal(shared.results[0].result.youtubeStart,5);assert.equal(shared.results[0].result.duration,2);assert(session.cancelled);
    const nearEnd=harness({duration:8});await nearEnd.recording();await nearEnd.advance(7.8);nearEnd.session.end();await nearEnd.flush();assert.equal(nearEnd.results[0].result.endedEarly,true,'A sharing stop 200 ms before the end must still be marked partial');
    checks.push('Manual early finish or native sharing stop produces explicitly partial output with the requested bounds retained, even just before the end, never silently marked as the full range.');
  }
  {
    const h=harness({supported:false});await h.open();assert.equal(h.controller.phase,'error');assert.equal(h.sessions.length,0);assert.equal(h.players.length,0);
    const video=harness();await video.open();video.player.event('onError',{data:101});assert.equal(video.controller.phase,'error');assert(video.player.destroyed);assert.equal(video.results.length,0);
    const denied=harness({permissionError:true});await denied.open();await denied.el('youtubeCaptureConnect').click();assert.equal(denied.controller.phase,'error');assert(denied.session.cancelled);assert.equal(denied.results.length,0);
    checks.push('Unsupported capture, restricted embeds and denied permission release their resources and do not start analysis.');
  }
  {
    const h=harness({apiPresent:false});let opening=h.open();await h.flush();assert.equal(h.scripts.length,1);h.scripts[0].onerror();await opening;assert.equal(h.controller.phase,'error');
    opening=h.open();await h.flush();assert.equal(h.scripts.length,2);h.context.YT={Player:class{constructor(_id,options){Promise.resolve().then(()=>options.events.onReady());}getVideoData(){return {title:'재연결'};}getDuration(){return 4;}pauseVideo(){}destroy(){}}};h.context.onYouTubeIframeAPIReady();await opening;await h.flush();assert.equal(h.controller.phase,'preview');h.controller.cancel();
    checks.push('A failed IFrame API script can be retried on the next input without waiting on the dead script.');
  }
  {
    const h=harness({duration:30,rms:0});await h.recording();await h.advance(21);assert.equal(h.controller.phase,'error');assert.equal(h.results.length,0);assert(h.session.cancelled);
    const mute=harness({muted:true});await mute.recording();assert.equal(mute.controller.phase,'connected');assert(!mute.session.recording);assert.equal(mute.el('youtubeCaptureStart').hidden,false);mute.player.muted=false;await mute.el('youtubeCaptureStart').click();await mute.flush();await mute.advance(.2);assert.equal(mute.controller.phase,'recording');mute.controller.cancel();
    const seek=harness({duration:30});await seek.recording();await seek.advance(2);seek.player.time+=8;await seek.advance(.2);assert.equal(seek.controller.phase,'error');assert.equal(seek.results.length,0);
    const rate=harness();await rate.recording();rate.player.setRate(1.25);assert.equal(rate.controller.phase,'error');assert(rate.session.cancelled);
    checks.push('Silence, muted input, mid-capture seeking and rate changes cannot silently produce a falsely aligned or empty score.');
  }
  {
    const waiting=harness({deferPermission:true});await waiting.open();const connecting=waiting.el('youtubeCaptureConnect').click();await waiting.flush();const old=waiting.session;waiting.controller.cancel();assert(old.cancelled);await waiting.open();old.permission.resolve();await connecting;assert.equal(waiting.controller.phase,'preview');assert.equal(waiting.results.length,0);waiting.controller.cancel();
    const starting=harness({deferStart:true});const startingSession=await starting.recording();starting.controller.cancel();await starting.open();startingSession.startPending.resolve();await starting.flush();assert.equal(starting.controller.phase,'preview');assert.equal(starting.results.length,0);starting.controller.cancel();
    const pending=harness({deferStart:true});const pendingSession=await pending.recording();pending.player.setState(2);pendingSession.startPending.resolve();await pending.flush();assert.equal(pending.controller.phase,'paused');assert.equal(pendingSession.recording,false);pending.controller.cancel();
    const ended=harness({deferStart:true,duration:3});const endedSession=await ended.recording();await ended.advance(3.1);assert.equal(ended.controller.phase,'complete');assert.equal(ended.results.length,1);endedSession.startPending.resolve();await ended.flush();assert.equal(ended.controller.phase,'complete');assert.equal(ended.errors.length,0,'A late start promise must not dereference a released player or fail a completed capture');
    checks.push('Late permission/start completion cannot overwrite a new session or an already completed result, and a pause during asynchronous audio startup stays paused.');
  }
  {
    const h=harness({deferFinish:true,duration:20});const session=await h.recording();await h.advance(2);await h.el('youtubeCaptureFinish').click();await h.flush();const captured=session.result();session.options.onEnded(captured);session.finishPending.resolve(captured);await h.flush();assert.equal(h.results.length,1);assert.equal(h.controller.phase,'complete');
    const old=harness({deferResume:true});const oldSession=await old.recording();await old.advance(2);old.player.setState(2);old.player.setState(1);await old.flush();old.controller.cancel();await old.open();oldSession.resumePending.reject(new Error('오래된 재개 오류'));await old.flush();assert.equal(old.controller.phase,'preview');assert.equal(old.errors.length,0);old.controller.cancel();
    const response=defer(),callback=harness({onResult:()=>response.promise});await callback.recording();await callback.advance(2);await callback.el('youtubeCaptureFinish').click();await callback.flush();await callback.open();response.reject(new Error('오래된 분석 오류'));await callback.flush();assert.equal(callback.controller.phase,'preview');assert.equal(callback.errors.length,0);callback.controller.cancel();
    checks.push('Concurrent manual/automatic finish is deduplicated; stale resume or result promises cannot corrupt a newer video input.');
  }
  console.log(JSON.stringify({passed:checks.length,environment:'Actual controller in a Node VM with deterministic permission, player and capture doubles. Live ads, browser permissions and audio synchronization remain browser QA concerns.',checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
