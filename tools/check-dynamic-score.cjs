// Runtime replacement, meter, import and media-retention contracts.
// These deterministic VM checks do not claim browser decoding or live-stream QA.
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const root=path.join(__dirname,'../dist');
const levels=['beginner','intermediate','advanced'];
const elements=new Map(),intervals=new Set(),oscillators=[],revokedURLs=new Set();
let audio,urlSequence=0;
class Element {
  constructor(id=''){
    this.id=id;this.value='';this.checked=true;this.dataset={};this.attrs={};this.listeners={};this.hidden=false;
    this.style={setProperty(){}};this.textContent='';this.innerHTML='';this.paused=true;this.currentTime=0;this.readyState=4;
    this.classList={add(){},remove(){},toggle(){}};
  }
  addEventListener(name,fn){this.listeners[name]=fn;}
  setAttribute(key,value){this.attrs[key]=value;}
  removeAttribute(key){delete this.attrs[key];if(key==='src')delete this.src;}
  appendChild(child){if(child.id)elements.set(child.id,child);}
  querySelector(){return null;}
  getBoundingClientRect(){return {top:240,bottom:440,left:20,right:650};}
  scrollIntoView(){}focus(){}load(){}
  pause(){this.paused=true;}
  async play(){this.paused=false;}
  click(){return this.listeners.click?.({target:this});}
}
const el=id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);};
const tabs=levels.map(level=>{const tab=new Element();tab.dataset.level=level;return tab;});
const card=bar=>{const item=el('card-'+bar);item.dataset.bar=String(bar);return item;};
const document={
  getElementById:el,createElement:()=>new Element(),
  querySelectorAll:selector=>selector==='[data-level]'?tabs:selector==='.measure-card'?[...el('score').innerHTML.matchAll(/data-bar="(\d+)"/g)].map(match=>card(Number(match[1]))):[],
  querySelector:selector=>{const match=selector.match(/data-bar="(\d+)"/);return match?card(Number(match[1])):null;},
  body:{dataset:{},classList:{toggle(){}}},listeners:{},addEventListener(name,fn){this.listeners[name]=fn;},head:{appendChild(){}},documentElement:{}
};
const parameter=()=>({value:0,setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){},setTargetAtTime(){},cancelScheduledValues(){}});
const node=()=>({gain:parameter(),frequency:parameter(),connect(){},disconnect(){},start(time){oscillators.push({time,frequency:this.frequency.value,scheduledAt:audio.currentTime});},stop(){}});
class AudioContext {
  constructor(){audio=this;this.currentTime=0;this.state='running';this.sampleRate=48000;}
  createGain(){return node();}createOscillator(){return node();}createBiquadFilter(){return node();}
  createBuffer(channels,length){return {getChannelData:()=>new Float32Array(length)};}
  createBufferSource(){return node();}resume(){return Promise.resolve();}
}
const window={AudioContext,innerHeight:900,innerWidth:1100,addEventListener(){}};
const context={window,document,localStorage:{getItem:()=>null,setItem(){}},location:{origin:'https://example.invalid'},
  setInterval:fn=>{intervals.add(fn);return fn;},clearInterval:fn=>intervals.delete(fn),setTimeout:()=>1,clearTimeout(){},
  URL:{createObjectURL:()=>`blob:test-${++urlSequence}`,revokeObjectURL:url=>revokedURLs.add(url)},Blob,console,Math,Uint8Array,Float32Array};
vm.createContext(context);
for(const file of ['score-data.js','full-score.js','app.js'])vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context,{filename:file});
const api=window.BassPractice,state=()=>api.getState();
const advance=seconds=>{for(let i=0;i<Math.ceil(seconds/.025);i++){audio.currentTime+=.025;for(const tick of [...intervals])tick();}};
function parseMidi(bytes){
  assert.equal(Buffer.from(bytes.slice(0,4)).toString(),'MThd');
  let position=22,tick=0,ons=0,offs=0,lastTick=0,meter;
  while(position<bytes.length){
    let delta=0,value;do{value=bytes[position++];delta=(delta<<7)|(value&127);}while(value&128);tick+=delta;
    const status=bytes[position++];
    if(status===0xff){const type=bytes[position++],length=bytes[position++];if(type===0x58)meter=[...bytes.slice(position,position+length)];position+=length;if(type===0x2f){lastTick=tick;break;}}
    else if((status&0xf0)===0xc0)position++;
    else{const pitch=bytes[position++],velocity=bytes[position++];assert(pitch>=0&&pitch<=127);if((status&0xf0)===0x90&&velocity)ons++;if((status&0xf0)===0x80)offs++;}
  }
  return {ons,offs,lastTick,meter};
}
function score(meter){
  return {title:'새 곡 <script>테스트</script>',artist:'내 연주',originalTitle:'',bpm:120,firstDownbeat:1.25,meter,
    tuning:[28,33,38,43],kind:'automatic_low_register_draft',videoId:'invalid-id-long',levels:{},
    sections:[{id:'x\" onmouseover=\"bad',startBar:1,endBar:2,label:'구간 <1>'}],
    measures:[1,2].map(index=>({index,chords:[],notes:Object.fromEntries(levels.map(level=>[level,
      Array.from({length:meter[0]},(_,i)=>({beat:i*4/meter[1],duration:4/meter[1],type:'note',string:0,fret:i,midi:28+i,velocity:.8}))
    ]))}))};
}

