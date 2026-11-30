// Protocol regressions against the real optional service client. No live YouTube claim.
'use strict';
const assert=require('node:assert/strict');
const Client=require('../dist/link-audio-source.js');
const Capture=require('../dist/tab-audio-capture.js');
const videoId='ctAMLdnQUfI',jobId='test_job_123',token='opaque-job-token-for-this-request';
const checks=[];
async function check(name,fn){await fn();checks.push(name);}
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json',...headers}});
const wav=(duration=2)=>new Uint8Array(Capture.encodeWav(new Float32Array(22050*duration),22050));
function metadata(extra={}){return {videoId,title:'서버에서 확인한 곡',duration:2,youtubeStart:0,captureMode:'full',rangeStart:0,rangeEnd:2,contentType:'audio/wav',...extra};}
function harness(options={}){
  const calls=[],progress=[];let polls=0;
  const fetch=async(url,init)=>{
    calls.push({url,init});const path=new URL(url).pathname;
    if(init.method==='DELETE')return new Response(null,{status:204});
    if(options.route){const response=await options.route(url,init,calls);if(response!==undefined)return response;}
    if(path.endsWith('/health'))return json(options.health||{status:'ok',protocol:1,maxDuration:480});
    if(path.endsWith('/v1/jobs'))return json(options.started||{jobId,token,status:'queued'},202);
    if(path.endsWith('/audio'))return new Response(options.audio||wav(),{status:options.audioStatus||200,headers:{'Content-Type':options.mime||'audio/wav',...options.audioHeaders}});
    polls++;
    if(options.updates?.length)return json(options.updates.shift());
    return json({jobId,status:'ready',result:metadata(options.result)});
  };
  const client=Client.create({baseUrl:options.baseUrl||'https://audio.example.test/bass/',fetch,timers:options.timers,pollIntervalMs:1,requestTimeoutMs:options.requestTimeoutMs??1000,healthTimeoutMs:options.healthTimeoutMs,totalTimeoutMs:options.totalTimeoutMs??5000});
  return {client,calls,progress,run:(request={videoId,captureMode:'full'},signal)=>client.fetchAudio(request,{signal,onProgress:value=>progress.push(value)}),get polls(){return polls;}};
}
(async()=>{
  await check('Configuration accepts HTTPS subpaths and local development only; empty or unsafe service settings cannot activate link analysis',async()=>{
    assert.equal(Client.configuration('').configured,false);
    assert.equal(Client.normalizeBaseUrl('https://audio.example.test/bass'),'https://audio.example.test/bass/');
    for(const url of ['http://localhost:8765','http://127.0.0.1:8765/api','http://[::1]:8765'])assert(Client.configuration(url).configured);
    for(const url of ['javascript:alert(1)','https://user:pass@audio.example.test','https://audio.example.test/?key=x','https://audio.example.test/#secret','http://audio.example.test','http://localhost.evil.test','https://audio.example.test/%2e%2e/api','not a URL'])assert.equal(Client.configuration(url).configured,false,url);
  });
  await check('Full-song jobs use same-service paths, no credentials or redirects, ephemeral bearer authorization, and release after WAV retrieval',async()=>{
    const h=harness(),result=await h.run();
    assert.equal(result.videoId,videoId);assert.equal(result.duration,2);assert.equal(result.file.type,'audio/wav');assert.equal(result.file.size,wav().length);
    assert.equal(h.calls[0].url,'https://audio.example.test/bass/health');
    assert.equal(h.calls[1].url,'https://audio.example.test/bass/v1/jobs');
    assert.deepEqual(JSON.parse(h.calls[1].init.body),{videoId,captureMode:'full'});
    for(const call of h.calls){assert.equal(call.init.credentials,'omit');assert.equal(call.init.redirect,'error');assert.equal(new URL(call.url).origin,'https://audio.example.test');assert(!call.url.includes(token));}
    assert.equal(h.calls[0].init.headers?.Authorization,undefined);assert.equal(h.calls[1].init.headers.Authorization,undefined);
    for(const call of h.calls.slice(2))assert.equal(call.init.headers.Authorization,'Bearer '+token);
    assert.equal(h.calls.at(-1).init.method,'DELETE');assert(!JSON.stringify({...result,file:null}).includes(token));
    assert(h.progress.every(p=>p.progress===null));
  });
  await check('Partial ranges keep the original video start and the exact requested end',async()=>{
    const h=harness({result:{youtubeStart:45.25,captureMode:'range',rangeStart:45.25,rangeEnd:47.25}});
    const result=await h.run({videoId,captureMode:'range',rangeStart:45.25,rangeEnd:47.25});
    assert.equal(result.youtubeStart,45.25);assert.equal(result.rangeEnd,47.25);
    assert.deepEqual(JSON.parse(h.calls[1].init.body),{videoId,captureMode:'range',rangeStart:45.25,rangeEnd:47.25});
  });
  await check('Request validation rejects malformed IDs, modes, reversed or oversized ranges before any network request',async()=>{
    for(const request of [{videoId:'bad',captureMode:'full'},{videoId,captureMode:'any'},{videoId,captureMode:'range',rangeStart:4,rangeEnd:3},{videoId,captureMode:'range',rangeStart:0,rangeEnd:481},{videoId,captureMode:'range',rangeStart:0,rangeEnd:.5},{videoId,captureMode:'range',rangeStart:-1,rangeEnd:2}]){
      const h=harness();await assert.rejects(h.run(request));assert.equal(h.calls.length,0);
    }
  });
  await check('Real server phase progress is reported without invented percentages and unsupported health responses do not create jobs',async()=>{
    const h=harness({updates:[{jobId,status:'queued',progress:0,message:'대기 중'},{jobId,status:'fetching',progress:.35,message:'음원을 준비 중'},{jobId,status:'converting',progress:null,message:'WAV 변환 중'}]});
    await h.run();assert(h.progress.some(p=>p.status==='fetching'&&p.progress===.35));assert(h.progress.some(p=>p.status==='converting'&&p.progress===null));
    const bad=harness({health:{status:'ok',protocol:2,maxDuration:480}});await assert.rejects(bad.run(),/규격/);assert.equal(bad.calls.length,1);
  });
  await check('Error, cancelled and mismatched job responses release jobs and never return audio',async()=>{
    for(const update of [{jobId,status:'error',message:'이 영상의 음원을 사용할 수 없어요.'},{jobId,status:'cancelled'},{jobId:'another_job',status:'ready',result:metadata()},{jobId,status:'unknown'}]){
      const h=harness({updates:[update]});await assert.rejects(h.run());assert.equal(h.calls.at(-1).init.method,'DELETE');assert.equal(h.calls.some(c=>c.url.endsWith('/audio')),false);
    }
  });
  await check('Returned video identity, full-song opening and partial duration metadata are checked before accepting media',async()=>{
    for(const result of [{videoId:'P155LYory5g'},{duration:481,rangeEnd:481},{youtubeStart:1,rangeStart:1,rangeEnd:3},{duration:NaN},{captureMode:'range'},{contentType:'text/html'}]){
      const h=harness({result});await assert.rejects(h.run());assert.equal(h.calls.at(-1).init.method,'DELETE');
    }
    const wrong=harness({result:{captureMode:'range',youtubeStart:44,rangeStart:44,rangeEnd:46}});await assert.rejects(wrong.run({videoId,captureMode:'range',rangeStart:45,rangeEnd:47}),/구간/);
  });
  await check('MIME, announced size, streamed size, WAV format and actual audio duration reject unusable or unbounded responses',async()=>{
    const oversized=new Uint8Array(22050*2*480+65537);
    const stereo=wav();new DataView(stereo.buffer).setUint16(22,2,true);
    for(const options of [{mime:'text/html'},{audioHeaders:{'Content-Length':'999999999'}},{audio:oversized},{audio:new Uint8Array(32)},{audio:stereo},{audio:wav(1)},{audioStatus:404}]){
      const h=harness(options);await assert.rejects(h.run());assert.equal(h.calls.at(-1).init.method,'DELETE');
    }
  });
  await check('HTTP service errors are shown and do not fall through to a capture or media route',async()=>{
    const h=harness({route:async(url,init)=>init.method==='POST'?json({error:{code:'busy',message:'서버가 처리 중이에요.'}},429):undefined});
    await assert.rejects(h.run(),/서버가 처리 중/);assert.equal(h.calls.length,2);
  });
  await check('Caller cancellation during polling cancels the pending request and releases the job',async()=>{
    let started;const reached=new Promise(resolve=>started=resolve),controller=new AbortController();
    const h=harness({route:async(url,init)=>{
      if(init.method==='GET'&&url.endsWith('/'+jobId)){started();return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));}
    }});
    const pending=h.run(undefined,controller.signal);await reached;controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(h.calls.at(-1).init.method,'DELETE');
  });
  await check('Individual requests and the total job deadline are bounded, including a service that never finishes',async()=>{
    const stalled=harness({healthTimeoutMs:5,route:async(url,init)=>url.endsWith('/health')?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):undefined});
    await assert.rejects(stalled.run(),/응답 시간/);
    const h=harness({totalTimeoutMs:15,route:async(url,init)=>init.method==='GET'&&url.endsWith('/'+jobId)?json({jobId,status:'queued',progress:null}):undefined});
    await assert.rejects(h.run(),/처리 시간/);assert.equal(h.calls.at(-1).init.method,'DELETE');
  });
  await check('Only the initial health GET receives a ninety-second cold-start budget; POST stays bounded and is never automatically retried',async()=>{
    const budgets=[],timers={setTimeout(fn,ms){budgets.push(ms);return setTimeout(fn,ms);},clearTimeout};
    const bounded=harness({timers,requestTimeoutMs:30000,totalTimeoutMs:600000});await bounded.run();
    assert.equal(budgets[0],595000);assert.equal(budgets[1],90000);assert.deepEqual(budgets.slice(2,-1),[30000,30000,30000]);assert.equal(budgets.at(-1),5000);
    const slow=harness({requestTimeoutMs:5,healthTimeoutMs:80,route:async(url,init)=>url.endsWith('/health')?new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve(json({status:'ok',protocol:1,maxDuration:480})),20);
      init.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(init.signal.reason);},{once:true});
    }):undefined});
    await slow.run();assert.equal(slow.calls.filter(call=>call.url.endsWith('/health')).length,1);
    const post=harness({requestTimeoutMs:5,healthTimeoutMs:80,route:async(url,init)=>init.method==='POST'?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):undefined});
    await assert.rejects(post.run(),/응답 시간/);assert.equal(post.calls.filter(call=>call.init.method==='POST').length,1);
    const overall=harness({totalTimeoutMs:10,healthTimeoutMs:80,route:async(url,init)=>url.endsWith('/health')?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):undefined});
    await assert.rejects(overall.run(),/처리 시간/);assert.equal(overall.calls.length,1);
  });
  await check('A pre-aborted request performs no network operation',async()=>{
    const h=harness(),controller=new AbortController();controller.abort();await assert.rejects(h.run(undefined,controller.signal),{name:'AbortError'});assert.equal(h.calls.length,0);
  });
  console.log(JSON.stringify({passed:checks.length,checks},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
