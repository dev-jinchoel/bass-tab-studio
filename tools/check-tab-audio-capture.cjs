// Real worklet PCM and recorder lifecycle checks; no browser permissions are bypassed.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {File}=require('node:buffer');
const root=path.resolve(__dirname,'..');
const moduleSource=fs.readFileSync(path.join(root,'dist/tab-audio-capture.js'),'utf8');
const workletSource=fs.readFileSync(path.join(root,'dist/tab-audio-worklet.js'),'utf8');
const checks=[];
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const near=(actual,expected,tolerance,message)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message}: ${actual} != ${expected}`);
async function check(name,fn){await fn();checks.push(name);console.log(`PASS ${name}`);}
function track(kind,settings={}){
  const listeners=new Map();
  return {kind,readyState:'live',stopped:0,settings,getSettings(){return settings;},
    getCaptureHandle(){return {handle:settings.handle||'studio-test'};},
    addEventListener(type,fn){listeners.set(type,fn);},removeEventListener(type,fn){if(listeners.get(type)===fn)listeners.delete(type);},
    stop(){this.stopped++;this.readyState='ended';},end(){this.readyState='ended';listeners.get('ended')?.();}};
}
function makeStream({audio=true,surface='browser',handle='studio-test'}={}){
  const tracks=[track('video',{displaySurface:surface,handle})];if(audio)tracks.push(track('audio'));
  return {tracks,getTracks:()=>tracks,getVideoTracks:()=>tracks.filter(t=>t.kind==='video'),getAudioTracks:()=>tracks.filter(t=>t.kind==='audio')};
}
function harness({permission,sampleRate=22050,stream=makeStream(),moduleWait,resumeWait,initialState='suspended'}={}){
  const state={permissionCalls:0,requested:null,contexts:[],nodes:[],stream};
  class FakeContext {
    constructor(options){this.requested=options;this.sampleRate=sampleRate;this.state=initialState;this.destination={};this.closed=0;state.contexts.push(this);this.audioWorklet={addModule:async url=>{state.workletUrl=url;if(moduleWait)await moduleWait.promise;}};}
    createMediaStreamSource(input){assert.equal(input,stream);this.source={connected:null,disconnected:false,connect(node){this.connected=node;},disconnect(){this.disconnected=true;}};return this.source;}
    async resume(){if(resumeWait)await resumeWait.promise;if(this.state!=='closed')this.state='running';}
    async close(){this.closed++;this.state='closed';}
  }
  class FakeNode {
    constructor(context,name,options){
      this.context=context;this.name=name;this.options=options;this.connected=null;this.disconnected=false;state.nodes.push(this);
      const node=this;
      this.port={onmessage:null,closed:false,postMessage(data){node.processor.port.onmessage?.({data});},close(){this.closed=true;}};
      class ProcessorBase {constructor(){this.port={onmessage:null,postMessage(data){node.port.onmessage?.({data});}};}}
      const sandbox={AudioWorkletProcessor:ProcessorBase,sampleRate,Float32Array,Math,Number,registerProcessor(processorName,Processor){assert.equal(processorName,name);node.Processor=Processor;}};
      vm.runInNewContext(workletSource,sandbox,{filename:'tab-audio-worklet.js'});
      this.processor=new this.Processor(options);
    }
    connect(destination){this.connected=destination;}
    disconnect(){this.disconnected=true;}
    pump(seconds,{frequency=82.4069,amplitude=.4,channels=1,rightGain=.5}={}){
      const frames=Math.round(seconds*sampleRate);
      for(let offset=0;offset<frames;offset+=128){
        const n=Math.min(128,frames-offset),input=Array.from({length:channels},(_,channel)=>Float32Array.from({length:n},(_,i)=>amplitude*Math.sin(2*Math.PI*frequency*(offset+i)/sampleRate)*(channel?rightGain:1)));
        const output=new Float32Array(n);output.fill(.7);
        this.processor.process([input],[[output]]);
        assert.ok(output.every(v=>v===0),'capture output must never monitor the input');
      }
    }
  }
  const sandbox={module:{exports:{}},navigator:{mediaDevices:{getDisplayMedia(options){state.permissionCalls++;state.requested=options;return permission?permission.promise:Promise.resolve(stream);}}},
    isSecureContext:true,AudioContext:FakeContext,AudioWorkletNode:FakeNode,document:{baseURI:'https://dev-jinchoel.github.io/bass-tab-studio/'},
    URL,File,Blob,Float32Array,ArrayBuffer,DataView,Math,Number,Date,Error,Promise,setTimeout,clearTimeout};
  vm.runInNewContext(moduleSource,sandbox,{filename:'tab-audio-capture.js'});
  return {api:sandbox.module.exports,state,sandbox};
}
function readWav(bytes){
  const view=new DataView(bytes);const text=(start,length)=>String.fromCharCode(...new Uint8Array(bytes,start,length));
  assert.equal(text(0,4),'RIFF');assert.equal(text(8,4),'WAVE');assert.equal(text(12,4),'fmt ');assert.equal(text(36,4),'data');
  assert.equal(view.getUint32(4,true),bytes.byteLength-8);assert.equal(view.getUint16(20,true),1);assert.equal(view.getUint16(22,true),1);assert.equal(view.getUint16(34,true),16);
  const sampleRate=view.getUint32(24,true),length=view.getUint32(40,true)/2;
  assert.equal(view.getUint32(28,true),sampleRate*2);assert.equal(view.getUint16(32,true),2);assert.equal(44+length*2,bytes.byteLength);
  const values=Float32Array.from({length},(_,i)=>view.getInt16(44+i*2,true)/32768);
  return {sampleRate,values,duration:length/sampleRate};
}
(async()=>{
  await check('WAV is valid mono PCM with correct duration, signed clipping, and finite samples',async()=>{
    const {api}=harness();const samples=new Float32Array([-2,-1,-.5,0,.5,1,2,NaN]);const wav=readWav(api.encodeWav(samples,22050));
    assert.equal(wav.sampleRate,22050);near(wav.duration,8/22050,1e-12,'duration');
    assert.deepEqual(Array.from(wav.values),[-1,-1,-.5,0,.5,32767/32768,32767/32768,0]);
    assert.throws(()=>api.encodeWav(samples,96000),/올바르지/);
    assert.throws(()=>api.create({maxSeconds:481}),/1–480/);
  });
  await check('Precision capture preserves opposite-polarity stereo at 44.1 kHz, even when the mono sum is silent',async()=>{
    const h=harness({sampleRate:44100}),session=h.api.create({stereo:true,maxSeconds:3});
    await session.connect();await session.start();
    h.state.nodes[0].pump(1.25,{channels:2,rightGain:-1});
    const result=await session.finish(),view=new DataView(await result.file.arrayBuffer());
    assert.equal(view.getUint16(22,true),2);assert.equal(view.getUint32(24,true),44100);
    assert.equal(result.samples.length,55125);assert.equal(result.rightSamples.length,55125);
    assert.ok(result.rms>.25);assert.equal(view.getUint32(40,true),55125*4);
    for(let i=2;i<result.samples.length;i+=127){
      assert.equal(result.samples[i],-result.rightSamples[i]);
      assert.ok(Math.abs(view.getInt16(44+i*4,true)+view.getInt16(46+i*4,true))<=1);
    }
  });
  await check('Permission is requested synchronously and only browser-tab audio is used',async()=>{
    const h=harness();const session=h.api.create({expectedHandle:'studio-test'});const promise=session.connect();
    assert.equal(h.state.permissionCalls,1,'must happen before the first await');assert.equal(h.state.contexts.length,0);
    await promise;assert.equal(session.state,'ready');assert.equal(h.state.requested.preferCurrentTab,true);assert.equal(h.state.requested.selfBrowserSurface,'include');
    assert.equal(h.state.requested.systemAudio,'exclude');assert.equal(h.state.requested.monitorTypeSurfaces,'exclude');assert.equal(h.state.requested.surfaceSwitching,'exclude');
    assert.equal(h.state.requested.audio.suppressLocalAudioPlayback,false);assert.match(h.state.workletUrl,/\/bass-tab-studio\/tab-audio-worklet\.js\?v=20261204-stereo$/);
    assert.equal(h.state.contexts[0].requested.sampleRate,22050);await session.connect();assert.equal(h.state.permissionCalls,1);session.cancel();await tick();
    assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));assert.equal(h.state.contexts[0].closed,1);assert.equal(h.state.nodes[0].disconnected,true);
  });
  await check('Audio warm-up does not record preview audio and cancellation during warm-up cannot revive capture',async()=>{
    const h=harness();const session=h.api.create();await session.connect();
    assert.equal(h.state.contexts[0].state,'suspended');await session.prepare();assert.equal(h.state.contexts[0].state,'running');assert.equal(session.state,'ready');
    h.state.nodes[0].pump(.6,{frequency:300,amplitude:.9});assert.equal(session.duration,0);
    await session.start();h.state.nodes[0].pump(1.2,{frequency:110});const result=await session.finish();near(result.duration,1.2,1/22050,'warm-up must not prepend audio');
    let crossings=0;for(let i=1;i<result.samples.length;i++)if(result.samples[i-1]<=0&&result.samples[i]>0)crossings++;near(crossings/result.duration,110,1,'only requested audio survives');
    const resumeWait=deferred(),cancelled=harness({resumeWait});const old=cancelled.api.create();await old.connect();const warming=old.prepare();old.cancel();resumeWait.resolve();await assert.rejects(warming,error=>error.name==='AbortError');
    assert.equal(old.state,'cancelled');assert.equal(cancelled.state.contexts[0].state,'closed');assert.ok(cancelled.state.stream.tracks.every(t=>t.stopped===1));
  });
  await check('Actual sine PCM survives stereo mixdown, pause/resume, and WAV round-trip without feedback',async()=>{
    let ended=0;const progress=[];const h=harness();const session=h.api.create({onEnded:()=>ended++,onProgress:p=>progress.push(p)});
    await session.connect();const node=h.state.nodes[0];node.pump(.3,{amplitude:.9});assert.equal(session.duration,0,'preview is not recorded');
    await session.start();node.pump(1,{channels:2});session.pause();node.pump(.7,{amplitude:.8});await session.resume();node.pump(.6,{channels:2});
    const result=await session.finish();assert.equal(ended,0,'manual finish must not also invoke onEnded');assert.equal(session.state,'finished');
    near(result.duration,1.6,1/22050,'pause must not add silence');near(result.peak,.3,.001,'average stereo amplitude');
    const wav=readWav(await result.file.arrayBuffer());assert.equal(wav.values.length,result.samples.length);assert.equal(result.file.type,'audio/wav');
    for(let i=0;i<wav.values.length;i+=37)near(wav.values[i],result.samples[i],.00007,'WAV amplitude');
    assert.ok(progress.some(p=>p.rms>.1));assert.ok(progress.some(p=>p.state==='paused'));
    assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));assert.equal(h.state.contexts[0].closed,1);assert.equal(await session.finish(),result);
  });
  await check('48 kHz input stays bounded at 22.05 kHz and preserves a bass fundamental',async()=>{
    const h=harness({sampleRate:48000});const session=h.api.create();await session.connect();await session.start();h.state.nodes[0].pump(2,{frequency:110});
    const result=await session.finish();assert.equal(result.sampleRate,22050);near(result.duration,2,1/22050,'resampled duration');
    let positiveCrossings=0;for(let i=1;i<result.samples.length;i++)if(result.samples[i-1]<=0&&result.samples[i]>0)positiveCrossings++;
    near(positiveCrossings/result.duration,110,1,'recorded pitch');assert.equal(result.file.size,44+44100*2);
  });
  await check('Maximum duration finishes automatically once, keeps exact bounds, and closes all tracks',async()=>{
    const done=deferred();let ended=0;const h=harness();const session=h.api.create({maxSeconds:1,onEnded:result=>{ended++;done.resolve(result);}});
    await session.connect();await session.start();h.state.nodes[0].pump(1.5);const result=await done.promise;
    assert.equal(result.samples.length,22050);assert.equal(result.duration,1);assert.equal(ended,1);assert.equal(session.state,'finished');
    h.state.stream.tracks[0].end();await tick();assert.equal(ended,1);assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));
  });
  await check('Stopping browser sharing preserves a valid partial recording',async()=>{
    const done=deferred();const h=harness();const session=h.api.create({onEnded:done.resolve,onError:done.reject});
    await session.connect();await session.start();h.state.nodes[0].pump(1.4);h.state.stream.tracks[0].end();const result=await done.promise;
    near(result.duration,1.4,1/22050,'partial duration');assert.ok(result.samples.length>0);assert.equal(session.state,'finished');
    const edge=deferred(),edgeHarness=harness();const short=edgeHarness.api.create({onEnded:edge.resolve,onError:edge.reject});
    await short.connect();await short.start();edgeHarness.state.nodes[0].pump(1.01);edgeHarness.state.stream.tracks[0].end();
    near((await edge.promise).duration,1.01,1/22050,'flush the tail before minimum duration validation');
  });
  await check('Missing audio, wrong surface, and wrong tab are rejected with complete cleanup',async()=>{
    for(const [settings,pattern] of [[{audio:false},/탭 소리가 공유되지/],[{surface:'monitor'},/전체 화면 대신/],[{handle:'wrong-tab'},/다른 탭/]]){
      const h=harness({stream:makeStream(settings)});const session=h.api.create({expectedHandle:'studio-test'});
      await assert.rejects(session.connect(),pattern);assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));assert.equal(h.state.contexts.length,0);
    }
    const h=harness();delete h.state.stream.getVideoTracks()[0].getCaptureHandle;const session=h.api.create({expectedHandle:'studio-test'});await session.connect();session.cancel();
  });
  await check('Permission rejection and unsupported environments provide actionable errors',async()=>{
    const permission=deferred(),h=harness({permission});const session=h.api.create();const pending=session.connect();permission.reject(Object.assign(new Error('denied'),{name:'NotAllowedError'}));
    await assert.rejects(pending,/탭 소리 공유가 허용되지/);assert.equal(session.state,'error');assert.equal(h.state.contexts.length,0);
    const unsupported=harness();delete unsupported.sandbox.navigator.mediaDevices.getDisplayMedia;assert.equal(unsupported.api.isSupported(),false);
    await assert.rejects(unsupported.api.create().connect(),/PC Chrome 또는 Edge/);
  });
  await check('Cancel during native permission prompt closes a later grant and never initializes audio',async()=>{
    const permission=deferred(),h=harness({permission});const session=h.api.create();const pending=session.connect();session.cancel();permission.resolve(h.state.stream);
    await assert.rejects(pending,error=>error.name==='AbortError');assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));assert.equal(h.state.contexts.length,0);assert.equal(session.state,'cancelled');
  });
  await check('Cancel during worklet loading releases resources and ignores late initialization',async()=>{
    const moduleWait=deferred(),h=harness({moduleWait});const session=h.api.create();const pending=session.connect();await tick();assert.equal(h.state.contexts.length,1);
    session.cancel();moduleWait.resolve();await assert.rejects(pending,error=>error.name==='AbortError');assert.equal(h.state.nodes.length,0);assert.equal(h.state.contexts[0].closed,1);assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));
  });
  await check('Silence and too-short captures fail explicitly and release every media resource',async()=>{
    for(const [duration,amplitude,pattern] of [[1.2,0,/소리가 없어요/],[.4,.5,/너무 짧아요/]]){
      const h=harness();const session=h.api.create();await session.connect();await session.start();h.state.nodes[0].pump(duration,{amplitude});
      await assert.rejects(session.finish(),pattern);assert.equal(session.state,'error');assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));assert.equal(h.state.contexts[0].closed,1);
    }
  });
  await check('Cancelling an in-flight finish rejects once and discards PCM',async()=>{
    const h=harness();let callbacks=0;const session=h.api.create({onEnded:()=>callbacks++,onError:()=>callbacks++});await session.connect();await session.start();h.state.nodes[0].pump(1.2);
    const node=h.state.nodes[0],post=node.port.postMessage;node.port.postMessage=data=>{if(data.type!=='finish')post(data);};
    const finished=session.finish();session.cancel();await assert.rejects(finished,error=>error.name==='AbortError');await tick();
    assert.equal(session.state,'cancelled');assert.equal(session.duration,0);assert.equal(callbacks,0);assert.ok(h.state.stream.tracks.every(t=>t.stopped===1));
  });
  console.log(JSON.stringify({passed:checks.length,checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
