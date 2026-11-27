// Real player/engraver contracts for 4/5/6 strings and suggested physical guides.
// DOM/audio are deterministic doubles; these checks do not claim human listening.
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const root=path.join(__dirname,'../dist'),levels=['beginner','intermediate','advanced'];
const elements=new Map();
class Element {
  constructor(id=''){Object.assign(this,{id,value:'',checked:true,dataset:{},attrs:{},listeners:{},hidden:false,textContent:'',innerHTML:'',paused:true,currentTime:0,readyState:4});this.style={setProperty(){}};this.classList={add(){},remove(){},toggle(){}};}
  addEventListener(name,fn){this.listeners[name]=fn;}setAttribute(k,v){this.attrs[k]=v;}removeAttribute(k){delete this.attrs[k];if(k==='src')delete this.src;}
  appendChild(child){if(child.id)elements.set(child.id,child);}querySelector(){return null;}
  getBoundingClientRect(){return {top:240,bottom:440,left:20,right:650};}scrollIntoView(){}focus(){}load(){}pause(){this.paused=true;}async play(){this.paused=false;}
}
const el=id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);};
const tabs=levels.map(level=>{const tab=new Element();tab.dataset.level=level;return tab;});
const document={getElementById:el,createElement:()=>new Element(),querySelectorAll:selector=>selector==='[data-level]'?tabs:[],querySelector:()=>null,
  body:{dataset:{},classList:{toggle(){}}},addEventListener(){},head:{appendChild(){}},documentElement:{}};
