/* Browser-local low-register analysis. This is DSP, not source separation or an ML model. */
(function(root,factory){
  'use strict';
  const instruments=root.BassInstruments||(typeof require==='function'?require('./bass-instruments.js'):null);
  const api=factory(instruments);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.BassAnalyzer=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(Instruments){
  'use strict';
  // Eight kHz gives high-C fundamentals enough samples per cycle to distinguish
  // their true period from a better-aligned third-period peak under bright overtones.
  const TARGET_RATE=8000,HOP=160,FRAME=1024;
  const PITCH_NAMES=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const finite=n=>n!==null&&n!==''&&Number.isFinite(Number(n));
  const pitchName=m=>`${PITCH_NAMES[m%12]}${Math.floor(m/12)-1}`;
  const median=values=>{if(!values.length)return 0;const a=values.slice().sort((x,y)=>x-y);return a[Math.floor(a.length/2)];};
  function meterOf(value){
    const m=Array.isArray(value)?value:[4,4],n=Number(m[0]),d=Number(m[1]);
    if(!Number.isInteger(n)||n<2||n>7||![4,8].includes(d))throw new Error('박자는 2–7박, 분모 4 또는 8로 설정해 주세요.');
    return [n,d];
  }
  // Two-input interfaces can have an empty channel or opposite bass polarity.
  // Probe short windows across the recording so silent introductions do not decide the mix.
  function preferredBassChannel(left,right,sampleRate){
    const length=Math.min(left.length,right.length);
    const width=Math.min(length,Math.round(.18*sampleRate));
    if(!width)return null;
    const windows=Math.max(1,Math.min(48,Math.floor(length/width)));
    const alpha=1-Math.exp(-2*Math.PI*165/sampleRate);
    let leftLow=0,rightLow=0,cross=0,leftFull=0,rightFull=0;
    for(let w=0;w<windows;w++){
      const start=windows===1?0:Math.round(w*(length-width)/(windows-1));
      let l1=0,l2=0,r1=0,r2=0;
      for(let i=start;i<start+width;i++){
        const l=left[i],r=right[i];
        l1+=alpha*(l-l1);l2+=alpha*(l1-l2);
        r1+=alpha*(r-r1);r2+=alpha*(r1-r2);
        leftLow+=l2*l2;rightLow+=r2*r2;cross+=l2*r2;
        leftFull+=l*l;rightFull+=r*r;
      }
    }
    if(Math.max(leftFull,rightFull)<1e-10)return null;
    if(Math.min(leftFull,rightFull)<.0001*Math.max(leftFull,rightFull))return leftFull>=rightFull?0:1;
    // Require both strong negative correlation and substantial cancellation on summing.
    const combined=leftLow+rightLow+2*cross;
    if(cross<-.72*Math.sqrt(leftLow*rightLow)&&combined<.45*Math.max(leftLow,rightLow))return leftLow>=rightLow?0:1;
    return null;
  }
  function resampleLowBand(samples,sampleRate,onProgress,instrument){
    const count=Math.ceil(samples.length*TARGET_RATE/sampleRate),out=new Float32Array(count);
    // A fourth-order low-pass precedes decimation; a DC blocker excludes rumble.
    // Keeping roughly the first three bass harmonics improves missing-fundamental cases.
    const topFrequency=440*2**((instrument.maxMidi-69)/12);
    const cutoff=Math.min(Math.max(620,topFrequency*2.1),1100,sampleRate*.2),w=2*Math.PI*cutoff/sampleRate;
    const alpha=Math.sin(w)/Math.SQRT2,a0=1+alpha;
    const b0=(1-Math.cos(w))*.5/a0,b1=(1-Math.cos(w))/a0,b2=b0,a1=-2*Math.cos(w)/a0,a2=(1-alpha)/a0;
    const hp=Math.exp(-2*Math.PI*(instrument.minMidi<28?19:27)/sampleRate);
    let x1=0,x2=0,y1=0,y2=0,u1=0,u2=0,v1=0,v2=0,lastX=0,lastHP=0,previous=0,j=0;
    const step=sampleRate/TARGET_RATE;
    for(let i=0;i<samples.length;i++){
      const raw=Number.isFinite(samples[i])?samples[i]:0;
      const high=raw-lastX+hp*lastHP;lastX=raw;lastHP=high;
      const y=b0*high+b1*x1+b2*x2-a1*y1-a2*y2;x2=x1;x1=high;y2=y1;y1=y;
      const v=b0*y+b1*u1+b2*u2-a1*v1-a2*v2;u2=u1;u1=y;v2=v1;v1=v;
      while(j<count&&j*step<=i){const fraction=clamp(j*step-(i-1),0,1);out[j++]=previous+(v-previous)*fraction;}
      previous=v;
      if(onProgress&&i%Math.max(1,Math.floor(sampleRate*4))===0)onProgress(.12*i/samples.length,'음원의 저음 대역을 준비하고 있어요');
    }
    return out;
  }
  function periodicPitch(buffer,start,length,minimumLag,maximumLag,correlations,instrument,rate=TARGET_RATE){
    let total=0;for(let i=0;i<length;i++){const v=buffer[start+i]||0;total+=v*v;}
    if(total<1e-10)return null;
    let best=0;
    for(let lag=minimumLag-1;lag<=maximumLag+1;lag++){
      let cross=0,left=0,right=0;
      for(let i=0;i<length-lag;i++){
        const a=buffer[start+i]||0,b=buffer[start+i+lag]||0;
        cross+=a*b;left+=a*a;right+=b*b;
      }
      const value=2*cross/(left+right+1e-20);correlations[lag]=value;
      if(value>best&&lag>=minimumLag&&lag<=maximumLag)best=value;
    }
    if(best<.72)return null;
    // Compare interpolated peaks: at high frequencies a sample can fall far
    // from the correlation peak, otherwise promoting a later subharmonic.
    const peakHeight=lag=>{
      const a=correlations[lag-1],b=correlations[lag],c=correlations[lag+1],d=a-2*b+c;
      const offset=Math.abs(d)>1e-10?clamp(.5*(a-c)/d,-.5,.5):0;
      return b-.25*(a-c)*offset;
    };
    let strongestPeak=0;
    for(let lag=minimumLag;lag<=maximumLag;lag++)if(correlations[lag]>=correlations[lag-1]&&correlations[lag]>=correlations[lag+1])strongestPeak=Math.max(strongestPeak,peakHeight(lag));
    // The first sufficiently strong peak preserves the physical period instead
    // of silently folding higher instruments into the bass register.
    let chosen=-1;
    for(let lag=minimumLag;lag<=maximumLag;lag++){
      if(peakHeight(lag)>=strongestPeak*.975&&correlations[lag]>=correlations[lag-1]&&correlations[lag]>=correlations[lag+1]){chosen=lag;break;}
    }
    if(chosen<0)return null;
    const left=correlations[chosen-1],mid=correlations[chosen],right=correlations[chosen+1];
    const denominator=left-2*mid+right;
    const refined=chosen+(Math.abs(denominator)>1e-10?clamp(.5*(left-right)/denominator,-.5,.5):0);
    const frequency=rate/refined,midiFloat=69+12*Math.log2(frequency/440),midi=Math.round(midiFloat);
    if(midi<instrument.minMidi||midi>instrument.maxMidi||Math.abs(midiFloat-midi)>.48)return null;
    return {midi,midiFloat,confidence:clamp(peakHeight(chosen),0,1)};
  }
  // Compare the ordinary pitch detector with a narrow low-register view in a mix.
  // Decimation follows four low-pass stages. Require a component at the proposed
  // fundamental in the original signal before accepting an alternate period.
  function bassBand(pcm) {
    const decimation=4, gain=1-Math.exp(-2*Math.PI*125/TARGET_RATE);
    const band=new Float32Array(Math.ceil(pcm.length/decimation));
    let a=0,b=0,c=0,d=0;
    for(let i=0;i<pcm.length;i++){
      a+=gain*(pcm[i]-a); b+=gain*(a-b);
      c+=gain*(b-c); d+=gain*(c-d);
      if(i%decimation===0)band[i/decimation]=d;
    }
    return band;
  }
  // Compare low-register energy with the full recording. Equalizing each frame
  // before this comparison can promote faint piano and guitar partials in rests.
  function bassEnergyRatio(samples,rate,start,end){
    const alpha=1-Math.exp(-2*Math.PI*185/rate);
    let a=0,b=0,low=0,total=0;
    const first=Math.max(0,Math.floor(start*rate)),last=Math.min(samples.length,Math.ceil(end*rate));
    for(let i=first;i<last;i++){
      const x=samples[i];
      a+=alpha*(x-a);b+=alpha*(a-b);
      low+=b*b;total+=x*x;
    }
    return low/(total+1e-12);
  }
  function fundamentalShare(pcm,start,length,midi){
    const frequency=440*2**((midi-69)/12);
    const angular=2*Math.PI*frequency/TARGET_RATE;
    const coefficient=2*Math.cos(angular);
    let previous=0,older=0,energy=0;
    for(let i=0;i<length;i++){
      const sample=pcm[start+i];
      const current=sample+coefficient*previous-older;
      older=previous;previous=current;energy+=sample*sample;
    }
    const power=previous*previous+older*older-coefficient*previous*older;
    return 2*power/(length*energy+1e-18);
  }
  // Keep independent spectral evidence for the lowest pitched voice when chord tones
  // or drums make the entire frame a poor match to any single periodic waveform.
  function harmonicProbe(instrument) {
    const size=2048, real=new Float64Array(size), imag=new Float64Array(size);
    const reverse=new Uint16Array(size), cosine=new Float64Array(size/2), sine=new Float64Array(size/2);
    const magnitudes=new Float64Array(180);
    const taper=Float64Array.from({length:FRAME},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(FRAME-1)));
    for(let i=1;i<size;i++)reverse[i]=(reverse[i>>1]>>1)|((i&1)*(size>>1));
    for(let i=0;i<size/2;i++){
      cosine[i]=Math.cos(2*Math.PI*i/size);sine[i]=-Math.sin(2*Math.PI*i/size);
    }
    return function probe(pcm,start,length) {
      if(length<FRAME*.75)return null;
      real.fill(0);imag.fill(0);
      for(let i=0;i<length;i++)real[reverse[i]]=pcm[start+i]*taper[i];
      for(let span=2;span<=size;span*=2){
        const half=span/2,stride=size/span;
        for(let base=0;base<size;base+=span)for(let j=0;j<half;j++){
          const k=base+j,l=k+half,tw=j*stride;
          const xr=real[l]*cosine[tw]-imag[l]*sine[tw],xi=real[l]*sine[tw]+imag[l]*cosine[tw];
          real[l]=real[k]-xr;imag[l]=imag[k]-xi;real[k]+=xr;imag[k]+=xi;
        }
      }
      let peak=0;
      for(let i=1;i<magnitudes.length;i++){magnitudes[i]=Math.hypot(real[i],imag[i]);peak=Math.max(peak,magnitudes[i]);}
      let logSum=0,linearSum=0;
      for(let i=7;i<132;i++){
        const power=magnitudes[i]**2+1e-20;logSum+=Math.log(power);linearSum+=power;
      }
      // Broadband noise also has local peaks. Its spectral flatness differs
      // from a plucked fundamental with coherent partials.
      if(Math.exp(logSum/125)/(linearSum/125)>.29)return null;
      const peaks=[];
      for(let i=4;i<magnitudes.length-1;i++){
        const amp=magnitudes[i];
        if(amp<peak*.025||amp<=magnitudes[i-1]||amp<magnitudes[i+1])continue;
        const left=Math.log(magnitudes[i-1]+1e-18),mid=Math.log(amp+1e-18),right=Math.log(magnitudes[i+1]+1e-18);
        const delta=clamp(.5*(left-right)/(left-2*mid+right||1),-.5,.5);
        const hz=(i+delta)*TARGET_RATE/size;
        peaks.push({hz,midi:69+12*Math.log2(hz/440),strength:amp/peak});
      }
      let best=null;
      // Higher frets retain the wideband detector. In a polyphonic mix, an
      // uncorroborated higher voice is commonly an accompaniment instrument.
      for(const base of peaks){
        const midi=Math.round(base.midi),deviation=Math.abs(base.midi-midi);
        if(midi<instrument.minMidi||midi>47||deviation>.44||base.strength<.14)continue;
        let second=0,third=0;
        for(const other of peaks){
          const d2=Math.abs(other.midi-base.midi-12),d3=Math.abs(other.midi-base.midi-19.01955);
          if(d2<.57)second=Math.max(second,other.strength*(1-d2*.6));
          if(d3<.57)third=Math.max(third,other.strength*(1-d3*.6));
        }
        const support=Math.max(second,third);
        if(support<.085)continue;
        const weight=(base.strength+.38*second+.24*third)*(1-deviation*.35);
        if(!best||weight>best.weight*1.55)best={midi,midiFloat:base.midi,weight,
          confidence:clamp(.90+.065*Math.min(1,base.strength)+.025*Math.min(1,support)-deviation*.025,.90,.985)};
      }
      return best;
    };
  }
  function refinePulse(bpm,onsets) {
    if(onsets.length<8||onsets.at(-1)-onsets[0]<4)return bpm;
    // The 20-ms envelope alone quantizes BPM. Over a long recording a tiny
    // tempo error becomes a whole beat. Fit periodic phase across many attacks.
    const stride=Math.max(1,Math.ceil(onsets.length/260));
    const sample=onsets.filter((_,i)=>i%stride===0);
    const span=sample.at(-1)-sample[0],step=clamp(2/Math.max(1,span),.014,.12);
    function score(tempo){
      const rate=2*Math.PI*tempo/60;
      let x1=0,y1=0,x2=0,y2=0,x4=0,y4=0;
      for(const t of sample){
        const x=Math.cos(t*rate),y=Math.sin(t*rate);
        const xx=x*x-y*y,yy=2*x*y;
        x1+=x;y1+=y;x2+=xx;y2+=yy;x4+=xx*xx-yy*yy;y4+=2*xx*yy;
      }
      return (.41*Math.hypot(x1,y1)+.36*Math.hypot(x2,y2)+.23*Math.hypot(x4,y4))/sample.length;
    }
    const baseline=score(bpm);let best=bpm,bestScore=baseline;
    const range=clamp(bpm*.052,3,8.5);
    for(let candidate=Math.max(40,bpm-range);candidate<=Math.min(240,bpm+range);candidate+=step){
      const value=score(candidate);
      if(value>bestScore){best=candidate;bestScore=value;}
    }
    return bestScore>.30&&bestScore>baseline+.008?best:bpm;
  }
  function estimateTempo(envelope,onsets){
    const flux=new Float64Array(envelope.length);
    for(let i=1;i<envelope.length;i++)flux[i]=Math.max(0,envelope[i]-envelope[i-1]*1.04);
    const fps=TARGET_RATE/HOP,candidates=[];
    for(let lag=Math.floor(fps*60/200);lag<=Math.ceil(fps*60/50);lag++){
      let product=0,a=0,b=0;
      for(let i=lag;i<flux.length;i++){product+=flux[i]*flux[i-lag];a+=flux[i]*flux[i];b+=flux[i-lag]*flux[i-lag];}
      const correlation=product/Math.sqrt(a*b+1e-24),bpm=fps*60/lag;
      candidates.push({bpm,correlation,score:correlation*Math.exp(-.12*Math.pow(Math.log2(bpm/110),2))});
    }
    candidates.sort((a,b)=>b.score-a.score);
    let best=candidates[0]||{bpm:120,correlation:0};
    // Refine the coarse envelope lag using real attack intervals close to its pulse.
    const interval=60/best.bpm,refinements=[];
    for(let i=1;i<onsets.length;i++){
      const delta=onsets[i]-onsets[i-1],multiple=Math.round(delta/interval*4)/4;
      if(multiple>=.25&&multiple<=4&&Math.abs(delta/multiple-interval)<interval*.06)refinements.push(delta/multiple);
    }
    let bpm=refinements.length>=3?60/median(refinements):best.bpm;
    if(best.correlation<.08){
      const gaps=[];for(let i=1;i<onsets.length;i++){const d=onsets[i]-onsets[i-1];if(d>.1&&d<2)gaps.push(d);}
      if(gaps.length>=3){bpm=60/median(gaps);while(bpm>180)bpm/=2;while(bpm<60)bpm*=2;}else bpm=120;
    }
    bpm=refinePulse(bpm,onsets);
    const ambiguity=candidates.slice(1).some(c=>c.correlation>best.correlation*.9&&Math.abs(Math.log2(c.bpm/best.bpm))>.75);
    return {bpm:Math.round(clamp(bpm,50,200)*10)/10,confidence:clamp(best.correlation*(ambiguity?.6:.85),0,.85),halfTimeAmbiguous:ambiguity};
  }
  function timeReference(samples,rate) {
    const block=Math.max(1,Math.round(rate*HOP/TARGET_RATE));
    const envelope=new Float64Array(Math.ceil(samples.length/block));
    let peak=0;
    for(let i=0;i<envelope.length;i++){
      let energy=0,edge=0;const start=i*block,end=Math.min(start+block,samples.length);
      for(let k=start;k<end;k++){
        const v=samples[k],prev=k?samples[k-1]:0;
        energy+=v*v;edge+=(v-prev)**2;
      }
      envelope[i]=Math.sqrt((energy+3*edge)/Math.max(1,end-start));peak=Math.max(peak,envelope[i]);
    }
    const onsets=[];let last=-1;
    for(let i=0;i<envelope.length;i++){
      const e=envelope[i],time=i*block/rate;
      if(e>Math.max(1e-5,peak*.025)&&e>(envelope[i-1]||0)*1.45&&time-last>.08){
        onsets.push(time);last=time;
      }
    }
    return {tempo:estimateTempo(envelope,onsets),first:onsets[0]??null,attacks:onsets.length};
  }
  function analyze(samples,sampleRate,options={},onProgress){
    if(!(samples instanceof Float32Array)&&!ArrayBuffer.isView(samples)&&!Array.isArray(samples))throw new Error('분석할 오디오 샘플이 없어요. 음원 파일을 다시 선택해 주세요.');
    if(!Number.isFinite(sampleRate)||sampleRate<2000||sampleRate>192000)throw new Error('지원하지 않는 오디오 샘플 속도예요.');
    const duration=samples.length/sampleRate;
    if(duration<.25)throw new Error('음원이 너무 짧아요. 0.25초 이상의 파일을 선택해 주세요.');
    if(duration>480.01)throw new Error('한 번에 분석할 수 있는 길이는 8분까지예요. 긴 음원은 구간을 나눠 주세요.');
    if(!Instruments)throw new Error('베이스 현 설정을 불러오지 못했어요. 새로고침 후 다시 시도해 주세요.');
    const instrument=Instruments.instrument(options.stringCount??4),mode=options.mode==='bass'?'bass':'mixed';
    const pcm=resampleLowBand(samples,sampleRate,onProgress,instrument),count=Math.ceil(pcm.length/HOP),envelope=new Float64Array(count);
    let peak=0;
    for(let f=0;f<count;f++){
      let energy=0,end=Math.min(pcm.length,(f+1)*HOP);for(let i=f*HOP;i<end;i++)energy+=pcm[i]*pcm[i];
      envelope[f]=Math.sqrt(energy/Math.max(1,end-f*HOP));peak=Math.max(peak,envelope[f]);
    }
    // A single kick or a loud introductory hit must not set the rejection level
    // for every quieter note later in the song. Estimate a sustained level from
    // the non-silent envelope, while retaining the absolute floor and pitch
    // periodicity checks. This is amplitude conditioning, not source separation.
    const activeLevels=Array.from(envelope).filter(e=>e>1e-5).sort((a,b)=>a-b);
    const sustainedPeak=activeLevels.length?activeLevels[Math.floor((activeLevels.length-1)*.9)]:0;
    const analysisLevel=Math.min(peak,sustainedPeak*1.5);
    const rmsGate=Math.max(1e-5,analysisLevel*(mode==='bass'?.014:.027));
    const attacks=[],releases=[];let lastAttack=-1;
    for(let i=0;i<count;i++){
      const e=envelope[i],previous=envelope[Math.max(0,i-1)],before=envelope[Math.max(0,i-2)];
      const time=i*HOP/TARGET_RATE;
      if(e>rmsGate&&((previous<=rmsGate)||(e>Math.max(previous,before)*(mode==='bass'?1.65:1.85)&&e>analysisLevel*.055))&&time-lastAttack>.085){attacks.push(time);lastAttack=time;}
      if(e<=rmsGate&&previous>rmsGate)releases.push(time);
    }
    // Search beyond playable pitches, then reject them. Restricting the search
    // to bass periods would falsely accept octave multiples of high notes.
    const minLag=Math.floor(TARGET_RATE/1300),maxLag=Math.ceil(TARGET_RATE/20);
    const correlations=new Float64Array(maxLag+3),frames=[];
    const low=mode==='mixed'?bassBand(pcm):null;
    const spectral=low?harmonicProbe(instrument):null;
    const lowCorrelations=new Float64Array(106);
    let voiced=0,sumConfidence=0,lowBandFrames=0,harmonicFrames=0,lastAttackIndex=-1;
    for(let f=0;f<count;f++){
      const center=f*HOP,begin=Math.max(0,center-FRAME/2),length=Math.min(FRAME,pcm.length-begin),rms=envelope[f];
      let pitch=rms>rmsGate?periodicPitch(pcm,begin,length,minLag,maxLag,correlations,instrument):null;
      let disagreement=false;
      // Across a rapid pluck, the centered window may include more of the
      // preceding note than the current one. Recheck inside adjacent attacks.
      while(lastAttackIndex+1<attacks.length&&attacks[lastAttackIndex+1]<=center/TARGET_RATE)lastAttackIndex++;
      if(mode==='bass'&&rms>rmsGate&&lastAttackIndex>=0){
        const left=Math.max(begin,Math.round(attacks[lastAttackIndex]*TARGET_RATE));
        const right=Math.min(begin+length,Math.round((attacks[lastAttackIndex+1]??duration)*TARGET_RATE));
        if(right-left>=420&&right-left<length-48){
          const shortMax=Math.min(maxLag,Math.floor((right-left)*.46));
          const short=periodicPitch(pcm,left,right-left,minLag,shortMax,correlations,instrument);
          if(short&&short.confidence>=.90&&(!pitch||short.confidence>=pitch.confidence-.025)){
            disagreement=!!pitch&&short.midi!==pitch.midi;
            pitch=short;
          }
        }
      }
      if(low&&rms>rmsGate){
        const start=Math.floor(begin/4), size=Math.min(Math.floor(length/4),low.length-start);
        if(size>=192){
          const candidate=periodicPitch(low,start,size,4,100,lowCorrelations,instrument,TARGET_RATE/4);
          if(candidate&&candidate.midi<=49&&candidate.confidence>=.94&&candidate.midi!==pitch?.midi&&
            fundamentalShare(pcm,begin,length,candidate.midi)>=.065&&
            (!pitch||pitch.confidence<.91||candidate.midi<pitch.midi||fundamentalShare(pcm,begin,length,pitch.midi)<.045)){
            pitch={...candidate,confidence:Math.min(.965,candidate.confidence)};
            lowBandFrames++;
          }
        }
      }
      if(spectral&&rms>rmsGate){
        const candidate=spectral(pcm,begin,length);
        if(candidate&&candidate.midi!==pitch?.midi&&
          (!pitch||pitch.confidence<.94||candidate.midi<pitch.midi||
            (candidate.midi>pitch.midi&&fundamentalShare(pcm,begin,length,pitch.midi)<.055))){
          disagreement=true;pitch=candidate;harmonicFrames++;
        }
      }
      const accepted=pitch&&pitch.confidence>=(mode==='bass'?.82:.91);
      frames.push({time:center/TARGET_RATE,rms,disagreement,midi:accepted?pitch.midi:null,confidence:accepted?pitch.confidence:0});
      if(accepted){voiced++;sumConfidence+=pitch.confidence;}
      if(onProgress&&f%64===0)onProgress(.12+.68*f/count,'저음의 음높이와 시작 위치를 분석하고 있어요');
    }
    // Remove one-frame pitch outliers and bridge only tiny non-silent analysis gaps.
    const cleaned=frames.map(f=>({...f}));
    for(let i=1;i<frames.length-1;i++){
      const a=frames[i-1],b=frames[i],c=frames[i+1];
      if(a.midi!==null&&a.midi===c.midi&&b.rms>rmsGate&&(b.midi===null||b.midi!==a.midi)){
        cleaned[i].midi=a.midi;cleaned[i].confidence=Math.min(a.confidence,c.confidence)*.97;
      }
    }
    const groups=[];let current=null;
    for(let i=0;i<cleaned.length;i++){
      const f=cleaned[i];
      const repeatedAttack=current&&f.time-current.first>.09&&attacks.some(t=>t>current.first+.07&&Math.abs(t-f.time)<HOP/TARGET_RATE*.51);
      if(f.midi===null){if(current){groups.push(current);current=null;}continue;}
      if(!current||current.midi!==f.midi||repeatedAttack){if(current)groups.push(current);current={midi:f.midi,first:f.time,last:f.time,frames:1,confidence:f.confidence,rms:f.rms,disputed:Number(f.disagreement)};}
      else{current.last=f.time;current.frames++;current.confidence+=f.confidence;current.rms+=f.rms;current.disputed+=Number(f.disagreement);}
    }
    if(current)groups.push(current);
    const events=[];
    const nearest=(values,target,radius)=>{
      let result=null,distance=radius;
      for(const v of values){const d=Math.abs(v-target);if(d<=distance){distance=d;result=v;}if(v>target+radius)break;}
      return result;
    };
    for(const group of groups){
      if(group.frames<(mode==='bass'?3:4))continue;
      let start=Math.max(0,group.first-HOP/TARGET_RATE*.5),end=Math.min(duration,group.last+HOP/TARGET_RATE*.5);
      const attack=nearest(attacks,start,.10),release=nearest(releases,end,.08);
      if(attack!==null)start=attack;
      if(release!==null)end=release;
      if(end-start<.065)continue;
      const disputed=group.disputed/group.frames>.32;
      const confidence=group.confidence/group.frames;
      if(mode==='mixed'&&disputed&&confidence<.97){
        // A weak low partial under bright chord tones alone need not be a bass note.
        // Give pitches below E2 more latitude so a quiet low-B string survives a busy mix.
        const minBassShare=.14*clamp(2**((group.midi-40)/4),.14,1.15);
        if(bassEnergyRatio(samples,sampleRate,start,end)<minBassShare)continue;
      }
      events.push({start,end,midi:group.midi,...(disputed?{reviewReason:'pitch_disagreement'}:{}),confidence:Math.round(confidence*1000)/1000,velocity:clamp(.35+.5*(group.rms/group.frames)/(peak||1),.35,.9)});
    }
    for(let i=1;i<events.length;i++)if(events[i-1].end>events[i].start){
      const boundary=(events[i-1].end+events[i].start)/2;events[i-1].end=boundary;events[i].start=boundary;
    }
    const usable=events.filter(e=>e.end-e.start>=.055);
    const tempo=estimateTempo(envelope,attacks.length>=3?attacks:usable.map(e=>e.start));
    const mixTiming=options.referenceTiming;
    if(mixTiming?.attacks>=4&&mixTiming.tempo.confidence>tempo.confidence*.7)Object.assign(tempo,mixTiming.tempo);
    const bpm=finite(options.bpm)?clamp(Number(options.bpm),40,240):tempo.bpm;
    // A clip can start inside its first attack. The envelope's first rising
    // edge may then belong to the second note. Keep the boundary note.
    const openingNote=usable[0]?.start<=HOP/TARGET_RATE?usable[0].start:null;
    const firstAttack=mixTiming?.first??openingNote??attacks[0]??usable[0]?.start??0;
    const meter=meterOf(options.meter),barSeconds=meter[0]*4/meter[1]*60/bpm;
    const preserveIntro=firstAttack>=barSeconds;
    const inferredStart=preserveIntro?firstAttack%barSeconds:firstAttack;
    const firstDownbeat=finite(options.firstDownbeat)?clamp(Number(options.firstDownbeat),0,Math.max(0,duration-.1)):inferredStart;
    const warnings=['박자는 선택한 값을 사용해요. 원음의 박자와 맞는지 확인해 주세요.'];
    if(!finite(options.bpm))warnings.push('BPM은 자동 추정값이에요. 원곡의 박자와 비교해 주세요.');
    if(!finite(options.firstDownbeat))warnings.push('첫 마디는 처음 감지한 소리를 기준으로 놓았어요. 못갖춘마디·전주가 있으면 직접 맞춰 주세요.');
    if(preserveIntro&&!finite(options.firstDownbeat))warnings.push('베이스가 늦게 시작해 앞의 온마디 쉼을 남겼어요. 첫 박은 원곡으로 확인해 주세요.');
    if(mode==='mixed')warnings.push('합주 음원의 검출 범위에는 베이스 외에 킥·피아노·기타·신시사이저가 섞일 수 있어요. 고음 포지션은 특히 원음과 비교해 주세요.');
    if(tempo.halfTimeAmbiguous&&!finite(options.bpm))warnings.push('템포가 절반 또는 두 배로 잡힐 수 있어요.');
    if(!usable.length)warnings.push('뚜렷한 저음의 음높이를 검출하지 못했어요.');
    if(onProgress)onProgress(.84,'검출한 음을 연습용 박자에 정리하고 있어요');
    const activeFrames=frames.filter(f=>f.rms>rmsGate).length;
    return {version:2,method:'bass-periodicity-harmonics-v4',events:usable,duration,bpm,firstDownbeat,tempoConfidence:tempo.confidence,meter:meterOf(options.meter),mode,stringCount:instrument.stringCount,
      diagnostics:{harmonicFrames,lowBandFrames,analyzedFrames:count,voicedFrames:voiced,voicedFrameRatio:voiced?voiced/count:0,activeLowBandFrames:activeFrames,unpitchedActiveFrameRatio:activeFrames?Math.max(0,(activeFrames-voiced)/activeFrames):0,meanPeriodicity:voiced?sumConfidence/voiced:0,detectedEvents:usable.length,uncertainEvents:usable.filter(e=>e.confidence<.92).length,uncertainEventRatio:usable.length?usable.filter(e=>e.confidence<.92).length/usable.length:0,peakLowBandRms:peak,analysisLevelRms:analysisLevel,lowBandGateRms:rmsGate,silent:peak<1e-5,halfTimeAmbiguous:tempo.halfTimeAmbiguous,bpmSource:finite(options.bpm)?'manual':'estimated',downbeatSource:finite(options.firstDownbeat)?'manual':preserveIntro?'projected_intro':mixTiming?.first!=null?'original_attack':'first_detected_attack',pitchRange:[instrument.minMidi,instrument.maxMidi],timingResolutionSeconds:HOP/TARGET_RATE,warnings},
      provenance:{description:'브라우저에서 저음의 주기성과 공격점을 계산한 자동 초안. 베이스 음원 분리 또는 신경망 채보 모델이 아닙니다.',confidenceMeaning:'confidence는 주기성 지표이며, 음정 정확도나 베이스 악기 식별 확률이 아닙니다.'}};
  }
  function fingering(midi,previous,instrument){
    const candidates=[];
    instrument.tuning.forEach((open,string)=>{const fret=midi-open;if(fret>=0&&fret<=24)candidates.push({string,fret});});
    candidates.sort((a,b)=>{
      const cost=p=>p.fret*.14+(p.fret===0?-.12:0)+(previous?Math.abs(p.fret-previous.fret)*.28+Math.abs(p.string-previous.string)*.24:0);
      return cost(a)-cost(b)||a.fret-b.fret;
    });
    return candidates[0];
  }
  function chooseDetailedGrid(events,origin,beatSeconds,meter,requested){
    if(requested==='straight'||!requested)return 'straight';
    if(meter[1]!==4){
      if(requested==='triplet')throw new Error('셋잇단 격자는 4분음표를 한 박으로 세는 박자에서 선택해 주세요.');
      return 'straight';
    }
    if(requested==='triplet')return 'triplet';
    let thirds=0,straight=0;
    for(const event of events){
      const beat=(event.start-origin)/beatSeconds;
      if(beat<0)continue;
      const d3=Math.abs(beat-Math.round(beat*3)/3),d4=Math.abs(beat-Math.round(beat*4)/4);
      if(d3<.045&&d3+.028<d4)thirds++;
      if(d4<.045&&d4+.028<d3)straight++;
    }
    return thirds>=5&&thirds>=straight*2.5&&thirds/events.length>=.27?'triplet':'straight';
  }
  function splitDuration(duration,triplet=false){
    const divisions=triplet?3:4;
    const values=triplet?[12,9,6,3,2,1]:[16,12,8,6,4,3,2,1];
    const result=[];let left=Math.round(duration*divisions);
    for(const ticks of values)while(left>=ticks){result.push(ticks/divisions);left-=ticks;}
    return result;
  }
  function compose(analysis,options={}){
    if(!analysis||!Array.isArray(analysis.events)||!Number.isFinite(analysis.duration))throw new Error('음원 분석 결과가 없어요. 파일을 먼저 분석해 주세요.');
    if(!Instruments)throw new Error('베이스 현 설정을 불러오지 못했어요. 새로고침 후 다시 시도해 주세요.');
    const instrument=Instruments.instrument(options.stringCount??analysis.stringCount??4);
    const events=analysis.events.filter(e=>Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.end>e.start&&Number.isInteger(e.midi)&&e.midi>=instrument.minMidi&&e.midi<=instrument.maxMidi);
    if(!events.length)throw new Error('뚜렷한 베이스 음을 찾지 못했어요. 베이스가 더 잘 들리는 음원이나 베이스 단독 파일을 선택해 주세요.');
    const bpm=finite(options.bpm)?clamp(Number(options.bpm),40,240):clamp(analysis.bpm||120,40,240),beatSec=60/bpm;
    const firstDownbeat=finite(options.firstDownbeat)?Number(options.firstDownbeat):(analysis.firstDownbeat||0);
    if(firstDownbeat<0||firstDownbeat>=analysis.duration-.05)throw new Error('첫 마디 시작은 음원 길이보다 짧고 0초 이상이어야 해요.');
    const meter=meterOf(options.meter||analysis.meter),barBeats=meter[0]*4/meter[1],measureCount=Math.ceil((analysis.duration-firstDownbeat)/beatSec/barBeats);
    if(measureCount>500)throw new Error('500마디보다 길어요. 음원을 구간으로 나누거나 템포·박자를 확인해 주세요.');
    const title=String(options.title||'나의 베이스 연습곡').trim().slice(0,80)||'나의 베이스 연습곡';
    const videoId=/^[A-Za-z0-9_-]{11}$/.test(options.videoId||'')?options.videoId:'';
    const score={title,originalTitle:'',artist:'사용자 음원 · 자동 분석',videoId,bpm,firstDownbeat,meter,tuning:instrument.tuning.slice(),stringCount:instrument.stringCount,maxFrets:24,kind:'automatic_low_register_draft',referenceDuration:analysis.duration,sections:[],levels:{},measures:Array.from({length:measureCount},(_,i)=>({index:i+1,chords:[],notes:{}})),analysis:{method:analysis.method,mode:analysis.mode,detectedEvents:events.length,omittedEvents:analysis.events.length-events.length,tempoConfidence:analysis.tempoConfidence,diagnostics:analysis.diagnostics},provenance:{sources:[],precision:'검출된 음높이와 리듬을 박자 격자로 정리한 자동 초안입니다. 합주 음원에서 베이스만 분리하거나 연주 테크닉을 판별하지 않습니다. 손가락·연주법은 선택한 방식에 맞춘 연습 제안입니다.',copyright:'사용자가 선택한 음원에서 생성한 개인 연습용 악보 초안. 음원 파일은 악보에 포함하지 않습니다.'}};
    const names={beginner:['초급 · 큰 박자부터','검출한 음을 4분음표 중심으로 단순화했어요. 빠른 움직임은 일부 생략됩니다.','4분음표 격자'],intermediate:['중급 · 8분음표 흐름','검출한 음을 8분음표 격자로 정리했어요. 원음과 비교하며 박자를 확인해 주세요.','8분음표 격자'],advanced:['상급 · 검출 리듬 상세','검출한 음을 16분음표 격자로 정리한 초안이에요. 슬랩·슬라이드 등 테크닉은 자동 판별하지 않습니다.','16분음표 격자']};
    const grid=chooseDetailedGrid(events,firstDownbeat,beatSec,meter,options.rhythmGrid);
    score.analysis.rhythmGrid=grid;
    if(grid==='triplet')names.advanced=['상급 · 셋잇단 리듬','한 박을 셋으로 나누어 채보했어요. 작은 3은 셋잇단 음가를 뜻해요.','셋잇단 8분음표 격자'];
    for(const [level,step] of [['beginner',options.playStyle==='slap'||bpm>150?2:1],['intermediate',.5],['advanced',grid==='triplet'?1/3:.25]]){
      const triplet=level==='advanced'&&grid==='triplet';
      const totalCells=Math.ceil(measureCount*barBeats/step),cells=Array(totalCells).fill(null),weights=new Float32Array(totalCells);
      events.forEach((e,eventId)=>{
        const a=(e.start-firstDownbeat)/beatSec,b=(e.end-firstDownbeat)/beatSec;
        if(b<=0||a>=measureCount*barBeats)return;
        let start=clamp(Math.round(a/step),0,totalCells),end=clamp(Math.round(b/step),0,totalCells);
        // Every detected attack can compete for its nearest rhythmic cell.
        // This keeps the beginner line usable even when every source note is
        // shorter than a quarter note; collisions select real source pitches.
        if(end<=start)end=Math.min(totalCells,start+1);
        for(let i=start;i<end;i++){
          const overlap=Math.max(0,Math.min(b,(i+1)*step)-Math.max(a,i*step));
          const weight=(overlap*(e.confidence||.8)+.001)/(1+.25*Math.abs(a-i*step)/step);
          if(weight>=weights[i]){weights[i]=weight;cells[i]={midi:e.midi,confidence:e.confidence||.8,velocity:e.velocity||.7,reviewReason:e.reviewReason,sourceStart:e.start,eventId};}
        }
      });
      const sameCell=(a,b)=>a&&b&&a.midi===b.midi&&a.eventId===b.eventId;
      // A coarse beginner grid can end on a half-beat for odd eighth-note meters.
      let previous=null,noteCount=0,minFret=24,maxFret=0;
      for(let m=0;m<measureCount;m++){
        const barStart=m*barBeats,barEnd=barStart+barBeats,notes=[];
        let cursor=barStart;
        while(cursor<barEnd-1e-8){
          const index=Math.floor((cursor+1e-8)/step),cell=cells[index],limit=Math.min(barEnd,(index+1)*step);
          let end=limit;
          while(end<barEnd-1e-8){
            const next=cells[Math.floor((end+1e-8)/step)];
            const equal=!cell&&!next||sameCell(cell,next);
            if(!equal)break;
            end=Math.min(barEnd,(Math.floor((end+1e-8)/step)+1)*step);
          }
          let local=cursor-barStart;
          const parts=splitDuration(end-cursor,triplet),position=cell?fingering(cell.midi,previous,instrument):null;
          for(let k=0;k<parts.length;k++){
            const divisions=triplet?3:4;
            const note={beat:Math.round(local*divisions)/divisions,duration:parts[k],type:cell?'note':'rest'};
            if(triplet&&parts[k]<1)note.tuplet=3;
            if(cell){
              Object.assign(note,{midi:cell.midi,string:position.string,fret:position.fret,name:pitchName(cell.midi),velocity:cell.velocity,confidence:cell.confidence});
              if(cell.reviewReason)note.reviewReason=cell.reviewReason;
              if(k>0||(cursor>0&&sameCell(cell,cells[Math.floor((cursor-1e-8)/step)])))note.tieFromPrevious=true;
              if(k<parts.length-1||sameCell(cell,cells[Math.floor((end+1e-8)/step)]))note.tieToNext=true;
              if(!note.tieFromPrevious){
                note.sourceStart=Math.round(cell.sourceStart*1000)/1000;
                const gridTime=firstDownbeat+(barStart+local)*beatSec;
                if(level==='advanced'&&!note.reviewReason&&Math.abs(gridTime-cell.sourceStart)>Math.max(.045,step*beatSec*.36))note.reviewReason='grid_shift';
              }
              noteCount++;minFret=Math.min(minFret,position.fret);maxFret=Math.max(maxFret,position.fret);previous=position;
            }
            notes.push(note);local+=parts[k];
          }
          cursor=end;
        }
        score.measures[m].notes[level]=notes;
        const uncertain=notes.some(n=>n.type==='note'&&n.confidence<.92);
        if(uncertain)score.measures[m].tip='음높이 검출이 불안정한 구간이 있어요. 원음을 듣고 확인해 주세요.';
      }
      score.levels[level]={title:names[level][0],description:level==='beginner'&&step===2?'두 박 단위로 음을 골라 빠른 움직임을 줄였어요. 선택한 음의 높이는 원음대로 유지합니다.':names[level][1],facts:[`${noteCount?minFret:0}–${maxFret}프렛`,step===2?'2분음표 격자':names[level][2],'자동 분석 초안',`${noteCount}개 연주음`],goal:'느리게 들으며 음정과 박자를 확인하고, 어긋나는 마디는 수정해 주세요.',noteCount,fretRange:[noteCount?minFret:0,maxFret]};
    }
    for(let start=1;start<=measureCount;start+=8){const end=Math.min(measureCount,start+7);score.sections.push({id:`part-${score.sections.length+1}`,label:`${start}–${end}마디`,startBar:start,endBar:end,tip:'자동으로 나눈 연습 구간이에요. 원음과 비교해 확인해 주세요.'});}
    if(score.analysis.omittedEvents)score.provenance.rangeNotice=`선택한 ${instrument.stringCount}현 0–24프렛 범위 밖의 검출음 ${score.analysis.omittedEvents}개는 쉼표로 남겼습니다. 음높이를 임의로 옮기지 않았습니다.`;
    return Instruments.annotateScore(score,{stringCount:instrument.stringCount,playStyle:options.playStyle,handSpan:options.handSpan});
  }
  return {analyze,compose,timeReference,preferredBassChannel,version:'2.2.1',pitchRange:[28,67],pitchRangeFor:count=>{const i=Instruments.instrument(count);return [i.minMidi,i.maxMidi];},maxDuration:480};
});
