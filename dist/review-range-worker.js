'use strict';
importScripts('./bass-instruments.js?v=20261204-accuracy5','./audio-analysis.js?v=20261204-rests');
self.onmessage=({data})=>{
  try {
    const {samples,rate,strings,start,end}=data;
    const result=BassAnalyzer.analyze(samples,rate,{stringCount:strings,mode:'mixed'});
    const candidates=result.events.filter(n=>n.confidence>=.93&&!n.reviewReason&&
      Math.min(n.end,end)-Math.max(n.start,start)>=Math.min((end-start)*.65,.12));
    const pitches=[...new Set(candidates.map(n=>n.midi))];
    self.postMessage({midi:pitches.length===1?pitches[0]:null});
  } catch(error) {
    self.postMessage({error:'이 구간의 음높이를 확인하지 못했어요.'});
  }
};
