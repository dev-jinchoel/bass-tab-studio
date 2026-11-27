'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Analyzer=require('../dist/audio-analysis.js');
const Instruments=require('../dist/bass-instruments.js');
const results=[];
function check(name,fn){fn();results.push(name);}
const clone=x=>JSON.parse(JSON.stringify(x));
function fixture(pitches,{sampleRate=22050,harmonics=[1,.45,.2],gap=.13,length=.46}={}){
  const step=length+gap,duration=.4+pitches.length*step,samples=new Float32Array(Math.ceil(duration*sampleRate));
  pitches.forEach((midi,j)=>{
    const frequency=440*2**((midi-69)/12),start=.2+j*step;
    for(let i=Math.floor(start*sampleRate);i<Math.ceil((start+length)*sampleRate);i++){
      const t=i/sampleRate-start;if(t<0)continue;
      const envelope=Math.min(1,t/.008,(length-t)/.02);
      let value=0;harmonics.forEach((amplitude,h)=>{value+=amplitude*Math.sin(2*Math.PI*frequency*(h+1)*t+.13*h);});
      samples[i]=.28*value*envelope;
    }
  });
  return {samples,sampleRate,pitches,duration};
}
function analysisFor(pitches,{stringCount=6,bpm=120,noteBeats=1,spacingBeats=1,meter=[4,4]}={}){
  const quarter=60/bpm;
  return {version:2,events:pitches.map((midi,i)=>({start:i*spacingBeats*quarter,end:(i*spacingBeats+noteBeats)*quarter,midi,confidence:.98,velocity:.7})),duration:(pitches.length*spacingBeats+1)*quarter,bpm,firstDownbeat:0,meter,stringCount};
}
function scoreFor(pitches,options={}){return Analyzer.compose(analysisFor(pitches,options),options);}
function played(score,level='advanced'){return score.measures.flatMap(m=>m.notes[level]).filter(n=>n.type!=='rest');}
function assertCoverage(score,sourcePitches){
  const beats=score.meter[0]*4/score.meter[1],inst=Instruments.instrument(score.stringCount),source=new Set(sourcePitches);
  for(const level of ['beginner','intermediate','advanced'])for(const bar of score.measures){
    let cursor=0;
    for(const n of bar.notes[level]){
      assert.ok(Math.abs(n.beat-cursor)<1e-8);cursor+=n.duration;
      if(n.type==='rest')continue;
      assert.ok(source.has(n.midi),'Only a detected pitch may be arranged.');
      assert.ok(Number.isInteger(n.string)&&n.string>=0&&n.string<inst.stringCount);
      assert.ok(Number.isInteger(n.fret)&&n.fret>=0&&n.fret<=24);
      assert.equal(n.midi,inst.tuning[n.string]+n.fret);
      assert.ok(Number.isInteger(n.leftFinger)&&n.leftFinger>=0&&n.leftFinger<=4);
      assert.equal(n.fret===0,n.leftFinger===0);
      if(n.fret){assert.ok(n.handPosition>=1&&n.handPosition<=24);assert.ok(n.fret-n.handPosition<=2,'Compact automatic hand span covers at most three frets.');}
      assert.ok(n.playabilityWarnings.every(w=>typeof w==='string'));
    }
    assert.ok(Math.abs(cursor-beats)<1e-8,'Every bar retains its full note/rest duration.');
  }
}
check('Standard 4/5/6-string presets expose real pitches and 24 frets',()=>{
  assert.deepEqual(Instruments.instrument(4).tuning,[28,33,38,43]);
  assert.deepEqual(Instruments.instrument(5).tuning,[23,28,33,38,43]);
  assert.deepEqual(Instruments.instrument(6).tuning,[23,28,33,38,43,48]);
  assert.deepEqual([4,5,6].map(n=>Analyzer.pitchRangeFor(n)),[[28,67],[23,67],[23,72]]);
  assert.throws(()=>Instruments.instrument(7),/4현/);
});
check('Actual five-string B0 and six-string C5 fundamentals survive decode-independent DSP',()=>{
  for(const [stringCount,pitches] of [[5,[23,24,28,35,43,55,60,67]],[6,[23,24,28,43,48,55,60,67,72]]]){
    for(const harmonics of [[1],[.35,1,.35]]){
      const f=fixture(pitches,{harmonics,sampleRate:44100});
      const a=Analyzer.analyze(f.samples,f.sampleRate,{stringCount,mode:'bass'});
      assert.deepEqual(a.events.map(n=>n.midi),pitches);
      assert.deepEqual(a.diagnostics.pitchRange,Analyzer.pitchRangeFor(stringCount));
      a.events.forEach((n,i)=>assert.ok(Math.abs(n.start-(.2+i*.59))<.07));
    }
  }
});
check('All 50 six-string semitones B0–C5 are measured without octave transposition',()=>{
  const pitches=Array.from({length:50},(_,i)=>23+i),f=fixture(pitches);
  const a=Analyzer.analyze(f.samples,f.sampleRate,{stringCount:6,mode:'bass'});
  assert.deepEqual(a.events.map(n=>n.midi),pitches);
});
check('Each instrument rejects both below-range and above-range fundamentals',()=>{
  for(const [stringCount,pitches] of [[4,[23,24,68,72,84]],[5,[20,22,68,72,84]],[6,[20,22,73,76,84]]]){
    const f=fixture(pitches),a=Analyzer.analyze(f.samples,f.sampleRate,{stringCount,mode:'bass'});
    assert.deepEqual(a.events,[],`Out-of-range false notes in ${stringCount}-string mode.`);
  }
});
check('All strings and meters keep bar coverage, tuning/fret pitch and compact-hand consistency',()=>{
  for(const stringCount of [4,5,6])for(const meter of [[3,4],[4,4],[6,8],[7,8]]){
    const inst=Instruments.instrument(stringCount),pitches=[inst.minMidi,inst.minMidi+2,33,40,48,55,inst.maxMidi];
    const score=scoreFor(pitches,{stringCount,meter});assertCoverage(score,pitches);
    assert.equal(score.physicalGuidance.kind,'suggested_arrangement');
    assert.match(score.physicalGuidance.description,/판별.*아닙니다/);
  }
});
check('A smaller instrument omits unreachable notes and explicitly reports them',()=>{
  const a=analysisFor([23,28,72],{stringCount:6}),score=Analyzer.compose(a,{stringCount:4});
  assert.deepEqual([...new Set(played(score).map(n=>n.midi))],[28]);
  assert.equal(score.analysis.omittedEvents,2);
  assert.match(score.provenance.rangeNotice,/임의로 옮기지/);
  assert.ok(score.measures.some(m=>m.notes.advanced.some(n=>n.type==='rest')));
});
check('Sequence planning chooses a stable compact position for a playable scalar phrase',()=>{
  const score=scoreFor([40,42,43,45,43,42,40,38],{stringCount:4});
  assertCoverage(score,[40,42,43,45,43,42,40,38]);
  assert.ok(score.levels.beginner.physicalMetrics.maxHandShift<=2);
  assert.equal(score.levels.beginner.physicalMetrics.fastTransitions,0);
  assert.ok(played(score,'beginner').every(n=>n.leftFinger!==3));
});
check('Fingerstyle defaults stay fingerstyle; beginner slap uses sparse thumb-only suggestions',()=>{
  const pitches=Array.from({length:24},(_,i)=>[28,43,31,45][i%4]);
  const finger=scoreFor(pitches,{stringCount:4}),slap=scoreFor(pitches,{stringCount:4,playStyle:'slap'});
  assert.ok(played(finger).every(n=>n.technique==='finger'&&['i','m'].includes(n.rightHand)));
  assert.ok(played(slap,'beginner').every(n=>n.technique==='slap'&&n.rightHand==='T'));
  assert.ok(played(slap,'beginner').length<played(finger,'beginner').length);
  assert.ok(played(slap,'intermediate').some(n=>n.technique==='pop'&&n.rightHand==='P'));
  assert.ok(played(slap).every(n=>n.techniqueSource==='suggested'));
});
check('Dense fast phrases are simplified for beginners and expose suggested practice tempo',()=>{
  const pitches=Array.from({length:32},(_,i)=>[23,67,28,72][i%4]);
  const score=scoreFor(pitches,{stringCount:6,bpm:200,noteBeats:.5,spacingBeats:.5});
  assert.ok(score.levels.beginner.physicalMetrics.attacks<=score.levels.advanced.physicalMetrics.attacks/2);
  assert.ok(score.levels.beginner.physicalMetrics.practiceBpm<score.bpm);
  assert.ok(score.levels.advanced.physicalMetrics.fastTransitions>0);
  assert.ok(played(score).some(n=>n.playabilityWarnings.length>0));
});
check('Manual string/fret, left finger and technique survive reannotation without changing other pitches',()=>{
  const score=scoreFor([28,31,33,35],{stringCount:4});
  const note=played(score)[1];
  Object.assign(note,{string:0,fret:3,midi:31,leftFinger:2,technique:'slap',edited:true});
  const allBefore=score.measures.flatMap(m=>['beginner','intermediate','advanced'].flatMap(l=>m.notes[l].map(n=>[n.type,n.midi,n.beat,n.duration])));
  Instruments.annotateScore(score,{preserveFingering:true});
  assert.equal(note.string,0);assert.equal(note.fret,3);assert.equal(note.midi,31);
  assert.equal(note.leftFinger,2);assert.equal(note.handPosition,2);assert.equal(note.technique,'slap');assert.equal(note.rightHand,'T');assert.equal(note.techniqueSource,'manual');
  assert.deepEqual(score.measures.flatMap(m=>['beginner','intermediate','advanced'].flatMap(l=>m.notes[l].map(n=>[n.type,n.midi,n.beat,n.duration]))),allBefore);
  assert.ok(score.levels.advanced.physicalTips.some(s=>s.includes('직접 지정한 기법')));
});
check('Manual open-string finger consistency is validated and legato retains an explicit caution',()=>{
  const invalid=scoreFor([28,31],{stringCount:4}),n=played(invalid)[0];
  Object.assign(n,{edited:true,leftFinger:2});assert.throws(()=>Instruments.annotateScore(invalid,{preserveFingering:true}),/개방현/);
  const score=scoreFor([28,43],{stringCount:4}),last=played(score).at(-1);
  Object.assign(last,{string:3,fret:0,midi:43,edited:true,leftFinger:0,technique:'slide'});
  Instruments.annotateScore(score,{preserveFingering:true});
  assert.equal(last.technique,'slide');assert.equal(last.rightHand,undefined);
  assert.ok(last.playabilityWarnings.some(w=>w.includes('같은 줄')));
});
check('Manual slap-to-finger edits replace T/P with i/m and ghost notes retain mute labeling',()=>{
  const score=scoreFor([28,43,31,45],{stringCount:4,playStyle:'slap'}),notes=played(score);
  Object.assign(notes[0],{edited:true,technique:'finger',rightHand:'T'});
  Object.assign(notes[1],{edited:true,technique:'finger',rightHand:'P'});
  Object.assign(notes[2],{edited:true,type:'ghost',technique:'finger',rightHand:'T'});
  Instruments.annotateScore(score,{preserveFingering:true});
  assert.ok(['i','m'].includes(notes[0].rightHand));assert.ok(['i','m'].includes(notes[1].rightHand));
  assert.equal(notes[2].technique,'ghost');assert.equal(notes[2].rightHand,'T');
});
check('Tied notes preserve the same string, hand position and finger without extra pluck suggestions',()=>{
  const a=analysisFor([23],{stringCount:5,noteBeats:12,spacingBeats:12}),score=Analyzer.compose(a,{stringCount:5});
  for(const level of ['beginner','intermediate','advanced']){
    const notes=played(score,level),first=notes[0];assert.ok(notes.length>=3);
    for(const n of notes)assert.deepEqual([n.string,n.fret,n.leftFinger,n.handPosition,n.rightHand],[first.string,first.fret,first.leftFinger,first.handPosition,first.rightHand]);
    assert.equal(score.levels[level].physicalMetrics.attacks,1);
  }
});
check('Worker actually analyzes six-string extremes and returns playing guidance',()=>{
  const messages=[],sandbox={Float32Array,console,postMessage:m=>messages.push(m)};sandbox.self=sandbox;sandbox.globalThis=sandbox;
  const context=vm.createContext(sandbox),directory=path.resolve(__dirname,'../dist');
  sandbox.importScripts=file=>vm.runInContext(fs.readFileSync(path.join(directory,file.split('?')[0]),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(directory,'audio-analysis-worker.js'),'utf8'),context);
  const f=fixture([23,48,72]);sandbox.onmessage({data:{id:61,type:'analyze',samples:f.samples,sampleRate:f.sampleRate,options:{stringCount:6,mode:'bass',bpm:120,playStyle:'fingerstyle'}}});
  const result=messages.find(m=>m.type==='result');assert.ok(result,JSON.stringify(messages));
  assert.deepEqual(Array.from(result.analysis.events,n=>n.midi),[23,48,72]);assert.equal(result.score.tuning.length,6);
  assert.equal(result.score.physicalGuidance.kind,'suggested_arrangement');
});
console.log(JSON.stringify({passed:results.length,checks:results,scope:'Synthetic DSP, fingering, technique suggestions and worker contracts; not real-song transcription accuracy.'},null,2));
