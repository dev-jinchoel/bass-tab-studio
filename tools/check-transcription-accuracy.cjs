'use strict';
// Deterministic audio-to-tab benchmark. All references come from the synthesis
// schedule. The tested analyzer never sees the pitch or timing of individual notes.
const assert = require('node:assert/strict');
const path = require('node:path');

const onsetTolerance = 0.05;
const frameSeconds = 0.01;
const tuningHz = midi => 440 * 2 ** ((midi - 69) / 12);
const ratio = (a, b) => b ? a / b : null;

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Slots are sixteenth notes, durations are the actual sounding time, including
// release. Adjacent same-pitch entries are separate physical attacks.
const phrases = {
  walking: [[0,3.5,28],[4,1.6,31],[6,1.9,33],[8,3.7,35],[12,2,38],[14,1.6,37],
    [16,3.9,33],[20,1.8,35],[22,1.75,38],[24,3.7,40],[29,2.3,35]],
  fiveString: [[0,3.7,23],[4,1.7,23],[6,1.85,23],[8,1.85,26],[10,1.9,28],
    [12,3.9,30],[16,2.8,35],[20,1.85,28],[22,1.85,28],[24,3.6,23],[30,1.6,35]],
  tight: [[0,1.95,33],[2,1.95,33],[4,1.95,33],[6,1.95,33],[8,1.95,35],[10,1.95,35],
    [12,1.95,38],[14,1.95,38],[16,1.95,40],[18,1.95,40],[20,1.95,38],[22,1.95,35],[28,2.7,33]],
  quick: [[0,1,35],[1,1,37],[2,1,38],[3,1,40],[4,3.7,42],[8,1,35],[9,1,33],[10,1,32],
    [11,1,31],[12,1.9,30],[14,1.85,33],[16,3.1,35],[22,1.5,37],[24,3.65,38],[29,2.2,40]],
  leaps: [[0,1.85,28],[2,1.7,40],[4,3.5,31],[8,1.95,33],[10,1.7,45],[12,3.7,35],
    [16,1.8,28],[18,1.8,40],[22,1.8,35],[24,3.4,38],[30,1.55,31]],
};
const cases = [
  {id:'dry-fingerstyle',phrase:'walking',rate:22050,bpm:112,mode:'bass',seed:7},
  {id:'low-B-weak-fundamental',phrase:'fiveString',rate:44100,bpm:108,mode:'bass',seed:19,thin:true},
  {id:'short-gap-replucks',phrase:'tight',rate:32000,bpm:116,mode:'bass',seed:37},
  {id:'fast-sixteenths',phrase:'quick',rate:22050,bpm:133,mode:'bass',seed:53},
  {id:'piano-drums-and-bass',phrase:'walking',rate:32000,bpm:106,mode:'mixed',seed:71,back:'keys'},
  {id:'ringing-guitar-and-bass',phrase:'leaps',rate:44100,bpm:121,mode:'mixed',seed:83,back:'ring'},
  {id:'dissonant-dense-mix',phrase:'fiveString',rate:24000,bpm:123,mode:'mixed',seed:97,back:'dense'},
  {id:'new-key-and-timbre',phrase:'tight',rate:22050,bpm:128,mode:'mixed',seed:109,back:'keys',transpose:2},
  {id:'silence',rate:22050,bpm:100,mode:'mixed',seed:113},
  {id:'drum-only-break',rate:22050,bpm:117,mode:'mixed',seed:127,back:'drums'},
  {id:'ringing-accompaniment-only',rate:24000,bpm:123,mode:'mixed',seed:137,back:'ring'},
];

