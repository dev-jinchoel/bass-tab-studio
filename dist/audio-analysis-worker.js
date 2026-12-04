'use strict';
importScripts('./bass-instruments.js?v=20261204-accuracy5');
importScripts('./audio-analysis.js?v=20261204-accuracy5');
self.onmessage=function(event){
  const data=event.data||{},id=data.id;
  if(data.type!=='analyze')return;
  try{
    const samples=data.samples instanceof Float32Array?data.samples:new Float32Array(data.samples);
    const options={...(data.options||{})};
    if(data.timingSamples)options.referenceTiming=self.BassAnalyzer.timeReference(data.timingSamples,data.timingRate);
    const analysis=self.BassAnalyzer.analyze(samples,data.sampleRate,options,(progress,stage)=>self.postMessage({id,type:'progress',progress,stage}));
    const score=self.BassAnalyzer.compose(analysis,data.options||{});
    self.postMessage({id,type:'progress',progress:1,stage:'세 가지 난이도의 타브 초안을 만들었어요'});
    self.postMessage({id,type:'result',analysis,score});
  }catch(error){self.postMessage({id,type:'error',message:error?.message||'음원 분석 중 문제가 생겼어요. 다른 파일로 다시 시도해 주세요.'});}
};