const window={innerHeight:900,innerWidth:1100,addEventListener(){}};
const context={window,document,localStorage:{getItem:()=>null,setItem(){}},location:{origin:'https://example.invalid'},setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},URL:{createObjectURL:()=>`blob:test`,revokeObjectURL(){}},Blob,console,Math,Uint8Array,Float32Array};
vm.createContext(context);
el('techniqueGuide').innerHTML='<h2>운지 안내</h2><div class="technique-grid">왼손·오른손·이동 설명</div>';
const originalLegend=el('techniqueGuide').innerHTML;
vm.runInContext(fs.readFileSync(path.join(root,'bass-instruments.js'),'utf8'),context);
window.BassInstruments=context.BassInstruments;
vm.runInContext(fs.readFileSync(path.join(root,'score-data.js'),'utf8'),context);
const originalPositions=JSON.stringify(window.BASS_SCORE.measures.map(m=>levels.map(l=>m.notes[l].map(n=>[n.type,n.midi,n.string,n.fret,n.beat,n.duration]))));
for(const file of ['full-score.js','app.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context,{filename:file});
const api=window.BassPractice,instruments=window.BassInstruments;
function score(count,bars=2,dense=false){
  const inst=instruments.instrument(count);
  return {title:`${count}현 확인 <script>`,bpm:120,firstDownbeat:0,meter:[4,4],tuning:[...inst.tuning],stringCount:count,kind:'automatic_low_register_draft',levels:{},
    playStyle:'slap',handSpan:'compact',physicalGuidance:{kind:'suggested_arrangement'},
    sections:[{startBar:1,endBar:bars,label:'6현 연습 <script>'}],measures:Array.from({length:bars},(_,i)=>({index:i+1,chords:[],notes:Object.fromEntries(levels.map(level=>[level,
      Array.from({length:dense?16:4},(_,j)=>{
        const high=i%2===1||dense,string=high?count-1:0,fret=high?24:0;
        return {type:'note',beat:j*(dense?.25:1),duration:dense?.25:1,string,fret,midi:inst.tuning[string]+fret,leftFinger:fret?4:0,handPosition:fret?22:0,rightHand:'T',technique:'slap',techniqueSource:'manual',edited:true,shift:high&&j===0,playabilityWarnings:high&&j===0?['큰 이동을 천천히 확인하세요.']:[]};
      })
    ]))}))};
}
function midiPitches(bytes){
  let p=22;const result=[];
  while(p<bytes.length){let v;do{v=bytes[p++];}while(v&128);const status=bytes[p++];if(status===0xff){const type=bytes[p++],length=bytes[p++];p+=length;if(type===0x2f)break;}else if((status&0xf0)===0xc0)p++;else{const pitch=bytes[p++],velocity=bytes[p++];if((status&0xf0)===0x90&&velocity)result.push(pitch);}}
  return result;
}
(async()=>{
  assert.equal(JSON.stringify(api.getScore().measures.map(m=>levels.map(l=>m.notes[l].map(n=>[n.type,n.midi,n.string,n.fret,n.beat,n.duration])))),originalPositions,'Initial sample guidance must retain all original note data');
  assert(api.getScore().measures.some(m=>m.notes.beginner.some(n=>n.leftFinger!==undefined)),'Initial sample receives recommended fingers');
  assert.equal(el('techniqueGuide').innerHTML,originalLegend,'Metadata updates must preserve the structured technique legend');
  for(const count of [4,5,6]){
    const input=score(count);await api.loadScore(input);
    const inst=instruments.instrument(count),current=api.getScore(),cards=el('score').innerHTML;
    assert.equal(current.tuning.length,count);assert.equal(current.maxFrets,24);assert.equal(el('songStringCount').textContent,count);
    assert.equal((cards.match(/data-tab-string=/g)||[]).length,count*2);assert(cards.includes(`data-left-finger="4"`));assert(cards.includes('data-right-hand="T"'));
    assert(el('printMeta').textContent.includes(`${count}현 베이스`));assert(el('tuningCaption').textContent.includes(inst.stringNames.join('–')));
    const exported=midiPitches(api.midiBytes());assert(exported.includes(inst.minMidi));assert(exported.includes(inst.maxMidi),'MIDI preserves highest actual pitch');
    api.seekBar(2);assert.equal((el('fretboard').innerHTML.match(/data-fretboard-string=/g)||[]).length,count);
    assert(el('fretboard').innerHTML.includes('17–24프렛'));assert(el('physicalGuide').innerHTML.includes('새끼손가락'));assert(el('physicalGuide').innerHTML.includes('엄지 슬랩'));assert(el('physicalGuide').innerHTML.includes('손 위치 이동'));
    assert.equal(current.measures[1].notes.beginner[0].leftFinger,4);assert.equal(current.measures[1].notes.beginner[0].techniqueSource,'manual');
    const rendered=window.BassFullScore.render(current,'advanced');assert.equal(rendered.measureCount,2);assert(!rendered.html.includes('<script>'));assert(rendered.html.includes(`${count}현 표준 튜닝`));
    assert.equal((rendered.html.match(/class="fs-line" data-tab-string=/g)||[]).length,rendered.systemCount*count);
    assert(rendered.html.includes('추천 운지:'));assert(rendered.html.includes('자동 판별이 아닙니다'));
    const clean=window.BassFullScore.render(current,'advanced',{showFingering:false});assert(!clean.html.includes('data-left-finger='));assert(!clean.html.includes('추천 운지:'));
  }
  const six=score(6);await api.loadScore(six);el('showFingeringToggle').listeners.change({target:{checked:false}});
  assert(!el('score').innerHTML.includes('data-left-finger='));assert(!el('fullScorePages').innerHTML.includes('data-left-finger='));
  assert.equal((el('score').innerHTML.match(/data-tab-string=/g)||[]).length,12,'Hiding guidance must retain all six strings');
  el('showFingeringToggle').listeners.change({target:{checked:true}});assert(el('score').innerHTML.includes('data-left-finger='));
  for(const corrupt of [s=>s.tuning[0]=24,s=>s.stringCount=5,s=>s.measures[0].notes.beginner[0].string=6,s=>s.measures[1].notes.beginner[0].fret=25,s=>s.measures[1].notes.beginner[0].leftFinger=0,s=>s.measures[0].notes.beginner[0].leftFinger=4,s=>s.measures[0].notes.beginner[0].rightHand='<script>',s=>s.measures[0].notes.beginner[0].technique='unknown']){
    const bad=score(6);corrupt(bad);assert.throws(()=>api.validateScore(bad));
  }
  const dense=score(6,40,true),sheet=window.BassFullScore.render(api.validateScore(dense),'advanced');
  assert.equal(sheet.measureCount,40);assert(sheet.pageCount>1);assert(!/NaN|undefined/.test(sheet.html));
  assert.equal((sheet.html.match(/data-full-bar=/g)||[]).length,40);
  const requiredGaps=[];for(const page of sheet.html.split('<article').slice(1)){
    const annotations=[...page.matchAll(/<text x="[^"]+" y="([\d.]+)" class="fs-finger"/g)].map(m=>Number(m[1]));assert(Math.max(...annotations)<1289,'Physical annotations stay above the footer');
  }
  const first=dense.measures[0].notes.advanced,layout=window.BassFullScore.measureLayout(first,110,834,4);
  for(let i=1;i<layout.xs.length;i++){const gap=layout.xs[i]-layout.xs[i-1];requiredGaps.push(gap);assert(gap>=27,'Dense two-digit frets remain legible');}
  const manual=api.validateScore(score(6));const before=manual.measures[1].notes.beginner[0];const keep=[before.midi,before.string,before.fret,before.leftFinger,before.handPosition,before.technique];
  await api.loadScore(manual);const after=api.getScore().measures[1].notes.beginner[0];assert.deepEqual([after.midi,after.string,after.fret,after.leftFinger,after.handPosition,after.technique],keep,'Loading stored manually set fingers must not rewrite them');
  const playback={source:'local',offsets:{youtube:-.35,local:1.25},tempo:90,level:'advanced'},file=new Blob(['fixture'],{type:'audio/wav'});
  await api.loadScore(score(6),{audioFile:file,source:'synth',playback});
  assert.equal(api.getState().source,'local','A usable saved source takes precedence over the fallback source');assert.equal(api.getState().offset,1.25);assert.equal(api.getState().tempo,90);assert.equal(api.getState().level,'advanced');assert.equal(el('localAudioPlayer').playbackRate,.75);
  assert.equal(JSON.stringify(api.getPlaybackSettings()),JSON.stringify(playback));
  const detachedSettings=api.getPlaybackSettings();detachedSettings.offsets.local=99;assert.equal(api.getPlaybackSettings().offsets.local,1.25,'Settings accessor returns an independent copy');
  await api.loadScore(score(4));assert.equal(api.getState().source,'synth');assert.equal(api.getState().tempo,120);assert.equal(api.getState().offset,0);assert.equal(api.getPlaybackSettings().offsets.local,0);
  await api.loadScore(score(6),{source:'synth',playback});assert.equal(api.getState().source,'synth','Missing saved local media falls back to synth');assert.equal(api.getState().offset,0);assert.equal(api.getPlaybackSettings().offsets.local,1.25);assert.equal(api.getPlaybackSettings().offsets.youtube,-.35);assert.equal(api.getState().tempo,90);
  el('localAudioInput').listeners.change({target:{files:[file]}});assert.equal(api.getState().source,'local');assert.equal(api.getState().offset,1.25,'Reconnecting missing media reuses its saved offset');
  await api.loadScore(score(6),{keepAudio:true});assert.equal(api.getState().source,'local');assert.equal(api.getState().offset,1.25,'Ordinary editor reload still retains media offset');
  await api.loadScore(score(6),{playback:{...playback,source:'youtube'}});assert.equal(api.getState().source,'synth','Missing video ID cannot start an unrelated iframe');assert.equal(api.getPlaybackSettings().offsets.youtube,-.35);
  for(const corrupt of [p=>p.source='unknown',p=>p.level='__proto__',p=>p.tempo=NaN,p=>p.tempo=241,p=>p.offsets.local=31,p=>p.offsets.youtube=-31,p=>p.offsets.local='1.25',p=>p.offsets=[]]){
    const invalid=JSON.parse(JSON.stringify(playback));corrupt(invalid);const current=api.getScore(),stateBefore=api.getState();await assert.rejects(api.loadScore(score(4),{playback:invalid}),/재생 설정/);assert.strictEqual(api.getScore(),current,'Bad playback settings must leave current score intact');assert.equal(api.getState().source,stateBefore.source);assert.equal(api.getState().tempo,stateBefore.tempo);
  }
  await api.loadScore(score(6),{audioFile:file,playback});
  const offsetInput=el('audioOffset'),typeOffset=value=>{offsetInput.value=value;offsetInput.listeners.input({target:offsetInput});};
  typeOffset('0.');assert.equal(offsetInput.value,'0.','Typing a decimal separator must not rewrite the edit buffer');
  typeOffset('0.35');assert.equal(api.getState().offset,.35);assert.equal(api.getPlaybackSettings().offsets.local,.35,'An input event updates saved settings before blur');
  el('offsetLaterBtn').listeners.click();assert.equal(api.getState().offset,.4,'Offset buttons use the freshly typed value');
  typeOffset('-');assert.equal(offsetInput.value,'-');assert.equal(api.getState().offset,.4,'An unfinished sign must not reset the applied offset');
  typeOffset('');assert.equal(offsetInput.value,'');assert.equal(api.getState().offset,.4,'Clearing an input while editing must not force zero into the field');
  typeOffset('-0.');assert.equal(offsetInput.value,'-0.');typeOffset('-0.35');assert.equal(api.getState().offset,-.35);
  typeOffset('99');assert.equal(offsetInput.value,'99');assert.equal(api.getState().offset,30,'Applied input remains within the supported offset range');
  offsetInput.listeners.change({target:offsetInput});assert.equal(offsetInput.value,30,'Commit normalizes the displayed value');
  typeOffset('0.35');const typedPlayback=api.getPlaybackSettings();await api.loadScore(score(4));await api.loadScore(score(6),{audioFile:file,playback:typedPlayback});
  assert.equal(api.getState().offset,.35,'Saved settings from input-only editing restore after switching songs');assert.equal(offsetInput.value,.35);assert.equal(api.getPlaybackSettings().offsets.youtube,-.35,'Editing local timing preserves the independent YouTube timing');
  console.log(JSON.stringify({passed:13,checks:[
    'Initial example receives suggested guidance without changing pitches, strings, frets, onsets or durations.',
    '4/5/6-string card, metadata, tuning legend and fretboard match the selected standard tuning.',
    'MIDI preserves B0 and each instrument’s highest 24th-fret pitch without octave changes.',
    'Current physical guide displays left finger, right articulation, position shift and warnings.',
    'Guidance toggle hides only LH/RH annotations in cards and full sheets.',
    'Invalid tuning, string, fret and physical annotations are rejected before replacement.',
    'Dense 6-string sheets preserve every bar and keep numeric glyphs and annotations within page bounds.',
    'Stored manual fingers, positions and technique labels survive score reload.',
    'Saved source, both offsets, tempo and level restore coherently with attached local media.',
    'Missing external media falls back to synth while retaining offsets for later reconnection; new-song reset and editor retention still hold.',
    'Malformed saved playback settings are rejected before changing the current score or transport.',
    'Offset input events update applied and saved timing immediately while preserving decimal/sign edits; commit normalizes the display.',
    'Input-only timing edits survive switching saved songs and preserve the other source’s independent offset.'
  ],denseSheet:{pages:sheet.pageCount,systems:sheet.systemCount,minimumFretGap:Math.min(...requiredGaps)}},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
