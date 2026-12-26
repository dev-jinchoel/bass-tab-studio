'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const analyzer=require('../dist/audio-analysis.js');
const worker={importScripts(){},BassAnalyzer:analyzer,self:{postMessage(result){worker.result=result;}}};
vm.runInNewContext(fs.readFileSync(process.argv[2]||path.join(__dirname,'../dist/review-range-worker.js'),'utf8'),worker);
const holdout=process.env.RANGE_HOLDOUT==='1';
const rate=22050,start=holdout?.31:.24;
const counts={correct:0,missed:0,falseCandidate:0,correctHold:0};
for(const midi of (holdout?[33,40,46]:[31,38,43])){
  for(const [label,baseDuration,expected] of [
    ['staccato',.22,midi],['adjacent',.55,midi],['attack-decay',.48,midi],
    ['kick+bass',.54,midi],['kick alone',.48,null],['two notes',.6,null],['sparse intrusion',.7,null]
  ]){
    const duration=baseDuration*(holdout?1.13:1);
    const samples=new Float32Array(Math.ceil((start+duration+.24)*rate));
    function pluck(pitch,begin,length,attack=.008,decay=2){
      const f=440*2**((pitch-69)/12);
      for(let i=Math.ceil(begin*rate);i<Math.min(samples.length,(begin+length)*rate);i++){
        const t=i/rate-begin,phase=2*Math.PI*f*t;
        samples[i]+=.38*Math.min(1,t/attack,(length-t)/.012)*Math.exp(-t*decay)*(Math.sin(phase)+.37*Math.sin(2*phase+.1));
      }
    }
    if(label==='adjacent'){
      pluck(midi+5,.015,start-.015+.008);
      pluck(midi,start+.008,duration-.008);
      pluck(midi+3,start+duration-.008,.2);
    }else if(label==='two notes'){
      pluck(midi,start,duration*.5);pluck(midi+5,start+duration*.5,duration*.5);
    }else if(label!=='kick alone'){
      pluck(midi,start,label==='sparse intrusion'?.19:duration*(label==='staccato'?.84:1),label==='attack-decay'?.045:.008,label==='attack-decay'?5:2);
    }
    if(label.startsWith('kick'))for(let i=Math.ceil(start*rate);i<(start+.18)*rate;i++){
      const t=i/rate-start;
      samples[i]+=.4*Math.exp(-24*t)*Math.sin(2*Math.PI*(42*t+2.4*(1-Math.exp(-32*t))));
    }
    if(process.env.RANGE_BACKING==='1'){
      for(let i=0;i<samples.length;i++){
        const t=i/rate;
        const f=440*2**((midi-(holdout?5:7)-69)/12);
        samples[i]+=.065*Math.sin(2*Math.PI*f*t)+.025*Math.sin(4*Math.PI*f*t);
      }
    }
    worker.self.onmessage({data:{samples,rate,start,end:start+duration,strings:4}});
    const {midi:actual,error}=worker.result;
    if(error)throw Error(error);
    counts[actual===null?(expected===null?'correctHold':'missed'):(actual===expected?'correct':'falseCandidate')]++;
    console.log(label,midi,'expected',expected,'actual',actual);
  }
}
console.log(JSON.stringify(counts));
if(!holdout&&!process.argv[2]&&process.env.RANGE_BACKING!=='1')require('node:assert/strict').deepEqual(counts,{correct:12,missed:0,falseCandidate:0,correctHold:9});
