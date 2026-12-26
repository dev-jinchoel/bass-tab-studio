'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const analyzer=require('../dist/audio-analysis.js');
const file=process.argv[2]||path.join(__dirname,'../dist/review-range-worker.js');
const worker={self:{postMessage:r=>{worker.result=r;}},importScripts(){},BassAnalyzer:analyzer};
vm.runInNewContext(fs.readFileSync(file,'utf8'),worker);
const rate=22050,start=.22,end=1.22;
let failures=0;
for(const midi of [33,40,45]){
  for(const [label,seconds,expected] of [['sustain',.94,midi],['short intrusion',.32,null],['silence',0,null]]){
    const samples=new Float32Array(Math.round(1.46*rate));
    const freq=440*2**((midi-69)/12);
    for(let i=0;i<samples.length;i++){
      const t=i/rate-start;
      if(t<0||t>=seconds)continue;
      const phase=2*Math.PI*freq*t;
      samples[i]=Math.min(1,t/.012,(seconds-t)/.025)*(.44*Math.sin(phase)+.13*Math.sin(2*phase));
    }
    worker.self.onmessage({data:{samples,rate,strings:4,start,end}});
    const actual=worker.result.midi;
    console.log(label,midi,actual,expected);
    if(actual!==expected)failures++;
  }
}
assert.equal(failures,0,'mismatched synthetic cases');
