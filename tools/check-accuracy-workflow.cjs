'use strict';
const assert=require('node:assert/strict');
const {harness}=require('./check-song-mix.cjs');
const analyzer=require('../dist/audio-analysis.js');

async function checkRhythm(){
  const player=harness().window.BassPractice;
  for(const [division,expected] of [[3,'triplet'],[4,'straight']]){
    const beat=.5, subdivision=beat/division;
    const events=Array.from({length:division*12},(_,i)=>({start:.2+i*subdivision,end:.2+(i+.94)*subdivision,midi:[30,35,38,40][i%4],confidence:.98}));
    const data={events,duration:6.2,bpm:120,firstDownbeat:.2,meter:[4,4],stringCount:5};
    const score=analyzer.compose(data,{rhythmGrid:'auto'});await player.loadScore(score,{level:'advanced'});
    assert.equal(score.analysis.rhythmGrid,expected);
    assert.equal(score.measures.length,3);
    const notes=player.getScore().measures.flatMap(m=>m.notes.advanced.filter(n=>n.type==='note'));
    assert.equal(notes.length,events.length);
    for(let i=0;i<notes.length;i++){
      const n=notes[i];
      assert.equal(n.midi,events[i].midi);assert.ok(Math.abs(n.duration-1/division)<1e-6);
      assert.ok(Math.abs(n.sourceStart-events[i].start)<=.00051);
      if(division===3)assert.equal(n.tuplet,3);
    }
    assert.ok(player.midiBytes().byteLength>100);
    assert.throws(()=>analyzer.compose(data,{meter:[7,8],rhythmGrid:'triplet'}),/4분음표/);
  }
}
function checkTiming(){
  const rate=11025,bpm=137,beat=60/bpm,duration=28,pcm=new Float32Array(rate*duration);
  for(let start=.21;start<duration-.05;start+=beat)for(let i=0;i<rate*.045;i++)pcm[Math.round(start*rate)+i]=.4*Math.exp(-i/85)*Math.sin(i*.5);
  const timing=analyzer.timeReference(pcm,rate);
  assert.ok(Math.abs(timing.tempo.bpm-bpm)<.45,'tempo must not drift after a long run');
  assert.ok(Math.abs(timing.first-.21)<.022);
  const delayed=new Float32Array(rate*8);
  for(let i=0;i<rate*.8;i++)delayed[Math.round(rate*5.25)+i]=.4*Math.sin(2*Math.PI*55*i/rate);
  const a=analyzer.analyze(delayed,rate,{mode:'bass',bpm:120});
  assert.equal(a.diagnostics.downbeatSource,'projected_intro');
  const score=analyzer.compose(a);
  assert.equal(score.measures.find(m=>m.notes.advanced.some(n=>n.type==='note')).index,3);
}
function checkStereoInput(){
  const rate=22050,pcm=new Float32Array(rate*6),right=new Float32Array(pcm.length),quiet=new Float32Array(pcm.length);
  const pitches=[28,31,33,35,38,36,33,28];
  pitches.forEach((midi,index)=>{
    const start=rate+Math.round(index*.5*rate),frequency=440*2**((midi-69)/12);
    for(let i=0;i<.36*rate;i++){
      const wave=.44*Math.min(1,i/95)*Math.exp(-i/(rate*.32))*Math.sin(2*Math.PI*frequency*i/rate);
      pcm[start+i]=wave;right[start+i]=-wave;
    }
  });
  assert.equal(analyzer.preferredBassChannel(pcm,pcm,rate),null);
  assert.equal(analyzer.preferredBassChannel(quiet,quiet,rate),null);
  assert.equal(analyzer.preferredBassChannel(quiet,pcm,rate),1);
  const isolated=analyzer.preferredBassChannel(pcm,right,rate);
  assert.ok(isolated===0||isolated===1);
  assert.deepEqual(analyzer.analyze([pcm,right][isolated],rate,{mode:'bass',bpm:120}).events.map(e=>e.midi),pitches);
  // A different treble part in each speaker should not mask opposite bass polarity.
  for(let i=0;i<pcm.length;i++){
    pcm[i]+=.21*Math.sin(2*Math.PI*1571*i/rate);
    right[i]+=.21*Math.sin(2*Math.PI*2197*i/rate);
  }
  assert.notEqual(analyzer.preferredBassChannel(pcm,right,rate),null);
}
checkRhythm().then(checkTiming).then(checkStereoInput).then(()=>console.log('Straight and triplet notation, MIDI, raw attack time, tempo drift and delayed entrances passed.')).catch(e=>{console.error(e);process.exitCode=1;});
