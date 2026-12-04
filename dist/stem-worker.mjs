import {separateBass} from './stem-inference.mjs?v=20261204-accuracy5';

const runtimeBase='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const demucsModule='https://cdn.jsdelivr.net/npm/demucs-web@1.0.2/src/index.js';
const modelUrl='https://huggingface.co/timcsy/demucs-web-onnx/resolve/92e33df61cfc9eb820272aaa62d2ef6dcf4d950d/htdemucs_embedded.onnx';
const modelBytes=180534758, modelHash='e5e425c17683f163a472462eb5f5a4ffcd11c31858d57fbd0833b012d8b88077';
async function modelData(report) {
  let cache;
  try{cache=await caches.open('bassroom-model-v1');}catch(_){}
  const cached=await cache?.match(modelUrl).catch(()=>null);
  if(cached){
    const bytes=await cached.arrayBuffer();
    if(bytes.byteLength===modelBytes){report(.30,'저장해 둔 분리 모델을 열고 있어요');return bytes;}
    await cache.delete(modelUrl).catch(()=>{});
  }
  const response=await fetch(modelUrl);
  if(!response.ok)throw new Error('분리 모델을 받지 못했어요 ('+response.status+').');
  const out=new Uint8Array(modelBytes),reader=response.body.getReader();let used=0,last=-1;
  while(true){
    const {done,value}=await reader.read();if(done)break;
    if(used+value.length>out.length)throw new Error('분리 모델의 크기를 확인할 수 없어요.');
    out.set(value,used);used+=value.length;
    const mb=Math.floor(used/1e6);
    if(mb!==last){report(.02+.27*used/modelBytes,'모델 받는 중 · '+mb+' / 181 MB');last=mb;}
  }
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',out)),x=>x.toString(16).padStart(2,'0')).join('');
  if(used!==modelBytes||hash!==modelHash)throw new Error('분리 모델 다운로드가 불완전해요. 다시 시도해 주세요.');
  try{await cache?.put(modelUrl,new Response(out));}catch(_){}
  return out.buffer;
}
self.onmessage=async({data})=>{
  const {id,left,right}=data;
  const report=(progress,stage)=>self.postMessage({id,type:'progress',progress,stage});
  let session;
  try{
    report(0,'기기에서 AI 분리를 준비하고 있어요');
    const [ort,dsp]=await Promise.all([import(runtimeBase+'ort.wasm.min.mjs'),import(demucsModule)]);
    ort.env.wasm.numThreads=1;ort.env.wasm.proxy=false;ort.env.wasm.wasmPaths=runtimeBase;
    const model=await modelData(report);
    report(.30,'모델을 준비하고 있어요. 첫 구간은 시간이 더 걸려요');
    session=await ort.InferenceSession.create(model,{executionProviders:['wasm'],graphOptimizationLevel:'basic'});
    const count=1+Math.max(0,Math.ceil((left.length-dsp.CONSTANTS.TRAINING_SAMPLES)/(dsp.CONSTANTS.TRAINING_SAMPLES*(1-dsp.CONSTANTS.SEGMENT_OVERLAP))));
    report(.32,'베이스 분리 중 · 1 / '+count+'구간');
    const bass=await separateBass(session,ort,dsp,left,right||left,(done,total)=>report(.32+.66*done/total,'베이스 분리 · '+done+' / '+total+'구간 완료'));
    self.postMessage({id,type:'stem',samples:bass,sampleRate:44100},[bass.buffer]);
  }catch(error){self.postMessage({id,type:'error',message:'이 기기에서 AI 분리를 마치지 못했어요. 빠른 채보 또는 분리 파일 입력을 선택할 수 있어요. '+(error?.message||'')});}
  finally{if(session)await session.release().catch(()=>{});}
};