function fixture(test) {
  const random = prng(test.seed);
  const rate = test.rate, beat = 60/test.bpm, origin = 0.35;
  const notes = (phrases[test.phrase] || []).map(([slot,length,midi]) => ({
    start: origin+slot*beat/4, end: origin+(slot+length)*beat/4,
    midi: midi+(test.transpose||0)
  }));
  const samples = new Float32Array(Math.ceil(rate*(origin+9*beat+0.3)));
  function mix(start, length, wave) {
    const left = Math.round(start*rate), count = Math.round(length*rate);
    for (let i=0; i<count && left+i<samples.length; i++) samples[left+i] += wave(i/rate);
  }
  for (const event of notes) {
    const length=event.end-event.start, f=tuningHz(event.midi);
    const pluck=0.15+0.15*random(), brightness=1.06+0.3*random(), velocity=0.19+0.10*random();
    const partials=Array.from({length:7},(_,i)=>{
      const h=i+1;
      return {
        freq:f*h*Math.sqrt(1+0.000065*h*h),
        gain:Math.sin(Math.PI*h*pluck)/Math.pow(h,brightness)*(test.thin && h===1 ? 0.16 : 1),
        decay:1.2+0.6*h,phase:random()*0.9
      };
    });
    mix(event.start,length,t=>{
      let tone=0;
      for(const p of partials) tone+=p.gain*Math.sin(2*Math.PI*p.freq*t+p.phase)*Math.exp(-p.decay*t);
      const attack=Math.min(1,t/0.009),release=Math.min(1,(length-t)/0.019);
      return velocity*attack*release*(tone+0.12*(2*random()-1)*Math.exp(-90*t));
    });
  }
  if (test.back) {
    const dense=test.back==='dense';
    for(let i=0;i<18;i++) {
      const start=origin+i*beat/2;
      if(i%4===0 || i%4===3) mix(start,0.18,t=>{
        const phase=2*Math.PI*(42*t+63*(1-Math.exp(-24*t))/24);
        return (dense?0.53:0.31)*Math.sin(phase)*Math.exp(-29*t)*Math.min(1,t/.003);
      });
      mix(start,i%4===2?0.12:0.046,t=>{
        const gain=i%4===2 ? 0.14 : 0.043;
        return gain*(2*random()-1)*Math.exp(-(i%4===2?36:85)*t)*Math.min(1,t/.0015);
      });
    }
    if(test.back!=='drums') {
      const voices=test.back==='keys'?[59,64,67]:test.back==='ring'?[50,57,61]:[46,53,59];
      for(let i=0;i<5;i++) for(let voice=0;voice<voices.length;voice++) {
        const start=origin+i*(test.back==='keys'?1.75:2)*beat+voice*0.013;
        const length=(dense?2.5:2.1)*beat, f=tuningHz(voices[voice]+[0,2,-1,3,0][i]);
        const gain=(dense?0.093:test.back==='ring'?0.059:0.041)*(0.85+random()*.3);
        mix(start,length,t=>{
          const tone=Math.sin(2*Math.PI*f*t)+0.38*Math.sin(4*Math.PI*f*t+0.41)
            +0.16*Math.sin(6*Math.PI*f*t+0.9);
          return gain*tone*Math.exp(-(dense?1.9:2.6)*t)*Math.min(1,t/.012,(length-t)/.035);
        });
      }
    }
  }
  return {samples,rate,notes,origin};
}

// For each exact MIDI pitch both sequences are sorted. Taking the earliest
// feasible match gives maximum one-to-one cardinality within the onset window.
function matches(notes,predictions,ignorePitch=false) {
  const pairs=[];
  const keys=ignorePitch?[null]:Array.from(new Set(notes.map(e=>e.midi)));
  for(const key of keys) {
    const expected=ignorePitch?notes:notes.filter(e=>e.midi===key);
    const found=ignorePitch?predictions:predictions.filter(e=>e.midi===key);
    let i=0,j=0;
    while(i<expected.length && j<found.length) {
      const a=expected[i],b=found[j], delta=b.start-a.start;
      if(delta < -onsetTolerance-1e-9) j++;
      else if(delta > onsetTolerance+1e-9) i++;
      else {pairs.push([a,b]);i++;j++;}
    }
  }
  return pairs;
}

function evaluate(reference,events,duration) {
  const found=events.slice().sort((a,b)=>a.start-b.start);
  const pairs=matches(reference,found);
  const counts={
    reference:reference.length,detected:found.length,correctNotes:pairs.length,
    correctAttacks:matches(reference,found,true).length,correctOffsets:0,
    pitchedFrames:0,correctPitchFrames:0,restFrames:0,falseVoicedRestFrames:0
  };
  for(const [a,b] of pairs) if(Math.abs(a.end-b.end)<=Math.max(0.05,(a.end-a.start)*.2)) counts.correctOffsets++;
  let ri=0,pi=0;
  for(let i=0;(i+.5)*frameSeconds<duration;i++) {
    const t=(i+.5)*frameSeconds;
    while(ri<reference.length && reference[ri].end<=t)ri++;
    while(pi<found.length && found[pi].end<=t)pi++;
    const truth=reference[ri]?.start<=t?reference[ri]:null;
    const guess=found[pi]?.start<=t?found[pi]:null;
    if(truth){counts.pitchedFrames++;if(guess?.midi===truth.midi)counts.correctPitchFrames++;}
    else{counts.restFrames++;if(guess)counts.falseVoicedRestFrames++;}
  }
  return counts;
}
function summarize(c) {
  return {
    ...c,
    noteF1:ratio(2*c.correctNotes,c.reference+c.detected),
    notePrecision:ratio(c.correctNotes,c.detected),noteRecall:ratio(c.correctNotes,c.reference),
    onsetF1:ratio(2*c.correctAttacks,c.reference+c.detected),
    noteWithOffsetF1:ratio(2*c.correctOffsets,c.reference+c.detected),
    pitchedFrameAccuracy:ratio(c.correctPitchFrames,c.pitchedFrames),
    restFalseVoicedRate:ratio(c.falseVoicedRestFrames,c.restFrames)
  };
}
function scoreEvents(score) {
  const beatSeconds=60/score.bpm;
  const notes=[];
  for(let i=0;i<score.measures.length;i++) for(const n of score.measures[i].notes.advanced){
    if(n.type==='rest')continue;
    const start=score.firstDownbeat+(4*i+n.beat)*beatSeconds;
    const end=start+n.duration*beatSeconds, prev=notes.at(-1);
    if(n.tieFromPrevious && prev && prev.midi===n.midi && Math.abs(prev.end-start)<.0001)prev.end=end;
    else notes.push({start,end,midi:n.midi});
  }
  return notes;
}
function aggregate(rows,key) {
  const sum={};
  for(const row of rows) for(const [field,value] of Object.entries(row[key])) sum[field]=(sum[field]||0)+value;
  return summarize(sum);
}
module.exports = { evaluate, summarize, aggregate, scoreEvents };

