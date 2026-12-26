'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {performance}=require('node:perf_hooks');
const root=path.resolve(__dirname,'..');
const Analyzer=require(path.join(root,'dist/audio-analysis.js'));
const results=[];
const metrics={};
const close=(actual,expected,tolerance,message)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message}: ${actual} vs ${expected}`);
function check(name,fn){const start=performance.now();fn();results.push({name,status:'passed',elapsedMs:+(performance.now()-start).toFixed(2)});console.log(`PASS ${name}`);}
function fixture(notes,{sampleRate=22050,duration,noise=0,seed=6317}={}){
  duration=duration??Math.max(1,...notes.map(n=>n.start+n.duration))+.2;
  const samples=new Float32Array(Math.ceil(duration*sampleRate));
  let random=seed>>>0;
  if(noise)for(let i=0;i<samples.length;i++){random=(1664525*random+1013904223)>>>0;samples[i]=(random/4294967296*2-1)*noise;}
  for(const note of notes){
    const frequency=440*2**((note.midi-69)/12),harmonics=note.harmonics||[1,.55,.27],amplitude=note.amplitude??.3;
    for(let i=Math.floor(note.start*sampleRate);i<Math.min(samples.length,Math.ceil((note.start+note.duration)*sampleRate));i++){
      const t=i/sampleRate-note.start;if(t<0)continue;
      const envelope=Math.min(1,t/.006,(note.duration-t)/.018)*Math.exp(-(note.decay??1.5)*t);
      let value=0;for(let h=0;h<harmonics.length;h++)value+=harmonics[h]*Math.sin(2*Math.PI*frequency*(h+1)*t+.17*h);
      samples[i]+=value*envelope*amplitude;
    }
  }
  return {samples,sampleRate,notes,duration:samples.length/sampleRate};
}
function runFixture(f,options={}){return Analyzer.analyze(f.samples,f.sampleRate,{mode:'bass',...options});}
function matchNotes(result,notes){
  assert.equal(result.events.length,notes.length,'detected note count');
  result.events.forEach((event,i)=>{assert.equal(event.midi,notes[i].midi,`pitch ${i}`);close(event.start,notes[i].start,.065,`onset ${i}`);close(event.end,notes[i].start+notes[i].duration,.09,`release ${i}`);assert.ok(event.confidence>0&&event.confidence<=1);});
}
function validateScore(score,allowedPitches){
  const barBeats=score.meter[0]*4/score.meter[1],durations=[4,3,2,1.5,1,.75,.5,.25];
  assert.ok(score.measures.length>0&&score.measures.length<=500);
  const sourcePitchSet=new Set(allowedPitches);
  for(const level of ['beginner','intermediate','advanced']){
    let noteCount=0;
    for(const [index,measure] of score.measures.entries()){
      assert.equal(measure.index,index+1);assert.deepEqual(measure.chords,[]);
      const notes=measure.notes[level];assert.ok(notes.length>0&&notes.length<=64);let cursor=0;
      for(const note of notes){
        close(note.beat,cursor,1e-8,'continuous bar coverage');assert.ok(durations.includes(note.duration));
        assert.ok(note.type==='note'||note.type==='rest');cursor+=note.duration;
        if(note.type==='note'){
          noteCount++;assert.ok(sourcePitchSet.has(note.midi),'no invented or transposed pitches');
          assert.ok(Number.isInteger(note.string)&&note.string>=0&&note.string<score.tuning.length);
          assert.ok(Number.isInteger(note.fret)&&note.fret>=0&&note.fret<=24);
          assert.equal(note.midi,score.tuning[note.string]+note.fret);
        }
      }
      close(cursor,barBeats,1e-8,'bar total');
    }
    assert.equal(score.levels[level].noteCount,noteCount);
  }
  assert.equal(score.sections[0].startBar,1);
  assert.equal(score.sections.at(-1).endBar,score.measures.length);
}
let chromaticAnalysis,chromaticFixture;
check('Original 28-semitone E1–G3 fixture, with real silence gaps',()=>{
  const notes=Array.from({length:28},(_,i)=>({midi:28+i,start:.213+i*.637,duration:.443}));
  chromaticFixture=fixture(notes);chromaticAnalysis=runFixture(chromaticFixture);matchNotes(chromaticAnalysis,notes);
  metrics.isolatedChromatic={expectedNotes:28,detectedNotes:chromaticAnalysis.events.length,matchingPitches:28,maxOnsetErrorSeconds:Math.max(...notes.map((n,i)=>Math.abs(n.start-chromaticAnalysis.events[i].start)))};
});
check('Independent descending pitches, bright overtones, 48 kHz input',()=>{
  const notes=[52,45,37,49,28,40,33].map((midi,i)=>({midi,start:.3+i*.58,duration:.4,harmonics:[.3,1,.42,.18]}));
  matchNotes(runFixture(fixture(notes,{sampleRate:48000})),notes);
});
check('Pure sine fundamentals at 44.1 kHz',()=>{
  const notes=[31,38,43,50,55].map((midi,i)=>({midi,start:.24+i*.7,duration:.48,harmonics:[1]}));
  matchNotes(runFixture(fixture(notes,{sampleRate:44100})),notes);
});
check('Repeated notes retain independent attacks and gaps',()=>{
  const notes=Array.from({length:12},(_,i)=>({midi:33,start:.2+i*.5,duration:.38}));
  const a=runFixture(fixture(notes));matchNotes(a,notes);
  const s=Analyzer.compose(a,{bpm:120,firstDownbeat:.2});
  const starts=s.measures.flatMap(m=>m.notes.advanced.filter(n=>n.type==='note'&&!n.tieFromPrevious));
  assert.equal(starts.length,12);
});
check('Silence produces no fabricated notes and cannot create a score',()=>{
  const a=Analyzer.analyze(new Float32Array(4000*3),4000,{mode:'mixed'});
  assert.equal(a.events.length,0);assert.equal(a.diagnostics.silent,true);
  assert.throws(()=>Analyzer.compose(a),/찾지 못/);
});
check('Seeded broadband noise is rejected in mixed mode',()=>{
  const a=runFixture(fixture([],{duration:5,noise:.3}),{mode:'mixed'});
  assert.equal(a.events.length,0);metrics.noise={seconds:5,detectedEvents:a.events.length};
});
check('Short descending kick transients remain rests in mixed mode',()=>{
  const sampleRate=16000,samples=new Float32Array(sampleRate*4);
  for(let hit=0;hit<6;hit++){
    const start=.2+hit*.5;
    for(let i=0;i<sampleRate*.16;i++){
      const t=i/sampleRate,phase=2*Math.PI*(105*t-220*t*t);
      samples[Math.floor(start*sampleRate)+i]=.65*Math.sin(phase)*Math.min(1,t/.002)*Math.exp(-22*t);
    }
  }
  const a=Analyzer.analyze(samples,sampleRate,{mode:'mixed'});
  assert.equal(a.events.length,0);metrics.percussiveTransient={hits:6,detectedEvents:a.events.length};
});
check('Mixed-mode synthetic bass, high melody, and noise retain audible bass events',()=>{
  const bass=[28,33,35,38,31,40,43,35].map((midi,i)=>({midi,start:.2+i*.6,duration:.42}));
  const melody=bass.map((note,i)=>({...note,midi:[72,76,79,74][i%4],amplitude:.08,harmonics:[1,.25]}));
  const a=runFixture(fixture([...bass,...melody],{noise:.008}),{mode:'mixed'});
  const matching=bass.filter(note=>a.events.some(event=>event.midi===note.midi&&Math.abs(event.start-note.start)<.1)).length;
  assert.ok(matching>=6,`only ${matching} matching bass attacks`);
  assert.ok(a.diagnostics.warnings.some(w=>w.includes('합주')));
  metrics.syntheticMixed={expectedBassNotes:bass.length,matchingBassAttacks:matching,detectedEvents:a.events.length,scope:'One synthetic interference fixture; not a real-song accuracy estimate.'};
});
check('A loud isolated kick does not erase later quiet bass notes on 4/5/6 strings',()=>{
  const rows=[];
  for(const stringCount of [4,5,6])for(const amplitude of [.004,.012]){
    const pitches=stringCount===4?[28,33,38,40,43]:[23,28,35,40,45];
    const notes=pitches.map((midi,i)=>({midi,start:.8+i*.9,duration:.65,amplitude,harmonics:[1,.3],decay:0}));
    const f=fixture(notes,{sampleRate:16000,duration:6});
    for(let i=0;i<f.sampleRate*.12;i++){
      const t=i/f.sampleRate;
      f.samples[Math.round(.2*f.sampleRate)+i]+=.9*Math.sin(2*Math.PI*(110*t-240*t*t))*Math.exp(-25*t);
    }
    const a=runFixture(f,{mode:'mixed',stringCount});
    matchNotes(a,notes);
    assert(a.diagnostics.analysisLevelRms<a.diagnostics.peakLowBandRms*.25,'An isolated peak must not set the whole-song signal gate');
    rows.push({stringCount,amplitude,expectedNotes:notes.length,detectedNotes:a.events.length});
  }
  metrics.loudIntroQuietBass={rows,scope:'Six deterministic amplitude/transient fixtures, not a real-song transcription accuracy estimate.'};
});
check('Quiet repeated attacks after a loud intro remain distinct notes',()=>{
  const notes=Array.from({length:8},(_,i)=>({midi:33,start:.8+i*.35,duration:.27,amplitude:.008,decay:1,harmonics:[1,.4,.2]}));
  const f=fixture(notes,{sampleRate:22050,duration:4});
  for(let i=0;i<f.sampleRate*.08;i++){
    const t=i/f.sampleRate;
    f.samples[Math.round(.2*f.sampleRate)+i]+=.8*Math.sin(2*Math.PI*(120*t-400*t*t))*Math.exp(-35*t);
  }
  const a=runFixture(f,{mode:'mixed'});matchNotes(a,notes);
  const s=Analyzer.compose(a,{bpm:120,firstDownbeat:.8});
  assert.equal(s.measures.flatMap(m=>m.notes.advanced).filter(n=>n.type==='note'&&!n.tieFromPrevious).length,notes.length);
});
check('Diagnostics distinguish measured periodicity from manual beat settings',()=>{
  const f=fixture([28,33,38,35].map((midi,i)=>({midi,start:.2+i*.5,duration:.35})));
  const automatic=runFixture(f),manual=runFixture(f,{bpm:111,firstDownbeat:0});
  assert.equal(automatic.diagnostics.bpmSource,'estimated');
  assert.equal(automatic.diagnostics.downbeatSource,'first_detected_attack');
  assert.equal(manual.diagnostics.bpmSource,'manual');
  assert.equal(manual.diagnostics.downbeatSource,'manual');
  assert(automatic.diagnostics.warnings.some(w=>w.includes('처음 감지')));
  assert(!manual.diagnostics.warnings.some(w=>w.includes('처음 감지')||w.includes('BPM은 자동')));
  for(const a of [automatic,manual]){
    assert(a.diagnostics.activeLowBandFrames<=a.diagnostics.analyzedFrames);
    assert(a.diagnostics.unpitchedActiveFrameRatio>=0&&a.diagnostics.unpitchedActiveFrameRatio<=1);
    assert(a.diagnostics.lowBandGateRms>=1e-5);
    assert(!('accuracy' in a.diagnostics));
  }
});
check('Higher and lower instruments are not folded into playable octaves',()=>{
  for(const harmonics of [[1],[1,.55,.27]]){
    // The expanded 24-fret four-string range now legitimately includes C4–G4.
    const notes=[20,24,68,72,76,84].map((midi,i)=>({midi,start:.2+i*.7,duration:.5,harmonics}));
    const a=runFixture(fixture(notes));
    assert.deepEqual(a.events,[],`out-of-register false positives: ${JSON.stringify(a.events)}`);
  }
});
check('Constant-tempo quarter-note pulse and editable metadata',()=>{
  for(const bpm of [90,120,150]){
    const notes=Array.from({length:20},(_,i)=>({midi:[28,33,35,38][i%4],start:.26+i*60/bpm,duration:60/bpm*.68}));
    const a=runFixture(fixture(notes));close(a.bpm,bpm,2.5,'estimated BPM');
    assert.ok(a.tempoConfidence>=0&&a.tempoConfidence<=1);
    const manual=runFixture(fixture(notes),{bpm:111,firstDownbeat:.1,meter:[6,8]});
    assert.equal(manual.bpm,111);assert.equal(manual.firstDownbeat,.1);assert.deepEqual(manual.meter,[6,8]);
  }
});
check('3/4, 4/4, 6/8, and 7/8 scores tile every bar with real notes and rests',()=>{
  for(const meter of [[3,4],[4,4],[6,8],[7,8]]){
    const score=Analyzer.compose(chromaticAnalysis,{bpm:120,firstDownbeat:0,meter,title:'검증 음원',videoId:'abcdefghijk'});
    validateScore(score,chromaticAnalysis.events.map(e=>e.midi));
    assert.equal(score.title,'검증 음원');assert.equal(score.videoId,'abcdefghijk');
    assert.ok(score.measures.some(m=>m.notes.advanced.some(n=>n.type==='rest')));
    assert.equal(score.kind,'automatic_low_register_draft');
    assert.equal(score.referenceDuration,chromaticAnalysis.duration);
  }
});
check('Lowest playable note survives meter changes at both file edges',()=>{
  for(const strings of [4,5,6]){
    const lowest=strings===4?28:23;
    const events=[[0,.36,lowest],[.69,1.04,lowest+7],[2.19,2.62,lowest]];
    const raw={duration:2.62,events:events.map(([start,end,midi])=>({start,end,midi,confidence:.96}))};
    for(const meter of [[3,4],[4,4],[6,8],[7,8]]){
      const score=Analyzer.compose(raw,{bpm:109,firstDownbeat:0,meter,stringCount:strings,rhythmGrid:'straight'});
      validateScore(score,[lowest,lowest+7]);
      const notes=score.measures.flatMap(m=>m.notes.advanced).filter(n=>n.type==='note');
      assert.equal(score.tuning.length,strings);
      for(const note of [notes[0],notes.at(-1)]){
        assert.equal(note.midi,lowest);
        assert.equal(note.fret,0);
      }
    }
  }
});
check('Coarse difficulty levels omit fast detail without inventing pitches',()=>{
  const events=Array.from({length:24},(_,i)=>({start:.2+i*.125,end:.2+i*.125+.105,midi:[28,31,33,38][i%4],confidence:.94,velocity:.7}));
  const score=Analyzer.compose({events,duration:3.4,bpm:120,firstDownbeat:.2,meter:[4,4]});
  validateScore(score,events.map(e=>e.midi));
  assert.ok(score.levels.beginner.noteCount>0);
  assert.ok(score.levels.beginner.noteCount<score.levels.intermediate.noteCount);
  assert.ok(score.levels.intermediate.noteCount<score.levels.advanced.noteCount);
  metrics.difficultyNoteCounts=Object.fromEntries(Object.entries(score.levels).map(([key,value])=>[key,value.noteCount]));
});
check('Sustained notes tie across duration and bar boundaries',()=>{
  const score=Analyzer.compose({events:[{start:0,end:5.5,midi:33,confidence:.95}],duration:6,bpm:120,firstDownbeat:0,meter:[4,4]});
  validateScore(score,[33]);
  for(const level of ['beginner','intermediate','advanced']){
    assert.equal(score.measures[0].notes[level][0].tieToNext,true);
    assert.equal(score.measures[1].notes[level][0].tieFromPrevious,true);
    assert.equal(score.measures[1].notes[level][0].tieToNext,true);
    assert.equal(score.measures[2].notes[level][0].tieFromPrevious,true);
    const notes=score.measures.flatMap(m=>m.notes[level]);
    assert.equal(notes[0].tieFromPrevious,undefined);
    assert.equal(notes.filter(n=>n.type==='note').at(-1).tieToNext,undefined);
  }
});
check('Out-of-range events are omitted, metadata remains an explicit DSP draft',()=>{
  const score=Analyzer.compose({events:[{start:0,end:1,midi:24,confidence:.98},{start:1,end:2,midi:33,confidence:.88}],duration:3,bpm:120,firstDownbeat:0,meter:[4,4]});
  validateScore(score,[33]);assert.equal(score.analysis.detectedEvents,1);
  assert.ok(score.measures.some(m=>m.tip));
  assert.match(chromaticAnalysis.provenance.confidenceMeaning,/정확도.*아닙니다/);
  assert.ok(!('accuracy' in chromaticAnalysis.diagnostics));
  assert.equal(chromaticAnalysis.diagnostics.detectedEvents,chromaticAnalysis.events.length);
});
check('Validation rejects invalid input, too-long audio, invalid meter, and >500 bars',()=>{
  assert.throws(()=>Analyzer.analyze(null,44100),/샘플/);
  assert.throws(()=>Analyzer.analyze(new Float32Array(1),44100),/짧/);
  assert.throws(()=>Analyzer.analyze(new Float32Array(1000),0),/속도/);
  assert.throws(()=>Analyzer.analyze(new Float32Array(4000*481),4000),/8분/);
  assert.throws(()=>Analyzer.compose(chromaticAnalysis,{meter:[4,16]}),/박자/);
  assert.throws(()=>Analyzer.compose(chromaticAnalysis,{firstDownbeat:1000}),/첫 마디/);
  assert.throws(()=>Analyzer.compose({events:[{start:0,end:1,midi:28}],duration:480,bpm:240,firstDownbeat:0,meter:[2,8]}),/500마디/);
});
check('Worker sends actual progress, analysis, and score; errors stay structured',()=>{
  const messages=[],context={Float32Array,console,postMessage:message=>messages.push(message)};
  context.self=context;context.globalThis=context;
  const sandbox=vm.createContext(context);
  context.importScripts=filename=>vm.runInContext(fs.readFileSync(path.join(root,'dist',filename.split('?')[0]),'utf8'),sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'dist/audio-analysis-worker.js'),'utf8'),sandbox);
  const f=fixture([{midi:38,start:.2,duration:.5},{midi:43,start:1,duration:.5}]);
  context.onmessage({data:{id:7,type:'analyze',samples:f.samples,sampleRate:f.sampleRate,options:{mode:'bass',bpm:120}}});
  const result=messages.find(m=>m.type==='result');assert.ok(result,JSON.stringify(messages));
  assert.equal(result.id,7);assert.equal(result.analysis.events.length,2);assert.equal(result.score.kind,'automatic_low_register_draft');
  assert.ok(messages.some(m=>m.type==='progress'&&m.progress===1));
  context.onmessage({data:{id:8,type:'analyze',samples:new Float32Array(4),sampleRate:4000}});
  assert.ok(messages.some(m=>m.type==='error'&&m.id===8&&typeof m.message==='string'));
});
check('Thirty-second real-sample throughput check',()=>{
  const notes=Array.from({length:48},(_,i)=>({midi:[28,35,33,40,38,43][i%6],start:.2+i*.6,duration:.4}));
  const f=fixture(notes,{sampleRate:44100,duration:30});const started=performance.now();
  const a=runFixture(f);const elapsed=performance.now()-started;matchNotes(a,notes);
  metrics.throughput={inputSeconds:30,inputSampleRate:44100,elapsedMs:+elapsed.toFixed(2),events:a.events.length};
});
const report={
  engineVersion:Analyzer.version,
  generatedAt:new Date().toISOString(),
  status:'passed',
  scope:'Deterministic synthetic audio and score/worker contracts. This does not measure real-song transcription accuracy or isolate a bass instrument.',
  limitations:['Polyphonic music is experimental: vocals, piano, guitar, synthesizer, and kick can be confused with bass.','Tempo can be half/double and first downbeat is an attack estimate; both require human checking.','Techniques, swing, tuplets, changing tempo, and changing meter are not inferred; playing guidance is a suggestion or manual input.','confidence is normalized periodicity, not a probability of correct notes.','Standard 4/5/6-string tunings and frets 0–24 are supported; outside pitches are omitted without octave transposition.'],
  environment:{node:process.version,platform:process.platform,arch:process.arch},
  checks:results,metrics
};
const target=path.join(root,'analysis/audio-generator-validation.json');
fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(report,null,2)+'\n');
console.log(`\n${results.length} checks passed. Report: ${path.relative(root,target)}`);
