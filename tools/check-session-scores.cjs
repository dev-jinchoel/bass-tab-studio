'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {harness} = require('./check-song-mix.cjs');
const analyzer = require('../dist/audio-analysis.js');
const dist = path.join(__dirname, '..', 'dist');
const context = {window:{}};
vm.runInNewContext(fs.readFileSync(path.join(dist, 'studio-catalog.js'),'utf8'),context);
async function checkCatalog(){
  const h=harness(), player=h.window.BassPractice;
  for(const song of Object.values(context.window.BassRepertoire)){
    const project=JSON.parse(fs.readFileSync(path.join(dist,song.file),'utf8'));
    assert.equal(project.score.videoId,song.videoId);
    await player.loadScore(project.score,{playback:project.playback});
    assert.equal(player.getState().level,'advanced');
    assert.equal(player.getScore().title,song.title);
    const measure=project.score.measures;
    for(const bar of measure){
      player.seekBar(bar.index);
      assert.equal(player.getState().currentBar,bar.index,'seek must select the requested measure');
    }
    for(const level of ['beginner','intermediate','advanced']){
      assert.ok(measure.some(m=>m.notes[level].some(note=>note.type==='note')));
      for(const m of measure)for(const note of m.notes[level]){
        if(note.type==='note')assert.equal(note.midi,project.score.tuning[note.string]+note.fret);
      }
    }
    assert.ok(player.midiBytes().length>100);
    console.log(song.title,measure.length+' bars',project.analysis.events.length+' detected attacks');
  }
}
// An independent simultaneous upper-register accompaniment over eight known bass notes.
function checkOverlappingPitches(){
  const pitches=[28,31,33,35,36,38,40,42],rate=16000;
  const pcm=new Float32Array(Math.ceil(pitches.length*.6*rate));
  const hz=midi=>440*2**((midi-69)/12);
  for(let i=0;i<pcm.length;i++){
    const index=Math.min(pitches.length-1,Math.floor(i/(rate*.6)));
    const t=i/rate-index*.6, bass=2*Math.PI*hz(pitches[index])*t;
    const upper=2*Math.PI*hz([62,67,64][index%3])*t;
    const gain=Math.max(0,Math.min(1,t/.008,(.52-t)/.025));
    pcm[i]=gain*(.45*(Math.sin(bass)+.28*Math.sin(2*bass))+.75*Math.sin(upper)+.4*Math.sin(2*Math.PI*hz(71)*t));
  }
  const analysis=analyzer.analyze(pcm,rate,{mode:'mixed',stringCount:5});
  assert.deepEqual(analysis.events.map(e=>e.midi),pitches);
  pitches.forEach((_,i)=>assert.ok(Math.abs(analysis.events[i].start-.6*i)<.075));
  console.log('8/8 known pitches in the overlapping-accompaniment fixture');
}
checkCatalog().then(checkOverlappingPitches).catch(error=>{console.error(error);process.exitCode=1;});
