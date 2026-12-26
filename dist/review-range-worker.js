'use strict';
importScripts('./bass-instruments.js?v=20261204-accuracy5','./audio-analysis.js?v=20261226e');
self.onmessage=({data})=>{
  try {
    const {samples,rate,strings,start,end}=data;
    const result=BassAnalyzer.analyze(samples,rate,{stringCount:strings,mode:'mixed'});
    const duration=end-start;
    // The analyzer samples onset and release every 20 ms. A neighbouring
    // event can cross the cut by a frame without sounding inside the note.
    const edgeTolerance=Math.min(.020,duration*.1);
    const spans=result.events.filter(n=>n.confidence>=.93&&!n.reviewReason)
      .filter(n=>!(n.start<start&&n.end<=start+edgeTolerance)&&
                 !(n.end>end&&n.start>=end-edgeTolerance))
      .map(n=>({midi:n.midi,start:Math.max(n.start,start),end:Math.min(n.end,end)}))
      .filter(n=>n.end>n.start).sort((a,b)=>a.start-b.start);
    const pitches=new Set(spans.map(n=>n.midi));
    let covered=0,until=start;
    for(const span of spans){
      covered+=Math.max(0,span.end-Math.max(until,span.start));
      until=Math.max(until,span.end);
    }
    const supported=duration>0&&pitches.size===1&&covered>=duration*.65;
    let reason=null;
    if(!spans.length)reason='no-stable-pitch';
    else if(pitches.size>1)reason='multiple-pitches';
    else if(!supported)reason='short-coverage';
    self.postMessage({midi:supported?spans[0].midi:null,covered,duration,reason});
  } catch(error) {
    self.postMessage({error:'이 구간의 음높이를 확인하지 못했어요.'});
  }
};