(async()=>{
  const sample=api.getScore();assert.equal(api.validateScore(sample).measures.length,66);
  const invalid=score([3,4]);invalid.measures[0].notes.beginner[1].beat=.5;
  await assert.rejects(api.loadScore(invalid),/리듬/);assert.strictEqual(api.getScore(),sample,'Invalid imports must leave the current score intact');
  for(const change of [s=>s.bpm=NaN,s=>s.measures[0].notes.beginner[0].midi=80,s=>s.meter=[8,8],s=>s.sections[0].startBar=2]){
    const bad=score([3,4]);change(bad);assert.throws(()=>api.validateScore(bad));
  }

  await api.loadScore(score([3,4]),{level:'__proto__'});
  assert.strictEqual(api.score,api.getScore());assert.equal(api.score.videoId,null);assert.equal(state().source,'synth');assert(!state().playing);
  assert.equal(state().level,'beginner');assert.equal(state().tempo,120);assert.equal(state().offset,0);
  assert.equal(el('songMeter').textContent,'3/4');assert.equal(el('currentChord').textContent,'—');
  assert.equal((el('score').innerHTML.match(/class="measure-card/g)||[]).length,2);assert(!el('score').innerHTML.includes('<script>'));
  assert.equal(api.score.sections[0].id,'part-1');assert.equal(parseMidi(api.midiBytes()).lastTick,2*3*480);
  api.seekBar(2);assert.equal(state().pos,2.75);api.seekBar(999);assert.equal(state().pos,2.75);api.seekBar(1);
  await el('playBtn').click();assert.equal(el('currentPosition').textContent,'준비 3');advance(1.8);assert.equal(state().phase,'playing');api.pause();

  await api.loadScore(score([6,8]));
  assert.equal(el('songMeter').textContent,'6/8');const midi=parseMidi(api.midiBytes());
  assert.equal(midi.lastTick,2*3*480);assert.deepEqual(midi.meter,[6,3,12,8]);assert.equal(midi.ons,midi.offs);
  await el('playBtn').click();assert.equal(el('currentPosition').textContent,'준비 6');advance(.55);assert.equal(state().phase,'countin');advance(1.1);assert.equal(state().phase,'playing');api.pause();
  el('countInToggle').listeners.change({target:{checked:false}});el('loopStart').listeners.change({target:{value:'1'}});el('loopEnd').listeners.change({target:{value:'1'}});el('loopToggle').listeners.change({target:{checked:true}});api.seekBar(1);
  const beforeLoop=oscillators.length;await el('playBtn').click();advance(31);
  const accents=oscillators.slice(beforeLoop).filter(note=>note.frequency===1400);assert(accents.length>=21);
  for(let i=1;i<accents.length;i++)assert(Math.abs(accents[i].time-accents[i-1].time-1.5)<1e-8,'6/8 loop cadence drifted');
  api.pause();

  const tied=score([6,8]);for(const measure of tied.measures)for(const level of levels)measure.notes[level]=[{type:'note',beat:0,duration:3,midi:28,string:0,fret:0,tieFromPrevious:measure.index===2,tieToNext:measure.index===1}];
  await api.loadScore(tied);assert.equal(parseMidi(api.midiBytes()).ons,1);
  const beforeTie=oscillators.length;await el('playBtn').click();advance(3.2);api.pause();
  const e1=440*Math.pow(2,(28-69)/12);assert.equal(oscillators.slice(beforeTie).filter(note=>Math.abs(note.frequency-e1)<.001).length,1,'A tied note must not reattack at the bar boundary');
  const orphan=api.validateScore(tied);orphan.measures[1].notes.beginner[0].midi=29;orphan.measures[1].notes.beginner[0].fret=1;
  const normalized=api.validateScore(orphan);assert(!normalized.measures[0].notes.beginner[0].tieToNext);assert(!normalized.measures[1].notes.beginner[0].tieFromPrevious);

  const rendered=window.BassFullScore.render(api.getScore(),'beginner');assert.equal(rendered.measureCount,2);assert(rendered.html.includes('6/8'));
  assert(rendered.html.includes('자동 저음 분석 초안'));assert(!rendered.html.includes('いよわ'));assert(!rendered.html.includes('<script>'));
  const longTitle=score([3,4]);longTitle.title='아주 긴 제목을 줄여서 읽기 좋게 표시하는지 확인합니다 '.repeat(4);
  const longSheet=window.BassFullScore.render(api.validateScore(longTitle),'beginner');assert(!longSheet.html.includes('NaN'));assert(longSheet.html.includes('font-size:26px'));

  const file=new Blob(['test'],{type:'audio/wav'});await api.loadScore(score([3,4]),{audioFile:file});
  const local=el('localAudioPlayer'),attachedURL=local.src;assert.strictEqual(api.getAudioFile(),file);assert.equal(state().source,'local');assert.equal(state().offset,0);assert(el('songPlayBtn').textContent.includes('내 음원'));
  el('audioOffset').listeners.change({target:{value:'1.25'}});
  await api.loadScore(score([3,4]),{keepAudio:true,level:'advanced'});
  assert.equal(local.src,attachedURL);assert.strictEqual(api.getAudioFile(),file);assert(!revokedURLs.has(attachedURL));assert.equal(state().source,'local');assert.equal(state().offset,1.25);assert.equal(state().level,'advanced');
  api.seekBar(2);assert.equal(local.currentTime,4);
  await api.loadScore(score([3,4]));assert.equal(state().source,'synth');assert.equal(state().offset,0);assert.equal(local.src,undefined);assert.strictEqual(api.getAudioFile(),null);assert(revokedURLs.has(attachedURL));
  assert(el('localAudioStatus').textContent.includes('현재 악보'));
  el('localAudioInput').listeners.change({target:{files:[file]}});assert.strictEqual(api.getAudioFile(),file);
  const analyzer=require(path.join(root,'audio-analysis.js'));
  for(const meter of [[3,4],[4,4],[6,8],[7,8]]){
    const composed=analyzer.compose({events:[{start:.25,end:4.2,midi:33,confidence:.94},{start:4.4,end:5.8,midi:38,confidence:.9}],duration:6,bpm:120,firstDownbeat:0,meter},{title:'분석기 연동 확인'});
    await api.loadScore(composed);assert.equal(api.getScore().meter.join('/'),meter.join('/'));assert.equal(api.getScore().kind,'automatic_low_register_draft');
    const exported=parseMidi(api.midiBytes());assert(exported.ons>0);assert.equal(exported.ons,exported.offs);assert.equal(exported.lastTick,composed.measures.length*meter[0]*4/meter[1]*480);
  }
  for(const ancestor of ['summary','a','button','input','select','textarea','audio']){
    let prevented=false;
    document.listeners.keydown({code:'Space',key:' ',target:{tagName:'SPAN',closest:selector=>selector.split(',').map(item=>item.trim()).includes(ancestor)?{}:null},preventDefault(){prevented=true;}});
    await new Promise(resolve=>setImmediate(resolve));assert(!state().playing,`Space within ${ancestor} must not start the player`);assert(!prevented,`Space within ${ancestor} must retain its native behavior`);
  }
  let editedPrevented=false;
  document.listeners.keydown({code:'Space',key:' ',target:{isContentEditable:true,closest:()=>null},preventDefault(){editedPrevented=true;}});
  await new Promise(resolve=>setImmediate(resolve));assert(!state().playing);assert(!editedPrevented);
  let bodyPrevented=false;
  document.listeners.keydown({code:'Space',key:' ',target:{tagName:'BODY',closest:()=>null},preventDefault(){bodyPrevented=true;}});
  await new Promise(resolve=>setImmediate(resolve));assert(state().playing,'Space on the page body must still start playback');assert(bodyPrevented);api.pause();
  console.log(JSON.stringify({passed:11,checks:[
    'Original sample validates; malformed imports fail before replacing it.',
    'Runtime replacement updates cards, metadata, score accessors and bounded seeks; imported text is escaped.',
    '3/4 and 6/8 use quarter-note BPM with denominator-aware count-ins and MIDI time signatures.',
    'Twenty 6/8 loop boundaries retain exact AudioContext cadence.',
    'Paired ties sustain across bars in synth playback and MIDI; orphan ties are removed.',
    'Full sheets show the current title, meter and draft provenance, including bounded long-title layout.',
    'A new file selects local playback without reusing the old YouTube video.',
    'Editor reload with keepAudio retains the current file, source and synchronization offset.',
    'A normal new-score load releases prior media and resets source and offset.',
    'Actual analyzer composition loads and exports valid MIDI in 3/4, 4/4, 6/8 and 7/8.',
    'Space preserves summary, link, control and editable behavior, while body-level Space still starts playback.'
  ]},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
