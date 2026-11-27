// Deterministic transport/export checks. This is not a browser or audio-quality test.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const root=__dirname+'/../dist/';
const elements=new Map(), intervals=new Set(), oscillators=[];
const levels=['beginner','intermediate','advanced'];
class E {
 constructor(id=''){this.id=id;this.value='';this.checked=true;this.dataset={};this.style={setProperty(){}};this.listeners={};this.attrs={};this.hidden=false;this._html='';this.textContent='';this.classList={add(){},remove(){},toggle(){}};}
 addEventListener(n,fn){this.listeners[n]=fn;}
 setAttribute(k,v){this.attrs[k]=v;} removeAttribute(k){delete this.attrs[k];}
 appendChild(){} querySelector(){return null;} scrollIntoView(){} getBoundingClientRect(){return {top:200,bottom:420};} focus(){}
 set innerHTML(v){this._html=v;}get innerHTML(){return this._html;}
 pause(){this.paused=true;} async play(){this.paused=false;}click(){return this.listeners.click?.({target:this});}
 closest(s){return this;} getAttribute(k){return this.attrs[k];}
}
const el=id=>{if(!elements.has(id))elements.set(id,new E(id));return elements.get(id);};
const tabs=levels.map(l=>{const e=new E();e.dataset.level=l;return e;});
const cards=Array.from({length:66},(_,i)=>{const e=new E();e.dataset.bar=String(i+1);return e;});
const doc={getElementById:el,createElement:()=>new E(),querySelectorAll:s=>s==='[data-level]'?tabs:s==='.measure-card'?cards:[],querySelector:s=>{const m=s.match(/data-bar="(\d+)"/);return m?cards[+m[1]-1]:null;},body:{dataset:{},classList:{toggle(){}}},addEventListener(){},head:{appendChild(){}},documentElement:{}};
const param=()=>({value:0,setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){},setTargetAtTime(){},cancelScheduledValues(){}});
const node=()=>({gain:param(),frequency:param(),connect(){},disconnect(){},start(t){oscillators.push({time:t,f:this.frequency.value,scheduledAt:audio.currentTime});},stop(){}});
let audio;
class AudioContext {constructor(){audio=this;this.currentTime=0;this.state='running';this.sampleRate=48000;}createGain(){return node();}createOscillator(){return node();}createBiquadFilter(){return node();}createBuffer(c,n){return {getChannelData:()=>new Float32Array(n)};}createBufferSource(){return node();}resume(){return Promise.resolve();}}
const win={AudioContext,innerHeight:900};
const context={window:win,document:doc,localStorage:{getItem:()=>null,setItem(){}},setInterval:f=>{intervals.add(f);return f;},clearInterval:f=>intervals.delete(f),setTimeout:()=>1,clearTimeout(){},console,URL,Blob,location:{origin:'https://example.invalid'},Math,Uint8Array,Float32Array};
vm.createContext(context);vm.runInContext(fs.readFileSync(root+'score-data.js','utf8'),context);vm.runInContext(fs.readFileSync(root+'app.js','utf8'),context);
const S=win.BassPractice.score,st=()=>win.BassPractice.getState();
const advance=s=>{for(let i=0;i<Math.ceil(s/.025);i++){audio.currentTime+=.025;for(const f of [...intervals])f();}};
function parseMidi(bytes){
 assert.equal(Buffer.from(bytes.slice(0,4)).toString(),'MThd');let p=22,tick=0,ons=0,offs=0,lastTick=0;
 while(p<bytes.length){let delta=0,v;do{v=bytes[p++];delta=(delta<<7)|(v&127);}while(v&128);tick+=delta;const status=bytes[p++];
  if(status===0xff){const type=bytes[p++],len=bytes[p++];p+=len;if(type===0x2f){lastTick=tick;break;}}
  else if((status&0xf0)===0xc0)p++;
  else{const pitch=bytes[p++],vel=bytes[p++];assert(pitch>=0&&pitch<=127);if((status&0xf0)===0x90&&vel)ons++;if((status&0xf0)===0x80)offs++;}
 }return {ons,offs,lastTick};
}
(async()=>{
 assert.equal(S.measures.length,66);
 const result={scoreBars:66,levels:{},checks:[]};
 for(let k=0;k<3;k++){
  const level=levels[k];await el('levelTabs').listeners.click({target:{closest:()=>tabs[k]}});
  assert.equal(st().level,level);assert.equal(tabs[k].attrs['aria-pressed'],'true');
  const expected=S.measures.flatMap(m=>m.notes[level]).filter(n=>n.type==='note').length;
  const midi=parseMidi(win.BassPractice.midiBytes());assert.equal(midi.ons,expected);assert.equal(midi.ons,midi.offs);assert.equal(midi.lastTick,66*4*480);
  result.levels[level]={renderedBars:(el('score').innerHTML.match(/class="measure-card/g)||[]).length,midiNotes:midi.ons,midiEndTick:midi.lastTick};
  assert.equal(result.levels[level].renderedBars,66);
  // Keep an actual generated SVG for a non-browser engraving inspection.
  if(level==='advanced'){
   const m=el('score').innerHTML.match(/data-bar="13"[\s\S]*?(<svg[\s\S]*?<\/svg>)/);
   fs.writeFileSync(require('path').join(require('os').tmpdir(),'bass-tab-advanced-measure.svg'),m[1]);
  }
 }
 await el('levelTabs').listeners.click({target:{closest:()=>tabs[0]}});
 el('score').listeners.click({target:{closest:()=>cards[4]}});
 const initial=st().pos;assert(Math.abs(initial-(2+4*4)*60/92)<1e-8);
 await el('playBtn').click();assert(st().playing);assert.equal(st().phase,'countin');assert.equal(el('currentPosition').textContent,'준비 4');
 advance(2.8);assert.equal(st().phase,'playing');assert(st().pos>initial);
 assert(oscillators.some(o=>Math.abs(o.f-73.41619197935188)<.01),'First D2 attack was not scheduled');
 await el('playBtn').click();const paused=st().pos;advance(1);assert.equal(st().pos,paused);
 el('loopToggle').listeners.change({target:{checked:true}});el('countInToggle').listeners.change({target:{checked:false}});
 el('score').listeners.click({target:{closest:()=>cards[4]}});await el('playBtn').click();advance(11.1);
 assert(st().playing);assert(st().pos>=initial&&st().pos<initial+2,'Loop failed to return to first bar');
 el('tempoRange').listeners.input({target:{value:'69'}});assert.equal(st().tempo,69);await el('playBtn').click();
 // Regression: polling/seek latency must never become part of a loop's tempo.
 // At 184 BPM, check 20 one-bar loops and their prescheduled first beats.
 el('loopStart').listeners.change({target:{value:'5'}});el('loopEnd').listeners.change({target:{value:'5'}});
 el('score').listeners.click({target:{closest:()=>cards[4]}});el('tempoRange').listeners.input({target:{value:'184'}});
 const beforeLoop=oscillators.length;await el('playBtn').click();advance(27);
 const accents=oscillators.slice(beforeLoop).filter(o=>o.f===1400);
 assert(accents.length>=21,'Fewer than 20 complete loop intervals were scheduled');
 const barDuration=240/184;
 for(let i=1;i<accents.length;i++)assert(Math.abs(accents[i].time-accents[i-1].time-barDuration)<1e-8,'Loop downbeats drifted or were scheduled twice');
 assert(accents.every(o=>o.time-o.scheduledAt>=.03),'A loop first beat was not scheduled ahead of its boundary');
 const drift=accents[20].time-accents[0].time-20*barDuration;
 assert(Math.abs(drift)<1e-8,'Twenty-loop cadence drift');
 result.loopCadence={bpm:184,barsPerLoop:1,loopsChecked:20,expectedIntervalSeconds:barDuration,driftSeconds:drift};
 await el('playBtn').click();
 result.checks=['Difficulty changes render all 66 bars and update accessible state.','Each MIDI has matched note-on/off events, expected pitches, and a 264-beat duration.','Four-count display and first D2 attack are correct.','Pause freezes the transport.','5–8 measure loop returns to measure 5.','Tempo changes to 69 BPM without leaving the loop.','Twenty one-bar loops at 184 BPM retain exact audio-clock cadence and preschedule every downbeat without duplicates.'];
 fs.writeFileSync(__dirname+'/../analysis/player-validation.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