// Quiet keyboard left hand under a bright, sustained chord, with no bass guitar.
function checkKeyboardOnly(analyzer){
  const rate=24000;
  for(const pianoGain of [.07,.12]){
    const samples=new Float32Array(3*rate);
    [44,47,49,44].forEach((midi,n)=>{
      const frequency=tuningHz(midi),start=Math.round((.15+.55*n)*rate);
      for(let i=0;i<.4*rate;i++){
        const t=i/rate,phase=2*Math.PI*t;
        const envelope=Math.min(1,t/.012)*Math.exp(-3.5*t)*Math.min(1,(.4-t)/.02);
        const piano=Math.sin(frequency*phase)+.4*Math.sin(2*frequency*phase)+.27*Math.sin(3*frequency*phase);
        const chord=.34*Math.sin((303+.87*n)*phase)+.25*Math.sin(490*phase)+.19*Math.sin((389+1.3*n)*phase);
        samples[start+i]=envelope*(pianoGain*piano+chord);
      }
    });
    assert.equal(analyzer.analyze(samples,rate,{mode:'mixed',stringCount:5}).events.length,0,
      'Weak keyboard partials under a bright chord must not become bass notes.');
  }
}
function run() {
  const analyzer = require(process.argv[2] ? path.resolve(process.argv[2]) : '../dist/audio-analysis.js');
  checkKeyboardOnly(analyzer);
  const rows=[];
  for(const test of cases) {
    const {samples,rate,notes,origin}=fixture(test);
    const analysis=analyzer.analyze(samples,rate,{stringCount:5,mode:test.mode});
    const duration=samples.length/rate;
    const raw=evaluate(notes,analysis.events,duration);
    const score=analysis.events.length?analyzer.compose(analysis,{stringCount:5,bpm:test.bpm,firstDownbeat:origin}):null;
    const tab=evaluate(notes,score?scoreEvents(score):[],duration);
    rows.push({id:test.id,mode:test.mode,raw,tab});
  }
  const output={
    scope:'Deterministic synthetic signals with programmed reference notes; no estimate of accuracy for commercial recordings.',
    method:'Raw detected audio events and advanced rendered score scored separately. The rendered score uses the known tempo and origin to isolate note quantization.',
    onsetToleranceMs:onsetTolerance*1000,frameMs:frameSeconds*1000,
    overall:{raw:aggregate(rows,'raw'),tab:aggregate(rows,'tab')},
    byCase:rows.map(r=>({id:r.id,mode:r.mode,raw:summarize(r.raw),tab:summarize(r.tab)}))
  };
  console.log(JSON.stringify(output,null,2));
  assert.equal(rows.find(r=>r.id==='silence').raw.detected,0,'Silence must not produce notes.');
  assert.ok(output.overall.raw.noteF1>=.79,'Programmed mixed and isolated note detection regressed.');
  assert.ok(output.overall.tab.noteF1>=.82,'Rendered advanced rhythm or pitch regressed.');
  for(const id of ['drum-only-break','ringing-accompaniment-only']){
    assert.equal(rows.find(r=>r.id===id).raw.detected,0,'Unpitched or accompaniment-only control gained false notes.');
  }
  const clean=rows.find(r=>r.id==='dry-fingerstyle');
  assert.ok(summarize(clean.raw).noteF1>=.8,'Dry bass transcription regressed.');
}

if (require.main===module) run();
