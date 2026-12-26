'use strict';
// Deterministic, isolated test tones. Ground truth precedes analysis.
const assert=require('node:assert/strict');
const A=require('../dist/audio-analysis.js');
const rate=22050, beat=.5;
for(const strings of [4,5,6]){
  for(const origin of [0,.27]){
    const pitches=strings===4?[40,40,45,38,43,43,35,40]:[23,23,30,28,35,35,26,31];
    const truth=pitches.map((midi,i)=>({midi,start:origin+[0,.5,1,1.25,2,2.5,3,3.5][i],length:[.33,.22,.144,.4,.25,.2,.27,.32][i]}));
    for(const mode of ['bass','mixed']){
      const pcm=new Float32Array(rate*5);
      for(const n of truth){
        const freq=440*2**((n.midi-69)/12);
        for(let i=Math.ceil(n.start*rate);i<(n.start+n.length)*rate;i++){
          const t=i/rate-n.start,phase=2*Math.PI*freq*t;
          pcm[i]+=.42*Math.min(1,t/.006,(n.length-t)/.012)*Math.exp(-2*t)*(Math.sin(phase)+.32*Math.sin(2*phase));
        }
      }
      if(mode==='mixed')for(let i=0;i<pcm.length;i++){
        const t=i/rate,k=t%beat;
        pcm[i]+=.11*Math.exp(-30*k)*Math.sin(2*Math.PI*(42*k+1.3*(1-Math.exp(-40*k))))+.045*Math.sin(2*Math.PI*196*t);
      }
      const raw=A.analyze(pcm,rate,{mode,stringCount:strings});
      function metric(pred){
        const used=new Set();
        for(const n of truth){
          const hit=pred.findIndex((e,i)=>!used.has(i)&&e.midi===n.midi&&Math.abs(e.start-n.start)<=.050000001);
          if(hit>=0)used.add(hit);
        }
        return [used.size,pred.length,truth.length];
      }
      const scores=[];
      const unmatchedAutoPitches={};
      for(const manual of [false,true]){
        const score=A.compose(raw,{stringCount:strings,...(manual?{bpm:120,firstDownbeat:origin}:{})});
        for(const bar of score.measures)for(const notes of Object.values(bar.notes)){
          assert.ok(Math.abs(notes.reduce((sum,n)=>sum+n.duration,0)-4)<1e-6);
        }
        const notes=score.measures.flatMap((m,i)=>m.notes.advanced.filter(n=>n.type==='note'&&!n.tieFromPrevious).map(n=>({midi:n.midi,start:score.firstDownbeat+(4*i+n.beat)*60/score.bpm})));
        scores.push(metric(notes));
        if(!manual)for(const e of notes){
          if(!truth.some(n=>n.midi===e.midi&&Math.abs(n.start-e.start)<=.050000001)){
            unmatchedAutoPitches[e.midi]=(unmatchedAutoPitches[e.midi]||0)+1;
          }
        }
      }
      if(mode==='bass')assert.deepEqual(scores[0],[8,8,8]);
      console.log(JSON.stringify({strings,origin,mode,bpm:raw.bpm,first:raw.firstDownbeat,raw:metric(raw.events),auto:scores[0],manual:scores[1],unmatchedAutoPitches}));
    }
  }
}
