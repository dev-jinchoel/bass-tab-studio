'use strict';
// Different pitches, timbres, rests and tempi for development and holdout.
const A=require('../dist/audio-analysis.js');
const rate=22050;
for(const [set,pitches,beat,offset,partial] of [
  ['development',[33,38,41,36,36,43],.46,.19,.32],
  ['holdout',[28,35,40,31,38,38],.57,.32,.57]
]){
  for(const condition of ['solo','kick','sustain','octave','combined']){
    const hz=m=>440*2**((m-69)/12);
    const truth=pitches.map((midi,j)=>({midi,start:offset+beat*[0,1,1.5,3,4,5][j],length:beat*[.65,.35,.8,.72,.45,.94][j]}));
    const pcm=new Float32Array(Math.ceil((offset+7*beat)*rate));
    for(let i=0;i<pcm.length;i++){
      const t=i/rate,k=(t+beat*.27)%beat;
      let v=0;
      for(const n of truth){
        const age=t-n.start;
        if(age<0||age>=n.length)continue;
        const p=2*Math.PI*hz(n.midi)*age;
        v+=.33*Math.min(1,age/.012,(n.length-age)/.018)*Math.exp(-2.7*age)*(Math.sin(p)+partial*Math.sin(2*p+.13));
      }
      if(['kick','combined'].includes(condition))v+=.28*Math.exp(-25*k)*Math.sin(2*Math.PI*(39*k+2*(1-Math.exp(-33*k))));
      if(['sustain','combined'].includes(condition))v+=.085*Math.sin(2*Math.PI*hz(pitches[1]+5)*t);
      if(['octave','combined'].includes(condition)){
        const j=Math.min(5,Math.floor(t/beat)),p=2*Math.PI*hz(pitches[j]+12)*t;
        v+=.15*Math.exp(-1.5*(t%beat))*Math.sin(p);
      }
      pcm[i]=v;
    }
    const raw=A.analyze(pcm,rate,{mode:condition==='solo'?'bass':'mixed',stringCount:5});
    for(const cutoff of [0,.95]){
      const events=raw.events.filter(e=>e.confidence>=cutoff),used=new Set();
      let restFP=0;
      for(const e of events){
        const j=truth.findIndex((n,j)=>!used.has(j)&&e.midi===n.midi&&Math.abs(e.start-n.start)<=.05);
        if(j>=0)used.add(j);
        else if(!truth.some(n=>e.start>=n.start-.05&&e.start<n.start+n.length))restFP++;
      }
      console.log(JSON.stringify({set,condition,cutoff,tp:used.size,fp:events.length-used.size,fn:truth.length-used.size,restFP}));
    }
  }
}
